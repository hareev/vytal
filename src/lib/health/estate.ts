// ─── CRM estate from scan history ────────────────────────────────────────────
//
// Pure function, no database access, so it can be tested on plain rows. The
// estate is every CRM org that has been scanned, with its latest scan and the
// scores of its recent scans.

import type { CRMPlatform, EstateOrg, ScanSource } from '../../types/health';

export interface ScanRow {
  id: string;
  platform: string;
  org_name: string;
  crm_org_id: string | null;
  org_url: string | null;
  overall_score: number | null;
  dimension_scores: unknown;
  issue_count: number;
  critical_count: number;
  checks_measured: number | null;
  checks_total: number | null;
  source: string;
  created_at: Date | string;
}

const HISTORY_POINTS = 12;

/** The key that identifies one CRM org across scans. */
export function orgKey(platform: string, crmOrgId: string | null, orgName: string): string {
  return `${platform}:${crmOrgId ?? `name:${orgName}`}`;
}

/** Group scans by CRM org. Rows can come in any order. Orgs are sorted by score, lowest first. */
export function buildEstate(rows: ScanRow[]): EstateOrg[] {
  const groups = new Map<string, ScanRow[]>();
  for (const r of rows) {
    const key = orgKey(r.platform, r.crm_org_id, r.org_name);
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }

  const iso = (d: Date | string) => (d instanceof Date ? d.toISOString() : new Date(d).toISOString());
  const orgs: EstateOrg[] = [];
  for (const [key, list] of groups) {
    list.sort((a, b) => iso(a.created_at).localeCompare(iso(b.created_at)));
    const latest = list[list.length - 1];
    orgs.push({
      key,
      platform: latest.platform as CRMPlatform,
      orgName: latest.org_name,
      orgUrl: latest.org_url,
      crmOrgId: latest.crm_org_id,
      latestScanId: latest.id,
      scannedAt: iso(latest.created_at),
      source: latest.source as ScanSource,
      overallScore: latest.overall_score,
      dimensionScores: (latest.dimension_scores ?? {}) as EstateOrg['dimensionScores'],
      issueCount: latest.issue_count,
      criticalCount: latest.critical_count,
      checksMeasured: latest.checks_measured,
      checksTotal: latest.checks_total,
      history: list.slice(-HISTORY_POINTS).map(r => ({ scanId: r.id, scannedAt: iso(r.created_at), overallScore: r.overall_score })),
    });
  }
  // Lowest score first, so the orgs that need attention lead; unscored orgs last.
  return orgs.sort((a, b) => (a.overallScore ?? 101) - (b.overallScore ?? 101) || a.orgName.localeCompare(b.orgName));
}
