import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { bodyLimit } from 'hono/body-limit';
import { db, schema } from '../db/index.js';
import { authMiddleware } from '../middleware/auth.js';
import { diagnosisRequestFromScored, generateHealthDiagnosis, healthDiagnosisRequestSchema } from '../lib/healthDiagnosis.js';
import { buildEstate } from '../../src/lib/health/estate.js';
import { D365ApiError } from '../../core/d365/client.js';
import { runD365Scan } from '../../core/d365/run.js';

const router = new Hono();

// ─── POST /api/health/d365/scan ──────────────────────────────────────────────
//
// Runs the read-only Dataverse scan in core/d365 on the server, so the client
// secret never reaches the browser and Azure AD / Dataverse CORS limits do not
// apply. Graph is optional: without its permissions, dormant admins and MFA
// are reported as not measured and the rest of the scan still runs.

const d365ScanSchema = z.object({
  orgUrl: z.string().url('Org URL must be a valid URL'),
  tenantId: z.string().min(1, 'Tenant ID is required'),
  clientId: z.string().min(1, 'Client ID is required'),
  clientSecret: z.string().min(1, 'Client secret is required'),
});

router.post('/d365/scan', authMiddleware, zValidator('json', d365ScanSchema), async (c) => {
  try {
    const result = await runD365Scan(c.req.valid('json'));
    const connection = { ...result.raw.connection, connectedAt: result.raw.connection.connectedAt.toISOString() };
    return c.json({
      connection,
      payload: { ...result.raw, connection },
      evidence: result.evidence,
      notMeasured: result.notMeasured,
    });
  } catch (e) {
    if (e instanceof D365ApiError && e.service === 'auth') return c.json({ error: e.message }, 401);
    return c.json({ error: `Could not reach Dataverse: ${(e as Error).message}` }, 502);
  }
});

// ─── Scan history and the CRM estate ─────────────────────────────────────────
//
// Developers push scans from the CLI (`vytal scan ... --push`). The app reads
// the estate (every scanned org with its latest score and history) and each
// scan in full. A push can ask for the AI diagnosis, which runs here so the
// Anthropic key never leaves the server.

const MAX_SCAN_BYTES = 5 * 1024 * 1024;
const scoreValue = z.number().int().min(0).max(100);
const saveScanSchema = z.object({
  platform: z.string().min(1).max(50),
  orgName: z.string().max(200),
  crmOrgId: z.string().max(200).optional(),
  orgUrl: z.string().max(500).optional(),
  overallScore: scoreValue.nullable(),
  dimensionScores: z.record(z.string().max(50), scoreValue.nullable()),
  issueCount: z.number().int().min(0),
  criticalCount: z.number().int().min(0).default(0),
  checksMeasured: z.number().int().min(0).optional(),
  checksTotal: z.number().int().min(0).optional(),
  source: z.enum(['cli', 'app']).default('app'),
  /** The full stored scan (scored payload, evidence, diagnosis). */
  result: z.object({ scored: z.record(z.unknown()) }).passthrough().optional(),
  /** Generate the AI diagnosis on the server and store it with the scan. */
  diagnose: z.boolean().default(false),
});

const summaryColumns = {
  id: schema.scan_history.id,
  platform: schema.scan_history.platform,
  org_name: schema.scan_history.org_name,
  crm_org_id: schema.scan_history.crm_org_id,
  org_url: schema.scan_history.org_url,
  overall_score: schema.scan_history.overall_score,
  dimension_scores: schema.scan_history.dimension_scores,
  issue_count: schema.scan_history.issue_count,
  critical_count: schema.scan_history.critical_count,
  checks_measured: schema.scan_history.checks_measured,
  checks_total: schema.scan_history.checks_total,
  source: schema.scan_history.source,
  created_at: schema.scan_history.created_at,
};

router.post('/scans', authMiddleware, bodyLimit({ maxSize: MAX_SCAN_BYTES, onError: (c) => c.json({ error: 'Scan is larger than 5 MB' }, 413) }),
  zValidator('json', saveScanSchema), async (c) => {
  const auth = c.get('auth');
  const body = c.req.valid('json');

  const sameOrg = and(
    eq(schema.scan_history.org_id, auth.orgId),
    eq(schema.scan_history.platform, body.platform),
    body.crmOrgId
      ? eq(schema.scan_history.crm_org_id, body.crmOrgId)
      : and(isNull(schema.scan_history.crm_org_id), eq(schema.scan_history.org_name, body.orgName)),
  );
  const [previous] = await db.select(summaryColumns).from(schema.scan_history).where(sameOrg)
    .orderBy(desc(schema.scan_history.created_at)).limit(1);

  let result = body.result ?? null;
  let diagnosisError: string | null = null;
  if (body.diagnose && result) {
    try {
      const diagnosis = await generateHealthDiagnosis(diagnosisRequestFromScored(result.scored));
      result = { ...result, diagnosis };
    } catch (e) {
      diagnosisError = (e as Error).message;
    }
  }

  const [saved] = await db.insert(schema.scan_history).values({
    org_id: auth.orgId,
    platform: body.platform,
    org_name: body.orgName,
    crm_org_id: body.crmOrgId ?? null,
    org_url: body.orgUrl ?? null,
    overall_score: body.overallScore,
    dimension_scores: body.dimensionScores,
    issue_count: body.issueCount,
    critical_count: body.criticalCount,
    checks_measured: body.checksMeasured ?? null,
    checks_total: body.checksTotal ?? null,
    source: body.source,
    result,
  }).returning(summaryColumns);

  return c.json({ data: saved, previous: previous ?? null, diagnosisError }, 201);
});

const listScansSchema = z.object({
  platform: z.string().max(50).optional(),
  orgName: z.string().max(200).optional(),
  crmOrgId: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

router.get('/scans', authMiddleware, zValidator('query', listScansSchema), async (c) => {
  const auth = c.get('auth');
  const { platform, orgName, crmOrgId, limit } = c.req.valid('query');
  const filters = [eq(schema.scan_history.org_id, auth.orgId)];
  if (platform) filters.push(eq(schema.scan_history.platform, platform));
  if (orgName !== undefined) filters.push(eq(schema.scan_history.org_name, orgName));
  if (crmOrgId) filters.push(eq(schema.scan_history.crm_org_id, crmOrgId));
  const rows = await db.select(summaryColumns).from(schema.scan_history).where(and(...filters))
    .orderBy(desc(schema.scan_history.created_at)).limit(limit);
  return c.json({ data: rows });
});

const MAX_ESTATE_ROWS = 2000;

router.get('/estate', authMiddleware, async (c) => {
  const auth = c.get('auth');
  const rows = await db.select(summaryColumns).from(schema.scan_history)
    .where(eq(schema.scan_history.org_id, auth.orgId))
    .orderBy(desc(schema.scan_history.created_at)).limit(MAX_ESTATE_ROWS);
  return c.json({ data: buildEstate(rows) });
});

router.get('/scans/:id', authMiddleware, async (c) => {
  const auth = c.get('auth');
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return c.json({ error: 'Not found' }, 404);
  const [row] = await db.select().from(schema.scan_history)
    .where(and(eq(schema.scan_history.id, id), eq(schema.scan_history.org_id, auth.orgId))).limit(1);
  if (!row) return c.json({ error: 'Not found' }, 404);
  return c.json({ data: row });
});

// ─── POST /api/health/diagnosis ──────────────────────────────────────────────
// AI triage of a scored health report. Runs server-side so the Anthropic key
// stays out of the browser bundle.

router.post('/diagnosis', authMiddleware, zValidator('json', healthDiagnosisRequestSchema), async (c) => {
  try {
    const diagnosis = await generateHealthDiagnosis(c.req.valid('json'));
    return c.json(diagnosis);
  } catch (e) {
    const message = (e as Error).message;
    const status = message.includes('not configured') ? 503 : 502;
    return c.json({ error: message }, status);
  }
});

export default router;
