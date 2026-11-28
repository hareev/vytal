// ─── Platform identity ────────────────────────────────────────────────────────

export type CRMPlatform = 'dynamics365' | 'salesforce' | 'hubspot' | 'zoho' | 'sugarcrm' | 'pega' | 'freshsales' | 'pipedrive' | 'custom'

export interface OrgConnection {
  id: string
  platform: CRMPlatform
  orgName: string
  orgUrl: string
  connectedAt: Date
  lastScannedAt?: Date
}

// ─── Raw payload — adapters produce this ─────────────────────────────────────
//
// Every metric is `Measured<T>`: the real value, or `null` when the adapter did
// not (or could not) measure it. Never send 0 or false as a stand-in for
// "unknown" — the scoring engine reads 0 as healthy, which produces a score
// the org has not earned. Unmeasured checks are skipped and reported as such.

export type Measured<T> = T | null

export interface RawHealthPayload {
  connection: OrgConnection

  schema: {
    totalEntities: Measured<number>
    customEntities: Measured<number>
    unusedEntities: Measured<number>
    totalFields: Measured<number>
    unusedFields: Measured<number>
    deprecatedObjects: Measured<number>
    namingViolations: Measured<number>
  }

  automation: {
    totalFlows: Measured<number>
    activeFlows: Measured<number>
    inactiveFlows: Measured<number>
    circularDependencies: Measured<number>
    maxNestingDepth: Measured<number>
    flowsWithoutErrorHandling: Measured<number>
    deprecatedApiCalls: Measured<number>
  }

  dataQuality: {
    totalRecordsSampled: Measured<number>
    duplicateCount: Measured<number>
    incompleteRequiredFields: Measured<number> // percentage 0-100
    staleRecords30d: Measured<number>
    staleRecords90d: Measured<number>
    staleRecords180d: Measured<number>
  }

  security: {
    totalUsers: Measured<number>
    adminUsers: Measured<number>
    dormantAdmins: Measured<number>          // admins with no login in 90d
    usersWithoutMFA: Measured<number>
    rolesWithExcessivePrivilege: Measured<number>
    auditLogEnabled: Measured<boolean>
  }

  adoption: {
    monthlyActiveUsers: Measured<number>
    totalLicensedUsers: Measured<number>
    featureUtilisationPct: Measured<number>  // 0-100
    automationsPerActiveUser: Measured<number>
    recentCustomisations30d: Measured<number>
  }

  // Process fit: does the process as built match how records actually move?
  // Read from record history, not configuration. Optional so connectors that
  // cannot read it yet (Dynamics 365 today) can leave it out entirely; a
  // missing block scores as "not measured", never as healthy.
  processFit?: {
    closedDealsAnalysed: Measured<number>   // closed deals with stage history in the window
    wonDealsAnalysed: Measured<number>      // won deals with a real stage path (not created already closed)
    skippedStageDeals: Measured<number>     // won deals that missed a stage most won deals pass through
    backwardMoveDeals: Measured<number>     // deals that moved back to an earlier open stage
    createdClosedDeals: Measured<number>    // deals whose first recorded stage was already closed
  }
}

// ─── Scored payload — produced by the scoring engine ─────────────────────────

export interface DimensionScore {
  score: number | null  // 0–100, or null when none of the dimension's checks could be measured
  label: string
  issues: Issue[]
  checksMeasured: number
  checksTotal: number
  notMeasured: string[] // names of checks skipped because their inputs were not measured
}

export interface ScoredHealthPayload {
  connection: OrgConnection
  overallScore: number | null  // weighted over measured dimensions only; null if nothing was measured
  checksMeasured: number
  checksTotal: number
  raw: RawHealthPayload        // the measured values behind the score (null = not measured)
  trend?: number      // delta from last scan (positive = improving)
  /** Where each measured value came from, when the scan recorded it (server-side scans). */
  scanEvidence?: ScanEvidence
  dimensions: {
    schema: DimensionScore
    automation: DimensionScore
    dataQuality: DimensionScore
    security: DimensionScore
    adoption: DimensionScore
    processFit: DimensionScore
  }
  scannedAt: Date
}

// Evidence a scan can return alongside its payload: the request behind each
// metric, sample record IDs, and why a metric was not measured.
export interface ScanEvidence {
  evidence: Array<{ metric: string; value: number | boolean | null; source: string; note?: string; sampleIds?: string[] }>
  notMeasured: Array<{ metric: string; reason: string }>
}

// ─── Issues ───────────────────────────────────────────────────────────────────

export type IssueSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info'

export interface Issue {
  id: string
  severity: IssueSeverity
  dimension: keyof ScoredHealthPayload['dimensions']
  title: string
  description: string
  affectedCount?: number
  remediationHint?: string
}

// ─── AI Diagnosis ─────────────────────────────────────────────────────────────

export interface AIRecommendation {
  rank: number
  title: string
  rationale: string
  effort: 'low' | 'medium' | 'high'
  impact: 'low' | 'medium' | 'high'
  dimension: keyof ScoredHealthPayload['dimensions']
}

export interface AIDiagnosis {
  summary: string
  recommendations: AIRecommendation[]
  riskLevel: 'healthy' | 'watch' | 'attention' | 'critical'
  generatedAt: Date
}

// ─── Stored scans and the CRM estate ─────────────────────────────────────────
//
// Developers run scans from the CLI and push them to the API; the app shows
// them. A stored scan is the scored payload (with its evidence) plus the AI
// diagnosis. After a JSON round trip its dates are ISO strings; the app
// revives them before use.

export type ScanSource = 'cli' | 'app' | 'demo'

export interface StoredScan {
  version: 1
  source: ScanSource
  scored: ScoredHealthPayload
  diagnosis: AIDiagnosis | null
  /** Platform-specific readings shown but not scored, e.g. Salesforce limits. */
  extras?: Record<string, unknown> | null
}

export interface EstateScanPoint {
  scanId: string
  scannedAt: string
  overallScore: number | null
}

/** One CRM org in the estate: its latest scan plus recent score history. */
export interface EstateOrg {
  /** Stable key for the org: platform plus CRM org ID (or name when no ID). */
  key: string
  platform: CRMPlatform
  orgName: string
  orgUrl: string | null
  crmOrgId: string | null
  latestScanId: string
  scannedAt: string
  source: ScanSource
  overallScore: number | null
  dimensionScores: Partial<Record<keyof ScoredHealthPayload['dimensions'], number | null>>
  issueCount: number
  criticalCount: number
  checksMeasured: number | null
  checksTotal: number | null
  /** Oldest first, up to the last 12 scans. */
  history: EstateScanPoint[]
}
