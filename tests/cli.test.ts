import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs, buildEvidenceFile, writeReport, type EvidenceFile } from '../cli/vytal'
import { loadEvidenceFile } from '../core/evidence'
import { buildHealthReportHtml } from '../core/report/healthReport'
import { scoreHealthPayload } from '../core/scoring/engine'
import type { RawHealthPayload } from '../core/types'

test('parses scan and report commands, with D365 settings from the environment', () => {
  const env = { D365_ORG_URL: 'https://x.crm.dynamics.com', D365_TENANT_ID: 't', D365_CLIENT_ID: 'c' }
  const a = parseArgs(['scan', 'd365', '--report'], env)
  assert.equal(a.command, 'scan')
  assert.equal(a.platform, 'dynamics365')
  assert.equal(a.orgUrl, 'https://x.crm.dynamics.com')
  assert.equal(a.report, true)
  assert.equal(parseArgs(['scan', 'd365', '--org-url=https://y'], env).orgUrl, 'https://y')

  const r = parseArgs(['report', 'file.json', '--out', 'reports'])
  assert.equal(r.command, 'report')
  assert.equal(r.file, 'file.json')
  assert.equal(r.out, 'reports')

  // The hosted-app commands are gone; they no longer parse as commands.
  assert.equal(parseArgs(['push', 'file.json']).command, undefined)
  assert.equal(parseArgs(['login']).command, undefined)
  assert.equal(parseArgs(['scan', 'salesforce', '--push']).help, true)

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

test('the evidence file carries the scan and its evidence, but no credentials', () => {
  const file = sampleFile()
  assert.equal(file.tool, 'vytal')
  assert.equal(file.platform, 'dynamics365')
  assert.equal(file.org.id, 'org-9')
  assert.equal(file.evidence.length, 1)
  assert.ok(!/"(clientSecret|client_secret|password|accessToken|access_token|token)"\s*:/i.test(JSON.stringify(file)), 'no credential fields')
})

test('an evidence file round-trips through loadEvidenceFile into an HTML report', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vytal-cli-'))
  try {
    const original = sampleFile()
    const { scored, diagnosis } = loadEvidenceFile(JSON.parse(JSON.stringify(original)))
    assert.equal(scored.overallScore, original.scored.overallScore)
    assert.equal(scored.scanEvidence?.evidence.length, 1)
    assert.equal(diagnosis, null)
    const path = await writeReport(scored, diagnosis, join(dir, 'nested'))
    assert.match(path, /vytal-health-report-contoso-\d{4}-\d{2}-\d{2}\.html$/)
    const html = await readFile(path, 'utf8')
    assert.match(html, /^<!DOCTYPE html>/i)
    assert.match(html, /Contoso/)
    assert.match(html, /Dynamics 365/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('a tampered evidence file cannot inject HTML into the report', () => {
  const file = JSON.parse(JSON.stringify(sampleFile()))
  // Scores and issues in the file are ignored: the report re-scores the measured values.
  file.scored.overallScore = '<img src=x onerror=alert(1)>'
  file.scored.dimensions.schema.issues = [{ id: 'x', severity: '"><script>alert(1)</script>', dimension: 'schema', title: '<script>alert(2)</script>', description: '' }]
  file.scored.raw.connection.orgName = '<script>alert(3)</script>'
  file.diagnosis = {
    summary: '<script>alert(4)</script>', riskLevel: 'watch', generatedAt: '2026-12-01T00:00:00Z',
    recommendations: [{ rank: 1, title: '<b onmouseover=alert(5)>x</b>', rationale: 'r', effort: 'low', impact: 'high', dimension: 'security' }],
  }
  const { scored, diagnosis } = loadEvidenceFile(file)
  const html = buildHealthReportHtml(scored, diagnosis)
  assert.doesNotMatch(html, /<script>alert|<img src=x|<b onmouseover/)
  assert.match(html, /&lt;script&gt;alert\(3\)/)
  assert.match(html, /&lt;script&gt;alert\(4\)/)

  // Measured values must be numbers, flags booleans, the platform a known one.
  const bad = JSON.parse(JSON.stringify(sampleFile()))
  bad.scored.raw.schema.totalEntities = '<svg onload=alert(1)>'
  assert.throws(() => loadEvidenceFile(bad), /schema\.totalEntities/)
  const badPlatform = JSON.parse(JSON.stringify(sampleFile()))
  badPlatform.scored.raw.connection.platform = 'evil'
  assert.throws(() => loadEvidenceFile(badPlatform), /platform/)
  const badDiagnosis = JSON.parse(JSON.stringify(sampleFile()))
  badDiagnosis.diagnosis = { summary: 'x', riskLevel: 'meh', recommendations: [], generatedAt: 'now' }
  assert.throws(() => loadEvidenceFile(badDiagnosis))
})

test('parses --diagnose and the hubspot platform', () => {
  const a = parseArgs(['scan', 'hubspot', '--diagnose', '--report'])
  assert.equal(a.platform, 'hubspot')
  assert.equal(a.diagnose, true)
  assert.equal(parseArgs(['scan', 'hs']).platform, 'hubspot')
  assert.equal(parseArgs(['report', 'f.json', '--diagnose']).diagnose, true)
  assert.equal(parseArgs(['scan', 'salesforce']).diagnose, false)
})
