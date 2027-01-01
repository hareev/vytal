// ─── HubSpot read-only API client ────────────────────────────────────────────
//
// A small client for scans. It only sends GET requests to api.hubapi.com, so a
// scan cannot change the account it reads. The private app token is sent in
// the Authorization header only, never in a URL, and is never stored or
// logged. Paging follows HubSpot's `paging.next.after` cursor; links in
// responses are never followed, so the token cannot be sent to another host.

export const HUBSPOT_API = 'https://api.hubapi.com'

export type FetchLike = (url: string, init: { method: 'GET'; headers: Record<string, string> }) => Promise<{
  ok: boolean
  status: number
  json(): Promise<unknown>
  text(): Promise<string>
}>

export class HubSpotApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly category?: string,
  ) {
    super(message)
    this.name = 'HubSpotApiError'
  }
}

interface Page<T> {
  results: T[]
  total?: number
  paging?: { next?: { after?: string } }
}

export interface PagedResult<T> {
  records: T[]
  /** True when paging stopped at maxRecords before the end. */
  truncated: boolean
}

export class HubSpotClient {
  private readonly token: string
  private readonly fetchFn: FetchLike

  constructor(opts: { accessToken: string; fetch?: FetchLike }) {
    this.token = opts.accessToken
    this.fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FetchLike)
  }

  /** GET a path under api.hubapi.com, e.g. `/account-info/v3/details`. */
  async get<T>(path: string, query: Record<string, string> = {}): Promise<T> {
    if (!path.startsWith('/')) throw new HubSpotApiError(`Refusing a request outside ${HUBSPOT_API}`, 0)
    const qs = new URLSearchParams(query).toString()
    const res = await this.fetchFn(`${HUBSPOT_API}${path}${qs ? `?${qs}` : ''}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { message?: string; category?: string }
      // HubSpot messages can be long and may echo request details; keep the category only.
      throw new HubSpotApiError(`HubSpot API error ${res.status} on ${path}${body.category ? ` (${body.category})` : ''}`, res.status, body.category)
    }
    return res.json() as Promise<T>
  }

  /** GET a list endpoint and follow the `after` cursor until done or maxRecords. */
  async paginate<T>(path: string, query: Record<string, string> = {}, maxRecords = Number.POSITIVE_INFINITY): Promise<PagedResult<T>> {
    const records: T[] = []
    let after: string | undefined
    do {
      const page = await this.get<Page<T>>(path, { limit: '100', ...query, ...(after ? { after } : {}) })
      records.push(...page.results)
      after = page.paging?.next?.after
    } while (after && records.length < maxRecords)
    return {
      records: Number.isFinite(maxRecords) ? records.slice(0, maxRecords) : records,
      truncated: Boolean(after) || records.length > maxRecords,
    }
  }
}
