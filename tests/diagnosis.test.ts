import { test } from 'node:test'
import assert from 'node:assert/strict'
import type Anthropic from '@anthropic-ai/sdk'
import { generateHealthDiagnosis, DEFAULT_DIAGNOSIS_MODEL } from '../core/ai/healthDiagnosis'
import { scoreHealthPayload } from '../core/scoring/engine'
import type { RawHealthPayload } from '../core/types'

const raw: RawHealthPayload = {
  connection: { id: '00D000000000001', platform: 'salesforce', orgName: 'Acme Secret Project', orgUrl: 'https://acme-secret.my.salesforce.com', connectedAt: new Date('2026-12-01T00:00:00Z') },
  schema: { totalEntities: 300, customEntities: 200, unusedEntities: 4, totalFields: null, unusedFields: null, deprecatedObjects: null, namingViolations: 12 },
  automation: { totalFlows: 40, activeFlows: 30, inactiveFlows: 10, circularDependencies: null, maxNestingDepth: null, flowsWithoutErrorHandling: null, deprecatedApiCalls: 2 },
  dataQuality: { totalRecordsSampled: null, duplicateCount: null, incompleteRequiredFields: null, staleRecords30d: null, staleRecords90d: null, staleRecords180d: null },
  security: { totalUsers: 100, adminUsers: 12, dormantAdmins: 2, usersWithoutMFA: null, rolesWithExcessivePrivilege: null, auditLogEnabled: false },
  adoption: { monthlyActiveUsers: 50, totalLicensedUsers: 90, featureUtilisationPct: null, automationsPerActiveUser: null, recentCustomisations30d: null },
}

type Params = Record<string, unknown> & { messages: Array<{ content: string }>; model: string }

function fakeClient(response: Record<string, unknown>) {
  const calls: Params[] = []
  const client = { beta: { messages: { parse: async (params: Params) => { calls.push(params); return response } } } }
  return { client: client as unknown as Anthropic, calls }
}

const good = {
  stop_reason: 'end_turn',
  parsed_output: {
    summary: 'Two dormant admins and no field history.',
    riskLevel: 'attention',
    recommendations: [
      { title: 'Disable dormant admins', rationale: 'Standing attack surface.', effort: 'low', impact: 'high', dimension: 'security' },
      { title: 'Migrate Process Builder', rationale: 'Retired.', effort: 'medium', impact: 'medium', dimension: 'automation' },
    ],
  },
}

test('the diagnosis request carries scores and issue text, never the org name, URL or ID', async () => {
  const { client, calls } = fakeClient(good)
  const d = await generateHealthDiagnosis(scoreHealthPayload(raw), { client })
  assert.equal(d.riskLevel, 'attention')
  assert.deepEqual(d.recommendations.map(r => r.rank), [1, 2])
  assert.ok(d.generatedAt instanceof Date)

  const sent = JSON.stringify(calls[0])
  assert.doesNotMatch(sent, /Acme Secret Project|acme-secret|00D000000000001/)
  assert.match(calls[0].messages[0].content, /dormant admin/i)
  assert.match(calls[0].messages[0].content, /not measured/i)
  // Default model, with the server-side refusal fallback opted in.
  assert.equal(calls[0].model, DEFAULT_DIAGNOSIS_MODEL)
  assert.equal(calls[0].fallbacks, 'default')
  assert.deepEqual(calls[0].betas, ['server-side-fallback-2026-07-01'])
})

test('a model without server-side fallbacks gets no fallbacks parameter', async () => {
  const { client, calls } = fakeClient(good)
  await generateHealthDiagnosis(scoreHealthPayload(raw), { client, model: 'claude-haiku-5-5' })
  assert.equal(calls[0].fallbacks, undefined)
  assert.equal(calls[0].betas, undefined)
})

test('refusals, cut-off answers and empty answers are errors, not diagnoses', async () => {
  const scored = scoreHealthPayload(raw)
  await assert.rejects(generateHealthDiagnosis(scored, { client: fakeClient({ stop_reason: 'refusal', parsed_output: null }).client }), /declined/)
  await assert.rejects(generateHealthDiagnosis(scored, { client: fakeClient({ stop_reason: 'max_tokens', parsed_output: null }).client }), /cut off/)
  await assert.rejects(generateHealthDiagnosis(scored, { client: fakeClient({ stop_reason: 'end_turn', parsed_output: null }).client }), /unexpected format/)
  const none = { stop_reason: 'end_turn', parsed_output: { ...good.parsed_output, recommendations: [] } }
  await assert.rejects(generateHealthDiagnosis(scored, { client: fakeClient(none).client }), /unexpected format/)
})
