// ─── Mock Salesforce org ─────────────────────────────────────────────────────
//
// Answers the REST, Tooling and limits requests the real Salesforce scan
// (core/salesforce) sends, from a description of an org. Every metric, issue
// and evidence line comes from running the real scan against it.

import type { FetchLike } from '../../../../core/salesforce/client'

export interface MockSfOrg {
  orgId: string
  name: string
  instanceUrl: string
  isSandbox: boolean
  /** sObjects as describeGlobal lists them, with their record counts. */
  objects: Array<{ name: string; custom: boolean; queryable: boolean; records: number }>
  customFieldCount: number
  flows: Array<{ ApiName: string; IsActive: boolean; ProcessType: string; NamespacePrefix: string | null }>
  users: Array<{ Id: string; LastLoginDate: string | null; licence: string }>
  /** Users holding Modify All Data or Customize Application. */
  adminIds: string[]
  /** Permission sets granting Modify or View All Data that someone holds. */
  excessivePermissionSets: string[]
  fieldHistoryTracked: { Account: number; Opportunity: number }
  setupChanges30d: number
  stages: Array<{ ApiName: string; MasterLabel: string; SortOrder: number; IsClosed: boolean; IsWon: boolean }>
  deals: Array<{ Id: string; IsWon: boolean }>
  history: Array<{ OpportunityId: string; StageName: string; CreatedDate: string }>
  healthCheckScore: number
  highRiskSettings: Array<{ Setting: string; SettingGroup: string; OrgValue: string; StandardValue: string }>
  limits: Record<string, { Max: number; Remaining: number }>
  licences: Array<{ Name: string; TotalLicenses: number; UsedLicenses: number }>
}

type Resp = Awaited<ReturnType<FetchLike>>
const respond = (status: number, body: unknown): Resp => ({
  ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body),
})
const records = (rows: unknown[]) => respond(200, { totalSize: rows.length, done: true, records: rows })
const count = (n: number) => respond(200, { totalSize: n, done: true, records: [] })

export function mockSalesforceFetch(org: MockSfOrg): FetchLike {
  return async (url) => {
    const u = new URL(url)
    const path = u.pathname
    if (path.endsWith('/sobjects')) {
      return respond(200, { sobjects: org.objects.map(o => ({ name: o.name, custom: o.custom, queryable: o.queryable })) })
    }
    if (path.endsWith('/limits')) return respond(200, org.limits)
    if (!path.endsWith('/query')) return respond(404, [{ message: 'not found', errorCode: 'NOT_FOUND' }])

    const q = u.searchParams.get('q') ?? ''
    const countFrom = /^SELECT COUNT\(\) FROM (\w+)$/.exec(q)
    if (countFrom) return count(org.objects.find(o => o.name === countFrom[1])?.records ?? 0)
    if (q.includes('FROM CustomField')) return count(org.customFieldCount)
    if (q.includes('FROM SetupAuditTrail')) return count(org.setupChanges30d)
    if (q.includes('FROM Organization')) {
      return records([{ Id: org.orgId, Name: org.name, OrganizationType: 'Enterprise Edition', IsSandbox: org.isSandbox }])
    }
    if (q.includes('FROM FlowDefinitionView')) return records(org.flows)
    if (q.includes('FROM User WHERE')) {
      return records(org.users.map(x => ({ Id: x.Id, LastLoginDate: x.LastLoginDate, Profile: { UserLicense: { Name: x.licence } } })))
    }
    if (q.includes('FROM PermissionSetAssignment') && q.includes('PermissionsCustomizeApplication')) {
      return records(org.adminIds.map(id => ({ AssigneeId: id })))
    }
    if (q.includes('FROM PermissionSetAssignment') && q.includes('PermissionsViewAllData')) {
      return records(org.excessivePermissionSets.map(id => ({ PermissionSetId: id })))
    }
    const fieldDef = /QualifiedApiName = '(Account|Opportunity)'/.exec(q)
    if (q.includes('FROM FieldDefinition') && fieldDef) {
      const n = org.fieldHistoryTracked[fieldDef[1] as 'Account' | 'Opportunity']
      return records(Array.from({ length: 20 }, (_, i) => ({ QualifiedApiName: `Field${i}`, IsFieldHistoryTracked: i < n })))
    }
    if (q.includes('FROM OpportunityStage')) return records(org.stages)
    if (q.includes('FROM OpportunityHistory')) return records(org.history)
    if (q.includes('FROM Opportunity WHERE')) return records(org.deals)
    if (q.includes('FROM SecurityHealthCheckRisks')) return records(org.highRiskSettings)
    if (q.includes('FROM SecurityHealthCheck')) return records([{ Score: String(org.healthCheckScore) }])
    if (q.includes('FROM UserLicense')) return records(org.licences)
    return respond(400, [{ message: 'The demo org has no data for this query', errorCode: 'MALFORMED_QUERY' }])
  }
}
