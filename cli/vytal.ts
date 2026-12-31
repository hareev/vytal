#!/usr/bin/env node
// ─── Vytal command line ──────────────────────────────────────────────────────
//
// Scans an application (read-only), scores its health and writes an evidence
// file, plus an optional HTML report. Everything stays on your machine.
//
//   npm run vytal -- scan salesforce --target-org <alias> [--report] [--diagnose]
//   npm run vytal -- scan d365 --org-url <url> --tenant-id <id> --client-id <id> [--report]
//   npm run vytal -- scan hubspot [--report]
//   npm run vytal -- report <evidence-file.json> [--diagnose]
//
// Salesforce reuses the Salesforce CLI login (`sf org login web`); the access
// token is read from `sf org display`, kept in memory and never written out.
// Dynamics 365 uses an app registration; its secret is read from the
// D365_CLIENT_SECRET environment variable, never from a flag, so it stays out
// of shell history. HubSpot uses a private app token from HUBSPOT_ACCESS_TOKEN,
// for the same reason. Scans only read; they change nothing in the org.
//
// --diagnose is the one step that sends anything off the machine: scores,
// coverage and issue text (no records, IDs, names or URLs) go to the
// Anthropic API for an AI diagnosis.

import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { SalesforceClient } from '../core/salesforce/client'
import { scanSalesforceOrg } from '../core/salesforce/scan'
import { runD365Scan } from '../core/d365/run'
import { scoreHealthPayload } from '../core/scoring/engine'
import { HubSpotClient } from '../core/hubspot/client'
import { scanHubSpotAccount } from '../core/hubspot/scan'
import { generateHealthDiagnosis } from '../core/ai/healthDiagnosis'
import { loadEvidenceFile } from '../core/evidence'
import { buildHealthReportHtml, reportFileName } from '../core/report/healthReport'
import type { AIDiagnosis, CRMPlatform, RawHealthPayload, ScoredHealthPayload } from '../core/types'

const VERSION = '0.4.0'
const run = promisify(execFile)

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
  /** AI diagnosis, when the scan ran with --diagnose. */
  diagnosis: AIDiagnosis | null
}

type Command = 'scan' | 'report'
type Platform = 'salesforce' | 'dynamics365' | 'hubspot'

export interface Args {
  command?: Command
  platform?: string
  targetOrg?: string
  orgUrl?: string
  tenantId?: string
  clientId?: string
  file?: string
  out: string
  json: boolean
  report: boolean
  diagnose: boolean
  help: boolean
}

const PLATFORM_ALIASES: Record<string, Platform> = {
  salesforce: 'salesforce', sf: 'salesforce',
  d365: 'dynamics365', dynamics: 'dynamics365', dynamics365: 'dynamics365', dataverse: 'dynamics365',
  hubspot: 'hubspot', hs: 'hubspot',
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = {}): Args {
  const args: Args = { out: '.', json: false, report: false, diagnose: false, help: false }
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const eq = a.indexOf('=')
    const [flag, inline] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined]
    const take = () => inline ?? argv[++i]
    switch (flag) {
      case '--help': case '-h': args.help = true; break
      case '--json': args.json = true; break
      case '--report': args.report = true; break
      case '--diagnose': args.diagnose = true; break
      case '--target-org': case '-o': args.targetOrg = take(); break
      case '--org-url': args.orgUrl = take(); break
      case '--tenant-id': args.tenantId = take(); break
      case '--client-id': args.clientId = take(); break
      case '--out': args.out = take() ?? '.'; break
      default:
        // An unknown flag shows the help rather than being read as a value.
        if (a.startsWith('-')) args.help = true
        else positional.push(a)
    }
  }
  const first = positional[0]
  if (first === 'report' || first === 'scan') {
    args.command = first
    positional.shift()
  } else if (first && PLATFORM_ALIASES[first]) {
    // `npm run scan -- salesforce ...` keeps working.
    args.command = 'scan'
  }
  if (args.command === 'scan') args.platform = positional[0] ? (PLATFORM_ALIASES[positional[0]] ?? positional[0]) : undefined
  if (args.command === 'report') args.file = positional[0]
  // Dynamics 365 settings can come from the environment, like the secret.
  args.orgUrl ??= env.D365_ORG_URL
  args.tenantId ??= env.D365_TENANT_ID
  args.clientId ??= env.D365_CLIENT_ID
  return args
}

const HELP = `Vytal ${VERSION}: open-source application health checks

Scans an application read-only, scores its health across six dimensions and
writes the evidence behind every score. Today it scans Dynamics 365,
Salesforce and HubSpot.

Usage:
  npm run vytal -- scan salesforce --target-org <alias> [--report] [--diagnose] [--out <dir>] [--json]
  npm run vytal -- scan d365 --org-url <url> --tenant-id <id> --client-id <id> [--report] [--diagnose]
  npm run vytal -- scan hubspot [--report] [--diagnose]
  npm run vytal -- report <evidence-file.json> [--diagnose] [--out <dir>]

Scan options:
  -o, --target-org  Salesforce CLI alias or username. Log in first with:
                    sf org login web --alias <alias>
  --org-url         Dynamics 365 org URL (or D365_ORG_URL)
  --tenant-id       Entra ID tenant (or D365_TENANT_ID)
  --client-id       App registration client ID (or D365_CLIENT_ID)
                    The client secret is read from D365_CLIENT_SECRET only.
  HubSpot           Private app token, read from HUBSPOT_ACCESS_TOKEN only.
  --report          Also write a self-contained HTML health report.
  --diagnose        Ask Claude for a risk level and ranked recommendations.
                    Sends scores, coverage and issue text only (no records,
                    IDs, names or URLs) to the Anthropic API. Needs
                    \`ant auth login\` or ANTHROPIC_API_KEY.
  --out             Folder for the evidence file and report (default: current folder).
  --json            Print the full result as JSON instead of a summary.

The report command validates an evidence file, re-scores its measured values
and writes an HTML report.

Scans are read-only and, without --diagnose, nothing leaves your machine.
Evidence files and reports hold counts, setup names, stage names and record
IDs, never record contents or credentials.`

interface SfOrgDisplay {
  status: number
  message?: string
  result?: { accessToken?: string; instanceUrl?: string; username?: string; apiVersion?: string }
}

async function salesforceLogin(targetOrg: string): Promise<{ instanceUrl: string; accessToken: string }> {
  // Passed to sf as an argument value; a leading dash would be read as a flag.
  if (targetOrg.startsWith('-')) throw new Error(`Not a valid Salesforce org alias or username: ${targetOrg}`)
  let stdout: string
  try {
    ;({ stdout } = await run('sf', ['org', 'display', '--target-org', targetOrg, '--json'], { maxBuffer: 1024 * 1024 }))
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string }
    if (e.code === 'ENOENT') {
      throw new Error('The Salesforce CLI (sf) is not installed or not on PATH. Install it from https://developer.salesforce.com/tools/salesforcecli')
    }
    // sf exits non-zero with a JSON error body on stdout.
    stdout = e.stdout ?? ''
    if (!stdout) throw new Error(`sf org display failed for "${targetOrg}".`)
  }
  let parsed: SfOrgDisplay
  try {
    parsed = JSON.parse(stdout) as SfOrgDisplay
  } catch {
    throw new Error('Could not read the output of sf org display.')
  }
  const accessToken = parsed.result?.accessToken
  const instanceUrl = parsed.result?.instanceUrl
  if (parsed.status !== 0 || !accessToken || !instanceUrl) {
    throw new Error(`No usable Salesforce CLI login for "${targetOrg}"${parsed.message ? `: ${parsed.message.replace(/\.$/, '')}` : ''}. Run: sf org login web --alias ${targetOrg}`)
  }
  if (!/^https:\/\/[^/@]+$/.test(instanceUrl.replace(/\/$/, ''))) {
    throw new Error(`The Salesforce CLI returned an instance URL that is not https:// (${instanceUrl}); refusing to send the token there.`)
  }
  return { accessToken, instanceUrl }
}

export function buildEvidenceFile(
  result: { raw: RawHealthPayload; evidence: EvidenceFile['evidence']; notMeasured: EvidenceFile['notMeasured']; extras?: unknown },
  scored: ScoredHealthPayload,
  diagnosis: AIDiagnosis | null = null,
): EvidenceFile {
  // The evidence is kept once, at the top level of the file.
  const { scanEvidence: _evidence, ...scoredOnly } = scored
  return {
    tool: 'vytal',
    version: VERSION,
    platform: result.raw.connection.platform,
    org: { id: result.raw.connection.id, name: result.raw.connection.orgName, instanceUrl: result.raw.connection.orgUrl },
    scannedAt: scored.scannedAt.toISOString(),
    scored: scoredOnly,
    evidence: result.evidence,
    notMeasured: result.notMeasured,
    extras: (result.extras ?? null) as EvidenceFile['extras'],
    diagnosis,
  }
}

export function formatSummary(file: EvidenceFile): string {
  const s = file.scored
  const lines: string[] = []
  const score = (n: number | null) => (n === null ? 'not measured' : String(n))
  lines.push(`Vytal health scan: ${file.org.name} (${file.org.instanceUrl})`)
  lines.push(`Overall score: ${score(s.overallScore)}   Checks measured: ${s.checksMeasured} of ${s.checksTotal}`)
  lines.push('')
  for (const d of Object.values(s.dimensions)) {
    lines.push(`  ${d.label.padEnd(18)} ${score(d.score).padStart(12)}   ${d.checksMeasured}/${d.checksTotal} checks`)
    for (const issue of d.issues) lines.push(`    [${issue.severity}] ${issue.title}`)
  }
  const ex = (file.extras ?? {}) as {
    securityHealthCheck?: { score: number | null; highRiskSettings: unknown[] } | null
    limitsNearMax?: Array<{ name: string; pctUsed: number }> | null
  }
  if (ex.securityHealthCheck) {
    lines.push('')
    lines.push(`Salesforce Security Health Check: ${ex.securityHealthCheck.score ?? 'no score'} (${ex.securityHealthCheck.highRiskSettings.length} high-risk settings)`)
  }
  if (ex.limitsNearMax && ex.limitsNearMax.length) {
    lines.push(`Org limits at 80% or more: ${ex.limitsNearMax.map(l => `${l.name} ${l.pctUsed}%`).join(', ')}`)
  }
  if (file.diagnosis) {
    lines.push('')
    lines.push(`AI diagnosis (risk: ${file.diagnosis.riskLevel}): ${file.diagnosis.summary}`)
    for (const r of file.diagnosis.recommendations) lines.push(`  ${r.rank}. ${r.title} (impact ${r.impact}, effort ${r.effort})`)
  }
  const unmeasured = file.notMeasured.filter(n => !/^Not (in the first Salesforce slice|checked for (Dynamics 365|HubSpot)) yet/.test(n.reason))
  if (unmeasured.length) {
    lines.push('')
    lines.push('Could not measure:')
    for (const n of unmeasured) lines.push(`  ${n.metric}: ${n.reason}`)
  }
  return lines.join('\n')
}

async function scanD365(args: Args, env: NodeJS.ProcessEnv) {
  const secret = env.D365_CLIENT_SECRET
  if (!args.orgUrl || !args.tenantId || !args.clientId || !secret) {
    throw new Error('Dynamics 365 needs --org-url, --tenant-id, --client-id and the D365_CLIENT_SECRET environment variable.')
  }
  if (!args.json) console.error(`Scanning ${args.orgUrl} (read-only)...`)
  return runD365Scan({ orgUrl: args.orgUrl, tenantId: args.tenantId, clientId: args.clientId, clientSecret: secret })
}

async function scanHubSpot(args: Args, env: NodeJS.ProcessEnv) {
  const token = env.HUBSPOT_ACCESS_TOKEN
  if (!token) throw new Error('HubSpot needs a private app token in the HUBSPOT_ACCESS_TOKEN environment variable.')
  if (!args.json) console.error('Scanning HubSpot (read-only)...')
  return scanHubSpotAccount(new HubSpotClient({ accessToken: token }))
}

/** Write the HTML health report; returns its path. */
export async function writeReport(scored: ScoredHealthPayload, diagnosis: AIDiagnosis | null, outDir: string): Promise<string> {
  const path = join(outDir, reportFileName(scored, 'html'))
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, buildHealthReportHtml(scored, diagnosis), 'utf8')
  return path
}

/** Run the AI diagnosis; on failure, say why and carry on without it. */
async function diagnose(scored: ScoredHealthPayload, quiet: boolean): Promise<AIDiagnosis | null> {
  if (!quiet) console.error('Asking Claude for a diagnosis (scores and issue text only)...')
  try {
    return await generateHealthDiagnosis(scored)
  } catch (err) {
    console.error(`No AI diagnosis: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const args = parseArgs(argv, env)
  if (args.help || !args.command) {
    console.log(HELP)
    return args.help ? 0 : 1
  }

  if (args.command === 'report') {
    if (!args.file) { console.error('Missing the evidence file. Example: npm run vytal -- report vytal-salesforce-....json'); return 1 }
    let loaded
    try {
      loaded = loadEvidenceFile(JSON.parse(await readFile(resolve(args.file), 'utf8')))
    } catch (err) {
      console.error(`${args.file}: ${err instanceof Error ? err.message : String(err)}`)
      return 1
    }
    const diagnosis = args.diagnose ? await diagnose(loaded.scored, false) : loaded.diagnosis
    console.log(`Report written to ${await writeReport(loaded.scored, diagnosis, resolve(args.out))}`)
    return 0
  }

  let result
  if (args.platform === 'salesforce') {
    if (!args.targetOrg) {
      console.error('Missing --target-org. Example: npm run vytal -- scan salesforce --target-org my-org')
      return 1
    }
    const sfLogin = await salesforceLogin(args.targetOrg)
    if (!args.json) console.error(`Scanning ${sfLogin.instanceUrl} (read-only)...`)
    result = await scanSalesforceOrg(new SalesforceClient(sfLogin))
  } else if (args.platform === 'dynamics365') {
    result = await scanD365(args, env)
  } else if (args.platform === 'hubspot') {
    result = await scanHubSpot(args, env)
  } else {
    console.error(`Can scan "salesforce", "d365" or "hubspot" (got "${args.platform ?? ''}").`)
    return 1
  }

  const scored: ScoredHealthPayload = {
    ...scoreHealthPayload(result.raw),
    scanEvidence: { evidence: result.evidence, notMeasured: result.notMeasured },
  }
  const diagnosis = args.diagnose ? await diagnose(scored, args.json) : null
  const file = buildEvidenceFile(result, scored, diagnosis)
  const outDir = resolve(args.out)
  await mkdir(outDir, { recursive: true })
  const stamp = file.scannedAt.replace(/[:.]/g, '-')
  const safeId = file.org.id.replace(/[^A-Za-z0-9-]/g, '')
  const outPath = join(outDir, `vytal-${file.platform}-${safeId}-${stamp}.json`)
  await writeFile(outPath, JSON.stringify(file, null, 2) + '\n', 'utf8')

  const reportPath = args.report ? await writeReport(scored, diagnosis, outDir) : null

  if (args.json) console.log(JSON.stringify(file, null, 2))
  else {
    console.log(formatSummary(file))
    console.log('')
    console.log(`Evidence written to ${outPath}`)
    if (reportPath) console.log(`Report written to ${reportPath}`)
  }
  return 0
}

// Run only when executed directly, so tests can import the helpers.
const invokedDirectly = process.argv[1] && /cli[\\/]vytal\.ts$/.test(process.argv[1])
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    code => { process.exitCode = code },
    err => {
      console.error(err instanceof Error ? err.message : String(err))
      process.exitCode = 1
    },
  )
}
