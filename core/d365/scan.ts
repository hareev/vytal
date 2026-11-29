// ─── Dynamics 365 / Dataverse health scan ────────────────────────────────────
//
// Reads a Dataverse org through the Web API (and Microsoft Graph, when the app
// registration may read it) and builds Vytal's RawHealthPayload, with an
// evidence trail for every metric: the request it came from, the value, and up
// to five sample record IDs. Nothing here writes to the org, and no record
// contents are kept: only counts, setup names and record IDs.
//
// Every metric is measured on its own. If a request fails (a missing
// permission, a feature the org does not have), that metric stays null, so the
// scoring engine reports it as "not measured" instead of healthy, and the
// reason goes into `notMeasured`.

import type { RawHealthPayload, OrgConnection } from '../../src/types/health.js'
import { DataverseClient, GraphClient, D365ApiError } from './client.js'
import {
  analyseFlows, analyseNaming, analyseRecords, normaliseKey, viewColumns, webApiColumn,
  type FlowDef, type PublisherDef, type SampledRecord,
} from './analysis.js'

export interface EvidenceItem {
  /** Dotted metric key, e.g. `security.adminUsers`. */
  metric: string
  value: number | boolean | null
  /** The request the value came from. */
  source: string
  note?: string
  sampleIds?: string[]
}

export interface NotMeasured {
  metric: string
  reason: string
}

export interface D365ScanResult {
  raw: RawHealthPayload
  evidence: EvidenceItem[]
  notMeasured: NotMeasured[]
}

export interface D365ScanInput {
  dataverse: DataverseClient
  /** Null when no Graph token could be had; `graphError` says why. */
  graph: GraphClient | null
  graphError?: string
  now?: Date
}

const DAY_MS = 24 * 60 * 60 * 1000
/** Same window as the Salesforce scan, so dormant admin counts compare across CRMs. */
export const DORMANT_ADMIN_DAYS = 90
const RECORD_SAMPLE = 5000
const MAX_VIEW_ENTITIES = 150
const AUDIT_USER_ACCESS_VIA_WEB = 64
const MAX_AUDIT_ROWS = 200000

const SKIP_REQUIRED_TYPES = new Set([
  'Virtual', 'Uniqueidentifier', 'EntityName', 'State', 'Status', 'ManagedProperty', 'PartyList', 'CalendarRules', 'Owner',
])

/** Entities sampled for data quality, with the column duplicates are matched on. */
const QUALITY_ENTITIES = [
  { logical: 'contact', set: 'contacts', id: 'contactid', match: 'emailaddress1', label: 'contacts by email' },
  { logical: 'account', set: 'accounts', id: 'accountid', match: 'name', label: 'accounts by name' },
] as const

export async function scanD365Org(input: D365ScanInput): Promise<D365ScanResult> {
  const { dataverse: dv, graph } = input
  const now = input.now ?? new Date()
  const evidence: EvidenceItem[] = []
  const notMeasured: NotMeasured[] = []
  const record = (item: EvidenceItem) => { evidence.push(item) }
  const skip = (metric: string, err: unknown) => { notMeasured.push({ metric, reason: describeError(err) }) }

  // ── Connection ────────────────────────────────────────────────────────────
  const whoAmI = await dv.get<{ OrganizationId: string }>('/WhoAmI()')
  const org = await dv.get<{ name: string; isauditenabled?: boolean; isuseraccessauditenabled?: boolean }>(
    `/organizations(${whoAmI.OrganizationId})?$select=name,isauditenabled,isuseraccessauditenabled`)
  const connection: OrgConnection = {
    id: whoAmI.OrganizationId,
    platform: 'dynamics365',
    orgName: org.name || '',
    orgUrl: dv.orgUrl,
    connectedAt: now,
  }

  const raw: RawHealthPayload = {
    connection,
    schema: {
      totalEntities: null, customEntities: null, unusedEntities: null, totalFields: null,
      unusedFields: null, deprecatedObjects: null, namingViolations: null,
    },
    automation: {
      totalFlows: null, activeFlows: null, inactiveFlows: null, circularDependencies: null,
      maxNestingDepth: null, flowsWithoutErrorHandling: null, deprecatedApiCalls: null,
    },
    dataQuality: {
      totalRecordsSampled: null, duplicateCount: null, incompleteRequiredFields: null,
      staleRecords30d: null, staleRecords90d: null, staleRecords180d: null,
    },
    security: {
      totalUsers: null, adminUsers: null, dormantAdmins: null, usersWithoutMFA: null,
      rolesWithExcessivePrivilege: null, auditLogEnabled: null,
    },
    adoption: {
      monthlyActiveUsers: null, totalLicensedUsers: null, featureUtilisationPct: null,
      automationsPerActiveUser: null, recentCustomisations30d: null,
    },
  }

  const orgSource = `GET /organizations(${connection.id})?$select=name,isauditenabled,isuseraccessauditenabled`
  if (typeof org.isauditenabled === 'boolean') {
    raw.security.auditLogEnabled = org.isauditenabled
    record({ metric: 'security.auditLogEnabled', value: org.isauditenabled, source: orgSource })
  } else {
    notMeasured.push({ metric: 'security.auditLogEnabled', reason: 'The organization record did not return isauditenabled.' })
  }

  // ── Fetch independent data in parallel ────────────────────────────────────
  type EntityRow = { LogicalName: string; IsCustomEntity: boolean; EntitySetName: string | null }
  type PublisherRow = { uniquename: string; friendlyname: string | null; customizationprefix: string | null }
  type FlowRow = { workflowid: string; name: string; statecode: number; category: number; clientdata: string | null }
  type UserRow = { systemuserid: string; islicensed: boolean; azureactivedirectoryobjectid: string | null }
  type ViewRow = { savedqueryid: string; fetchxml: string | null }

  const Q = {
    entities: '/EntityDefinitions?$select=LogicalName,IsCustomEntity,EntitySetName',
    publishers: '/publishers?$select=uniquename,friendlyname,customizationprefix',
    flows: '/workflows?$select=workflowid,name,statecode,category,clientdata&$filter=category eq 5 or category eq 6',
    users: '/systemusers?$select=systemuserid,islicensed,azureactivedirectoryobjectid&$filter=accessmode ne 4 and isdisabled eq false',
    admins: "/systemusers?$select=systemuserid,azureactivedirectoryobjectid&$filter=accessmode ne 4 and isdisabled eq false and systemuserroles_association/any(r:r/name eq 'System Administrator')",
    views: '/savedqueries?$select=savedqueryid,fetchxml&$filter=statecode eq 0 and querytype eq 0',
  }
  const settle = <T>(p: Promise<T>) => p.then(v => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }))
  const [entitiesR, publishersR, flowsR, usersR, adminsR, viewsR] = await Promise.all([
    settle(dv.getAll<EntityRow>(Q.entities)),
    settle(dv.getAll<PublisherRow>(Q.publishers)),
    settle(dv.getAll<FlowRow>(Q.flows)),
    settle(dv.getAll<UserRow>(Q.users)),
    settle(dv.getAll<{ systemuserid: string; azureactivedirectoryobjectid: string | null }>(Q.admins)),
    settle(dv.getAll<ViewRow>(Q.views)),
  ])

  // ── Schema ────────────────────────────────────────────────────────────────
  const entitySetToLogical = new Map<string, string>()
  let entityNames = new Set<string>()
  let ownCustom: string[] | null = null
  if (entitiesR.ok) {
    const entities = entitiesR.v.records
    entityNames = new Set(entities.map(e => e.LogicalName.toLowerCase()))
    for (const e of entities) if (e.EntitySetName) entitySetToLogical.set(e.EntitySetName.toLowerCase(), e.LogicalName.toLowerCase())
    const custom = entities.filter(e => e.IsCustomEntity).map(e => e.LogicalName.toLowerCase())
    raw.schema.totalEntities = entities.length
    raw.schema.customEntities = custom.length
    record({ metric: 'schema.totalEntities', value: entities.length, source: `GET ${Q.entities}` })
    record({ metric: 'schema.customEntities', value: custom.length, source: `GET ${Q.entities}; IsCustomEntity = true`, note: 'Includes custom entities from Microsoft first-party solutions.' })

    if (publishersR.ok) {
      const publishers: PublisherDef[] = publishersR.v.records.map(p => ({
        uniqueName: p.uniquename, friendlyName: p.friendlyname ?? '', prefix: p.customizationprefix ?? '',
      }))
      const naming = analyseNaming(custom, publishers)
      ownCustom = naming.ownCustom
      raw.schema.namingViolations = naming.violations.length
      record({
        metric: 'schema.namingViolations', value: naming.violations.length,
        source: `GET ${Q.entities}; GET ${Q.publishers}`,
        note: `Own custom entities (${naming.ownCustom.length}, Microsoft publishers left out) on a default publisher prefix (${naming.defaultPrefixes.join(', ')}) or on no declared publisher prefix. Declared prefixes: ${naming.ownPrefixes.join(', ') || 'none'}.`
          + (naming.violations.length ? ` Entities: ${naming.violations.slice(0, 20).join(', ')}${naming.violations.length > 20 ? ', ...' : ''}.` : ''),
      })
    } else {
      skip('schema.namingViolations', publishersR.e)
      notMeasured.push({ metric: 'schema.unusedEntities', reason: 'Needs the publisher list to tell own custom entities from Microsoft ones.' })
    }
  } else {
    for (const m of ['totalEntities', 'customEntities', 'namingViolations', 'unusedEntities', 'deprecatedObjects']) skip(`schema.${m}`, entitiesR.e)
  }

  if (ownCustom) {
    try {
      const counts = await recordCounts(dv, ownCustom)
      const unused = ownCustom.filter(e => counts.get(e) === 0)
      const unknown = ownCustom.filter(e => !counts.has(e))
      if (unknown.length > ownCustom.length * 0.1) {
        notMeasured.push({ metric: 'schema.unusedEntities', reason: `No record count came back for ${unknown.length} of ${ownCustom.length} own custom entities.` })
      } else {
        raw.schema.unusedEntities = unused.length
        record({
          metric: 'schema.unusedEntities', value: unused.length,
          source: 'GET /RetrieveTotalRecordCount(EntityNames=[...]) for each own custom entity',
          note: [
            'Record counts are Dataverse snapshots and can be up to 24 hours old.',
            unused.length ? `Entities with no records: ${unused.slice(0, 20).join(', ')}${unused.length > 20 ? ', ...' : ''}.` : '',
            unknown.length ? `No count for: ${unknown.join(', ')}.` : '',
          ].filter(Boolean).join(' '),
        })
      }
    } catch (err) { skip('schema.unusedEntities', err) }
  }

  // Deprecated columns still referenced by active public views.
  if (entitiesR.ok) {
    if (!viewsR.ok) {
      skip('schema.deprecatedObjects', viewsR.e)
    } else {
      const columns = new Set<string>()
      for (const v of viewsR.v.records) if (v.fetchxml) for (const c of viewColumns(v.fetchxml)) columns.add(c)
      const byEntity = new Map<string, Set<string>>()
      for (const c of columns) {
        const [entity, column] = c.split('.')
        if (!entityNames.has(entity)) continue
        if (!byEntity.has(entity)) byEntity.set(entity, new Set())
        byEntity.get(entity)!.add(column)
      }
      if (byEntity.size > MAX_VIEW_ENTITIES) {
        notMeasured.push({ metric: 'schema.deprecatedObjects', reason: `Active views reference ${byEntity.size} entities, more than this scan reads one by one (${MAX_VIEW_ENTITIES}).` })
      } else {
        try {
          const deprecated: string[] = []
          await mapLimit([...byEntity.entries()], 6, async ([entity, cols]) => {
            const attrs = (await dv.getAll<{ LogicalName: string; DeprecatedVersion: string | null }>(
              `/EntityDefinitions(LogicalName='${entity}')/Attributes?$select=LogicalName,DeprecatedVersion`)).records
            for (const a of attrs) if (a.DeprecatedVersion && cols.has(a.LogicalName.toLowerCase())) deprecated.push(`${entity}.${a.LogicalName.toLowerCase()}`)
          })
          deprecated.sort()
          raw.schema.deprecatedObjects = deprecated.length
          record({
            metric: 'schema.deprecatedObjects', value: deprecated.length,
            source: `GET ${Q.views}; GET /EntityDefinitions(LogicalName='<entity>')/Attributes?$select=LogicalName,DeprecatedVersion`,
            note: `Columns marked deprecated (DeprecatedVersion set) that active public views still use, across ${byEntity.size} entities.`
              + (deprecated.length ? ` Columns: ${deprecated.slice(0, 20).join(', ')}${deprecated.length > 20 ? ', ...' : ''}.` : ''),
          })
        } catch (err) { skip('schema.deprecatedObjects', err) }
      }
    }
  }

  // ── Automation ────────────────────────────────────────────────────────────
  let activeFlows: number | null = null
  if (flowsR.ok) {
    const flows = flowsR.v.records
    const active = flows.filter(f => f.statecode === 1)
    activeFlows = active.length
    raw.automation.totalFlows = flows.length
    raw.automation.activeFlows = active.length
    raw.automation.inactiveFlows = flows.length - active.length
    const src = `GET ${Q.flows} (cloud flows 5 and desktop flows 6; classic workflows, business rules and actions not counted)`
    record({ metric: 'automation.totalFlows', value: flows.length, source: src })
    record({ metric: 'automation.activeFlows', value: active.length, source: src })
    record({ metric: 'automation.inactiveFlows', value: flows.length - active.length, source: src, note: 'Inactive means turned off (statecode not 1), not "not run in 90 days".' })

    const cloud: FlowDef[] = active.filter(f => f.category === 5).map(f => ({ id: f.workflowid, name: f.name, clientdata: f.clientdata }))
    const analysis = analyseFlows(cloud, entitySetToLogical)
    const unreadable = analysis.unparsed.length
    if (cloud.length > 0 && unreadable > cloud.length * 0.5) {
      const reason = `Could not read the definition of ${unreadable} of ${cloud.length} active cloud flows.`
      for (const m of ['circularDependencies', 'maxNestingDepth', 'flowsWithoutErrorHandling']) notMeasured.push({ metric: `automation.${m}`, reason })
    } else {
      const unreadNote = unreadable ? ` ${unreadable} flow definitions could not be read and were left out.` : ''
      const flowSrc = `${src}; clientdata of active cloud flows`
      raw.automation.circularDependencies = analysis.cycles.length
      raw.automation.maxNestingDepth = analysis.maxNestingDepth
      raw.automation.flowsWithoutErrorHandling = analysis.withoutErrorHandling.length
      record({
        metric: 'automation.circularDependencies', value: analysis.cycles.length, source: flowSrc,
        note: 'Groups of flows that can fire each other in a loop: an action that creates, updates or deletes a row fires another flow\'s Dataverse trigger on that table and message (update filtering columns respected). Found by depth-first search over the trigger graph.'
          + (analysis.cycles.length ? ` Loops: ${analysis.cycles.slice(0, 10).map(c => c.flowNames.join(' > ')).join('; ')}.` : '') + unreadNote,
        sampleIds: analysis.cycles.flatMap(c => c.flowIds).slice(0, 5),
      })
      record({ metric: 'automation.maxNestingDepth', value: analysis.maxNestingDepth, source: flowSrc, note: 'Deepest nesting of Scope, Condition, Switch, Apply to each and Do until blocks. Reported, not scored.' + unreadNote })
      record({
        metric: 'automation.flowsWithoutErrorHandling', value: analysis.withoutErrorHandling.length, source: flowSrc,
        note: 'Active cloud flows with no action set to run after a failed or timed-out step.' + unreadNote,
        sampleIds: analysis.withoutErrorHandling.slice(0, 5).map(f => f.id),
      })
    }
  } else {
    for (const m of ['totalFlows', 'activeFlows', 'inactiveFlows', 'circularDependencies', 'maxNestingDepth', 'flowsWithoutErrorHandling']) skip(`automation.${m}`, flowsR.e)
  }
  notMeasured.push({ metric: 'automation.deprecatedApiCalls', reason: 'Not checked for Dynamics 365 yet: needs plugin assembly and classic workflow analysis.' })

  // ── Data quality ──────────────────────────────────────────────────────────
  try {
    const sampled: SampledRecord[] = []
    const notes: string[] = []
    for (const ent of QUALITY_ENTITIES) {
      type AttrRow = { LogicalName: string; AttributeType: string; AttributeOf: string | null; IsValidForRead: boolean | null; RequiredLevel: { Value: string } | null }
      const attrs = (await dv.getAll<AttrRow>(
        `/EntityDefinitions(LogicalName='${ent.logical}')/Attributes?$select=LogicalName,AttributeType,AttributeOf,IsValidForRead,RequiredLevel`)).records
      const required = attrs
        .filter(a => a.RequiredLevel?.Value === 'ApplicationRequired' && !a.AttributeOf && a.IsValidForRead !== false && !SKIP_REQUIRED_TYPES.has(a.AttributeType))
        .map(a => webApiColumn(a.LogicalName.toLowerCase(), a.AttributeType))
      const select = [...new Set([ent.id, 'modifiedon', ent.match, ...required])].join(',')
      const res = await dv.getAll<Record<string, unknown>>(`/${ent.set}?$select=${select}&$filter=statecode eq 0`, RECORD_SAMPLE)
      for (const r of res.records) {
        sampled.push({
          id: String(r[ent.id]),
          modifiedOn: typeof r.modifiedon === 'string' ? r.modifiedon : null,
          matchKey: normaliseKey(r[ent.match]),
          missingRequired: required.filter(c => r[c] === null || r[c] === undefined || r[c] === '').length,
        })
      }
      notes.push(`${res.records.length}${res.truncated ? ` (first ${RECORD_SAMPLE})` : ''} active ${ent.label}, business-required columns: ${required.join(', ') || 'none'}`)
    }
    const q = analyseRecords(sampled, now)
    const source = QUALITY_ENTITIES.map(e => `GET /${e.set}?$select=<id,modifiedon,${e.match},required columns>&$filter=statecode eq 0`).join('; ')
    const note = `Sample: ${notes.join('; ')}.`
    raw.dataQuality.totalRecordsSampled = q.sampled
    raw.dataQuality.duplicateCount = q.duplicates
    raw.dataQuality.incompleteRequiredFields = q.sampled > 0 ? Math.round((q.incomplete / q.sampled) * 100) : 0
    raw.dataQuality.staleRecords30d = q.stale30d
    raw.dataQuality.staleRecords90d = q.stale90d
    raw.dataQuality.staleRecords180d = q.stale180d
    record({ metric: 'dataQuality.totalRecordsSampled', value: q.sampled, source, note })
    record({ metric: 'dataQuality.duplicateCount', value: q.duplicates, source, note: 'Records beyond the first that share a normalised email (contacts) or name (accounts) within the sample.', sampleIds: q.sampleDuplicateIds })
    record({ metric: 'dataQuality.incompleteRequiredFields', value: raw.dataQuality.incompleteRequiredFields, source, note: 'Percent of sampled records with at least one business-required column empty.', sampleIds: q.sampleIncompleteIds })
    record({ metric: 'dataQuality.staleRecords30d', value: q.stale30d, source, note: 'Sampled records not modified in 30 days.' })
    record({ metric: 'dataQuality.staleRecords90d', value: q.stale90d, source, note: 'Sampled records not modified in 90 days.' })
    record({ metric: 'dataQuality.staleRecords180d', value: q.stale180d, source, note: 'Sampled records not modified in 180 days.' })
  } catch (err) {
    for (const m of ['totalRecordsSampled', 'duplicateCount', 'incompleteRequiredFields', 'staleRecords30d', 'staleRecords90d', 'staleRecords180d']) skip(`dataQuality.${m}`, err)
  }

  // ── Users, admins, MFA ────────────────────────────────────────────────────
  let licensedUsers: UserRow[] | null = null
  if (usersR.ok) {
    const users = usersR.v.records
    licensedUsers = users.filter(u => u.islicensed)
    raw.security.totalUsers = users.length
    raw.adoption.totalLicensedUsers = licensedUsers.length
    record({ metric: 'security.totalUsers', value: users.length, source: `GET ${Q.users}`, note: 'Enabled users, non-interactive users left out.' })
    record({ metric: 'adoption.totalLicensedUsers', value: licensedUsers.length, source: `GET ${Q.users}; islicensed = true` })
  } else {
    for (const m of ['security.totalUsers', 'adoption.totalLicensedUsers', 'security.usersWithoutMFA', 'adoption.monthlyActiveUsers']) skip(m, usersR.e)
  }

  const admins = adminsR.ok ? adminsR.v.records : null
  if (adminsR.ok) {
    raw.security.adminUsers = adminsR.v.records.length
    record({ metric: 'security.adminUsers', value: adminsR.v.records.length, source: `GET ${Q.admins}`, note: 'Enabled users holding the System Administrator role in any business unit.' })
  } else {
    skip('security.adminUsers', adminsR.e)
    skip('security.dormantAdmins', adminsR.e)
  }

  const noGraph = `Needs Microsoft Graph: ${input.graphError ?? 'no Graph token'}.`
  if (admins) {
    if (!graph) {
      notMeasured.push({ metric: 'security.dormantAdmins', reason: noGraph })
    } else {
      try {
        const withId = admins.filter(a => a.azureactivedirectoryobjectid)
        const paths = withId.map(a => `/users/${a.azureactivedirectoryobjectid}?$select=id,signInActivity`)
        const res = await graph.batchGet<{ signInActivity?: { lastSignInDateTime?: string | null } }>(paths)
        const denied = [...res.values()].find(r => r.status === 401 || r.status === 403)
        if (denied) throw new D365ApiError(`Microsoft Graph refused sign-in activity (${denied.status}). It needs AuditLog.Read.All and Entra ID P1 or P2.`, denied.status, 'graph')
        const dormant: string[] = []
        let unknown = admins.length - withId.length
        withId.forEach((a, i) => {
          const r = res.get(paths[i])
          if (!r || !r.body) { unknown++; return }
          const last = r.body.signInActivity?.lastSignInDateTime
          if (!last || now.getTime() - Date.parse(last) > DORMANT_ADMIN_DAYS * DAY_MS) dormant.push(a.systemuserid)
        })
        if (unknown > admins.length * 0.5) {
          notMeasured.push({ metric: 'security.dormantAdmins', reason: `No sign-in activity came back for ${unknown} of ${admins.length} admins.` })
        } else {
          raw.security.dormantAdmins = dormant.length
          record({
            metric: 'security.dormantAdmins', value: dormant.length,
            source: `Graph GET /users/{azureactivedirectoryobjectid}?$select=signInActivity for each admin; last interactive sign-in over ${DORMANT_ADMIN_DAYS} days ago or never`,
            note: unknown ? `No sign-in data for ${unknown} admins; they were not counted.` : undefined,
            sampleIds: dormant.slice(0, 5),
          })
        }
      } catch (err) { skip('security.dormantAdmins', err) }
    }
  }

  if (usersR.ok) {
    if (!graph) {
      notMeasured.push({ metric: 'security.usersWithoutMFA', reason: noGraph })
    } else {
      const mq = '/reports/authenticationMethods/userRegistrationDetails?$select=id,isMfaRegistered'
      try {
        const rows = (await graph.getAll<{ id: string; isMfaRegistered: boolean }>(mq)).records
        const registered = new Map(rows.map(r => [r.id.toLowerCase(), r.isMfaRegistered]))
        const users = usersR.v.records.filter(u => u.azureactivedirectoryobjectid)
        const known = users.filter(u => registered.has(u.azureactivedirectoryobjectid!.toLowerCase()))
        const without = known.filter(u => registered.get(u.azureactivedirectoryobjectid!.toLowerCase()) === false)
        if (known.length === 0 && users.length > 0) {
          notMeasured.push({ metric: 'security.usersWithoutMFA', reason: 'None of the CRM users appeared in the Entra ID registration report.' })
        } else {
          raw.security.usersWithoutMFA = without.length
          record({
            metric: 'security.usersWithoutMFA', value: without.length, source: `Graph GET ${mq}`,
            note: `CRM users with no MFA method registered in Entra ID (${known.length} of ${usersR.v.records.length} users found in the report). This checks registration, not a Conditional Access policy.`,
            sampleIds: without.slice(0, 5).map(u => u.systemuserid),
          })
        }
      } catch (err) { skip('security.usersWithoutMFA', err) }
    }
  }
  notMeasured.push({ metric: 'security.rolesWithExcessivePrivilege', reason: 'Not checked for Dynamics 365 yet: needs a role privilege depth review.' })

  // ── Adoption ──────────────────────────────────────────────────────────────
  let monthlyActive: number | null = null
  if (licensedUsers) {
    if (!org.isauditenabled || !org.isuseraccessauditenabled) {
      notMeasured.push({ metric: 'adoption.monthlyActiveUsers', reason: 'Needs auditing and user access auditing turned on (System Settings > Auditing) so Dataverse records who signs in to the CRM.' })
    } else {
      const since = new Date(now.getTime() - 30 * DAY_MS).toISOString()
      const aq = `/audits?$select=_userid_value&$filter=action eq ${AUDIT_USER_ACCESS_VIA_WEB} and createdon ge ${since}`
      try {
        const res = await dv.getAll<{ _userid_value: string | null }>(aq, MAX_AUDIT_ROWS)
        const seen = new Set(res.records.map(r => r._userid_value?.toLowerCase()).filter(Boolean))
        const active = licensedUsers.filter(u => seen.has(u.systemuserid.toLowerCase()))
        monthlyActive = active.length
        raw.adoption.monthlyActiveUsers = active.length
        record({
          metric: 'adoption.monthlyActiveUsers', value: active.length,
          source: `GET /audits?$select=_userid_value&$filter=action eq ${AUDIT_USER_ACCESS_VIA_WEB} (User Access via Web) and createdon in the last 30 days`,
          note: 'Licensed users who opened the CRM in the last 30 days. Access only through the API or integrations is not counted.'
            + (res.truncated ? ` Only the first ${MAX_AUDIT_ROWS} audit rows were read, so this may undercount.` : ''),
        })
      } catch (err) { skip('adoption.monthlyActiveUsers', err) }
    }
  }

  if (activeFlows !== null && monthlyActive !== null && monthlyActive > 0) {
    const perUser = Math.round((activeFlows / monthlyActive) * 100) / 100
    raw.adoption.automationsPerActiveUser = perUser
    record({ metric: 'adoption.automationsPerActiveUser', value: perUser, source: 'automation.activeFlows / adoption.monthlyActiveUsers' })
  } else {
    notMeasured.push({ metric: 'adoption.automationsPerActiveUser', reason: 'Needs both active flows and at least one monthly active user.' })
  }

  for (const metric of ['schema.totalFields', 'schema.unusedFields', 'adoption.featureUtilisationPct', 'adoption.recentCustomisations30d']) {
    notMeasured.push({ metric, reason: 'Not checked for Dynamics 365 yet.' })
  }
  notMeasured.push({ metric: 'processFit', reason: 'Process fit is not read from Dynamics 365 opportunity history yet.' })

  return { raw, evidence, notMeasured }
}

/** Record counts per entity from RetrieveTotalRecordCount, in chunks. */
async function recordCounts(dv: DataverseClient, entities: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (let i = 0; i < entities.length; i += 25) {
    const chunk = entities.slice(i, i + 25)
    const res = await dv.get<{ EntityRecordCountCollection: { Keys: string[]; Values: number[] } }>(
      `/RetrieveTotalRecordCount(EntityNames=@p)?@p=${encodeURIComponent(JSON.stringify(chunk))}`)
    const { Keys, Values } = res.EntityRecordCountCollection
    Keys.forEach((k, n) => out.set(k.toLowerCase(), Number(Values[n])))
  }
  return out
}

function describeError(err: unknown): string {
  if (err instanceof D365ApiError) {
    if (err.status === 401) return `The ${err.service === 'graph' ? 'Graph' : 'Dataverse'} token was refused (401).`
    if (err.status === 403) return `Not permitted (403). ${err.service === 'graph' ? 'The app registration needs the Graph application permission for this read.' : 'The application user may lack a security role privilege.'}`
    return err.message
  }
  return err instanceof Error ? err.message : String(err)
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return results
}
