// ─── HubSpot health scan ─────────────────────────────────────────────────────
//
// Reads a HubSpot account through its CRM, automation and settings APIs with
// a private app token, and builds Vytal's RawHealthPayload plus an evidence
// trail for every metric. Only GET requests; only counts, property names and
// record IDs are kept, never record contents.
//
// Ported from the earlier browser adapter, with its measurement mistakes fixed:
// - the token is no longer put in a URL (`/oauth/v1/access-tokens/<token>`);
//   the account is read from `/account-info/v3/details`
// - "unused fields" was a property definition's last edit date, not its use,
//   so it is now not measured
// - a failed custom-object read counted as 0 custom objects; it is now not
//   measured
// - dormant admins and active users were computed from a last-login field the
//   users API does not return, which made every admin look dormant; they are
//   now not measured
// - lists are paged instead of reading the first page only
// - data quality is measured from a real sample of contacts and companies

import type { RawHealthPayload, OrgConnection } from '../types'
import { analyseRecords, normaliseKey, type SampledRecord } from '../d365/analysis'
import { HubSpotClient, HubSpotApiError } from './client'

export interface EvidenceItem {
  metric: string
  value: number | boolean | null
  source: string
  note?: string
  sampleIds?: string[]
}

export interface NotMeasured {
  metric: string
  reason: string
}

/** HubSpot readings shown in the report but not scored. */
export interface HubSpotExtras {
  accountType: string | null
  dataHostingLocation: string | null
}

export interface HubSpotScanResult {
  raw: RawHealthPayload
  evidence: EvidenceItem[]
  notMeasured: NotMeasured[]
  extras: HubSpotExtras
}

/** Standard objects whose properties are read. */
export const STANDARD_OBJECTS = ['contacts', 'companies', 'deals', 'tickets'] as const
export const MAX_SAMPLE_PER_OBJECT = 5000
const MAX_CUSTOM_OBJECTS = 50
const PROPERTY_NAME = /^[a-z][a-z0-9_]*$/

interface AccountDetails { portalId: number; accountType?: string; uiDomain?: string; dataHostingLocation?: string }
interface Property { name: string; hubspotDefined?: boolean; archived?: boolean }
interface CustomSchema { objectTypeId: string; name: string }
interface Flow { id: string; isEnabled?: boolean; enabled?: boolean }
interface User { id: string; superAdmin?: boolean }
interface CrmObject { id: string; updatedAt?: string; properties?: Record<string, string | null> }

export async function scanHubSpotAccount(client: HubSpotClient, now = new Date()): Promise<HubSpotScanResult> {
  const evidence: EvidenceItem[] = []
  const notMeasured: NotMeasured[] = []
  const record = (item: EvidenceItem) => { evidence.push(item) }
  const skip = (metrics: string[], err: unknown) => {
    const reason = describeError(err)
    for (const metric of metrics) notMeasured.push({ metric, reason })
  }

  // ── Connection (required) ──────────────────────────────────────────────────
  const account = await client.get<AccountDetails>('/account-info/v3/details')
  const portalId = String(account.portalId)
  const uiDomain = /^app(-[a-z0-9]+)?\.hubspot\.com$/.test(account.uiDomain ?? '') ? account.uiDomain! : 'app.hubspot.com'
  const connection: OrgConnection = {
    id: portalId,
    platform: 'hubspot',
    orgName: `HubSpot account ${portalId}`,
    orgUrl: `https://${uiDomain}/contacts/${portalId}`,
    connectedAt: now,
  }

  const raw: RawHealthPayload = {
    connection,
    schema: { totalEntities: null, customEntities: null, unusedEntities: null, totalFields: null, unusedFields: null, deprecatedObjects: null, namingViolations: null },
    automation: { totalFlows: null, activeFlows: null, inactiveFlows: null, circularDependencies: null, maxNestingDepth: null, flowsWithoutErrorHandling: null, deprecatedApiCalls: null },
    dataQuality: { totalRecordsSampled: null, duplicateCount: null, incompleteRequiredFields: null, staleRecords30d: null, staleRecords90d: null, staleRecords180d: null },
    security: { totalUsers: null, adminUsers: null, dormantAdmins: null, usersWithoutMFA: null, rolesWithExcessivePrivilege: null, auditLogEnabled: null },
    adoption: { monthlyActiveUsers: null, totalLicensedUsers: null, featureUtilisationPct: null, automationsPerActiveUser: null, recentCustomisations30d: null },
  }

  // ── Schema: properties ─────────────────────────────────────────────────────
  try {
    let total = 0
    const badNames: string[] = []
    for (const objectType of STANDARD_OBJECTS) {
      const props = await client.get<{ results: Property[] }>(`/crm/v3/properties/${objectType}`)
      const live = props.results.filter(p => !p.archived)
      total += live.length
      for (const p of live) {
        if (p.hubspotDefined !== true && !PROPERTY_NAME.test(p.name)) badNames.push(`${objectType}.${p.name}`)
      }
    }
    raw.schema.totalFields = total
    raw.schema.namingViolations = badNames.length
    record({ metric: 'schema.totalFields', value: total, source: `GET /crm/v3/properties/{${STANDARD_OBJECTS.join(',')}}`, note: 'Properties that are not archived, HubSpot-defined and custom.' })
    record({
      metric: 'schema.namingViolations', value: badNames.length, source: `GET /crm/v3/properties/{${STANDARD_OBJECTS.join(',')}}`,
      note: 'Custom properties whose internal name is not lower-case snake_case.', sampleIds: badNames.slice(0, 5),
    })
  } catch (err) { skip(['schema.totalFields', 'schema.namingViolations'], err) }
  notMeasured.push({ metric: 'schema.unusedFields', reason: 'HubSpot\'s properties API has no usage data; a property\'s last edit date says nothing about whether it is filled in.' })
  notMeasured.push({ metric: 'schema.deprecatedObjects', reason: 'Not checked for HubSpot yet.' })

  // ── Schema: custom objects ─────────────────────────────────────────────────
  try {
    const schemas = (await client.get<{ results: CustomSchema[] }>('/crm/v3/schemas')).results
    raw.schema.customEntities = schemas.length
    raw.schema.totalEntities = STANDARD_OBJECTS.length + schemas.length
    record({ metric: 'schema.customEntities', value: schemas.length, source: 'GET /crm/v3/schemas' })
    record({ metric: 'schema.totalEntities', value: raw.schema.totalEntities, source: 'GET /crm/v3/schemas', note: `${STANDARD_OBJECTS.length} standard objects (${STANDARD_OBJECTS.join(', ')}) plus custom objects.` })
    try {
      const checked = schemas.slice(0, MAX_CUSTOM_OBJECTS)
      const empty: string[] = []
      for (const s of checked) {
        const page = await client.get<{ results: CrmObject[] }>(`/crm/v3/objects/${encodeURIComponent(s.objectTypeId)}`, { limit: '1' })
        if (page.results.length === 0) empty.push(s.name)
      }
      raw.schema.unusedEntities = empty.length
      record({
        metric: 'schema.unusedEntities', value: empty.length, source: 'GET /crm/v3/objects/{objectTypeId}?limit=1 per custom object',
        note: `Custom objects with no records${schemas.length > checked.length ? `; first ${checked.length} of ${schemas.length} checked` : ''}.`, sampleIds: empty.slice(0, 5),
      })
    } catch (err) { skip(['schema.unusedEntities'], err) }
  } catch (err) {
    skip(['schema.customEntities', 'schema.totalEntities', 'schema.unusedEntities'], err)
  }

  // ── Automation ─────────────────────────────────────────────────────────────
  try {
    const flows = (await client.paginate<Flow>('/automation/v4/flows')).records
    const active = flows.filter(f => (f.isEnabled ?? f.enabled) === true).length
    raw.automation.totalFlows = flows.length
    raw.automation.activeFlows = active
    raw.automation.inactiveFlows = flows.length - active
    const source = 'GET /automation/v4/flows (all pages)'
    record({ metric: 'automation.totalFlows', value: flows.length, source })
    record({ metric: 'automation.activeFlows', value: active, source })
    record({ metric: 'automation.inactiveFlows', value: flows.length - active, source })
  } catch (err) { skip(['automation.totalFlows', 'automation.activeFlows', 'automation.inactiveFlows'], err) }
  for (const m of ['circularDependencies', 'maxNestingDepth', 'flowsWithoutErrorHandling', 'deprecatedApiCalls']) {
    notMeasured.push({ metric: `automation.${m}`, reason: 'Not checked for HubSpot yet.' })
  }

  // ── Data quality: sampled contacts and companies ───────────────────────────
  try {
    const samples: SampledRecord[] = []
    const sources: string[] = []
    let truncated = false
    for (const spec of [
      { object: 'contacts', props: ['email', 'firstname', 'lastname'], key: (p: Record<string, string | null>) => normaliseKey(p.email) ?? normaliseKey([p.firstname, p.lastname].filter(Boolean).join(' ')) },
      { object: 'companies', props: ['domain', 'name'], key: (p: Record<string, string | null>) => normaliseKey(p.domain) ?? normaliseKey(p.name) },
    ]) {
      const page = await client.paginate<CrmObject>(`/crm/v3/objects/${spec.object}`, { properties: spec.props.join(','), archived: 'false' }, MAX_SAMPLE_PER_OBJECT)
      truncated ||= page.truncated
      sources.push(`GET /crm/v3/objects/${spec.object}?properties=${spec.props.join(',')}`)
      for (const r of page.records) {
        const k = spec.key(r.properties ?? {})
        samples.push({ id: `${spec.object}:${r.id}`, modifiedOn: r.updatedAt ?? null, matchKey: k ? `${spec.object}:${k}` : null, missingRequired: 0 })
      }
    }
    const q = analyseRecords(samples, now)
    const source = sources.join('; ')
    const note = `Up to ${MAX_SAMPLE_PER_OBJECT} contacts and ${MAX_SAMPLE_PER_OBJECT} companies${truncated ? ' (sample limit reached)' : ''}. Only IDs and match keys are used; no values are kept.`
    raw.dataQuality.totalRecordsSampled = q.sampled
    raw.dataQuality.duplicateCount = q.duplicates
    raw.dataQuality.staleRecords30d = q.stale30d
    raw.dataQuality.staleRecords90d = q.stale90d
    raw.dataQuality.staleRecords180d = q.stale180d
    record({ metric: 'dataQuality.totalRecordsSampled', value: q.sampled, source, note })
    record({ metric: 'dataQuality.duplicateCount', value: q.duplicates, source, note: 'Records beyond the first that share a normalised email or name (contacts), or domain or name (companies).', sampleIds: q.sampleDuplicateIds })
    record({ metric: 'dataQuality.staleRecords30d', value: q.stale30d, source, note: 'Sampled records not modified in 30 days.' })
    record({ metric: 'dataQuality.staleRecords90d', value: q.stale90d, source, note: 'Sampled records not modified in 90 days.' })
    record({ metric: 'dataQuality.staleRecords180d', value: q.stale180d, source, note: 'Sampled records not modified in 180 days.' })
  } catch (err) {
    skip(['dataQuality.totalRecordsSampled', 'dataQuality.duplicateCount', 'dataQuality.staleRecords30d', 'dataQuality.staleRecords90d', 'dataQuality.staleRecords180d'], err)
  }
  notMeasured.push({ metric: 'dataQuality.incompleteRequiredFields', reason: 'HubSpot has no object-level required properties (required fields live on forms and pipelines), so there is nothing to check records against.' })

  // ── Security and adoption: users ───────────────────────────────────────────
  try {
    const users = (await client.paginate<User>('/settings/v3/users')).records
    const admins = users.filter(u => u.superAdmin === true)
    raw.security.totalUsers = users.length
    raw.security.adminUsers = admins.length
    raw.adoption.totalLicensedUsers = users.length
    const source = 'GET /settings/v3/users (all pages)'
    record({ metric: 'security.totalUsers', value: users.length, source })
    record({ metric: 'security.adminUsers', value: admins.length, source, note: 'Users with super admin.', sampleIds: admins.slice(0, 5).map(u => u.id) })
    record({ metric: 'adoption.totalLicensedUsers', value: users.length, source, note: 'All users in the account; seat types are not read.' })
  } catch (err) { skip(['security.totalUsers', 'security.adminUsers', 'adoption.totalLicensedUsers'], err) }
  const noLogin = 'HubSpot\'s users API does not return when a user last signed in.'
  notMeasured.push({ metric: 'security.dormantAdmins', reason: noLogin })
  notMeasured.push({ metric: 'adoption.monthlyActiveUsers', reason: noLogin })
  notMeasured.push({ metric: 'adoption.automationsPerActiveUser', reason: noLogin })
  notMeasured.push({ metric: 'security.usersWithoutMFA', reason: 'HubSpot does not expose users\' two-factor status through its API.' })
  for (const m of ['security.rolesWithExcessivePrivilege', 'security.auditLogEnabled', 'adoption.featureUtilisationPct', 'adoption.recentCustomisations30d']) {
    notMeasured.push({ metric: m, reason: 'Not checked for HubSpot yet.' })
  }
  notMeasured.push({ metric: 'processFit', reason: 'Not checked for HubSpot yet: needs deal stage history.' })

  return {
    raw,
    evidence,
    notMeasured,
    extras: { accountType: account.accountType ?? null, dataHostingLocation: account.dataHostingLocation ?? null },
  }
}

function describeError(err: unknown): string {
  if (err instanceof HubSpotApiError) {
    if (err.status === 401) return 'The token was refused (401). Check HUBSPOT_ACCESS_TOKEN.'
    if (err.status === 403) return `Not permitted (403)${err.category ? `, ${err.category}` : ''}. The private app may lack a scope, or the account tier may not include this API.`
    return err.message
  }
  return err instanceof Error ? err.message : String(err)
}
