// ─── Demo orgs: mock CRM data, real scan results ────────────────────────────
//
// Each demo org is mock CRM data served through a mock `fetch`. Scanning one
// runs the same code a real scan runs:
//
//   mock org data → core/d365 or core/salesforce scan → scoring engine
//
// No metric, issue, evidence line or "not measured" reason is written by
// hand. `t` (0 to 1) moves an org through its story, e.g. a release that adds
// flow loops, so tests can compare scans over time.

import { runD365Scan } from '../../../core/d365/run'
import { SalesforceClient } from '../../../core/salesforce/client'
import { scanSalesforceOrg } from '../../../core/salesforce/scan'
import { scoreHealthPayload } from '../../../core/scoring/engine'
import type { ScoredHealthPayload } from '../../../core/types'
import { mockD365Fetch, type MockD365Tenant } from './mockDataverse'
import { mockSalesforceFetch, type MockSfOrg } from './mockSalesforce'
import { contosoSales, contosoSalesUat, contosoService, fabrikamEu } from './orgs'

export type DemoOrgSpec =
  | { kind: 'd365'; build: (t: number, now: Date) => MockD365Tenant }
  | { kind: 'salesforce'; build: (t: number, now: Date) => MockSfOrg }

export const DEMO_ORGS: DemoOrgSpec[] = [
  { kind: 'd365', build: contosoService },
  { kind: 'salesforce', build: contosoSales },
  { kind: 'salesforce', build: contosoSalesUat },
  { kind: 'd365', build: fabrikamEu },
]

export interface DemoScan {
  scored: ScoredHealthPayload
  extras: Record<string, unknown> | null
}

/** Run the real scan against one point in a demo org's mock data, as the CLI would. */
export async function scanDemoOrg(spec: DemoOrgSpec, t: number, at: Date): Promise<DemoScan> {
  let result: { raw: ScoredHealthPayload['raw']; evidence: NonNullable<ScoredHealthPayload['scanEvidence']>['evidence']; notMeasured: Array<{ metric: string; reason: string }>; extras?: unknown }
  if (spec.kind === 'd365') {
    const tenant = spec.build(t, at)
    result = await runD365Scan(
      { orgUrl: tenant.url, tenantId: 'demo-tenant', clientId: 'demo-app-registration', clientSecret: 'demo-only' },
      { fetch: mockD365Fetch(tenant), now: at },
    )
  } else {
    const org = spec.build(t, at)
    result = await scanSalesforceOrg(new SalesforceClient({ instanceUrl: org.instanceUrl, accessToken: 'demo-only', fetch: mockSalesforceFetch(org) }), at)
  }
  const scored: ScoredHealthPayload = {
    ...scoreHealthPayload(result.raw),
    scannedAt: at,
    scanEvidence: { evidence: result.evidence, notMeasured: result.notMeasured },
  }
  return { scored, extras: (result.extras ?? null) as Record<string, unknown> | null }
}
