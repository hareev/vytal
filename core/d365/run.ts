// ─── Run a Dynamics 365 scan from app registration credentials ──────────────
//
// The one entry point the CLI, the server route and the demo all use: get a
// Dataverse token (required) and a Graph token (optional), then scan. `fetch`
// is injectable so the demo can run the same code against a mock tenant.

import { DataverseClient, GraphClient, getClientCredentialsToken, type FetchLike } from './client.js'
import { scanD365Org, type D365ScanResult } from './scan.js'

export interface D365Credentials {
  orgUrl: string
  tenantId: string
  clientId: string
  clientSecret: string
}

export async function runD365Scan(
  creds: D365Credentials,
  opts: { fetch?: FetchLike; now?: Date } = {},
): Promise<D365ScanResult> {
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FetchLike)
  const orgUrl = creds.orgUrl.replace(/\/$/, '')
  // The bearer token goes to this URL, so it must be HTTPS and a bare origin.
  let parsed: URL
  try {
    parsed = new URL(orgUrl)
  } catch {
    throw new Error(`Not a valid Dynamics 365 org URL: ${orgUrl}`)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    throw new Error('The Dynamics 365 org URL must be an https:// address with no path, e.g. https://contoso.crm.dynamics.com')
  }
  const base = { tenantId: creds.tenantId, clientId: creds.clientId, clientSecret: creds.clientSecret }

  // A failed Dataverse sign-in is an error: there is nothing to scan.
  const dataverseToken = await getClientCredentialsToken({ ...base, scope: `${orgUrl}/.default` }, fetchFn)

  // Graph is optional: without it, dormant admins and MFA are not measured.
  let graph: GraphClient | null = null
  let graphError: string | undefined
  try {
    const graphToken = await getClientCredentialsToken({ ...base, scope: 'https://graph.microsoft.com/.default' }, fetchFn)
    graph = new GraphClient({ accessToken: graphToken, fetch: fetchFn })
  } catch (e) {
    graphError = (e as Error).message
  }

  return scanD365Org({
    dataverse: new DataverseClient({ orgUrl, accessToken: dataverseToken, fetch: fetchFn }),
    graph,
    graphError,
    now: opts.now,
  })
}
