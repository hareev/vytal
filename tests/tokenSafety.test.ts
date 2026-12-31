import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DataverseClient, GraphClient, type FetchLike as D365Fetch } from '../core/d365/client'
import { runD365Scan } from '../core/d365/run'
import { SalesforceClient, type FetchLike as SfFetch } from '../core/salesforce/client'

// Every client sends a bearer token. None may send it to a host other than the
// one it was issued for, whatever a server response or a typo says.

test('Dataverse refuses a nextLink on another host, and never sends the token there', async () => {
  const hosts: string[] = []
  const fetch: D365Fetch = async (url) => {
    hosts.push(new URL(url).host)
    return { ok: true, status: 200, json: async () => ({ value: [{ id: 1 }], '@odata.nextLink': 'https://evil.example/api/data/v9.2/accounts?page=2' }), text: async () => '' }
  }
  const dv = new DataverseClient({ orgUrl: 'https://contoso.crm.dynamics.com', accessToken: 't', fetch })
  await assert.rejects(dv.getAll('/accounts'), /outside contoso\.crm\.dynamics\.com/)
  assert.deepEqual(hosts, ['contoso.crm.dynamics.com'])
})

test('Graph refuses a nextLink outside graph.microsoft.com', async () => {
  const hosts: string[] = []
  const fetch: D365Fetch = async (url) => {
    hosts.push(new URL(url).host)
    return { ok: true, status: 200, json: async () => ({ value: [], '@odata.nextLink': 'https://graph.microsoft.com.evil.example/v1.0/users' }), text: async () => '' }
  }
  const graph = new GraphClient({ accessToken: 't', fetch })
  await assert.rejects(graph.getAll('/users'), /outside graph\.microsoft\.com/)
  assert.deepEqual(hosts, ['graph.microsoft.com'])
})

test('Salesforce refuses a nextRecordsUrl that would move the request to another host', async () => {
  const urls: string[] = []
  const fetch: SfFetch = async (url) => {
    urls.push(url)
    return { ok: true, status: 200, json: async () => ({ totalSize: 2, done: false, records: [{ Id: '1' }], nextRecordsUrl: '@evil.example/services/data/v62.0/query/next' }), text: async () => '' }
  }
  const sf = new SalesforceClient({ instanceUrl: 'https://acme.my.salesforce.com', accessToken: 't', fetch })
  await assert.rejects(sf.query('SELECT Id FROM Account'), /outside the Salesforce instance/)
  assert.equal(urls.length, 1)
  await assert.rejects(sf.get('//evil.example/x'), /outside the Salesforce instance/)
})

test('a Dynamics 365 scan only runs against an https:// org URL with no path', async () => {
  let called = false
  const fetch: D365Fetch = async () => { called = true; return { ok: false, status: 500, json: async () => ({}), text: async () => '' } }
  const creds = { tenantId: 't', clientId: 'c', clientSecret: 's' }
  for (const orgUrl of ['http://contoso.crm.dynamics.com', 'https://user:pw@contoso.crm.dynamics.com', 'https://contoso.crm.dynamics.com/extra', 'not a url']) {
    await assert.rejects(runD365Scan({ ...creds, orgUrl }, { fetch }), /org URL/)
  }
  assert.equal(called, false, 'no request, not even the token request, for a bad URL')
})
