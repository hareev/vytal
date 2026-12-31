// ─── Dynamics 365 / Dataverse and Microsoft Graph read-only clients ─────────
//
// Small clients for scans. Dataverse calls are GET only, so a scan cannot
// change anything in the org it reads. Graph reads use GET, plus POST to
// `/$batch` carrying GET requests only (Graph's way to read many users in one
// round trip); the batch body is built here and never contains a write.
// Tokens are passed in by the caller and never stored or logged.

export const DATAVERSE_API = '/api/data/v9.2'
export const GRAPH_BASE = 'https://graph.microsoft.com/v1.0'

export type FetchLike = (url: string, init: {
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
}) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
  text(): Promise<string>
}>

export class D365ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly service: 'dataverse' | 'graph' | 'auth',
  ) {
    super(message)
    this.name = 'D365ApiError'
  }
}

export interface PagedResult<T> {
  records: T[]
  /** True when paging stopped at maxRecords before the end of the result. */
  truncated: boolean
}

interface ODataPage<T> {
  value: T[]
  '@odata.nextLink'?: string
}

// ─── Token ──────────────────────────────────────────────────────────────────

/** OAuth 2.0 client credentials token from Microsoft Entra ID. */
export async function getClientCredentialsToken(
  opts: { tenantId: string; clientId: string; clientSecret: string; scope: string },
  fetchFn: FetchLike = globalThis.fetch as unknown as FetchLike,
): Promise<string> {
  const res = await fetchFn(`https://login.microsoftonline.com/${encodeURIComponent(opts.tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: opts.clientId,
      client_secret: opts.clientSecret,
      scope: opts.scope,
    }).toString(),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as Record<string, string>
    throw new D365ApiError(body['error_description'] ?? `Entra ID sign-in failed (${res.status})`, res.status, 'auth')
  }
  return ((await res.json()) as { access_token: string }).access_token
}

// ─── Dataverse ──────────────────────────────────────────────────────────────

export class DataverseClient {
  readonly orgUrl: string
  private readonly token: string
  private readonly fetchFn: FetchLike

  constructor(opts: { orgUrl: string; accessToken: string; fetch?: FetchLike }) {
    this.orgUrl = opts.orgUrl.replace(/\/$/, '')
    this.token = opts.accessToken
    this.fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FetchLike)
  }

  /** GET a path under the Web API, e.g. `/WhoAmI()`, or a full nextLink URL. */
  async get<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${this.orgUrl}${DATAVERSE_API}${pathOrUrl}`
    // nextLink URLs come from the server; never send the token to another host.
    if (!sameOrigin(url, this.orgUrl)) throw new D365ApiError(`Refusing to follow a link outside ${new URL(this.orgUrl).host}`, 0, 'dataverse')
    const res = await this.fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/json',
        'OData-MaxVersion': '4.0',
        'OData-Version': '4.0',
        Prefer: 'odata.maxpagesize=5000',
      },
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: { message?: string } }
      const detail = body.error?.message ? `: ${body.error.message}` : ''
      throw new D365ApiError(`Dataverse API error ${res.status} on ${pathOnly(url)}${detail}`, res.status, 'dataverse')
    }
    return res.json() as Promise<T>
  }

  /** GET a collection and follow @odata.nextLink until done or maxRecords. */
  async getAll<T>(path: string, maxRecords = Number.POSITIVE_INFINITY): Promise<PagedResult<T>> {
    let page = await this.get<ODataPage<T>>(path)
    const records: T[] = [...page.value]
    while (page['@odata.nextLink'] && records.length < maxRecords) {
      page = await this.get<ODataPage<T>>(page['@odata.nextLink'])
      records.push(...page.value)
    }
    const truncated = records.length > maxRecords || (Boolean(page['@odata.nextLink']) && records.length >= maxRecords)
    return { records: Number.isFinite(maxRecords) ? records.slice(0, maxRecords) : records, truncated }
  }
}

// ─── Microsoft Graph ────────────────────────────────────────────────────────

const GRAPH_BATCH_SIZE = 20

export class GraphClient {
  private readonly token: string
  private readonly fetchFn: FetchLike

  constructor(opts: { accessToken: string; fetch?: FetchLike }) {
    this.token = opts.accessToken
    this.fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FetchLike)
  }

  async get<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${GRAPH_BASE}${pathOrUrl}`
    if (!sameOrigin(url, GRAPH_BASE)) throw new D365ApiError('Refusing to follow a link outside graph.microsoft.com', 0, 'graph')
    const res = await this.fetchFn(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: { code?: string } }
      const code = body.error?.code ? ` (${body.error.code})` : ''
      throw new D365ApiError(`Microsoft Graph error ${res.status}${code} on ${pathOnly(url)}`, res.status, 'graph')
    }
    return res.json() as Promise<T>
  }

  async getAll<T>(path: string, maxRecords = Number.POSITIVE_INFINITY): Promise<PagedResult<T>> {
    let page = await this.get<ODataPage<T>>(path)
    const records: T[] = [...page.value]
    while (page['@odata.nextLink'] && records.length < maxRecords) {
      page = await this.get<ODataPage<T>>(page['@odata.nextLink'])
      records.push(...page.value)
    }
    const truncated = records.length > maxRecords || (Boolean(page['@odata.nextLink']) && records.length >= maxRecords)
    return { records: Number.isFinite(maxRecords) ? records.slice(0, maxRecords) : records, truncated }
  }

  /**
   * Run many GETs through `/$batch`, 20 per request. Returns each path's
   * status and body. Only GET requests are ever put in the batch.
   */
  async batchGet<T>(paths: string[]): Promise<Map<string, { status: number; body: T | null }>> {
    const out = new Map<string, { status: number; body: T | null }>()
    for (let i = 0; i < paths.length; i += GRAPH_BATCH_SIZE) {
      const chunk = paths.slice(i, i + GRAPH_BATCH_SIZE)
      const res = await this.fetchFn(`${GRAPH_BASE}/$batch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: chunk.map((url, n) => ({ id: String(n), method: 'GET', url })) }),
      })
      if (!res.ok) throw new D365ApiError(`Microsoft Graph batch error ${res.status}`, res.status, 'graph')
      const data = await res.json() as { responses: Array<{ id: string; status: number; body?: T }> }
      for (const r of data.responses) {
        const path = chunk[Number(r.id)]
        if (path !== undefined) out.set(path, { status: r.status, body: r.status < 400 ? (r.body ?? null) : null })
      }
    }
    return out
  }
}

function sameOrigin(url: string, base: string): boolean {
  try {
    return new URL(url).origin === new URL(base).origin
  } catch {
    return false
  }
}

function pathOnly(url: string): string {
  // Keep error messages short and free of query strings and hosts.
  try {
    return new URL(url).pathname
  } catch {
    return url.split('?')[0]
  }
}
