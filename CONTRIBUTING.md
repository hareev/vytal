# Contributing to Vytal

Thank you for helping build Vytal, an open-source application health-check tool. This guide covers everything you need to make a successful contribution.

---

## Before you start

- For bug fixes and small improvements, open a PR directly.
- For new features or architectural changes, **open an issue first** so we can align before you invest the time.
- Check open issues and PRs to avoid duplicating work.

All contributions must pass the type-checks and tests (`npm run type-check`, `npm test`), which CI runs on every pull request, and follow the code style guidelines below.

Security problems are reported privately, not in issues: see [SECURITY.md](SECURITY.md).

---

## Development setup

```bash
git clone https://github.com/hareev/vytal.git
cd vytal
npm install
npm run type-check
npm test                     # scans run against mock orgs; no credentials needed
npm run vytal -- --help
```

To scan a real Dynamics 365 environment, export the `D365_*` variables listed in `.env.example` (for example, fill in a copy named `.env` and run `set -a; . ./.env; set +a`). Salesforce scans reuse your Salesforce CLI login.

---

## What we need most

### 1. Scanners and health checks

A scanner is a read-only scan in `core/<app>/` that turns an application's APIs into the shared `RawHealthPayload`, plus evidence for every value. CRMs come first, but any application that fits the six dimensions can have one. `core/d365/` and `core/salesforce/` are the reference implementations.

1. **Client** (`core/<platform>/client.ts`): a small client that only sends GET requests, with `fetch` injectable so tests can use a fake org.
2. **Analysis** (`core/<platform>/analysis.ts`, optional): pure functions for anything non-trivial (cycle detection, stage paths, duplicate matching), tested on fixtures.
3. **Scan** (`core/<platform>/scan.ts`): fills `RawHealthPayload`. Record an evidence item (`metric`, `value`, `source`, optional `note` and `sampleIds`) for every measured value. If a request fails or a permission is missing, leave that metric `null` and add a `notMeasured` reason. Never send `0` or `false` as a stand-in for unknown: the engine would read it as healthy.
4. **CLI**: add the platform to `cli/vytal.ts` (`vytal scan <platform>`). Read secrets from environment variables, never from flags.
5. **Tests**: add a fake org in `tests/` (or `tests/fixtures/`) that answers the requests your scan sends, and assert the payload, the evidence and the not-measured reasons. See `tests/d365.test.ts`, `tests/scan.test.ts` and `tests/demoOrgs.test.ts`.

Rules for every scan:

- Read only. No POST, PATCH or DELETE to the application.
- Keep counts, setup names and record IDs. Never keep record contents, and never put tokens in URLs, logs or evidence.
- One failed request leaves only its own metrics not measured; the rest of the scan carries on.

To add a **check** to an existing platform, add the metric to the scan with evidence, and a rule in the scoring engine (below) if it should affect the score.

Priority targets: the "not measured yet" lists for Dynamics 365, Salesforce and HubSpot in the README, then new applications.

### 2. Scoring rules

Rules live in `core/scoring/engine.ts` inside per-dimension functions (`scoreSchema`, `scoreAutomation`, etc.).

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

### 3. Reports

The HTML and JSON reports are built in `core/report/healthReport.ts`. Keep them self-contained (no external scripts, fonts or images) so they can be emailed and printed.

---

## Code style

- **TypeScript strict mode** — `noImplicitAny`, `strictNullChecks`, `noUnusedLocals`, `noUnusedParameters` are all on
- **Named exports** only; no default exports
- **No new runtime dependencies** without an issue first; the CLI runs on Node's standard library
- **No comments explaining what the code does** — only comments explaining *why* (hidden constraints, workarounds, non-obvious invariants)
- **No backwards-compat shims** — if something is unused, delete it

---

## Pull request checklist

Before submitting:

- [ ] `npm run type-check` passes with zero errors
- [ ] `npm test` passes, and new scan logic or rules have tests against a fake org
- [ ] No credentials, tokens, real org URLs or real record data in code, fixtures or screenshots
- [ ] New files are in the correct directory (see the project layout in README)
- [ ] No `any` types or `@ts-ignore` suppressions
- [ ] `CHANGELOG.md` updated under `[Unreleased]` with a brief description
- [ ] PR description explains *why* the change is needed, not just what it does

---

## Reporting bugs

Open a [bug report](https://github.com/hareev/vytal/issues/new/choose) and include:

- The application and scanner involved (if applicable)
- What you expected to happen
- What actually happened
- Steps to reproduce
- Any relevant error output from the CLI

Remove credentials, tokens and real org data before pasting anything. Security problems go by email, as described in [SECURITY.md](SECURITY.md).

---

## License

By contributing, you agree that your contributions are licensed under the [MIT License](./LICENSE).
