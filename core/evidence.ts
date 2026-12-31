// ─── Reading an evidence file back ───────────────────────────────────────────
//
// `vytal report <file>` builds HTML from a file that may have come from
// someone else, so nothing in it is trusted as-is. The measured values are
// validated (numbers are finite non-negative numbers, flags are booleans) and
// re-scored with the current engine, so every score, issue title and fix in
// the report comes from this code, not from the file. A stored AI diagnosis is
// validated against its schema; the report escapes all text it shows.

import { z } from 'zod'
import { reviveDiagnosis } from './ai/healthDiagnosis'
import { scoreHealthPayload } from './scoring/engine'
import type { AIDiagnosis, CRMPlatform, RawHealthPayload, ScanEvidence, ScoredHealthPayload } from './types'

const PLATFORMS = ['dynamics365', 'salesforce', 'hubspot', 'zoho', 'sugarcrm', 'pega', 'freshsales', 'pipedrive', 'custom'] as const satisfies readonly CRMPlatform[]

const count = z.number().finite().min(0).nullable()
const flag = z.boolean().nullable()
const text = (max: number) => z.string().max(max)

const rawSchema = z.object({
  connection: z.object({
    id: text(200),
    platform: z.enum(PLATFORMS),
    orgName: text(300),
    orgUrl: text(500),
    connectedAt: z.string(),
  }),
  schema: z.object({
    totalEntities: count, customEntities: count, unusedEntities: count, totalFields: count,
    unusedFields: count, deprecatedObjects: count, namingViolations: count,
  }),
  automation: z.object({
    totalFlows: count, activeFlows: count, inactiveFlows: count, circularDependencies: count,
    maxNestingDepth: count, flowsWithoutErrorHandling: count, deprecatedApiCalls: count,
  }),
  dataQuality: z.object({
    totalRecordsSampled: count, duplicateCount: count, incompleteRequiredFields: count,
    staleRecords30d: count, staleRecords90d: count, staleRecords180d: count,
  }),
  security: z.object({
    totalUsers: count, adminUsers: count, dormantAdmins: count, usersWithoutMFA: count,
    rolesWithExcessivePrivilege: count, auditLogEnabled: flag,
  }),
  adoption: z.object({
    monthlyActiveUsers: count, totalLicensedUsers: count, featureUtilisationPct: count,
    automationsPerActiveUser: count, recentCustomisations30d: count,
  }),
  processFit: z.object({
    closedDealsAnalysed: count, wonDealsAnalysed: count, skippedStageDeals: count,
    backwardMoveDeals: count, createdClosedDeals: count,
  }).optional(),
})

const evidenceSchema = z.array(z.object({
  metric: text(200),
  value: z.union([z.number().finite(), z.boolean(), z.null()]),
  source: text(2000),
  note: text(2000).optional(),
  sampleIds: z.array(text(100)).max(20).optional(),
})).max(1000)

const notMeasuredSchema = z.array(z.object({ metric: text(200), reason: text(2000) })).max(1000)

const evidenceFileSchema = z.object({
  tool: z.literal('vytal'),
  scannedAt: z.string().refine(s => !Number.isNaN(Date.parse(s)), 'not a date'),
  scored: z.object({ raw: rawSchema }),
  evidence: evidenceSchema,
  notMeasured: notMeasuredSchema,
  diagnosis: z.unknown().optional(),
})

export interface LoadedEvidence {
  scored: ScoredHealthPayload
  diagnosis: AIDiagnosis | null
}

/** Validate an evidence file and re-score it. Throws with a short reason if it does not validate. */
export function loadEvidenceFile(json: unknown): LoadedEvidence {
  const result = evidenceFileSchema.safeParse(json)
  if (!result.success) {
    const first = result.error.issues[0]
    throw new Error(`Not a valid Vytal evidence file (${first ? `${first.path.join('.') || 'file'}: ${first.message}` : 'unknown error'}).`)
  }
  const file = result.data
  const raw = {
    ...file.scored.raw,
    connection: { ...file.scored.raw.connection, connectedAt: new Date(file.scored.raw.connection.connectedAt) },
  } as RawHealthPayload
  const scanEvidence: ScanEvidence = { evidence: file.evidence, notMeasured: file.notMeasured }
  const scored: ScoredHealthPayload = { ...scoreHealthPayload(raw), scannedAt: new Date(file.scannedAt), scanEvidence }
  const diagnosis = file.diagnosis == null ? null : reviveDiagnosis(file.diagnosis)
  return { scored, diagnosis }
}
