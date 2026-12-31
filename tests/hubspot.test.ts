import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HubSpotClient, type FetchLike } from '../core/hubspot/client'
import { scanHubSpotAccount } from '../core/hubspot/scan'
import { scoreHealthPayload } from '../core/scoring/engine'

const NOW = new Date('2026-12-01T00:00:00Z')
const TOKEN = 'pat-na1-test-token-0000'
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86400000).toISOString()

interface MockOptions { schemas403?: boolean }

/** A fake HubSpot account that answers the GET requests the scan sends. */
function mockHubSpot(opts: MockOptions = {}) {
  const calls: Array<{ url: string; auth: string; method: string }> = []
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })

  const props = (names: Array<[string, boolean]>) => ({ results: names.map(([name, hubspotDefined]) => ({ name, hubspotDefined })) })
  const contacts = Array.from({ length: 150 }, (_, i) => ({
    id: String(1000 + i),
    updatedAt: daysAgo(i < 60 ? 200 : 10),
    // Contacts 0-9 duplicate 10-19 by email.
    properties: { email: `person${i % 140 < 10 ? i % 10 : i}@example.com`, firstname: 'P', lastname: String(i) },
  }))
  const companies = Array.from({ length: 20 }, (_, i) => ({ id: String(5000 + i), updatedAt: daysAgo(5), properties: { domain: i < 2 ? 'dup.example' : `c${i}.example`, name: `C${i}` } }))

  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, method: init.method })
    const u = new URL(url)
    const after = u.searchParams.get('after')
    const page = <T>(items: T[]) => {
      const start = after ? Number(after) : 0
      const end = start + Number(u.searchParams.get('limit') ?? 100)
      return json({ results: items.slice(start, end), ...(end < items.length ? { paging: { next: { after: String(end) } } } : {}) })
    }
    switch (u.pathname) {
      case '/account-info/v3/details': return json({ portalId: 4242, accountType: 'STANDARD', uiDomain: 'app-eu1.hubspot.com', dataHostingLocation: 'eu1' })
      case '/crm/v3/properties/contacts': return json(props([['email', true], ['firstname', true], ['Custom Field', false], ['legacy_score', false]]))
      case '/crm/v3/properties/companies': return json(props([['domain', true], ['name', true]]))
      case '/crm/v3/properties/deals': return json(props([['dealstage', true], ['DealType2', false]]))
      case '/crm/v3/properties/tickets': return json(props([['subject', true]]))
      case '/crm/v3/schemas': return opts.schemas403 ? json({ category: 'MISSING_SCOPES' }, 403) : json({ results: [{ objectTypeId: '2-100', name: 'pets' }, { objectTypeId: '2-200', name: 'projects' }] })
      case '/crm/v3/objects/2-100': return json({ results: [{ id: '1' }] })
      case '/crm/v3/objects/2-200': return json({ results: [] })
      case '/automation/v4/flows': return page(Array.from({ length: 130 }, (_, i) => ({ id: String(i), isEnabled: i < 100 })))
      case '/crm/v3/objects/contacts': return page(contacts)
      case '/crm/v3/objects/companies': return page(companies)
      case '/settings/v3/users': return page(Array.from({ length: 30 }, (_, i) => ({ id: String(i), superAdmin: i < 6 })))
      default: return json({ message: 'not found' }, 404)
    }
  }
  return { fetch, calls }
}

test('the HubSpot scan measures schema, flows, data quality and users from the real API shapes', async () => {
  const { fetch } = mockHubSpot()
  const r = await scanHubSpotAccount(new HubSpotClient({ accessToken: TOKEN, fetch }), NOW)

  assert.equal(r.raw.connection.platform, 'hubspot')
  assert.equal(r.raw.connection.id, '4242')
  assert.equal(r.raw.connection.orgUrl, 'https://app-eu1.hubspot.com/contacts/4242')
  assert.equal(r.raw.schema.totalFields, 9)
  assert.equal(r.raw.schema.namingViolations, 2) // "Custom Field", "DealType2"
  assert.equal(r.raw.schema.customEntities, 2)
  assert.equal(r.raw.schema.totalEntities, 6)
  assert.equal(r.raw.schema.unusedEntities, 1)
  assert.equal(r.raw.schema.unusedFields, null)

  // Flows are paged: all 130, not just the first 100.
  assert.equal(r.raw.automation.totalFlows, 130)
  assert.equal(r.raw.automation.activeFlows, 100)
  assert.equal(r.raw.automation.inactiveFlows, 30)

  assert.equal(r.raw.dataQuality.totalRecordsSampled, 170)
  assert.equal(r.raw.dataQuality.duplicateCount, 11) // 10 contacts by email + 1 company by domain
  assert.equal(r.raw.dataQuality.staleRecords180d, 60)
  assert.equal(r.raw.dataQuality.incompleteRequiredFields, null)

  assert.equal(r.raw.security.totalUsers, 30)
  assert.equal(r.raw.security.adminUsers, 6)
  // The users API has no last-login, so these are not measured rather than "everyone is dormant".
  assert.equal(r.raw.security.dormantAdmins, null)
  assert.equal(r.raw.adoption.monthlyActiveUsers, null)
  assert.match(r.notMeasured.find(n => n.metric === 'security.dormantAdmins')!.reason, /last signed in/)

  assert.deepEqual(r.extras, { accountType: 'STANDARD', dataHostingLocation: 'eu1' })
  // Evidence holds IDs and property names, never record values such as emails.
  assert.doesNotMatch(JSON.stringify(r.evidence), /@example\.com|dup\.example/)

  const scored = scoreHealthPayload(r.raw)
  const admin = scored.dimensions.security.issues.find(i => /super admins/.test(i.title))
  assert.ok(admin, 'HubSpot wording for the admin ratio')
  assert.doesNotMatch(JSON.stringify(scored.dimensions), /System Administrator|Modify All Data/)
})

test('the HubSpot scan only sends GET requests to api.hubapi.com, with the token in the header only', async () => {
  const { fetch, calls } = mockHubSpot()
  await scanHubSpotAccount(new HubSpotClient({ accessToken: TOKEN, fetch }), NOW)
  assert.ok(calls.length > 10)
  for (const c of calls) {
    assert.equal(c.method, 'GET')
    assert.equal(new URL(c.url).origin, 'https://api.hubapi.com')
    assert.ok(!c.url.includes(TOKEN), `token in URL: ${c.url}`)
    assert.equal(c.auth, `Bearer ${TOKEN}`)
  }
})

test('a missing scope leaves only its own metrics not measured', async () => {
  const { fetch } = mockHubSpot({ schemas403: true })
  const r = await scanHubSpotAccount(new HubSpotClient({ accessToken: TOKEN, fetch }), NOW)
  assert.equal(r.raw.schema.customEntities, null)
  assert.equal(r.raw.schema.totalEntities, null)
  assert.match(r.notMeasured.find(n => n.metric === 'schema.customEntities')!.reason, /403.*MISSING_SCOPES/)
  assert.equal(r.raw.schema.totalFields, 9)
  assert.equal(r.raw.automation.totalFlows, 130)
})

test('the client refuses paths that would leave api.hubapi.com', async () => {
  const { fetch } = mockHubSpot()
  const client = new HubSpotClient({ accessToken: TOKEN, fetch })
  await assert.rejects(client.get('@evil.example/x'), /outside/)
  await assert.rejects(client.get('https://evil.example/x'), /outside/)
})
