import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEMO_ORGS, loadDemoEstate, loadDemoScan, scanDemoOrg } from '../src/lib/health/demo/demoEstate'
import { contosoService } from '../src/lib/health/demo/orgs'
import { analyseFlows } from '../core/d365/analysis'
import { scoreHealthPayload } from '../src/lib/scoring/engine'

const NOW = new Date('2026-11-28T12:00:00Z')

test('the demo estate is four orgs with weekly history, weakest first', async () => {
  const estate = await loadDemoEstate(NOW)
  assert.equal(estate.length, 4)
  const scores = estate.map(o => o.overallScore ?? 101)
  assert.deepEqual(scores, [...scores].sort((a, b) => a - b))
  assert.deepEqual(estate.map(o => o.history.length).sort(), [2, 5, 6, 6])
  for (const o of estate) assert.equal(o.latestScanId, o.history[o.history.length - 1].scanId)
})

test('demo results are what the scan code computes, not hand-written values', async () => {
  const estate = await loadDemoEstate(NOW)
  for (const org of estate) {
    const scan = (await loadDemoScan(org.latestScanId, NOW))!
    // The stored score is the engine's score of the scan's raw payload.
    assert.equal(scan.scored.overallScore, scoreHealthPayload(scan.scored.raw).overallScore)
    // Evidence names the real requests the scans send.
    const sources = scan.scored.scanEvidence!.evidence.map(e => e.source).join('\n')
    assert.match(sources, org.platform === 'dynamics365' ? /GET \/EntityDefinitions/ : /describeGlobal|FlowDefinitionView/)
    assert.doesNotMatch(sources, /synthetic|demo value/i)
    // No made-up AI text.
    assert.equal(scan.diagnosis, null)
  }
})

test('running a scan twice on the same mock data gives the same result', async () => {
  const at = new Date('2026-11-27T06:15:00Z')
  const a = await scanDemoOrg(DEMO_ORGS[0], 1, at)
  const b = await scanDemoOrg(DEMO_ORGS[0], 1, at)
  assert.deepEqual(a.scored.raw, b.scored.raw)
})

test('flow loops in the demo come from the flow definitions, found by the real analysis', async () => {
  const at = new Date('2026-11-27T06:15:00Z')
  const tenant = contosoService(1, at)
  const sets = new Map(tenant.entities.map(e => [e.entitySet, e.logicalName]))
  const loops = analyseFlows(tenant.flows.filter(f => f.active && f.category === 5), sets).cycles
  const scan = await scanDemoOrg(DEMO_ORGS[0], 1, at)
  assert.equal(scan.scored.raw.automation.circularDependencies, loops.length)
  assert.ok(loops.length > 0)
  const early = await scanDemoOrg(DEMO_ORGS[0], 0, at)
  assert.equal(early.scored.raw.automation.circularDependencies, 0, 'no loops before the release')
})

test('not measured comes from the scans themselves', async () => {
  const estate = await loadDemoEstate(NOW)
  const uat = (await loadDemoScan(estate.find(o => o.orgName.includes('UAT'))!.latestScanId, NOW))!
  assert.equal(uat.scored.dimensions.processFit.score, null)
  assert.match(uat.scored.scanEvidence!.notMeasured.find(n => n.metric === 'processFit.closedDealsAnalysed')!.reason, /Only \d+ closed deals/)

  const fabrikam = (await loadDemoScan(estate.find(o => o.orgName === 'Fabrikam EU')!.latestScanId, NOW))!
  const nm = fabrikam.scored.scanEvidence!.notMeasured
  assert.match(nm.find(n => n.metric === 'security.dormantAdmins')!.reason, /AADSTS65001/)
  assert.match(nm.find(n => n.metric === 'adoption.monthlyActiveUsers')!.reason, /user access auditing/)
})
