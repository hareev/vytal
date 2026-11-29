// ─── Mock Dynamics 365 tenant ────────────────────────────────────────────────
//
// Answers the HTTP requests the real D365 scan (core/d365) sends: Entra ID
// token requests, the Dataverse Web API and Microsoft Graph. It holds only a
// description of an org (tables, flows, users, records); every metric, issue
// and evidence line comes from running the real scan against it.

import type { FetchLike } from '../../../../core/d365/client'

export interface MockD365User {
  id: string
  aadId: string
  licensed: boolean
  admin: boolean
  /** Last interactive Entra ID sign-in, ISO; null if never. */
  lastSignIn: string | null
  mfaRegistered: boolean
}

export interface MockD365Tenant {
  orgId: string
  name: string
  url: string
  auditEnabled: boolean
  userAccessAuditEnabled: boolean
  /** False: the app registration has no admin consent for Microsoft Graph. */
  graphConsent: boolean
  entities: Array<{ logicalName: string; custom: boolean; entitySet: string }>
  publishers: Array<{ uniquename: string; friendlyname: string; prefix: string }>
  recordCounts: Record<string, number>
  flows: Array<{ id: string; name: string; active: boolean; category: 5 | 6; clientdata: string | null }>
  users: MockD365User[]
  views: Array<{ id: string; fetchxml: string }>
  /** Columns Microsoft has marked deprecated, per table. */
  deprecatedColumns: Record<string, string[]>
  requiredColumns: Record<string, Array<{ name: string; type: string }>>
  contacts: Array<Record<string, unknown>>
  accounts: Array<Record<string, unknown>>
  /** "User Access via Web" audit events. */
  userAccess: Array<{ userId: string; at: string }>
}

type Resp = Awaited<ReturnType<FetchLike>>
const respond = (status: number, body: unknown): Resp => ({
  ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body),
})

export function mockD365Fetch(t: MockD365Tenant): FetchLike {
  return async (url, init) => {
    const u = new URL(url)

    const hasGraphScope = (scope: string): boolean => {
      const entries = scope.trim().split(/\s+/).filter(Boolean)
      return entries.some(entry => {
        try {
          return new URL(entry).hostname === 'graph.microsoft.com'
        } catch {
          return false
        }
      })
    }

    // ── Entra ID tokens ──
    if (u.host === 'login.microsoftonline.com') {
      const scope = new URLSearchParams(init.body ?? '').get('scope') ?? ''
      const graphRequested = hasGraphScope(scope)
      if (graphRequested && !t.graphConsent) {
        return respond(400, { error: 'invalid_client', error_description: 'AADSTS65001: The app registration has no admin consent for Microsoft Graph.' })
      }
      return respond(200, { access_token: `demo-${graphRequested ? 'graph' : 'dataverse'}-token`, expires_in: 3599 })
    }

    // ── Microsoft Graph ──
    if (u.host === 'graph.microsoft.com') {
      const byAad = new Map(t.users.map(x => [x.aadId, x]))
      if (u.pathname.endsWith('/$batch')) {
        const { requests } = JSON.parse(init.body ?? '{"requests":[]}') as { requests: Array<{ id: string; url: string }> }
        return respond(200, {
          responses: requests.map(r => {
            const id = /\/users\/([^?]+)/.exec(r.url)?.[1] ?? ''
            const user = byAad.get(id)
            return user
              ? { id: r.id, status: 200, body: { id, signInActivity: { lastSignInDateTime: user.lastSignIn } } }
              : { id: r.id, status: 404, body: { error: { code: 'Request_ResourceNotFound' } } }
          }),
        })
      }
      if (u.pathname.includes('userRegistrationDetails')) {
        return respond(200, { value: t.users.map(x => ({ id: x.aadId, isMfaRegistered: x.mfaRegistered })) })
      }
      return respond(404, { error: { code: 'NotFound' } })
    }

    // ── Dataverse Web API ──
    const path = decodeURIComponent(u.pathname).replace(/^\/api\/data\/v9\.2/, '')
    const query = decodeURIComponent(u.search)
    const list = (value: unknown[]) => respond(200, { value })

    if (path === '/WhoAmI()') return respond(200, { OrganizationId: t.orgId })
    if (path.startsWith('/organizations(')) {
      return respond(200, { name: t.name, isauditenabled: t.auditEnabled, isuseraccessauditenabled: t.userAccessAuditEnabled })
    }
    if (path === '/EntityDefinitions') {
      return list(t.entities.map(e => ({ LogicalName: e.logicalName, IsCustomEntity: e.custom, EntitySetName: e.entitySet })))
    }
    const attrs = /^\/EntityDefinitions\(LogicalName='(\w+)'\)\/Attributes$/.exec(path)
    if (attrs) {
      const entity = attrs[1]
      if (query.includes('DeprecatedVersion')) {
        return list([
          { LogicalName: 'createdon', DeprecatedVersion: null },
          ...(t.deprecatedColumns[entity] ?? []).map(c => ({ LogicalName: c, DeprecatedVersion: '9.0.0.0' })),
        ])
      }
      return list([
        ...(t.requiredColumns[entity] ?? []).map(c => ({ LogicalName: c.name, AttributeType: c.type, AttributeOf: null, IsValidForRead: true, RequiredLevel: { Value: 'ApplicationRequired' } })),
        { LogicalName: 'ownerid', AttributeType: 'Owner', AttributeOf: null, IsValidForRead: true, RequiredLevel: { Value: 'SystemRequired' } },
        { LogicalName: 'description', AttributeType: 'Memo', AttributeOf: null, IsValidForRead: true, RequiredLevel: { Value: 'None' } },
      ])
    }
    if (path === '/publishers') {
      return list(t.publishers.map(p => ({ uniquename: p.uniquename, friendlyname: p.friendlyname, customizationprefix: p.prefix })))
    }
    if (path.startsWith('/RetrieveTotalRecordCount')) {
      const names = JSON.parse(u.searchParams.get('@p') ?? '[]') as string[]
      return respond(200, { EntityRecordCountCollection: { Keys: names, Values: names.map(n => t.recordCounts[n] ?? 0) } })
    }
    if (path === '/workflows') {
      return list(t.flows.map(f => ({ workflowid: f.id, name: f.name, statecode: f.active ? 1 : 0, category: f.category, clientdata: f.clientdata })))
    }
    if (path === '/systemusers') {
      const users = query.includes('systemuserroles_association') ? t.users.filter(x => x.admin) : t.users
      return list(users.map(x => ({ systemuserid: x.id, islicensed: x.licensed, azureactivedirectoryobjectid: x.aadId })))
    }
    if (path === '/savedqueries') return list(t.views.map(v => ({ savedqueryid: v.id, fetchxml: v.fetchxml })))
    if (path === '/contacts') return list(t.contacts)
    if (path === '/accounts') return list(t.accounts)
    if (path === '/audits') {
      const since = /createdon ge (\S+)/.exec(query)?.[1]
      const from = since ? Date.parse(since) : 0
      return list(t.userAccess.filter(a => Date.parse(a.at) >= from).map(a => ({ _userid_value: a.userId })))
    }
    return respond(404, { error: { message: `The demo tenant has no data for ${path}` } })
  }
}
