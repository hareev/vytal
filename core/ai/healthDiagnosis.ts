// ─── AI diagnosis of a scored health report ──────────────────────────────────
//
// Opt-in (`vytal scan ... --diagnose`). Sends the scores, check coverage and
// issue titles and descriptions to Claude and returns a risk level, a summary
// and ranked recommendations. No records, record IDs, setup names, org name or
// org URL are sent.
//
// Credentials come from the Anthropic SDK's usual sources: ANTHROPIC_API_KEY,
// or a profile from `ant auth login`. VYTAL_AI_MODEL overrides the model.

import Anthropic from '@anthropic-ai/sdk'
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod'
import { z } from 'zod'
import type { AIDiagnosis, ScoredHealthPayload } from '../types'

export const DEFAULT_DIAGNOSIS_MODEL = 'claude-opus-5-5'

/** Models that accept the server-side refusal fallback (`fallbacks: 'default'`). */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'])

const DIMENSIONS = ['schema', 'automation', 'dataQuality', 'security', 'adoption', 'processFit'] as const
const dimensionKey = z.enum(DIMENSIONS)
const level = z.enum(['low', 'medium', 'high'])
const riskLevel = z.enum(['healthy', 'watch', 'attention', 'critical'])

// ─── What is sent ─────────────────────────────────────────────────────────────

const issueSchema = z.object({
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']),
  title: z.string().max(300),
  description: z.string().max(1000),
})

const dimensionSchema = z.object({
  label: z.string().max(100),
  score: z.number().min(0).max(100).nullable(),
  checksMeasured: z.number().int().min(0),
  checksTotal: z.number().int().min(0),
  notMeasured: z.array(z.string().max(100)).max(50),
  issues: z.array(issueSchema).max(100),
})

export const healthDiagnosisRequestSchema = z.object({
  platform: z.string().max(50),
  overallScore: z.number().min(0).max(100).nullable(),
  checksMeasured: z.number().int().min(0),
  checksTotal: z.number().int().min(0),
  dimensions: z.object({
    schema: dimensionSchema,
    automation: dimensionSchema,
    dataQuality: dimensionSchema,
    security: dimensionSchema,
    adoption: dimensionSchema,
    processFit: dimensionSchema.optional(),
  }),
})

export type HealthDiagnosisRequest = z.infer<typeof healthDiagnosisRequestSchema>

/** Only scores, coverage and issue text: nothing that identifies the org or its records. */
export function diagnosisRequestFromScored(scored: ScoredHealthPayload): HealthDiagnosisRequest {
  const dims = Object.fromEntries(Object.entries(scored.dimensions).map(([k, d]) => [k, {
    label: d.label,
    score: d.score,
    checksMeasured: d.checksMeasured,
    checksTotal: d.checksTotal,
    notMeasured: d.notMeasured,
    issues: d.issues.map(i => ({ severity: i.severity, title: i.title, description: i.description })),
  }]))
  return healthDiagnosisRequestSchema.parse({
    platform: scored.connection.platform,
    overallScore: scored.overallScore,
    checksMeasured: scored.checksMeasured,
    checksTotal: scored.checksTotal,
    dimensions: dims,
  })
}

// ─── What comes back ──────────────────────────────────────────────────────────

const diagnosisOutputSchema = z.object({
  summary: z.string(),
  riskLevel,
  recommendations: z.array(z.object({
    title: z.string(),
    rationale: z.string(),
    effort: level,
    impact: level,
    dimension: dimensionKey,
  })),
})

/** A diagnosis as stored in an evidence file (dates are ISO strings there). */
export const storedDiagnosisSchema = z.object({
  summary: z.string().max(4000),
  riskLevel,
  recommendations: z.array(z.object({
    rank: z.number().int().min(1),
    title: z.string().max(500),
    rationale: z.string().max(2000),
    effort: level,
    impact: level,
    dimension: dimensionKey,
  })).max(8),
  generatedAt: z.string().refine(s => !Number.isNaN(Date.parse(s)), 'not a date'),
})

export function reviveDiagnosis(stored: unknown): AIDiagnosis {
  const d = storedDiagnosisSchema.parse(stored)
  return { ...d, generatedAt: new Date(d.generatedAt) }
}

const SYSTEM_PROMPT = `You are a senior CRM architect reviewing an automated health scan of a business application.
You receive the scores, check coverage and findings from a read-only scan, and return a diagnosis.
A check that was not measured is unknown, not healthy: never describe an unmeasured area as healthy or low risk, and say plainly when the score rests on few measured checks. Do not return "healthy" as the risk level when most checks were not measured.
Write the summary in 2-3 sentences: the overall state and the most urgent risk, and mention coverage if many checks were not measured.
Give 3-5 specific, actionable recommendations ordered by impact (high first), then by effort (low first), so quick wins come first. Each rationale is 1-2 sentences on why it matters and the expected effect.`

export interface DiagnosisOptions {
  client?: Anthropic
  model?: string
}

export async function generateHealthDiagnosis(scored: ScoredHealthPayload, opts: DiagnosisOptions = {}): Promise<AIDiagnosis> {
  const client = opts.client ?? new Anthropic()
  const model = opts.model ?? process.env.VYTAL_AI_MODEL ?? DEFAULT_DIAGNOSIS_MODEL
  const fallback = FALLBACK_MODELS.has(model)
    ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
    : {}

  let response
  try {
    response = await client.beta.messages.parse({
      model,
      max_tokens: 16000,
      ...fallback,
      output_config: { effort: 'medium', format: betaZodOutputFormat(diagnosisOutputSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildPrompt(diagnosisRequestFromScored(scored)) }],
    })
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new Error('The Anthropic API refused the credentials. Run `ant auth login`, or set ANTHROPIC_API_KEY.')
    }
    if (err instanceof Anthropic.RateLimitError) throw new Error('The Anthropic API rate limit was hit; try --diagnose again later.')
    if (err instanceof Anthropic.APIError) throw new Error(`The Anthropic API returned an error (${err.status ?? 'no status'}).`)
    if (err instanceof Error && /credentials|api key|apiKey|authToken/i.test(err.message)) {
      throw new Error('No Anthropic credentials found. Run `ant auth login`, or set ANTHROPIC_API_KEY.')
    }
    throw err
  }

  if (response.stop_reason === 'refusal') throw new Error('The model declined to write a diagnosis for this scan.')
  if (response.stop_reason === 'max_tokens') throw new Error('The diagnosis was cut off before it finished.')
  const parsed = response.parsed_output
  if (!parsed || parsed.recommendations.length === 0) throw new Error('The diagnosis came back in an unexpected format.')

  return {
    summary: parsed.summary,
    riskLevel: parsed.riskLevel,
    recommendations: parsed.recommendations.slice(0, 8).map((r, i) => ({ ...r, rank: i + 1 })),
    generatedAt: new Date(),
  }
}

// ─── Prompt ───────────────────────────────────────────────────────────────────

function fmtScore(score: number | null): string {
  return score === null ? 'not measured' : `${score}/100`
}

export function buildPrompt(r: HealthDiagnosisRequest): string {
  const dims = Object.values(r.dimensions).filter((d): d is NonNullable<typeof d> => Boolean(d))
  const allIssues = dims.flatMap(d => d.issues)
  const topIssues = allIssues
    .filter(i => i.severity === 'critical' || i.severity === 'high')
    .slice(0, 8)
    .map(i => `- [${i.severity.toUpperCase()}] ${i.title}: ${i.description}`)
    .join('\n')
  const dimensionLines = dims
    .map(d => `- ${d.label}: ${fmtScore(d.score)} (${d.checksMeasured} of ${d.checksTotal} checks measured)`)
    .join('\n')
  const notMeasured = dims
    .filter(d => d.notMeasured.length > 0)
    .map(d => `- ${d.label}: ${d.notMeasured.join(', ')}`)
    .join('\n')

  return `Health scan of a ${r.platform} org
Overall health score: ${fmtScore(r.overallScore)} (weighted over measured dimensions only)
Checks measured: ${r.checksMeasured} of ${r.checksTotal}
Total issues found: ${allIssues.length}

Dimension scores:
${dimensionLines}

Checks that could not be measured (unknown, NOT healthy):
${notMeasured || 'None.'}

Top critical and high issues:
${topIssues || 'None identified among the measured checks.'}`
}
