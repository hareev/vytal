# Contributing to Vytal

Thank you for helping build Vytal. This guide covers everything you need to make a successful contribution.

---

## Before you start

- For bug fixes and small improvements, open a PR directly.
- For new features or architectural changes, **open an issue first** so we can align before you invest the time.
- Check open issues and PRs to avoid duplicating work.

All contributions must pass the type-checks and tests (`npm run type-check`, `npm run type-check:api`, `npm run type-check:cli`, `npm test`), which CI runs on every pull request, and follow the code style guidelines below.

Security problems are reported privately, not in issues: see [SECURITY.md](SECURITY.md).

---

## Development setup

```bash
git clone https://github.com/hareev/vytal.git
cd vytal
npm install
cp .env.example .env        # set VITE_USE_MOCK=true for zero-backend dev
npm run dev                  # frontend on http://localhost:5173
```

To work with the API server and a real database:

```bash
# Set DATABASE_URL and JWT_SECRET in .env, then:
npm run db:push              # push schema to Neon
npm run dev                  # frontend + API in parallel
```

---

## What we need most

### 1. CRM connectors and health checks

Vytal has two surfaces: developers onboard CRM orgs and run scans with the CLI, and the app shows the results. A connector is a read-only scan in `core/<platform>/` that turns a CRM's APIs into the shared `RawHealthPayload`, plus evidence for every value. `core/d365/` and `core/salesforce/` are the reference implementations.

1. **Client** (`core/<platform>/client.ts`): a small client that only sends GET requests, with `fetch` injectable so tests can use a fake org.
2. **Analysis** (`core/<platform>/analysis.ts`, optional): pure functions for anything non-trivial (cycle detection, stage paths, duplicate matching), tested on fixtures.
3. **Scan** (`core/<platform>/scan.ts`): fills `RawHealthPayload`. Record an evidence item (`metric`, `value`, `source`, optional `note` and `sampleIds`) for every measured value. If a request fails or a permission is missing, leave that metric `null` and add a `notMeasured` reason. Never send `0` or `false` as a stand-in for unknown: the engine would read it as healthy.
4. **CLI**: add the platform to `cli/vytal.ts` (`vytal scan <platform>`). Read secrets from environment variables, never from flags.
5. **Tests**: add a fake org in `tests/` that answers the requests your scan sends, and assert the payload, the evidence and the not-measured reasons. See `tests/d365.test.ts` and `tests/scan.test.ts`.
6. **Demo** (optional): add a mock org in `src/lib/health/demo/` so demo mode shows the new platform. The demo runs your real scan against it.

Rules for every scan:

- Read only. No POST, PATCH or DELETE to the CRM.
- Keep counts, setup names and record IDs. Never keep record contents, and never put tokens in URLs, logs or evidence.
- One failed request leaves only its own metrics not measured; the rest of the scan carries on.

To add a **check** to an existing platform, add the metric to the scan with evidence, and a rule in the scoring engine (below) if it should affect the score.

Priority targets: **HubSpot**, then the "not measured yet" lists for Dynamics 365 and Salesforce in the README.

### 2. Scoring rules

Rules live in `src/lib/scoring/engine.ts` inside per-dimension functions (`scoreSchema`, `scoreAutomation`, etc.).

A rule:
- Fires against `RawHealthPayload`
- Produces an `Issue` via the `issue()` helper
- Adds a numeric `penalty` (proportional to real-world impact)

Penalty guidelines:

| Severity | Penalty range |
|---|---|
| `critical` | 15 – 25 |
| `high` | 10 – 15 |
| `medium` | 5 – 10 |
| `low` | 1 – 5 |

### 3. API routes

New endpoints go in `server/routes/`. Follow the existing pattern:

- Use Hono's `zod-validator` middleware for request body validation
- Scope all queries to `auth.orgId` from the auth middleware
- Return consistent JSON shapes (`{ data }` for single items, plain arrays for lists)
- Handle `404` and propagate errors to the global error handler (don't swallow)

### 4. Frontend modules

New pages go in `src/pages/<module>/`. Follow the existing conventions:

- Inline styles using CSS custom properties (`var(--bg-card)`, `var(--accent)`, etc.)
- Named exports (no default exports from component files)
- `import type { ReactNode } from 'react'` — never `React.ReactNode` without an import
- `useEffect(() => { loadX() }, [])` for data loading on mount
- Empty states with a descriptive icon, message, and CTA button
- Fixed overlay modals with click-outside-to-close (`if (e.target === e.currentTarget) onClose()`)
- No `any`, no `@ts-ignore`

---

## Code style

- **TypeScript strict mode** — `noImplicitAny`, `strictNullChecks`, `noUnusedLocals`, `noUnusedParameters` are all on
- **No CSS frameworks** — inline styles only, CSS custom properties for theming
- **No default exports** from component files; use named exports
- **No comments explaining what the code does** — only comments explaining *why* (hidden constraints, workarounds, non-obvious invariants)
- **No backwards-compat shims** — if something is unused, delete it

---

## Pull request checklist

Before submitting:

- [ ] `npm run type-check`, `type-check:api` and `type-check:cli` pass with zero errors
- [ ] `npm test` passes, and new scan logic or rules have tests against a fake org
- [ ] No credentials, tokens, real org URLs or real record data in code, fixtures or screenshots
- [ ] New files are in the correct directory (see architecture in README)
- [ ] No `any` types or `@ts-ignore` suppressions
- [ ] Mock data updated if you added a new entity type (`src/lib/api/mock.ts`)
- [ ] `CHANGELOG.md` updated under `[Unreleased]` with a brief description
- [ ] PR description explains *why* the change is needed, not just what it does

---

## Reporting bugs

Open a [bug report](https://github.com/hareev/vytal/issues/new/choose) and include:

- The platform / CRM adapter involved (if applicable)
- What you expected to happen
- What actually happened
- Steps to reproduce
- Any relevant error messages from the console

Remove credentials, tokens and real org data before pasting anything. Security problems go by email, as described in [SECURITY.md](SECURITY.md).

---

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
