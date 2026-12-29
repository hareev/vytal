import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEMO_ORGS, scanDemoOrg } from './fixtures/demo/demoOrgs'
import { contosoService } from './fixtures/demo/orgs'
import { analyseFlows } from '../core/d365/analysis'
import { scoreHealthPayload } from '../core/scoring/engine'

const AT = new Date('2026-11-27T06:15:00Z')

test('demo results are what the scan code computes, not hand-written values', async () => {
  for (const spec of DEMO_ORGS) {
    const { scored } = await scanDemoOrg(spec, 1, AT)
    // The score is the engine's score of the scan's raw payload.
    assert.equal(scored.overallScore, scoreHealthPayload(scored.raw).overallScore)
    // Evidence names the real requests the scans send.
    const sources = scored.scanEvidence!.evidence.map(e => e.source).join('\n')
    assert.match(sources, spec.kind === 'd365' ? /GET \/EntityDefinitions/ : /describeGlobal|FlowDefinitionView/)
    assert.doesNotMatch(sources, /synthetic|demo value/i)
  }
})

test('running a scan twice on the same mock data gives the same result', async () => {
  const a = await scanDemoOrg(DEMO_ORGS[0], 1, AT)
  const b = await scanDemoOrg(DEMO_ORGS[0], 1, AT)
  assert.deepEqual(a.scored.raw, b.scored.raw)
})

test('flow loops in the demo come from the flow definitions, found by the real analysis', async () => {
  const tenant = contosoService(1, AT)
  const sets = new Map(tenant.entities.map(e => [e.entitySet, e.logicalName]))
  const loops = analyseFlows(tenant.flows.filter(f => f.active && f.category === 5), sets).cycles
  const scan = await scanDemoOrg(DEMO_ORGS[0], 1, AT)
  assert.equal(scan.scored.raw.automation.circularDependencies, loops.length)
  assert.ok(loops.length > 0)
  const early = await scanDemoOrg(DEMO_ORGS[0], 0, AT)
  assert.equal(early.scored.raw.automation.circularDependencies, 0, 'no loops before the release')
})

test('not measured comes from the scans themselves', async () => {
  const uat = await scanDemoOrg(DEMO_ORGS[2], 1, AT)
  assert.equal(uat.scored.dimensions.processFit.score, null)
  assert.match(uat.scored.scanEvidence!.notMeasured.find(n => n.metric === 'processFit.closedDealsAnalysed')!.reason, /Only \d+ closed deals/)

  const fabrikam = await scanDemoOrg(DEMO_ORGS[3], 1, AT)
  const nm = fabrikam.scored.scanEvidence!.notMeasured
  assert.match(nm.find(n => n.metric === 'security.dormantAdmins')!.reason, /AADSTS65001/)
  assert.match(nm.find(n => n.metric === 'adoption.monthlyActiveUsers')!.reason, /user access auditing/)
})
