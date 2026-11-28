// ─── Demo estate: mock CRM data, real scan results ──────────────────────────
//
// For demo (mock) mode. Each demo org is mock CRM data served through a mock
// `fetch`; everything shown is computed by the code a real deployment runs:
//
//   mock org data → core/d365 or core/salesforce scan → scoring engine
//                 → stored scan (as `vytal scan --push` stores it) → estate
//
// No metric, issue, evidence line or "not measured" reason is written by
// hand. The AI diagnosis is the one thing left out: it is Claude's output,
// generated on the server when a scan is pushed, and demo mode calls no API.

import { runD365Scan } from '../../../../core/d365/run'
import { SalesforceClient } from '../../../../core/salesforce/client'
import { scanSalesforceOrg } from '../../../../core/salesforce/scan'
import { scoreHealthPayload } from '@/lib/scoring/engine'
import { buildEstate, type ScanRow } from '@/lib/health/estate'
import { toStoredScan } from '@/lib/health/storedScan'
import type { EstateOrg, StoredScan } from '@/types/health'
import { mockD365Fetch, type MockD365Tenant } from './mockDataverse'
import { mockSalesforceFetch, type MockSfOrg } from './mockSalesforce'
import { contosoSales, contosoSalesUat, contosoService, fabrikamEu } from './orgs'

type Spec =
  | { kind: 'd365'; scans: number; latestDaysAgo: number; build: (t: number, now: Date) => MockD365Tenant }
  | { kind: 'salesforce'; scans: number; latestDaysAgo: number; build: (t: number, now: Date) => MockSfOrg }

export const DEMO_ORGS: Spec[] = [
  { kind: 'd365', scans: 6, latestDaysAgo: 1, build: contosoService },
  { kind: 'salesforce', scans: 6, latestDaysAgo: 2, build: contosoSales },
  { kind: 'salesforce', scans: 2, latestDaysAgo: 3, build: contosoSalesUat },
  { kind: 'd365', scans: 5, latestDaysAgo: 4, build: fabrikamEu },
]

const DAY = 86400000

/** Run the real scan against one week's mock data, exactly as the CLI would. */
export async function scanDemoOrg(spec: Spec, t: number, at: Date): Promise<StoredScan> {
  let result: { raw: StoredScan['scored']['raw']; evidence: NonNullable<StoredScan['scored']['scanEvidence']>['evidence']; notMeasured: Array<{ metric: string; reason: string }>; extras?: unknown }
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
  const scored = { ...scoreHealthPayload(result.raw), scannedAt: at }
  return toStoredScan(scored, { evidence: result.evidence, notMeasured: result.notMeasured }, (result.extras ?? null) as Record<string, unknown> | null, 'demo')
}

interface DemoScan { id: string; row: ScanRow; stored: StoredScan }

async function buildDemoScans(now: Date): Promise<DemoScan[]> {
  const out: DemoScan[] = []
  for (const [orgIndex, spec] of DEMO_ORGS.entries()) {
    for (let i = 0; i < spec.scans; i++) {
      const t = spec.scans === 1 ? 1 : i / (spec.scans - 1)
      const at = new Date(now.getTime() - (spec.latestDaysAgo + (spec.scans - 1 - i) * 7) * DAY)
      at.setUTCHours(6 + orgIndex, 15, 0, 0)
      const stored = await scanDemoOrg(spec, t, at)
      const s = stored.scored
      const issues = Object.values(s.dimensions).flatMap(d => d.issues)
      const id = `demo-${orgIndex + 1}-${i + 1}`
      out.push({
        id,
        stored,
        row: {
          id,
          platform: s.connection.platform,
          org_name: s.connection.orgName,
          crm_org_id: s.connection.id,
          org_url: s.connection.orgUrl,
          overall_score: s.overallScore,
          dimension_scores: Object.fromEntries(Object.entries(s.dimensions).map(([k, d]) => [k, d.score])),
          issue_count: issues.length,
          critical_count: issues.filter(x => x.severity === 'critical').length,
          checks_measured: s.checksMeasured,
          checks_total: s.checksTotal,
          source: 'demo',
          created_at: at,
        },
      })
    }
  }
  return out
}

let cache: { day: number; scans: Promise<DemoScan[]> } | null = null

function demoScans(now = new Date()): Promise<DemoScan[]> {
  const day = Math.floor(now.getTime() / DAY)
  if (!cache || cache.day !== day) cache = { day, scans: buildDemoScans(now) }
  return cache.scans
}

export async function loadDemoEstate(now?: Date): Promise<EstateOrg[]> {
  return buildEstate((await demoScans(now)).map(s => s.row))
}

export async function loadDemoScan(id: string, now?: Date): Promise<StoredScan | null> {
  return (await demoScans(now)).find(s => s.id === id)?.stored ?? null
}
