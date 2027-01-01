# Changelog

All notable changes to Vytal are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Vytal adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [0.4.0] — 2026-12-29

**Breaking.** Vytal is now only an open-source application health-check tool: a CLI plus a library of read-only scanners in `core/`. The headless CRM, its web app, API server, database and login are removed. It starts with CRMs (Dynamics 365 and Salesforce) and is built so other applications can get a scanner. Minor bump (0.3 → 0.4) because the project is pre-1.0 and the scanner and evidence-file formats may still change.

### Removed

- The React web app (`src/`, `index.html`, `public/`, Vite), including CRM Health, Sales, Marketing, Service, Knowledge Base, Channel Capture, the CRM validator, onboarding and the demo estate
- The Hono API server (`server/`) and the Vercel entry (`api/[[...route]].ts`, `vercel.json`)
- The Drizzle / Neon database layer (`server/db/`, `drizzle.config.ts`, `db:*` scripts)
- Login and authentication (JWT, bcrypt, OAuth callbacks) and `LOGIN_AUTH_CONFIG.md`
- `Dockerfile`, `Dockerfile.dev`, `docker-compose.yml` and `.dockerignore`, which only built and ran the app and API
- CLI commands and flags that talked to the hosted API: `login`, `logout`, `push`, `--push`, `--no-diagnose`, and `~/.vytal/config.json`
- Dependencies no longer used: React, React Router, Recharts, Zustand, Vite, Hono, Drizzle, Neon, jose, bcryptjs, concurrently, ESLint and their types
- Links to the hosted web app; the project home is now the GitHub repository and https://hareev.github.io/vytal/
- The white paper citation (README, `CITATION.cff` preferred citation, site links); it described the earlier hosted CRM product
- Planned Zoho CRM, SugarCRM, Pega, Freshsales and Pipedrive scanners from the README, site and issue template, and their unused platform ids in `core/types.ts`; evidence files naming them are now rejected

### Added

- **HubSpot scanner** (`core/hubspot/`, `npm run vytal -- scan hubspot`), ported from the earlier browser adapter. Reads properties and naming, custom objects and empty ones, workflows (all pages), a sample of up to 5,000 contacts and 5,000 companies for duplicates and staleness, and users and super admins, with a private app token from `HUBSPOT_ACCESS_TOKEN`. The port fixes the adapter's mistakes: the token was put in a URL, "unused fields" was really a definition's last edit date, a failed custom-object read counted as zero, every admin looked dormant because the users API returns no last sign-in, and only the first page of each list was read.
- **`--diagnose`** on `scan` and `report`: an opt-in AI diagnosis (risk level, summary, ranked recommendations) through the official Anthropic SDK, with `claude-opus-5-5` by default (`VYTAL_AI_MODEL` overrides it), structured output and the server-side refusal fallback. It sends scores, coverage and finding text only; the org name, URL, IDs and records are not sent. The diagnosis is saved in the evidence file and shown in the report.
- `npm run vytal -- scan ... --report` writes a self-contained HTML health report next to the evidence file
- `npm run vytal -- report <evidence-file.json>` builds the HTML report from an existing evidence file
- README section "Add a new scanner"

### Changed

- The health engine moved out of the web app and API server into `core/`: `core/types.ts`, `core/scoring/engine.ts`, `core/report/healthReport.ts`, and `core/ai/` (AI diagnosis and app review, not yet wired into the CLI)
- The earlier browser adapter interface (`src/lib/adapters`) is removed. Its Dynamics 365 and Salesforce adapters were superseded by the scanners in `core/`, and its HubSpot adapter is now `core/hubspot/`.
- `vytal report` validates the evidence file and re-scores the measured values with the current engine instead of trusting the scores stored in the file
- Engine findings use HubSpot's own terms (super admins) for HubSpot scans
- The demo mock orgs moved to `tests/fixtures/demo/`; `tests/demoOrgs.test.ts` still runs the real scanners and scoring against them
- One `tsconfig.json` covers `cli/`, `core/`, `tests/` and `scripts/`; scripts are `vytal`, `scan`, `type-check` and `test`
- CI type-checks, runs the tests and runs the CLI help, instead of building the web app
- README, the GitHub Pages site, `package.json`, `CITATION.cff`, `CONTRIBUTING.md`, `SECURITY.md`, `SUPPORT.md` and the issue and PR templates describe an application health-check tool
- `.env.example` lists only the Dynamics 365 scan settings

### Security

- `vytal report` could build a report from a crafted evidence file whose numeric fields held HTML. Evidence files are now validated, re-scored and every value in the report is escaped.
- The Dataverse and Graph clients followed `@odata.nextLink` URLs to any host, sending the bearer token with them. They now refuse links outside the org URL or graph.microsoft.com.
- The Salesforce client appended server-supplied `nextRecordsUrl` values to the instance URL without checking them, so a value such as `@host/...` could redirect the request and token. Paths must now start with a single `/`.
- The Dynamics 365 org URL must be `https://` with no path or credentials, so the token is never sent in clear text. The Salesforce instance URL from the Salesforce CLI must also be `https://`, and an org alias starting with `-` is rejected so it cannot be read as an `sf` flag.
- The HubSpot token is no longer put in a request URL (the old adapter called `/oauth/v1/access-tokens/<token>`).
- `zod` upgraded from 3 to 4, which clears the high-severity advisory (GHSA-mrhx-c7xc-m3w5) that `npm audit` reported.

### Unreleased work after 0.3.1

The entries below were developed after 0.3.1 and never released on their own. The scanner, CLI and project-file work ships in 0.4.0; the parts about the web app, API, database and push were removed before release.

#### Added

- **Dynamics 365 scan in `core/d365/`** (server route `POST /api/health/d365/scan`), with an evidence trail per metric. It covers checks the white paper describes:
  - naming violations against solution publisher prefixes
  - deprecated columns used by active views
  - unused own custom entities
  - cloud flow loops found by depth-first search over the trigger graph
  - flows without failure branches, and nesting depth
  - sampled duplicates, required field completion and staleness
  - System Administrators across business units
  - dormant admins and MFA registration through Microsoft Graph (optional)
  - monthly active users from user access auditing
- Scoring rules for MFA registration and records not modified in 180 days (`dataQuality.staleRecords180d`)
- **CLI onboarding, app consumption.** The CLI (`npm run vytal -- login | scan salesforce | scan d365 | push | logout`) scans orgs and pushes results to the API. The app's new **CRM Health** section shows every scanned org (weakest first, with a trend) and each org's report, score history and evidence. The in-app Connect page and its credential forms are gone.
- Scan history API: `POST /api/health/scans` (with optional server-side AI diagnosis), `GET /api/health/scans`, `GET /api/health/scans/:id` and `GET /api/health/estate`
- `scan_history` now stores the full scan, the CRM org ID and URL, coverage, critical count and source; `overall_score` can be null. **Run `npm run db:push`.**
- Mock mode shows a demo CRM estate instead of an onboarding form. The CRM data is mock (`src/lib/health/demo/`), but the real D365 and Salesforce scans and the scoring engine run against it, so every result is what the code computes. No AI text is shown in the demo.
- `core/d365/run.ts`: one D365 scan entry point shared by the CLI, the server route and the demo
- Onboarding step "Connect CRM" now hands off to the CLI; it no longer collects CRM credentials
- CI workflow: type-checks, tests and build
- `docs/WHITEPAPER_PARITY.md`: how the code compares with the white paper
- Open-source project files: `SECURITY.md` (private reporting by email), `SUPPORT.md`, `CITATION.cff` (cites the Zenodo white paper), issue forms (bug, feature, new check or connector), a PR template, `CODEOWNERS`, Dependabot for npm and GitHub Actions, `.nvmrc` and `.editorconfig`
- Security workflow: gitleaks over the full history, dependency review on pull requests, and `npm audit` (fails on critical)
- `package.json` metadata: homepage, repository, bugs, keywords and `engines` (Node 20+)

#### Changed

- `CONTRIBUTING.md` describes connectors as read-only `core/<platform>/` scans with a CLI command, instead of browser adapters
- Code of conduct reports go privately by email instead of in a public issue

#### Security

- Every API request body is capped at 1 MB (scan pushes at 5 MB), so oversized payloads cannot exhaust memory during validation
- Updated `hono` to 4.13.23, `react-router-dom` to 6.30.6 and `@hono/node-server` to 1.19.19. Still open, needing major upgrades: `zod` 3 → 4 and `react-router-dom` 6 → 7
- Stopped tracking `.DS_Store` files

---

## [0.3.1] — 2026-06-06

### Added

- `api/[[...route]].ts` — Vercel serverless entrypoint; wraps Hono app via `hono/vercel` handle, Node.js 20.x runtime; enables full-stack deployment at a single Vercel domain with no separate backend hosting
- `server/app.ts` — Hono app and route registration extracted into a standalone module; safe to import from Vercel functions without triggering `serve()` or the sequence scheduler
- `vercel.json` — SPA rewrite rule (`/*` → `/index.html`) for React Router; explicit `buildCommand` and `outputDirectory` for Vite

### Fixed

- **Login "Failed to Fetch" on Vercel** — `VITE_API_URL` was defaulting to `http://localhost:3001` in production (env vars not set in Vercel dashboard); updated `client.ts` default to `http://localhost:3001/api` and documented that `VITE_API_URL=/api` must be set in Vercel
- **Auth response shape mismatch** — `POST /auth/login`, `POST /auth/register`, and `GET /auth/me` were returning raw Drizzle rows (snake_case: `org_id`, `created_at`) but the frontend `User` and `Org` types expect camelCase (`orgId`, `createdAt`); added `toUser()` / `toOrg()` mapping helpers in `server/routes/auth.ts`
- **SPA routing 404s** — direct navigation to `/login`, `/app/*` etc. returned 404 from Vercel CDN with no `vercel.json` in place

### Changed

- `server/index.ts` — now imports `app` from `server/app.ts`; only responsible for `serve()` startup and `startSequenceScheduler()` (local dev)

---

## [0.3.0] — 2026-05-19

### Added

**CRM health adapters**

- **Salesforce adapter** (`src/lib/adapters/salesforce.ts`) — REST + Tooling API; maps CustomObjects, CustomFields, Flows, DuplicateRules, User activity to `RawHealthPayload`; OAuth Connected App credentials
- **HubSpot adapter** (`src/lib/adapters/hubspot.ts`) — Private App Token auth; maps Properties API (contacts/companies/deals), automation flows, and user activity; automatic portal ID resolution from token introspection

**AI-powered intelligence layer**

- `src/lib/ai/dealIntelligence.ts` — Claude-powered deal scoring: close probability 0–100, risk level, observable signals, and recommended next action
- `src/lib/ai/enrichment.ts` — Contact enrichment from name + email domain + company; returns industry, size estimate, job title suggestion, LinkedIn hint, and confidence notes
- `src/lib/ai/autoSegment.ts` — Natural language → `SegmentFilter[]`; describe an audience in plain English and Claude generates the structured filters
- ✦ AI Intel button on pipeline deal cards (overlay with probability ring, risk badge, signals, recommendation)
- ✦ Enrich button in contact detail panel (shows enrichment result inline)
- ✦ AI Segment button in Marketing segments tab (modal + pre-filled segment form)

**Knowledge Base module**

- `server/routes/kb.ts` — 9 endpoints: categories CRUD + articles CRUD + publish action
- `src/pages/knowledge/KnowledgeBase.tsx` — three-panel UI: category sidebar, article list, article detail; inline create/edit modals; empty state with CTA
- `src/hooks/useKbStore.ts` — Zustand store for categories, articles, and active article
- `server/db/schema.ts` — `kb_categories` and `kb_articles` tables
- Mock seed: 3 categories, 10 articles (mix of draft/published) in `src/lib/api/mock.ts`
- Sidebar nav entry (module-gated via `org.modules.knowledge`)

**Webhook system**

- `server/routes/webhooks.ts` — CRUD + test-ping endpoint; auto-generates HMAC-SHA256 signing secret; masks secret in responses; validates HTTPS URLs; 13 event types supported
- `server/lib/webhookDispatcher.ts` — parallel delivery with HMAC-SHA256 `X-Vytal-Signature` header; 5-second timeout per request; `Promise.allSettled` (never throws)
- `server/db/schema.ts` — `webhooks` table

**Sequence delivery engine**

- `server/routes/sequences.ts` — enrollment CRUD: enroll/unenroll contacts, list enrollments; fires `sequence.enrolled` and `sequence.completed` webhook events
- `server/lib/sequenceScheduler.ts` — 60-second polling loop; processes `email`/`wait`/`condition` steps; advances `current_step`, computes `next_send_at` from `delay_hours`; isolated per-enrollment error handling
- `server/db/schema.ts` — `sequence_enrollments` table

**Infrastructure**

- `Dockerfile` — multi-stage build: Vite frontend + Node API server in one image
- `Dockerfile.dev` — lightweight dev image for `docker compose up`
- `docker-compose.yml` — PostgreSQL 16 + API server + optional frontend dev service
- `.dockerignore`

### Changed

- `src/types/auth.ts` — added `knowledge: boolean` to `Org.modules`
- `server/db/schema.ts` — 5 new tables (now 18 total): `scan_history`, `webhooks`, `kb_categories`, `kb_articles`, `sequence_enrollments`
- `src/lib/adapters/index.ts` — Salesforce and HubSpot now use real adapter manifests and factory instances
- `package.json` — added `@hono/zod-validator` (was used across server routes but missing from dependencies)

---

## [0.2.0] — 2025-05-16

### Added

**Headless CRM platform**

- `server/` — Hono REST API server with full CRUD for all entities
- Drizzle ORM schema (13 tables): `organizations`, `users`, `contacts`,
  `pipelines`, `pipeline_stages`, `deals`, `activities`, `segments`,
  `campaigns`, `sequences`, `sequence_steps`, `tickets`, `ticket_messages`
- Neon (serverless Postgres) as the data layer; multi-tenant with `org_id` scoping
- JWT authentication with bcryptjs (30-day tokens, owner / admin / member roles)
- `src/lib/api/client.ts` — fully-typed fetch-based API client
- `src/lib/api/mock.ts` — in-memory mock with realistic seed data (works with
  `VITE_USE_MOCK=true`, no backend required)

**New modules**

- **Sales / Pipeline** — drag-and-drop kanban board, multi-pipeline selector,
  deal create / edit modal, contact linkage, per-column value totals
- **Sales / Contacts** — searchable + filterable table, right-side detail panel,
  linked deals, activity log, full CRUD
- **Marketing** — tabbed view: Campaigns (send stats, open/click rates),
  Segments (filter builder), Sequences (expandable step view)
- **Service** — SLA summary bar, priority-bordered ticket cards, SLA countdown
  timers, Conversation + Internal Notes panel per ticket

**Auth & onboarding**

- Login and Register pages
- 5-step onboarding wizard: workspace details → module selection → CRM connect
  → invite team → done (animated SVG checkmark)
- `useAuthStore` — login / register / logout / `loadFromStorage` session restore;
  pre-loaded demo workspace in mock mode

**Layout**

- `AppShell` + `Sidebar` — sticky sidebar with module navigation, org badge,
  plan indicator, user menu, and sign-out
- `Settings` page — workspace info, module toggles, API configuration reference

**Types**

- `src/types/auth.ts` — `User`, `Org`, `UserRole`, `OrgPlan`
- `src/types/crm.ts` — `Contact`, `Deal`, `Pipeline`, `Stage`, `Activity`
- `src/types/marketing.ts` — `Campaign`, `Segment`, `Sequence`, `SequenceStep`
- `src/types/service.ts` — `Ticket`, `TicketMessage`, `SLAPolicy`

**Tooling**

- `npm run dev:api` — API server (tsx watch)
- `npm run dev:all` — frontend + API in parallel (concurrently)
- `npm run db:push / db:generate / db:studio` — Drizzle database commands
- `tsconfig.server.json` — separate TypeScript config for the API
- `drizzle.config.ts` — Drizzle Kit configuration
- Vite dev proxy: `/api → http://localhost:3001`

### Changed

- Routing redesigned: `/ → /login` (unauthenticated) or `/ → /app`
  (authenticated); legacy `/connect` and `/dashboard` redirect automatically
- `App.tsx` rewritten with `AppShell` layout wrapping all protected routes
- `AIDiagnosisPanel.tsx` — fixed `React.ReactNode` to use `import type { ReactNode }`
- `.env.example` expanded with API server variables

### Fixed

- Missing `src/vite-env.d.ts` — caused `import.meta.env` TypeScript errors

---

## [0.1.0] — 2025-05-16

### Added

- Initial scaffold: Vite + React 18 + TypeScript (strict mode)
- `src/types/health.ts` — full data model: `CRMPlatform`, `OrgConnection`,
  `RawHealthPayload`, `ScoredHealthPayload`, `Issue`, `AIRecommendation`,
  `AIDiagnosis`
- **Dynamics 365 / Dataverse adapter** (`D365Adapter`) — OAuth 2.0 client
  credentials, Dataverse Web API v9.2; maps EntityDefinitions, Workflows,
  SystemUsers, DuplicateRules to `RawHealthPayload`
- Platform-agnostic **scoring engine** (`src/lib/scoring/engine.ts`) — five
  weighted dimensions (schema 25 %, automation 25 %, data quality 20 %,
  security 20 %, adoption 10 %)
- **Claude API integration** (`src/lib/ai/triage.ts`) — model
  `claude-sonnet-4-20250514`; structured JSON diagnosis with risk level,
  summary, and ranked recommendations
- `useVytalStore` — Zustand store for connection, health data, and diagnosis state
- `useScan` — orchestrates connect → fetch → score → AI diagnosis (non-blocking)
- `Connect` page — platform selector + credential form rendered from
  `AdapterManifest`
- `Dashboard` page — KPI row, score ring, dimension bars, issue list,
  AI diagnosis panel, org snapshot
- Adapter registry with stubs for Salesforce, Siebel, HubSpot, Custom
- `CONTRIBUTING.md`, `README.md`
- `.env.example` with `VITE_ANTHROPIC_API_KEY` placeholder
- `.gitignore`

---

[Unreleased]: https://github.com/hareev/vytal/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/hareev/vytal/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/hareev/vytal/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/hareev/vytal/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/hareev/vytal/releases/tag/v0.1.0
