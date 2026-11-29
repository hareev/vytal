import type { ScanEvidence, ScanSource, ScoredHealthPayload, StoredScan } from '../../types/health'

// The stored form of a scan: what the CLI pushes and what the app reads. Kept
// free of browser and Node APIs so the CLI, the server and the demo share it.

export function toStoredScan(
  scored: ScoredHealthPayload,
  evidence: ScanEvidence,
  extras: Record<string, unknown> | null,
  source: ScanSource,
): StoredScan {
  return {
    version: 1,
    source,
    scored: { ...scored, scanEvidence: evidence },
    diagnosis: null,
    extras,
  }
}
