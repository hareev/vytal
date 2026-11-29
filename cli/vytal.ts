#!/usr/bin/env node
// ─── Vytal command line ──────────────────────────────────────────────────────
//
// The CLI is how developers onboard CRM orgs: it scans them (read-only) and
// pushes the results to the Vytal API, where business and product people read
// them in the app's CRM estate.
//
//   npm run vytal -- login --api <url> --email <email>
//   npm run vytal -- scan salesforce --target-org <alias> [--push]
//   npm run vytal -- scan d365 --org-url <url> --tenant-id <id> --client-id <id> [--push]
//   npm run vytal -- push <evidence-file.json>
//
// Salesforce reuses the Salesforce CLI login (`sf org login web`); the access
// token is read from `sf org display`, kept in memory and never written out.
// Dynamics 365 uses an app registration; its secret is read from the
// D365_CLIENT_SECRET environment variable, never from a flag, so it stays out
// of shell history. Scans only read; they change nothing in the org.

import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { SalesforceClient } from '../core/salesforce/client'
import { scanSalesforceOrg } from '../core/salesforce/scan'
import { runD365Scan } from '../core/d365/run'
import { scoreHealthPayload } from '../src/lib/scoring/engine'
import type { RawHealthPayload, ScoredHealthPayload } from '../src/types/health'
import {
  DEFAULT_API_URL, clearConfig, loadConfig, login, pushScan, saveConfig, type EvidenceFile,
} from './push'

export type { EvidenceFile } from './push'

const VERSION = '0.2.0'
const run = promisify(execFile)

type Command = 'scan' | 'push' | 'login' | 'logout'
type Platform = 'salesforce' | 'dynamics365'

export interface Args {
  command?: Command
  platform?: string
  targetOrg?: string
  orgUrl?: string
  tenantId?: string
  clientId?: string
  file?: string
  api?: string
  email?: string
  out: string
  json: boolean
  push: boolean
  diagnose: boolean
  help: boolean
}

const PLATFORM_ALIASES: Record<string, Platform> = {
  salesforce: 'salesforce', sf: 'salesforce',
  d365: 'dynamics365', dynamics: 'dynamics365', dynamics365: 'dynamics365', dataverse: 'dynamics365',
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = {}): Args {
  const args: Args = { out: '.', json: false, push: false, diagnose: true, help: false }
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const eq = a.indexOf('=')
    const [flag, inline] = a.startsWith('--') && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined]
    const take = () => inline ?? argv[++i]
    switch (flag) {
      case '--help': case '-h': args.help = true; break
      case '--json': args.json = true; break
      case '--push': args.push = true; break
      case '--no-diagnose': args.diagnose = false; break
      case '--target-org': case '-o': args.targetOrg = take(); break
      case '--org-url': args.orgUrl = take(); break
      case '--tenant-id': args.tenantId = take(); break
      case '--client-id': args.clientId = take(); break
      case '--api': args.api = take(); break
      case '--email': args.email = take(); break
      case '--out': args.out = take() ?? '.'; break
      default:
        // An unknown flag shows the help rather than being read as a value.
        if (a.startsWith('-')) args.help = true
        else positional.push(a)
    }
  }
  const first = positional[0]
  if (first === 'login' || first === 'logout' || first === 'push' || first === 'scan') {
    args.command = first
    positional.shift()
  } else if (first && PLATFORM_ALIASES[first]) {
    // `npm run scan -- salesforce ...` keeps working.
    args.command = 'scan'
  }
  if (args.command === 'scan') args.platform = positional[0] ? (PLATFORM_ALIASES[positional[0]] ?? positional[0]) : undefined
  if (args.command === 'push') args.file = positional[0]
  // Dynamics 365 settings can come from the environment, like the secret.
  args.orgUrl ??= env.D365_ORG_URL
  args.tenantId ??= env.D365_TENANT_ID
  args.clientId ??= env.D365_CLIENT_ID
  return args
}

const HELP = `Vytal ${VERSION}: onboard CRM orgs and scan their health

The CLI scans CRM orgs (read-only) and pushes the results to the Vytal API.
Business and product people then read them in the app, under CRM health.

Usage:
  npm run vytal -- login --api <url> --email <email>
  npm run vytal -- scan salesforce --target-org <alias> [--push] [--out <dir>] [--json]
  npm run vytal -- scan d365 --org-url <url> --tenant-id <id> --client-id <id> [--push]
  npm run vytal -- push <evidence-file.json>
  npm run vytal -- logout

Scan options:
  -o, --target-org  Salesforce CLI alias or username. Log in first with:
                    sf org login web --alias <alias>
  --org-url         Dynamics 365 org URL (or D365_ORG_URL)
  --tenant-id       Entra ID tenant (or D365_TENANT_ID)
  --client-id       App registration client ID (or D365_CLIENT_ID)
                    The client secret is read from D365_CLIENT_SECRET only.
  --push            Send the result to the Vytal API after the scan.
  --no-diagnose     With --push, skip the AI diagnosis.
  --out             Folder for the evidence file (default: current folder).
  --json            Print the full result as JSON instead of a summary.

Login:
  --api             Vytal API URL including /api (default: ${DEFAULT_API_URL})
  --email           Your Vytal account email. The password is read from
                    VYTAL_PASSWORD or asked for. The token is saved to
                    ~/.vytal/config.json (owner-only). VYTAL_API_URL and
                    VYTAL_TOKEN override the saved values, e.g. in CI.

Scans are read-only. Evidence files and pushes hold counts, setup names,
stage names and record IDs, never record contents or CRM credentials.`

interface SfOrgDisplay {
  status: number
  message?: string
  result?: { accessToken?: string; instanceUrl?: string; username?: string; apiVersion?: string }
}

async function salesforceLogin(targetOrg: string): Promise<{ instanceUrl: string; accessToken: string }> {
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
  return { accessToken, instanceUrl }
}

export function buildEvidenceFile(
  result: { raw: RawHealthPayload; evidence: EvidenceFile['evidence']; notMeasured: EvidenceFile['notMeasured']; extras?: unknown },
  scored: ScoredHealthPayload,
): EvidenceFile {
  return {
    tool: 'vytal',
    version: VERSION,
    platform: result.raw.connection.platform,
    org: { id: result.raw.connection.id, name: result.raw.connection.orgName, instanceUrl: result.raw.connection.orgUrl },
    scannedAt: scored.scannedAt.toISOString(),
    scored,
    evidence: result.evidence,
    notMeasured: result.notMeasured,
    extras: (result.extras ?? null) as EvidenceFile['extras'],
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
  const unmeasured = file.notMeasured.filter(n => !/^Not (in the first Salesforce slice|checked for Dynamics 365) yet/.test(n.reason))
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

async function readPassword(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) })
  // Echo the prompt but not the characters typed.
  const out = rl as unknown as { _writeToOutput: (s: string) => void }
  out._writeToOutput = (text: string) => { if (text.includes(prompt)) process.stdout.write(prompt) }
  const answer = await new Promise<string>(r => rl.question(prompt, r))
  rl.close()
  process.stdout.write('\n')
  return answer
}

async function push(file: EvidenceFile, args: Args, env: NodeJS.ProcessEnv): Promise<void> {
  const config = await loadConfig(env)
  if (!config) throw new Error('Not logged in to the Vytal API. Run: npm run vytal -- login --email <you@company.com>')
  if (!args.json) console.error(`Pushing to ${config.apiUrl}${args.diagnose ? ' (with AI diagnosis)' : ''}...`)
  const r = await pushScan(file, config, { diagnose: args.diagnose })
  const score = file.scored.overallScore
  const change = r.previousScore !== null && score !== null ? ` (${score - r.previousScore >= 0 ? '+' : ''}${score - r.previousScore} since the last scan)` : ''
  console.error(`Pushed scan ${r.scanId}${change}. It now shows in the app under CRM health.`)
  if (r.diagnosisError) console.error(`The AI diagnosis was not generated: ${r.diagnosisError}`)
}

async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const args = parseArgs(argv, env)
  if (args.help || !args.command) {
    console.log(HELP)
    return args.help ? 0 : 1
  }

  if (args.command === 'login') {
    const apiUrl = (args.api ?? env.VYTAL_API_URL ?? DEFAULT_API_URL).replace(/\/$/, '')
    if (!args.email) { console.error('Missing --email.'); return 1 }
    const password = env.VYTAL_PASSWORD ?? await readPassword('Vytal password: ')
    const token = await login(apiUrl, args.email, password)
    const path = await saveConfig({ apiUrl, token, email: args.email }, env)
    console.log(`Logged in to ${apiUrl} as ${args.email}. Token saved to ${path}.`)
    return 0
  }
  if (args.command === 'logout') {
    await clearConfig(env)
    console.log('Logged out; the saved token was removed.')
    return 0
  }
  if (args.command === 'push') {
    if (!args.file) { console.error('Missing the evidence file. Example: npm run vytal -- push vytal-salesforce-....json'); return 1 }
    const file = JSON.parse(await readFile(resolve(args.file), 'utf8')) as EvidenceFile
    if (file.tool !== 'vytal' || !file.scored) { console.error(`${args.file} is not a Vytal evidence file.`); return 1 }
    await push(file, args, env)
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
  } else {
    console.error(`Can scan "salesforce" or "d365" (got "${args.platform ?? ''}").`)
    return 1
  }

  const scored = scoreHealthPayload(result.raw)
  const file = buildEvidenceFile(result, scored)
  const outDir = resolve(args.out)
  await mkdir(outDir, { recursive: true })
  const stamp = file.scannedAt.replace(/[:.]/g, '-')
  const safeId = file.org.id.replace(/[^A-Za-z0-9-]/g, '')
  const outPath = join(outDir, `vytal-${file.platform}-${safeId}-${stamp}.json`)
  await writeFile(outPath, JSON.stringify(file, null, 2) + '\n', 'utf8')

  if (args.json) console.log(JSON.stringify(file, null, 2))
  else {
    console.log(formatSummary(file))
    console.log('')
    console.log(`Evidence written to ${outPath}`)
  }
  if (args.push) await push(file, args, env)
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
