// ─── Demo orgs: mock CRM data only ───────────────────────────────────────────
//
// Each org is described as the raw data a CRM would hold: tables, publishers,
// flow definitions, users and sign-ins, records, deal stage history. Nothing
// here is a metric or a score. The demo runs the real scans and the real
// scoring engine over this data, so what the app shows is what the code
// computes. `t` runs from 0 (oldest weekly scan) to 1 (latest).

import type { MockD365Tenant, MockD365User } from './mockDataverse'
import type { MockSfOrg } from './mockSalesforce'

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Small seeded random generator (mulberry32), so every run builds the same orgs. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

const DAY = 86400000
const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t)
const iso = (now: Date, daysAgo: number) => new Date(now.getTime() - daysAgo * DAY).toISOString()
const pad = (n: number, w = 4) => String(n).padStart(w, '0')
const guid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${pad(n, 12)}`

const STANDARD_D365 = [
  ['account', 'accounts'], ['contact', 'contacts'], ['lead', 'leads'], ['opportunity', 'opportunities'],
  ['incident', 'incidents'], ['task', 'tasks'], ['email', 'emails'], ['phonecall', 'phonecalls'],
  ['appointment', 'appointments'], ['annotation', 'annotations'], ['activitypointer', 'activitypointers'],
  ['quote', 'quotes'], ['salesorder', 'salesorders'], ['invoice', 'invoices'], ['product', 'products'],
  ['pricelevel', 'pricelevels'], ['queue', 'queues'], ['team', 'teams'], ['systemuser', 'systemusers'],
  ['businessunit', 'businessunits'], ['knowledgearticle', 'knowledgearticles'], ['entitlement', 'entitlements'],
  ['sla', 'slas'], ['slakpiinstance', 'slakpiinstances'], ['connection', 'connections'], ['campaign', 'campaigns'],
  ['list', 'lists'], ['goal', 'goals'], ['territory', 'territories'], ['competitor', 'competitors'],
] as const

/** A real Dataverse environment lists 700+ system tables; the scan only counts them. */
function systemTables(n: number): MockD365Tenant['entities'] {
  return Array.from({ length: n }, (_, i) => ({ logicalName: `systemtable${pad(i, 3)}`, custom: false, entitySet: `systemtable${pad(i, 3)}s` }))
}

const MSDYN = ['workorder', 'bookableresource', 'customerasset', 'agreement', 'functionallocation', 'incidenttype',
  'playbookinstance', 'salesinsightssettings', 'ocsession', 'liveworkitem', 'iotalert', 'timeentry']

// ─── D365 cloud flow definitions (the clientdata the real scan parses) ──────

type Action = Record<string, unknown>
const dvTrigger = (entity: string, message: number, filtering?: string) => ({
  type: 'OpenApiConnectionWebhook',
  inputs: {
    host: { connectionName: 'shared_commondataserviceforapps', operationId: 'SubscribeWebhookTrigger', apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' },
    parameters: { 'subscriptionRequest/entityname': entity, 'subscriptionRequest/message': message, 'subscriptionRequest/scope': 4, ...(filtering ? { 'subscriptionRequest/filteringattributes': filtering } : {}) },
  },
})
const dvWrite = (op: string, entitySet: string, columns: string[], runAfter: Record<string, string[]> = {}): Action => ({
  type: 'OpenApiConnection',
  runAfter,
  inputs: {
    host: { connectionName: 'shared_commondataserviceforapps', operationId: op, apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' },
    parameters: { entityName: entitySet, ...(op === 'CreateRecord' ? {} : { recordId: "@triggerOutputs()?['body/id']" }), ...Object.fromEntries(columns.map(c => [`item/${c}`, '@{triggerOutputs()}'])) },
  },
})
const clientdata = (triggers: Record<string, unknown>, actions: Record<string, Action>) =>
  JSON.stringify({ properties: { connectionReferences: {}, definition: { $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#', triggers, actions } } })

/** An ordinary flow: fires on one table, writes follow-up rows elsewhere, optionally nested and with a failure branch. */
function ordinaryFlow(r: () => number, entity: string, writeSet: string, depth: number, errorHandling: boolean): string {
  let inner: Record<string, Action> = { Create_follow_up: dvWrite('CreateRecord', writeSet, ['subject', 'regardingobjectid']) }
  for (let d = 0; d < depth; d++) {
    inner = d % 2 === 0
      ? { [`Condition_${d}`]: { type: 'If', expression: { and: [] }, actions: inner, else: { actions: {} } } }
      : { [`Scope_${d}`]: { type: 'Scope', actions: inner } }
  }
  const actions: Record<string, Action> = { ...inner }
  if (errorHandling) {
    actions.Notify_on_failure = { type: 'Compose', inputs: 'Flow failed', runAfter: { [Object.keys(inner)[0]]: ['Failed', 'TimedOut'] } }
  }
  return clientdata({ trigger: dvTrigger(entity, r() < 0.5 ? 1 : 4) }, actions)
}

// ─── Contoso Service (Dynamics 365): slipping after a flow release ──────────

export function contosoService(t: number, now: Date): MockD365Tenant {
  const r = rng(101 + Math.round(t * 100))
  const own = 'cso'
  const entities: MockD365Tenant['entities'] = [...STANDARD_D365.map(([l, s]) => ({ logicalName: l, custom: false, entitySet: s })), ...systemTables(740)]
  for (const m of MSDYN) entities.push({ logicalName: `msdyn_${m}`, custom: true, entitySet: `msdyn_${m}s` })
  const ownCount = lerp(24, 28, t)
  for (let i = 0; i < ownCount; i++) entities.push({ logicalName: `${own}_table${pad(i, 2)}`, custom: true, entitySet: `${own}_table${pad(i, 2)}s` })
  const newCount = lerp(3, 6, t)
  for (let i = 0; i < newCount; i++) entities.push({ logicalName: `new_quickfix${i}`, custom: true, entitySet: `new_quickfix${i}s` })
  entities.push({ logicalName: 'cr4f2_importstaging', custom: true, entitySet: 'cr4f2_importstagings' })

  const recordCounts: Record<string, number> = {}
  const emptyOwn = lerp(2, 5, t)
  entities.filter(e => e.custom).forEach((e, i) => {
    recordCounts[e.logicalName] = e.logicalName.startsWith(`${own}_`) && i % 7 === 0 && i / 7 < emptyOwn ? 0
      : e.logicalName.startsWith('new_') && i % 2 === 0 ? 0 : 50 + Math.floor(r() * 5000)
  })

  // Flows: ordinary ones, some inactive, a few desktop flows, and, after a
  // release three weeks ago, flows that update each other's tables.
  const flows: MockD365Tenant['flows'] = []
  const activeCount = lerp(88, 94, t)
  const triggerTables = ['incident', 'contact', 'account', 'lead', 'opportunity', 'email']
  for (let i = 0; i < activeCount; i++) {
    const noHandling = i < lerp(17, 23, t)
    flows.push({ id: guid('f1a0c0de', i), name: `Service flow ${pad(i, 3)}`, active: true, category: 5,
      clientdata: ordinaryFlow(r, triggerTables[i % triggerTables.length], 'tasks', 1 + (i % 4), !noHandling) })
  }
  for (let i = 0; i < lerp(26, 34, t); i++) {
    flows.push({ id: guid('f1a0dead', i), name: `Retired flow ${pad(i, 3)}`, active: false, category: 5, clientdata: null })
  }
  for (let i = 0; i < 4; i++) flows.push({ id: guid('f1a0d5c0', i), name: `Desktop flow ${i}`, active: true, category: 6, clientdata: null })
  if (t >= 0.7) {
    flows.push({ id: guid('f1a01007', 1), name: 'Case: roll up status to account', active: true, category: 5,
      clientdata: clientdata({ t: dvTrigger('incident', 3, 'statuscode') }, { u: dvWrite('UpdateRecord', 'accounts', ['cso_openissues']) }) })
    flows.push({ id: guid('f1a01007', 2), name: 'Account: sync priority to open cases', active: true, category: 5,
      clientdata: clientdata({ t: dvTrigger('account', 3) }, { u: dvWrite('UpdateRecord', 'incidents', ['statuscode', 'prioritycode']) }) })
  }
  if (t >= 1) {
    flows.push({ id: guid('f1a01007', 3), name: 'Contact: copy address to account', active: true, category: 5,
      clientdata: clientdata({ t: dvTrigger('contact', 4) }, { u: dvWrite('UpdateRecord', 'accounts', ['address1_line1']) }) })
    flows.push({ id: guid('f1a01007', 4), name: 'Account: push address to contacts', active: true, category: 5,
      clientdata: clientdata({ t: dvTrigger('account', 3, 'address1_line1') }, { u: dvWrite('UpdateRecord', 'contacts', ['address1_line1']) }) })
    flows.push({ id: guid('f1a01007', 5), name: 'Case: stamp last touched', active: true, category: 5,
      clientdata: clientdata({ t: dvTrigger('incident', 3) }, { u: dvWrite('UpdateRecord', 'incidents', ['cso_lasttouched']) }) })
  }

  // Users: 164 enabled, 152 licensed; one admin dormant for months, a second from this week.
  const users: MockD365User[] = []
  const adminCount = lerp(11, 13, t)
  const dormant = t >= 0.9 ? 2 : 1
  const withoutMfa = lerp(9, 6, t)
  for (let i = 0; i < 164; i++) {
    const admin = i < adminCount
    const lastSignIn = admin && i < dormant ? iso(now, 120 + i * 40) : iso(now, Math.floor(r() * 20))
    users.push({ id: guid('5e5e0001', i), aadId: guid('aad00001', i), licensed: i < 152, admin, lastSignIn, mfaRegistered: !(i >= 20 && i < 20 + withoutMfa) })
  }

  const views = [
    { id: 'v1', fetchxml: '<fetch><entity name="account"><attribute name="name"/><attribute name="telephone1"/><attribute name="cso_openissues"/></entity></fetch>' },
    { id: 'v2', fetchxml: '<fetch><entity name="incident"><attribute name="title"/><attribute name="prioritycode"/>' + (t >= 0.4 ? '<attribute name="contractdetailid"/><attribute name="kbarticleid"/><attribute name="responseby"/>' : '') + '<link-entity name="contact" from="contactid" to="customerid"><attribute name="fullname"/>' + (t >= 0.4 ? '<attribute name="preferredequipmentid"/><attribute name="preferredserviceid"/><attribute name="customertypecode"/>' : '') + '</link-entity></entity></fetch>' },
    { id: 'v3', fetchxml: '<fetch><entity name="contact"><attribute name="fullname"/><attribute name="emailaddress1"/><order attribute="fullname"/></entity></fetch>' },
  ]
  const deprecatedColumns = {
    incident: ['contractdetailid', 'kbarticleid', 'responseby'],
    contact: ['preferredequipmentid', 'preferredserviceid', 'customertypecode'],
  }

  // Records: duplicates and gaps creep up as the new flows write more rows.
  const contacts: MockD365Tenant['contacts'] = []
  const dupRate = 0.05 + 0.03 * t
  const missingRate = 0.12 + 0.05 * t
  const staleRate = 0.25 + 0.05 * t
  for (let i = 0; i < 600; i++) {
    const dup = i > 0 && r() < dupRate
    const email = dup ? (contacts[Math.floor(r() * i)].emailaddress1 as string | null) ?? `person${i}@example.com` : `person${i}@example.com`
    const stale = r() < staleRate
    contacts.push({
      contactid: guid('c0c0c0c0', i),
      modifiedon: iso(now, stale ? 181 + Math.floor(r() * 400) : Math.floor(r() * 170)),
      emailaddress1: email,
      lastname: `Person ${i}`,
      _parentcustomerid_value: r() < missingRate ? null : guid('acc00001', i % 250),
    })
  }
  const accounts: MockD365Tenant['accounts'] = []
  for (let i = 0; i < 250; i++) {
    const stale = r() < staleRate
    accounts.push({ accountid: guid('acc00001', i), modifiedon: iso(now, stale ? 200 + Math.floor(r() * 300) : Math.floor(r() * 150)), name: i % 40 === 39 ? 'Northwind Traders' : `Customer ${i}` })
  }

  const userAccess: MockD365Tenant['userAccess'] = []
  users.filter(x => x.licensed).forEach((x, i) => { if (i % 5 !== 0) userAccess.push({ userId: x.id, at: iso(now, Math.floor(r() * 25)) }) })

  return {
    orgId: '7c1e2a40-5b1d-4f0e-9a3c-2d6f8e1b4a01', name: 'Contoso Service', url: 'https://contoso-service.crm.dynamics.com',
    auditEnabled: true, userAccessAuditEnabled: true, graphConsent: true,
    entities,
    publishers: [
      { uniquename: 'DefaultPublishercontososervice', friendlyname: 'Default Publisher for contososervice', prefix: 'new' },
      { uniquename: 'Cr4f2', friendlyname: 'CDS Default Publisher', prefix: 'cr4f2' },
      { uniquename: 'contososervice', friendlyname: 'Contoso Service', prefix: own },
      { uniquename: 'MicrosoftCorporation', friendlyname: 'Microsoft Corporation', prefix: 'msdyn' },
    ],
    recordCounts, flows, users, views, deprecatedColumns,
    requiredColumns: { contact: [{ name: 'lastname', type: 'String' }, { name: 'parentcustomerid', type: 'Customer' }], account: [{ name: 'name', type: 'String' }] },
    contacts, accounts, userAccess,
  }
}

// ─── Fabrikam EU (Dynamics 365): tidy, but Graph and access auditing off ────

export function fabrikamEu(t: number, now: Date): MockD365Tenant {
  const r = rng(401 + Math.round(t * 100))
  const entities: MockD365Tenant['entities'] = [...STANDARD_D365.map(([l, s]) => ({ logicalName: l, custom: false, entitySet: s })), ...systemTables(610)]
  for (let i = 0; i < 48; i++) entities.push({ logicalName: `fab_table${pad(i, 2)}`, custom: true, entitySet: `fab_table${pad(i, 2)}s` })
  const legacy = lerp(11, 7, t)
  for (let i = 0; i < legacy; i++) entities.push({ logicalName: `new_legacy${i}`, custom: true, entitySet: `new_legacy${i}s` })
  const recordCounts: Record<string, number> = {}
  entities.filter(e => e.custom).forEach((e, i) => { recordCounts[e.logicalName] = i === 3 ? 0 : 100 + Math.floor(r() * 3000) })

  const flows: MockD365Tenant['flows'] = []
  const tables = ['account', 'contact', 'lead']
  for (let i = 0; i < 35; i++) {
    flows.push({ id: guid('fab0f10e', i), name: `Fabrikam flow ${pad(i, 2)}`, active: true, category: 5,
      clientdata: ordinaryFlow(r, tables[i % 3], 'tasks', 1 + (i % 3), i >= lerp(6, 3, t)) })
  }
  for (let i = 0; i < 3; i++) flows.push({ id: guid('fab0dead', i), name: `Old flow ${i}`, active: false, category: 5, clientdata: null })

  const users: MockD365User[] = []
  for (let i = 0; i < 58; i++) users.push({ id: guid('5e5e0004', i), aadId: guid('aad00004', i), licensed: i < 54, admin: i < 3, lastSignIn: iso(now, i), mfaRegistered: true })

  const contacts: MockD365Tenant['contacts'] = []
  const missingRate = 0.18 - 0.06 * t
  for (let i = 0; i < 400; i++) {
    contacts.push({
      contactid: guid('c0c0c0c4', i), modifiedon: iso(now, r() < 0.12 ? 200 + Math.floor(r() * 300) : Math.floor(r() * 150)),
      emailaddress1: i % 60 === 59 ? 'info@fabrikam.example' : `kontakt${i}@fabrikam.example`, lastname: `Kontakt ${i}`,
      _parentcustomerid_value: r() < missingRate ? null : guid('acc00004', i % 120),
    })
  }
  const accounts: MockD365Tenant['accounts'] = []
  for (let i = 0; i < 120; i++) accounts.push({ accountid: guid('acc00004', i), modifiedon: iso(now, Math.floor(r() * 160)), name: `Fabrikam Kunde ${i}` })

  return {
    orgId: '3b9d7f12-8e44-4c6a-b5d2-91a0c7e3f5b8', name: 'Fabrikam EU', url: 'https://fabrikam-eu.crm4.dynamics.com',
    auditEnabled: true, userAccessAuditEnabled: false, graphConsent: false,
    entities,
    publishers: [
      { uniquename: 'DefaultPublisherfabrikameu', friendlyname: 'Default Publisher for fabrikameu', prefix: 'new' },
      { uniquename: 'fabrikam', friendlyname: 'Fabrikam', prefix: 'fab' },
    ],
    recordCounts, flows, users,
    views: [{ id: 'v1', fetchxml: '<fetch><entity name="account"><attribute name="name"/></entity></fetch>' }],
    deprecatedColumns: {},
    requiredColumns: { contact: [{ name: 'lastname', type: 'String' }, { name: 'parentcustomerid', type: 'Customer' }], account: [{ name: 'name', type: 'String' }] },
    contacts, accounts, userAccess: [],
  }
}

// ─── Salesforce ──────────────────────────────────────────────────────────────

const SF_STAGES = [
  { ApiName: 'Prospecting', MasterLabel: 'Prospecting', SortOrder: 1, IsClosed: false, IsWon: false },
  { ApiName: 'Qualification', MasterLabel: 'Qualification', SortOrder: 2, IsClosed: false, IsWon: false },
  { ApiName: 'Needs Analysis', MasterLabel: 'Needs Analysis', SortOrder: 3, IsClosed: false, IsWon: false },
  { ApiName: 'Proposal', MasterLabel: 'Proposal', SortOrder: 4, IsClosed: false, IsWon: false },
  { ApiName: 'Negotiation', MasterLabel: 'Negotiation', SortOrder: 5, IsClosed: false, IsWon: false },
  { ApiName: 'Closed Won', MasterLabel: 'Closed Won', SortOrder: 6, IsClosed: true, IsWon: true },
  { ApiName: 'Closed Lost', MasterLabel: 'Closed Lost', SortOrder: 7, IsClosed: true, IsWon: false },
]
const OPEN_PATH = ['Prospecting', 'Qualification', 'Needs Analysis', 'Proposal', 'Negotiation']
/** A real Salesforce org exposes ~900+ queryable standard objects; the scan only counts them. */
function standardSfObjects(n: number, records: number): MockSfOrg['objects'] {
  return Array.from({ length: n }, (_, i) => ({ name: `StandardObject${pad(i, 3)}`, custom: false, queryable: true, records }))
}

const STANDARD_SF = ['Account', 'Contact', 'Lead', 'Opportunity', 'Case', 'Task', 'Event', 'Campaign', 'Product2', 'Pricebook2',
  'Quote', 'Contract', 'Order', 'Asset', 'Solution', 'User', 'Group', 'Note', 'Attachment', 'ContentDocument']

/** Closed deals over the last year with stage paths: some logged after the fact, some skipping or going back. */
function dealHistory(r: () => number, now: Date, n: number, rates: { createdClosed: number; skip: number; backward: number; won: number }) {
  const deals: MockSfOrg['deals'] = []
  const history: MockSfOrg['history'] = []
  for (let i = 0; i < n; i++) {
    const id = `006${pad(i, 12)}AAA`
    const won = r() < rates.won
    deals.push({ Id: id, IsWon: won })
    const closedAt = 5 + Math.floor(r() * 350)
    let path: string[]
    if (r() < rates.createdClosed) path = [won ? 'Closed Won' : 'Closed Lost']
    else {
      path = OPEN_PATH.slice(0, won ? 5 : 1 + Math.floor(r() * 4))
      if (r() < rates.skip) path = path.filter(s => s !== 'Needs Analysis' && s !== 'Qualification')
      if (r() < rates.backward && path.length >= 2) path.splice(path.length - 1, 0, path[0])
      path.push(won ? 'Closed Won' : 'Closed Lost')
    }
    path.forEach((stage, step) => history.push({ OpportunityId: id, StageName: stage, CreatedDate: iso(now, closedAt + (path.length - 1 - step) * 9) }))
  }
  return { deals, history }
}

function sfUsers(r: () => number, now: Date, count: number, licensed: number, active30: number, admins: number, dormantAdmins: number) {
  const users: MockSfOrg['users'] = []
  for (let i = 0; i < count; i++) {
    const admin = i < admins
    let last: string | null
    if (admin) last = i < dormantAdmins ? (i % 2 ? null : iso(now, 100 + i * 30)) : iso(now, Math.floor(r() * 10))
    else last = i - admins < active30 - admins ? iso(now, Math.floor(r() * 29)) : iso(now, 31 + Math.floor(r() * 200))
    users.push({ Id: `005${pad(i, 12)}AAA`, LastLoginDate: last, licence: i < licensed ? 'Salesforce' : 'Salesforce Platform' })
  }
  return users
}

export function contosoSales(t: number, now: Date): MockSfOrg {
  const r = rng(201 + Math.round(t * 100))
  const objects: MockSfOrg['objects'] = [...STANDARD_SF.map(name => ({ name, custom: false, queryable: true, records: 1000 })), ...standardSfObjects(920, 100)]
  const customCount = lerp(88, 91, t)
  const unused = lerp(17, 6, t)
  for (let i = 0; i < customCount; i++) objects.push({ name: `Contoso_Object_${pad(i, 2)}__c`, custom: true, queryable: true, records: i < unused ? 0 : 40 + Math.floor(r() * 9000) })
  for (let i = 0; i < 10; i++) objects.push({ name: `cpq__Pkg_${i}__c`, custom: true, queryable: true, records: 500 })

  const flows: MockSfOrg['flows'] = []
  for (let i = 0; i < 97; i++) flows.push({ ApiName: `Sales_Flow_${pad(i, 3)}`, IsActive: true, ProcessType: i % 3 ? 'AutoLaunchedFlow' : 'Flow', NamespacePrefix: null })
  for (let i = 0; i < lerp(14, 4, t); i++) flows.push({ ApiName: `Legacy_Process_${pad(i, 2)}`, IsActive: true, ProcessType: 'Workflow', NamespacePrefix: null })
  for (let i = 0; i < lerp(46, 27, t); i++) flows.push({ ApiName: `Draft_Flow_${pad(i, 3)}`, IsActive: false, ProcessType: 'Flow', NamespacePrefix: null })
  for (let i = 0; i < 6; i++) flows.push({ ApiName: `Pkg_Flow_${i}`, IsActive: true, ProcessType: 'Flow', NamespacePrefix: 'cpq' })

  const admins = lerp(19, 12, t)
  const users = sfUsers(r, now, 238, 214, lerp(116, 121, t), admins, lerp(4, 1, t))
  const { deals, history } = dealHistory(r, now, 500, {
    won: 0.32, createdClosed: 0.40 - 0.10 * t, skip: 0.55 - 0.20 * t, backward: 0.30 - 0.07 * t,
  })
  return {
    orgId: '00D5g000004CnTsEAK', name: 'Contoso Sales', instanceUrl: 'https://contoso.my.salesforce.com', isSandbox: false,
    objects, customFieldCount: 1842, flows, users,
    adminIds: users.slice(0, admins).map(u => u.Id),
    excessivePermissionSets: Array.from({ length: lerp(9, 6, t) }, (_, i) => `0PS${pad(i, 12)}AAA`),
    fieldHistoryTracked: { Account: 4, Opportunity: 6 },
    setupChanges30d: lerp(61, 38, t),
    stages: SF_STAGES, deals, history,
    healthCheckScore: lerp(72, 78, t),
    highRiskSettings: [{ Setting: 'Session timeout', SettingGroup: 'Session Settings', OrgValue: '12 hours', StandardValue: '2 hours' }],
    limits: { DataStorageMB: { Max: 10240, Remaining: 1590 }, DailyApiRequests: { Max: 1000000, Remaining: 640000 } },
    licences: [{ Name: 'Salesforce', TotalLicenses: 240, UsedLicenses: 214 }, { Name: 'Salesforce Platform', TotalLicenses: 25, UsedLicenses: 24 }],
  }
}

export function contosoSalesUat(t: number, now: Date): MockSfOrg {
  const r = rng(301 + Math.round(t * 100))
  const objects: MockSfOrg['objects'] = [...STANDARD_SF.map(name => ({ name, custom: false, queryable: true, records: 50 })), ...standardSfObjects(920, 10)]
  for (let i = 0; i < 94; i++) objects.push({ name: `Contoso_Object_${pad(i, 2)}__c`, custom: true, queryable: true, records: i < lerp(41, 39, t) ? 0 : 5 + Math.floor(r() * 200) })
  const flows: MockSfOrg['flows'] = []
  for (let i = 0; i < 99; i++) flows.push({ ApiName: `Sales_Flow_${pad(i, 3)}`, IsActive: true, ProcessType: 'AutoLaunchedFlow', NamespacePrefix: null })
  for (let i = 0; i < 5; i++) flows.push({ ApiName: `Legacy_Process_${i}`, IsActive: true, ProcessType: 'Workflow', NamespacePrefix: null })
  for (let i = 0; i < 29; i++) flows.push({ ApiName: `Draft_Flow_${pad(i, 3)}`, IsActive: false, ProcessType: 'Flow', NamespacePrefix: null })
  const users = sfUsers(r, now, 41, 38, 12, 14, lerp(4, 6, t))
  const { deals, history } = dealHistory(r, now, 7, { won: 0.5, createdClosed: 0.2, skip: 0.2, backward: 0.1 })
  return {
    orgId: '00D7e000000UaTsEAK', name: 'Contoso Sales (UAT sandbox)', instanceUrl: 'https://contoso--uat.sandbox.my.salesforce.com', isSandbox: true,
    objects, customFieldCount: 1907, flows, users,
    adminIds: users.slice(0, 14).map(u => u.Id),
    excessivePermissionSets: Array.from({ length: 7 }, (_, i) => `0PS${pad(i, 12)}UAT`),
    fieldHistoryTracked: { Account: 0, Opportunity: 0 },
    setupChanges30d: lerp(140, 162, t),
    stages: SF_STAGES, deals, history,
    healthCheckScore: 54,
    highRiskSettings: [
      { Setting: 'Minimum password length', SettingGroup: 'Password Policies', OrgValue: '6', StandardValue: '8' },
      { Setting: 'Session timeout', SettingGroup: 'Session Settings', OrgValue: '24 hours', StandardValue: '2 hours' },
    ],
    limits: { DataStorageMB: { Max: 1024, Remaining: 600 } },
    licences: [{ Name: 'Salesforce', TotalLicenses: 40, UsedLicenses: 38 }],
  }
}
