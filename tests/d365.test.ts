import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyseFlows, analyseNaming, analyseRecords, viewColumns, normaliseKey, type FlowDef } from '../core/d365/analysis'
import { DataverseClient, GraphClient, type FetchLike } from '../core/d365/client'
import { scanD365Org } from '../core/d365/scan'
import { scoreHealthPayload } from '../src/lib/scoring/engine'

const NOW = new Date('2026-11-19T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString()

// ─── Flow definitions ───────────────────────────────────────────────────────

type Action = Record<string, unknown>
const trigger = (entity: string, message: number, filtering?: string) => ({
  type: 'OpenApiConnectionWebhook',
  inputs: {
    host: { operationId: 'SubscribeWebhookTrigger' },
    parameters: {
      'subscriptionRequest/entityname': entity,
      'subscriptionRequest/message': message,
      ...(filtering ? { 'subscriptionRequest/filteringattributes': filtering } : {}),
    },
  },
})
const write = (op: string, entitySet: string, columns: string[] = [], runAfter: Record<string, string[]> = {}): Action => ({
  type: 'OpenApiConnection',
  runAfter,
  inputs: {
    host: { operationId: op },
    parameters: { entityName: entitySet, ...Object.fromEntries(columns.map(c => [`item/${c}`, 'x'])) },
  },
})
const flow = (id: string, triggers: Record<string, unknown>, actions: Record<string, Action>): FlowDef => ({
  id, name: `Flow ${id}`,
  clientdata: JSON.stringify({ properties: { definition: { triggers, actions } } }),
})

const SETS = new Map([['accounts', 'account'], ['contacts', 'contact'], ['tasks', 'task'], ['leads', 'lead'], ['opportunities', 'opportunity']])

const FLOWS: FlowDef[] = [
  // A and B fire each other: A updates contact last name, B updates account name.
  flow('A', { t: trigger('account', 3, 'name') }, { u: write('UpdateRecord', 'contacts', ['lastname']) }),
  flow('B', { t: trigger('contact', 3) }, { u: write('UpdateOnlyRecord', 'accounts', ['name']) }),
  // C: nested two deep, with a failure branch. Writes tasks, which nothing listens to.
  flow('C', { t: trigger('contact', 1) }, {
    check: {
      type: 'If',
      actions: { loop: { type: 'Foreach', actions: { make: write('CreateRecord', 'tasks') } } },
      else: { actions: { noop: { type: 'Compose' } } },
    },
    notify: { type: 'Compose', runAfter: { check: ['Failed', 'TimedOut'] } },
  }),
  // D writes the account name but only fires on phone changes: no self loop.
  flow('D', { t: trigger('account', 3, 'telephone1') }, { u: write('UpdateRecord', 'accounts', ['name']) }),
  // E fires on lead create and only updates leads: no loop.
  flow('E', { t: trigger('lead', 1) }, { u: write('UpdateRecord', 'leads', ['subject']) }),
  // F updates the opportunity that fired it: a loop of one.
  flow('F', { t: trigger('opportunity', 4) }, { u: write('UpdateRecord', 'opportunities') }),
  // Unreadable definition.
  { id: 'G', name: 'Flow G', clientdata: '{not json' },
]

test('analyseFlows finds trigger loops, respecting update filtering columns', () => {
  const r = analyseFlows(FLOWS, SETS)
  assert.deepEqual(r.cycles.map(c => c.flowIds), [['A', 'B'], ['F']])
  assert.deepEqual(r.unparsed, ['G'])
})

test('analyseFlows measures nesting and error handling', () => {
  const r = analyseFlows(FLOWS, SETS)
  assert.equal(r.maxNestingDepth, 2)
  assert.deepEqual(r.withoutErrorHandling.map(f => f.id), ['A', 'B', 'D', 'E', 'F'])
})

test('analyseFlows handles a long chain without recursion limits', () => {
  const chain: FlowDef[] = []
  for (let i = 0; i < 3000; i++) {
    chain.push(flow(`f${i}`, { t: trigger(`e${i}`, 1) }, { c: write('CreateRecord', `e${i + 1}s`) }))
  }
  const sets = new Map(Array.from({ length: 3001 }, (_, i) => [`e${i}s`, `e${i}`] as [string, string]))
  assert.equal(analyseFlows(chain, sets).cycles.length, 0)
})

// ─── Naming ─────────────────────────────────────────────────────────────────

test('analyseNaming flags default and undeclared prefixes, ignores Microsoft entities', () => {
  const r = analyseNaming(
    ['contoso_project', 'new_widget', 'cr1a2_thing', 'msdyn_workorder', 'foo_bar', 'noprefix'],
    [
      { uniqueName: 'DefaultPublisherorg1', friendlyName: 'Default Publisher for org1', prefix: 'new' },
      { uniqueName: 'Cr1a2', friendlyName: 'CDS Default Publisher', prefix: 'cr1a2' },
      { uniqueName: 'contoso', friendlyName: 'Contoso', prefix: 'contoso' },
      { uniqueName: 'MicrosoftCorporation', friendlyName: 'Microsoft Corporation', prefix: 'msdyn' },
    ],
  )
  assert.deepEqual(r.ownCustom, ['contoso_project', 'cr1a2_thing', 'foo_bar', 'new_widget', 'noprefix'])
  assert.deepEqual(r.violations, ['cr1a2_thing', 'foo_bar', 'new_widget', 'noprefix'])
  assert.deepEqual(r.ownPrefixes, ['contoso'])
})

// ─── Views ──────────────────────────────────────────────────────────────────

test('viewColumns reads attributes, orders, conditions and linked entities', () => {
  const xml = `<fetch><entity name="account">
    <attribute name="name" /><attribute name="Telephone1" /><order attribute="name" />
    <filter><condition attribute="statecode" operator="eq" value="0" />
      <condition entityname="c" attribute="emailaddress1" operator="not-null" /></filter>
    <link-entity name="contact" from="contactid" to="primarycontactid" alias="c">
      <attribute name="fullname" />
    </link-entity>
    <attribute name="accountnumber" />
  </entity></fetch>`
  assert.deepEqual(viewColumns(xml), ['account.accountnumber', 'account.name', 'account.statecode', 'account.telephone1', 'contact.fullname'])
})

// ─── Records ────────────────────────────────────────────────────────────────

test('analyseRecords counts duplicates beyond the first, incomplete and stale records', () => {
  const r = analyseRecords([
    { id: '1', modifiedOn: daysAgo(5), matchKey: normaliseKey(' Ann@Example.com '), missingRequired: 0 },
    { id: '2', modifiedOn: daysAgo(40), matchKey: normaliseKey('ann@example.com'), missingRequired: 1 },
    { id: '3', modifiedOn: daysAgo(100), matchKey: normaliseKey('ann@example.com'), missingRequired: 0 },
    { id: '4', modifiedOn: daysAgo(200), matchKey: normaliseKey(''), missingRequired: 2 },
    { id: '5', modifiedOn: null, matchKey: null, missingRequired: 0 },
  ], NOW)
  assert.equal(r.sampled, 5)
  assert.equal(r.duplicates, 2)
  assert.deepEqual(r.sampleDuplicateIds, ['2', '3'])
  assert.equal(r.incomplete, 2)
  assert.deepEqual([r.stale30d, r.stale90d, r.stale180d], [3, 2, 1])
})

// ─── Full scan against a fake org ───────────────────────────────────────────

const ORG = 'https://contoso.crm.dynamics.com'
const ORG_ID = '00000000-0000-0000-0000-0000000000aa'
const admin = (n: number) => ({ systemuserid: `adm${n}`, azureactivedirectoryobjectid: `aad-adm${n}` })

function fakeTenant(opts: { graphDenied?: boolean; userAccessAudit?: boolean } = {}) {
  const calls: Array<{ method: string; url: string }> = []
  const respond = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })
  const fetch: FetchLike = async (url, init) => {
    calls.push({ method: init.method, url })
    const u = new URL(url)
    const q = decodeURIComponent(u.search)
    const p = decodeURIComponent(u.pathname)

    if (u.host === 'graph.microsoft.com') {
      if (opts.graphDenied) return respond(403, { error: { code: 'Authorization_RequestDenied' } })
      if (p.endsWith('/$batch')) {
        assert.equal(init.method, 'POST')
        const { requests } = JSON.parse(init.body!) as { requests: Array<{ id: string; method: string; url: string }> }
        for (const r of requests) assert.equal(r.method, 'GET', 'Graph batch must only carry GET requests')
        return respond(200, {
          responses: requests.map(r => {
            const id = /\/users\/([^?]+)/.exec(r.url)![1]
            const last = { 'aad-adm1': daysAgo(3), 'aad-adm2': daysAgo(120), 'aad-adm3': null }[id]
            return { id: r.id, status: 200, body: { id, signInActivity: { lastSignInDateTime: last } } }
          }),
        })
      }
      assert.equal(init.method, 'GET')
      if (p.includes('userRegistrationDetails')) {
        return respond(200, { value: [
          { id: 'aad-u1', isMfaRegistered: true }, { id: 'aad-u2', isMfaRegistered: false },
          { id: 'aad-adm1', isMfaRegistered: true }, { id: 'aad-adm2', isMfaRegistered: true }, { id: 'aad-adm3', isMfaRegistered: false },
        ] })
      }
      return respond(404, {})
    }

    assert.equal(init.method, 'GET', 'Dataverse scan must only send GET')
    assert.ok(url.startsWith(`${ORG}/api/data/v9.2/`))
    if (p.endsWith('/WhoAmI()')) return respond(200, { OrganizationId: ORG_ID })
    if (p.includes('/organizations(')) return respond(200, { name: 'Contoso', isauditenabled: true, isuseraccessauditenabled: opts.userAccessAudit ?? true })
    if (p.endsWith('/EntityDefinitions')) {
      // Paged, to prove nextLink is followed.
      if (!q.includes('page=2')) {
        return respond(200, {
          value: [
            { LogicalName: 'account', IsCustomEntity: false, EntitySetName: 'accounts' },
            { LogicalName: 'contact', IsCustomEntity: false, EntitySetName: 'contacts' },
            { LogicalName: 'opportunity', IsCustomEntity: false, EntitySetName: 'opportunities' },
          ],
          '@odata.nextLink': `${ORG}/api/data/v9.2/EntityDefinitions?page=2`,
        })
      }
      return respond(200, { value: [
        { LogicalName: 'contoso_project', IsCustomEntity: true, EntitySetName: 'contoso_projects' },
        { LogicalName: 'new_widget', IsCustomEntity: true, EntitySetName: 'new_widgets' },
        { LogicalName: 'msdyn_workorder', IsCustomEntity: true, EntitySetName: 'msdyn_workorders' },
      ] })
    }
    if (p.endsWith('/publishers')) {
      return respond(200, { value: [
        { uniquename: 'DefaultPublisherorg1', friendlyname: 'Default Publisher for org1', customizationprefix: 'new' },
        { uniquename: 'contoso', friendlyname: 'Contoso', customizationprefix: 'contoso' },
        { uniquename: 'MicrosoftCorporation', friendlyname: 'Microsoft Corporation', customizationprefix: 'msdyn' },
      ] })
    }
    if (p.includes('RetrieveTotalRecordCount')) {
      const names = JSON.parse(u.searchParams.get('@p')!) as string[]
      const counts: Record<string, number> = { contoso_project: 12, new_widget: 0 }
      return respond(200, { EntityRecordCountCollection: { Keys: names, Values: names.map(n => counts[n] ?? 0) } })
    }
    if (p.endsWith('/workflows')) {
      const active = FLOWS.slice(0, 6).map(f => ({ workflowid: f.id, name: f.name, statecode: 1, category: 5, clientdata: f.clientdata }))
      return respond(200, { value: [
        ...active,
        { workflowid: 'old', name: 'Old flow', statecode: 0, category: 5, clientdata: null },
        { workflowid: 'pad', name: 'Desktop flow', statecode: 1, category: 6, clientdata: null },
      ] })
    }
    if (p.endsWith('/systemusers')) {
      if (q.includes('systemuserroles_association')) return respond(200, { value: [admin(1), admin(2), admin(3)] })
      return respond(200, { value: [
        { systemuserid: 'u1', islicensed: true, azureactivedirectoryobjectid: 'aad-u1' },
        { systemuserid: 'u2', islicensed: true, azureactivedirectoryobjectid: 'aad-u2' },
        { systemuserid: 'u3', islicensed: false, azureactivedirectoryobjectid: null },
        { systemuserid: 'adm1', islicensed: true, azureactivedirectoryobjectid: 'aad-adm1' },
        { systemuserid: 'adm2', islicensed: true, azureactivedirectoryobjectid: 'aad-adm2' },
        { systemuserid: 'adm3', islicensed: true, azureactivedirectoryobjectid: 'aad-adm3' },
      ] })
    }
    if (p.endsWith('/savedqueries')) {
      return respond(200, { value: [
        { savedqueryid: 'v1', fetchxml: '<fetch><entity name="account"><attribute name="name"/><attribute name="old_rating"/></entity></fetch>' },
        { savedqueryid: 'v2', fetchxml: '<fetch><entity name="unknownentity"><attribute name="x"/></entity></fetch>' },
      ] })
    }
    const attrs = /EntityDefinitions\(LogicalName='(\w+)'\)\/Attributes/.exec(p)
    if (attrs) {
      if (q.includes('DeprecatedVersion')) {
        return respond(200, { value: [
          { LogicalName: 'name', DeprecatedVersion: null },
          { LogicalName: 'old_rating', DeprecatedVersion: '9.0.0.0' },
          { LogicalName: 'unused_old', DeprecatedVersion: '9.0.0.0' },
        ] })
      }
      const required = attrs[1] === 'contact'
        ? [{ LogicalName: 'lastname', AttributeType: 'String' }, { LogicalName: 'parentcustomerid', AttributeType: 'Customer' }]
        : [{ LogicalName: 'name', AttributeType: 'String' }]
      return respond(200, { value: [
        ...required.map(r => ({ ...r, AttributeOf: null, IsValidForRead: true, RequiredLevel: { Value: 'ApplicationRequired' } })),
        { LogicalName: 'ownerid', AttributeType: 'Owner', AttributeOf: null, IsValidForRead: true, RequiredLevel: { Value: 'SystemRequired' } },
        { LogicalName: 'description', AttributeType: 'Memo', AttributeOf: null, IsValidForRead: true, RequiredLevel: { Value: 'None' } },
      ] })
    }
    if (p.endsWith('/contacts')) {
      assert.ok(q.includes('_parentcustomerid_value'), 'lookups are selected as _name_value')
      return respond(200, { value: [
        { contactid: 'c1', modifiedon: daysAgo(2), emailaddress1: 'a@x.com', lastname: 'A', _parentcustomerid_value: 'acc1' },
        { contactid: 'c2', modifiedon: daysAgo(300), emailaddress1: 'A@x.com', lastname: 'B', _parentcustomerid_value: null },
        { contactid: 'c3', modifiedon: daysAgo(10), emailaddress1: null, lastname: 'C', _parentcustomerid_value: 'acc1' },
      ] })
    }
    if (p.endsWith('/accounts')) {
      return respond(200, { value: [
        { accountid: 'acc1', modifiedon: daysAgo(1), name: 'Fabrikam' },
        { accountid: 'acc2', modifiedon: daysAgo(400), name: 'Northwind' },
      ] })
    }
    if (p.endsWith('/audits')) {
      return respond(200, { value: [{ _userid_value: 'u1' }, { _userid_value: 'u1' }, { _userid_value: 'adm1' }, { _userid_value: 'u3' }] })
    }
    return respond(400, { error: { message: `unexpected request ${p}${q}` } })
  }
  return { fetch, calls }
}

async function runScan(opts: Parameters<typeof fakeTenant>[0] & { noGraph?: boolean } = {}) {
  const t = fakeTenant(opts)
  const result = await scanD365Org({
    dataverse: new DataverseClient({ orgUrl: `${ORG}/`, accessToken: 'test-token-not-real', fetch: t.fetch }),
    graph: opts.noGraph ? null : new GraphClient({ accessToken: 'graph-token-not-real', fetch: t.fetch }),
    graphError: opts.noGraph ? 'consent missing' : undefined,
    now: NOW,
  })
  return { ...result, calls: t.calls }
}

test('D365 scan measures schema, automation, data quality, security and adoption', async () => {
  const { raw, evidence } = await runScan()
  assert.equal(raw.connection.orgName, 'Contoso')
  assert.equal(raw.connection.orgUrl, ORG)

  assert.equal(raw.schema.totalEntities, 6)
  assert.equal(raw.schema.customEntities, 3)
  assert.equal(raw.schema.namingViolations, 1) // new_widget; msdyn_ is Microsoft's
  assert.equal(raw.schema.unusedEntities, 1) // new_widget has no records
  assert.equal(raw.schema.deprecatedObjects, 1) // account.old_rating is in a view

  assert.equal(raw.automation.totalFlows, 8)
  assert.equal(raw.automation.activeFlows, 7)
  assert.equal(raw.automation.inactiveFlows, 1)
  assert.equal(raw.automation.circularDependencies, 2)
  assert.equal(raw.automation.maxNestingDepth, 2)
  assert.equal(raw.automation.flowsWithoutErrorHandling, 5)

  assert.equal(raw.dataQuality.totalRecordsSampled, 5)
  assert.equal(raw.dataQuality.duplicateCount, 1) // c2 repeats c1's email
  assert.equal(raw.dataQuality.incompleteRequiredFields, 20) // c2 has no parent customer
  assert.equal(raw.dataQuality.staleRecords180d, 2)

  assert.equal(raw.security.totalUsers, 6)
  assert.equal(raw.security.adminUsers, 3)
  assert.equal(raw.security.dormantAdmins, 2) // adm2 at 120 days, adm3 never
  assert.equal(raw.security.usersWithoutMFA, 2) // u2, adm3
  assert.equal(raw.security.auditLogEnabled, true)

  assert.equal(raw.adoption.totalLicensedUsers, 5)
  assert.equal(raw.adoption.monthlyActiveUsers, 2) // u1, adm1; u3 is unlicensed
  assert.equal(raw.adoption.automationsPerActiveUser, 3.5)

  const loops = evidence.find(e => e.metric === 'automation.circularDependencies')!
  assert.match(loops.note!, /Flow A > Flow B/)
  for (const e of evidence) assert.ok(e.source.length > 0, `${e.metric} has a source`)

  const scored = scoreHealthPayload(raw)
  assert.equal(scored.dimensions.processFit.score, null)
  for (const d of ['schema', 'automation', 'dataQuality', 'security', 'adoption'] as const) {
    assert.notEqual(scored.dimensions[d].score, null, `${d} is scored`)
  }
  const titles = Object.values(scored.dimensions).flatMap(d => d.issues.map(i => i.title))
  assert.ok(titles.includes('2 circular flow dependencies'))
  assert.ok(titles.includes('2 users without MFA'))
  assert.ok(titles.includes('2 dormant admin accounts'))
})

test('D365 scan never writes to Dataverse and keeps tokens out of URLs', async () => {
  const { calls } = await runScan()
  const orgOrigin = new URL(ORG).origin
  for (const c of calls) {
    const callOrigin = new URL(c.url).origin
    if (callOrigin === orgOrigin) assert.equal(c.method, 'GET')
    else assert.ok(c.method === 'GET' || c.url.endsWith('/$batch'))
    assert.ok(!c.url.includes('token-not-real'))
  }
})

test('D365 scan without Graph leaves dormant admins and MFA as not measured', async () => {
  for (const opts of [{ noGraph: true }, { graphDenied: true }]) {
    const { raw, notMeasured } = await runScan(opts)
    assert.equal(raw.security.dormantAdmins, null)
    assert.equal(raw.security.usersWithoutMFA, null)
    assert.equal(raw.security.adminUsers, 3)
    assert.ok(notMeasured.some(n => n.metric === 'security.dormantAdmins'))
    assert.ok(notMeasured.some(n => n.metric === 'security.usersWithoutMFA'))
  }
})

test('D365 scan reports adoption as not measured without user access auditing', async () => {
  const { raw, notMeasured } = await runScan({ userAccessAudit: false })
  assert.equal(raw.adoption.monthlyActiveUsers, null)
  assert.match(notMeasured.find(n => n.metric === 'adoption.monthlyActiveUsers')!.reason, /user access auditing/)
})
