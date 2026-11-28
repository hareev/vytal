import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs, buildEvidenceFile } from '../cli/vytal'
import { buildPushBody, loadConfig, saveConfig, clearConfig, pushScan, type EvidenceFile } from '../cli/push'
import { buildEstate, type ScanRow } from '../src/lib/health/estate'
import { scoreHealthPayload } from '../src/lib/scoring/engine'
import type { RawHealthPayload } from '../src/types/health'

test('parses d365, push and login commands, with D365 settings from the environment', () => {
  const env = { D365_ORG_URL: 'https://x.crm.dynamics.com', D365_TENANT_ID: 't', D365_CLIENT_ID: 'c' }
  const a = parseArgs(['scan', 'd365', '--push', '--no-diagnose'], env)
  assert.equal(a.platform, 'dynamics365')
  assert.equal(a.orgUrl, 'https://x.crm.dynamics.com')
  assert.equal(a.push, true)
  assert.equal(a.diagnose, false)
  assert.equal(parseArgs(['scan', 'd365', '--org-url=https://y'], env).orgUrl, 'https://y')

  const p = parseArgs(['push', 'file.json'])
  assert.equal(p.command, 'push')
  assert.equal(p.file, 'file.json')

  const l = parseArgs(['login', '--api', 'https://vytal.example.com/api', '--email', 'dev@example.com'])
  assert.equal(l.command, 'login')
  assert.equal(l.api, 'https://vytal.example.com/api')
  assert.equal(l.email, 'dev@example.com')

  assert.equal(parseArgs(['scan', 'salesforce', '--bogus']).help, true)
  assert.equal(parseArgs([]).command, undefined)
})

function sampleFile(): EvidenceFile {
  const raw: RawHealthPayload = {
    connection: { id: 'org-9', platform: 'dynamics365', orgName: 'Contoso', orgUrl: 'https://contoso.crm.dynamics.com', connectedAt: new Date('2026-11-20T10:00:00Z') },
    schema: { totalEntities: 300, customEntities: 200, unusedEntities: 4, totalFields: null, unusedFields: null, deprecatedObjects: 2, namingViolations: 12 },
    automation: { totalFlows: 40, activeFlows: 35, inactiveFlows: 5, circularDependencies: 1, maxNestingDepth: 3, flowsWithoutErrorHandling: 6, deprecatedApiCalls: null },
    dataQuality: { totalRecordsSampled: 1000, duplicateCount: 80, incompleteRequiredFields: 12, staleRecords30d: 400, staleRecords90d: 300, staleRecords180d: 200 },
    security: { totalUsers: 100, adminUsers: 6, dormantAdmins: 1, usersWithoutMFA: 4, rolesWithExcessivePrivilege: null, auditLogEnabled: true },
    adoption: { monthlyActiveUsers: 70, totalLicensedUsers: 90, featureUtilisationPct: null, automationsPerActiveUser: 0.5, recentCustomisations30d: null },
  }
  const scored = scoreHealthPayload(raw)
  return buildEvidenceFile({ raw, evidence: [{ metric: 'schema.totalEntities', value: 300, source: 'GET /EntityDefinitions' }], notMeasured: [{ metric: 'schema.totalFields', reason: 'Not checked.' }] }, scored)
}

test('push body carries summary columns and the full scan with evidence, but no credentials', () => {
  const file = sampleFile()
  const body = buildPushBody(file, { diagnose: true })
  assert.equal(body.platform, 'dynamics365')
  assert.equal(body.crmOrgId, 'org-9')
  assert.equal(body.source, 'cli')
  assert.equal(body.overallScore, file.scored.overallScore)
  assert.equal(body.issueCount, Object.values(file.scored.dimensions).flatMap(d => d.issues).length)
  assert.ok(body.criticalCount >= 1)
  assert.equal(body.result.scored.scanEvidence?.evidence.length, 1)
  assert.equal(body.result.diagnosis, null)
  assert.equal(body.diagnose, true)
  assert.ok(!/"(clientSecret|client_secret|password|accessToken|access_token|token)"\s*:/i.test(JSON.stringify(body)), "no credential fields")
})

test('pushScan posts with the token and reports the previous score', async () => {
  let seen: { url: string; auth: string; body: { orgName: string } } | null = null
  const fetchFn = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    seen = { url, auth: init.headers.Authorization, body: JSON.parse(init.body!) }
    return { ok: true, status: 201, json: async () => ({ data: { id: 'scan-1' }, previous: { overall_score: 60 }, diagnosisError: null }) }
  }
  const r = await pushScan(sampleFile(), { apiUrl: 'https://api.example.com/api', token: 'jwt-test' }, { diagnose: false }, fetchFn)
  assert.deepEqual(r, { scanId: 'scan-1', previousScore: 60, diagnosisError: null })
  assert.equal(seen!.url, 'https://api.example.com/api/health/scans')
  assert.equal(seen!.auth, 'Bearer jwt-test')
  assert.equal(seen!.body.orgName, 'Contoso')

  const denied = async () => ({ ok: false, status: 401, json: async () => ({ error: 'Invalid or expired token' }) })
  await assert.rejects(pushScan(sampleFile(), { apiUrl: 'x', token: 'bad' }, { diagnose: false }, denied), /login/)
})

test('config is saved owner-only and environment variables override it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vytal-cli-'))
  const env = { VYTAL_CONFIG: join(dir, 'nested', 'config.json') }
  try {
    assert.equal(await loadConfig(env), null)
    const path = await saveConfig({ apiUrl: 'https://a.example.com/api', token: 't1', email: 'dev@example.com' }, env)
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    assert.equal(JSON.parse(await readFile(path, 'utf8')).token, 't1')
    assert.deepEqual(await loadConfig(env), { apiUrl: 'https://a.example.com/api', token: 't1', email: 'dev@example.com' })
    const over = await loadConfig({ ...env, VYTAL_TOKEN: 't2', VYTAL_API_URL: 'https://b.example.com/api/' })
    assert.equal(over?.token, 't2')
    assert.equal(over?.apiUrl, 'https://b.example.com/api')
    await clearConfig(env)
    assert.equal(await loadConfig(env), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('the estate groups scans per CRM org, keeps history in order and puts the weakest org first', () => {
  const row = (id: string, crmOrgId: string | null, name: string, score: number | null, day: number, platform = 'salesforce'): ScanRow => ({
    id, platform, org_name: name, crm_org_id: crmOrgId, org_url: null, overall_score: score, dimension_scores: { schema: score },
    issue_count: 3, critical_count: 1, checks_measured: 10, checks_total: 20, source: 'cli', created_at: new Date(Date.UTC(2026, 10, day)),
  })
  const estate = buildEstate([
    row('a3', '00D1', 'Contoso', 72, 20),
    row('a1', '00D1', 'Contoso', 60, 6),
    row('a2', '00D1', 'Contoso', 66, 13),
    row('b1', '00D2', 'Contoso', 55, 19), // sandbox with the same name: a separate org
    row('c1', null, 'Legacy', null, 18, 'dynamics365'),
  ])
  assert.deepEqual(estate.map(o => o.latestScanId), ['b1', 'a3', 'c1'])
  const prod = estate.find(o => o.crmOrgId === '00D1')!
  assert.deepEqual(prod.history.map(h => h.overallScore), [60, 66, 72])
  assert.equal(prod.scannedAt, '2026-11-20T00:00:00.000Z')
  assert.equal(estate.find(o => o.orgName === 'Legacy')!.key, 'dynamics365:name:Legacy')
})
