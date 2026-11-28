// ─── Push scans to the Vytal API ─────────────────────────────────────────────
//
// The CLI is where developers onboard CRM orgs and run scans; the app is where
// business and product people read the results. `--push` (or `vytal push
// <file>`) sends a scan to the API so it shows up in the app's CRM estate.
//
// What is sent: the scored payload, its evidence (queries, counts, setup names,
// record IDs) and platform extras. Never CRM credentials or record contents.
// The Vytal API token is stored in ~/.vytal/config.json with owner-only
// permissions, or read from VYTAL_TOKEN.

import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { CRMPlatform, ScoredHealthPayload, StoredScan } from '../src/types/health'
import { toStoredScan } from '../src/lib/health/storedScan'

export const DEFAULT_API_URL = 'http://localhost:3001/api'

/** An evidence file as the CLI writes it, for any platform. */
export interface EvidenceFile {
  tool: 'vytal'
  version: string
  platform: CRMPlatform
  org: { id: string; name: string; instanceUrl: string }
  scannedAt: string
  scored: ScoredHealthPayload
  evidence: Array<{ metric: string; value: number | boolean | null; source: string; note?: string; sampleIds?: string[] }>
  notMeasured: Array<{ metric: string; reason: string }>
  extras: Record<string, unknown> | null
}

export interface CliConfig {
  apiUrl: string
  token: string
  email?: string
}

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.VYTAL_CONFIG ?? join(homedir(), '.vytal', 'config.json')
}

/** Config from the file, with VYTAL_API_URL and VYTAL_TOKEN taking precedence. */
export async function loadConfig(env: NodeJS.ProcessEnv = process.env): Promise<CliConfig | null> {
  let file: Partial<CliConfig> = {}
  try {
    file = JSON.parse(await readFile(configPath(env), 'utf8')) as Partial<CliConfig>
  } catch {
    // no config yet
  }
  const token = env.VYTAL_TOKEN ?? file.token
  if (!token) return null
  return { apiUrl: (env.VYTAL_API_URL ?? file.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, ''), token, email: file.email }
}

export async function saveConfig(config: CliConfig, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const path = configPath(env)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await chmod(path, 0o600)
  return path
}

export async function clearConfig(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await rm(configPath(env), { force: true })
}

/** Body for POST /api/health/scans: summary columns plus the full stored scan. */
export function buildPushBody(file: EvidenceFile, opts: { diagnose: boolean }) {
  const s = file.scored
  const issues = Object.values(s.dimensions).flatMap(d => d.issues)
  const stored: StoredScan = toStoredScan(s, { evidence: file.evidence, notMeasured: file.notMeasured }, file.extras, 'cli')
  return {
    platform: file.platform,
    orgName: file.org.name,
    crmOrgId: file.org.id || undefined,
    orgUrl: file.org.instanceUrl || undefined,
    overallScore: s.overallScore,
    dimensionScores: Object.fromEntries(Object.entries(s.dimensions).map(([k, d]) => [k, d.score])),
    issueCount: issues.length,
    criticalCount: issues.filter(i => i.severity === 'critical').length,
    checksMeasured: s.checksMeasured,
    checksTotal: s.checksTotal,
    source: 'cli' as const,
    result: stored,
    diagnose: opts.diagnose,
  }
}

export interface PushResult {
  scanId: string
  previousScore: number | null
  diagnosisError: string | null
}

type FetchFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  ok: boolean; status: number; json(): Promise<unknown>
}>

export async function pushScan(
  file: EvidenceFile,
  config: CliConfig,
  opts: { diagnose: boolean },
  fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn,
): Promise<PushResult> {
  const res = await fetchFn(`${config.apiUrl}/health/scans`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
    body: JSON.stringify(buildPushBody(file, opts)),
  })
  const body = await res.json().catch(() => ({})) as {
    error?: string; data?: { id: string }; previous?: { overall_score: number | null } | null; diagnosisError?: string | null
  }
  if (res.status === 401) throw new Error('The Vytal API refused the token. Run: npm run vytal -- login')
  if (!res.ok || !body.data) throw new Error(`Push failed (${res.status})${body.error ? `: ${body.error}` : ''}`)
  return { scanId: body.data.id, previousScore: body.previous?.overall_score ?? null, diagnosisError: body.diagnosisError ?? null }
}

/** Log in to the Vytal API with email and password; returns the API token. */
export async function login(
  apiUrl: string, email: string, password: string,
  fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn,
): Promise<string> {
  const res = await fetchFn(`${apiUrl.replace(/\/$/, '')}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  const body = await res.json().catch(() => ({})) as { token?: string; error?: string }
  if (!res.ok || !body.token) throw new Error(`Login failed (${res.status})${body.error ? `: ${body.error}` : ''}`)
  return body.token
}
