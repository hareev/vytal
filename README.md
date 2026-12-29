# Vytal: open-source application health checks

> Find out how healthy the applications you already run really are, with the evidence behind every score. It starts with CRMs: Dynamics 365 and Salesforce.

![License](https://img.shields.io/badge/license-MIT-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue)
![Node](https://img.shields.io/badge/node-%3E%3D20-green)

Vytal is a command-line health check. It runs a **read-only** scan of an application, scores it from 0 to 100 across six dimensions, and writes an evidence file that records the API request behind every value. Anything it can't measure is reported as *not measured*, never counted as healthy. An optional HTML report turns the scan into something you can hand to a client or a steering group.

- **Read-only.** Scans send only GET requests and change nothing.
- **Local.** Credentials stay on your machine or in your CI. Results are files you own; there is no hosted service.
- **Evidence first.** Every metric names its source query, with sample record IDs for findings.
- **Extensible.** Each application is a scanner in `core/<app>/` that feeds a shared scoring engine and report. CRMs come first; the same structure takes other applications.

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.20636033.svg)](https://doi.org/10.5281/zenodo.20636033)

Website: https://hareev.github.io/vytal/

- [Quick start](#quick-start)
- [Supported applications](#supported-applications)
- [Six health dimensions](#six-health-dimensions)
- [Dynamics 365 scan](#dynamics-365-scan)
- [Salesforce scan](#salesforce-scan)
- [Reports and evidence files](#reports-and-evidence-files)
- [Add a new scanner](#add-a-new-scanner)
- [Project layout](#project-layout)
- [Roadmap](#roadmap)
- [Contributing](#contributing)

---

## Quick start

Requires Node.js 20 or later.

```bash
git clone https://github.com/hareev/vytal.git
cd vytal
npm install
npm run vytal -- --help
```

Scan a Salesforce org (reuses your Salesforce CLI login):

```bash
sf org login web --alias my-org          # once, in your browser
npm run vytal -- scan salesforce --target-org my-org --out reports --report
```

Scan a Dynamics 365 environment (app registration):

```bash
export D365_CLIENT_SECRET=...            # read from the environment only, never a flag
npm run vytal -- scan d365 --org-url https://<org>.crm.dynamics.com \
  --tenant-id <tenant-id> --client-id <app-id> --out reports --report
```

Each scan prints a summary, writes `vytal-<platform>-<orgId>-<time>.json`, and with `--report` writes a self-contained HTML report next to it. Schedule the same command weekly (cron or CI) and keep the files to build a history.

## Supported applications

| Application | Status |
|---|---|
| Dynamics 365 / Dataverse | ✅ Scanner (`core/d365`) |
| Salesforce | ✅ Scanner (`core/salesforce`) |
| HubSpot | 🔜 Planned; an earlier adapter exists in `core/adapters/hubspot.ts` |
| Zoho CRM, SugarCRM, Pega, Freshsales, Pipedrive | 📋 Planned |
| Other business applications | 📋 Welcome: see [Add a new scanner](#add-a-new-scanner) |

## Six health dimensions

| Dimension | Weight | Measures |
|---|---|---|
| Schema hygiene | 18.75% | Unused fields and entities, naming violations, deprecated objects |
| Automation complexity | 18.75% | Circular dependencies, nesting depth, missing error handling |
| Data quality | 15% | Duplicates, incomplete required fields, stale records |
| Security posture | 15% | Over-privileged roles, dormant admins, audit log gaps |
| Adoption health | 7.5% | Active user ratios, feature use |
| Process fit | 25% | Whether work follows the process as built: skipped stages, backward moves, deals entered already closed |

Weights apply to measured dimensions only and are renormalised. When process fit is not measured (Dynamics 365 today, or a Salesforce org with too little deal history), the other five keep their original 25 : 25 : 20 : 20 : 10 split, so those scores are unchanged.

Checks a scan could not measure are reported as "not measured" and left out of the score. The overall score is weighted over the dimensions that were measured. The rules are in `core/scoring/engine.ts`.

## Dynamics 365 scan

```bash
export D365_CLIENT_SECRET=...
npm run vytal -- scan d365 --org-url https://<org>.crm.dynamics.com \
  --tenant-id <tenant-id> --client-id <app-id>
```

`--org-url`, `--tenant-id` and `--client-id` can also come from `D365_ORG_URL`, `D365_TENANT_ID` and `D365_CLIENT_ID` (see `.env.example`). The scan code is in `core/d365/`. It only sends GET requests to Dataverse and Microsoft Graph, and the evidence file records the request behind every metric.

**Permissions the app registration needs:**
- An application user in the environment with a security role that can read metadata, workflows, users, saved views, contacts, accounts and audit history.
- Optional, for dormant admins and MFA: Microsoft Graph application permissions `User.Read.All`, `AuditLog.Read.All` and `UserAuthenticationMethod.Read.All`, with admin consent, and Entra ID P1 or P2. Without them those two checks show as "not measured" and the rest of the scan still runs.

`scripts/test-d365.ts` is a separate connectivity check for an app registration, if a scan cannot connect.

**What it measures today**

| Area | Metrics | Source |
|---|---|---|
| Schema | Entities, custom entities, own custom entities with no records, naming violations (custom entities on a default publisher prefix such as `new_`, or on no declared publisher prefix; Microsoft entities left out), deprecated columns still used by active views | `EntityDefinitions`, `publishers`, `RetrieveTotalRecordCount`, `savedqueries` FetchXML, attribute `DeprecatedVersion` |
| Automation | Cloud and desktop flows, active and inactive; flow loops (a flow writes a row that fires another flow's Dataverse trigger, found by depth-first search over the trigger graph); flows with no failure branch; deepest nesting | `workflows` and each cloud flow's `clientdata` definition |
| Data quality | Up to 5,000 active contacts and 5,000 active accounts: duplicates (same email or name), records with a business-required column empty, records not modified in 30, 90 and 180 days | Entity attributes (`RequiredLevel`), `contacts`, `accounts` |
| Security | Users, System Administrators in any business unit, auditing on or off, dormant admins (no sign-in for 90 days), users with no MFA method registered | `systemusers`, `organizations`, Graph `signInActivity` and `userRegistrationDetails` |
| Adoption | Licensed users, licensed users who opened the CRM in the last 30 days, flows per active user | `systemusers`, `audits` (User Access via Web; needs user access auditing on) |

**Not measured yet:** total and unused fields, Process Builder style deprecated automation (plugins and classic workflows), flows not run in 90 days, over-privileged roles, feature use, and process fit.

The Dynamics 365 scan has been tested against mock orgs in `tests/`, not yet against a live org.

## Salesforce scan

The Salesforce scan reuses your Salesforce CLI login, so no Connected App is needed. The access token is read from `sf org display`, kept in memory and never written out.

```bash
sf org login web --alias my-org
npm run vytal -- scan salesforce --target-org my-org --out reports
```

Add `--json` to print the whole evidence file instead of the summary.

**Permissions the scanning user needs:** API Enabled, View Setup and Configuration, and read access to Opportunity and its stage history. A permission that is missing only leaves its own metrics as "not measured".

**What it measures today**

| Area | Metrics | Source |
|---|---|---|
| Schema | Objects, own custom objects, custom objects with no records, custom fields | describeGlobal, `SELECT COUNT()` per object, Tooling `CustomField` |
| Automation | Flows (one per definition, not per version), active and inactive, active Process Builder processes | `FlowDefinitionView` |
| Security | Users, admins (Modify All Data or Customize Application), admins not logged in for 90 days, profiles and permission sets with Modify or View All Data, field history on Account and Opportunity | `User`, `PermissionSetAssignment`, Tooling `FieldDefinition` |
| Adoption | CRM-licensed users, users active in 30 days, flows per active user, setup changes in 30 days | `User.LastLoginDate`, `SetupAuditTrail` |
| Process fit | Closed deals in the last 365 days checked against the stages they actually passed through | `OpportunityStage`, `OpportunityHistory` |
| Reported, not scored | Salesforce Security Health Check score and high-risk settings, org limits at 80% or more, licence use | Tooling `SecurityHealthCheck`, `/limits`, `UserLicense` |

Process fit needs at least 20 closed deals with stage history (and 10 won deals for stage skipping). Below that it reports "not measured" rather than guessing. The "usual path" is the open stages at least half of won deals pass through, so orgs with several sales processes are not flagged for stages their deals never use.

**Not measured yet:** unused fields, naming rules, deprecated objects, flow nesting and error handling, all data quality checks, MFA, feature use, Workflow Rules.

Salesforce Labs' Org Check stays the benchmark for metadata hygiene; Vytal focuses on process fit and a score that compares across applications.

The Salesforce scan has been tested against mock orgs in `tests/`, not yet against a live org.

## Reports and evidence files

- **Evidence file (JSON)**, always written: the scored result, the source query behind every metric, up to five sample record IDs per finding, platform extras (such as Salesforce limits), and a list of what was not measured and why.
- **HTML report**, with `--report` or later with `npm run vytal -- report <evidence-file.json> --out <dir>`: summary and score, check coverage, scores by area, findings with suggested fixes, how the scan works, and an appendix of every measured value. Open it in a browser and print or save as PDF to share. It is built by `core/report/healthReport.ts`.

Both files hold counts, setup names, stage names and record IDs, never record contents or credentials.

## Add a new scanner

A scanner turns one application's read-only API into the shared health model. The scoring engine and report don't know which application they are looking at.

1. **Client** – `core/<app>/client.ts`: a small read-only API client that takes an injectable `fetch` (see `FetchLike` in `core/salesforce/client.ts`), so tests can answer its requests without a live system.
2. **Analysis** – `core/<app>/analysis.ts`: pure functions over the data the client returns (for example flow loop detection in `core/d365/analysis.ts`), each with unit tests.
3. **Scan** – `core/<app>/scan.ts`: calls the client and the analysis and returns
   ```ts
   {
     raw: RawHealthPayload            // core/types.ts; null for anything not measured
     evidence: EvidenceItem[]         // metric, value, source request, optional sample IDs
     notMeasured: NotMeasured[]       // metric and the reason
     extras?: Record<string, unknown> // shown, not scored
   }
   ```
   Leave a metric as `null` when you cannot measure it. Never use 0 or `false` as a stand-in: the engine reads 0 as healthy.
4. **CLI** – add the platform to `PLATFORM_ALIASES` and `main()` in `cli/vytal.ts`, and its id to `CRMPlatform` in `core/types.ts`.
5. **Tests** – a mock org in `tests/fixtures/` served through the mock `fetch`, and a test that runs the real scan and scoring against it (see `tests/scan.test.ts` and `tests/d365.test.ts`).

The six dimensions are written for CRMs and similar business applications (schema, automation, data quality, security, adoption, process fit). An application that fits them can use the engine as it is. One that needs different dimensions is a bigger change to `core/types.ts` and `core/scoring/engine.ts`; open an issue first.

## Project layout

```
vytal/
├── cli/vytal.ts            # Command line: scan, report
├── core/
│   ├── d365/               # Dynamics 365 / Dataverse scanner (client, analysis, scan, run)
│   ├── salesforce/         # Salesforce scanner (client, process fit, scan)
│   ├── scoring/engine.ts   # Six-dimension scoring engine
│   ├── report/             # HTML and JSON health report builders
│   ├── types.ts            # RawHealthPayload, ScoredHealthPayload, issues
│   ├── ai/                 # AI diagnosis and app review (Anthropic API; not wired into the CLI yet)
│   └── adapters/           # Earlier adapter interface and HubSpot adapter (unused; see CHANGELOG)
├── tests/                  # node:test suites; fixtures/ holds mock orgs
├── scripts/test-d365.ts    # Dynamics 365 connectivity check
└── docs/index.html         # GitHub Pages site
```

| Command | What it does |
|---|---|
| `npm run vytal -- <command>` | Run the CLI (`scan`, `report`, `--help`) |
| `npm run type-check` | Type-check everything |
| `npm test` | Run the tests (no credentials needed) |

## Roadmap

Planned, not built yet:

- **Dynamics 365 depth:** a live-org test run, flows not run in 90 days, plugin and classic workflow inventory, and process fit.
- **Salesforce depth:** data quality checks, Workflow Rules, MFA, and Service (Case) process fit.
- **More applications:** HubSpot next, then other CRMs and business applications.
- **AI diagnosis in the CLI:** a prioritised action plan from `core/ai/healthDiagnosis.ts`, opt-in with your own API key.
- **Agent surface:** an MCP tool over the scanners in `core/`.
- **Comparing scans:** the change between two evidence files.

## Contributing

PRs welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md); questions go to [Discussions](https://github.com/hareev/vytal/discussions) (see [SUPPORT.md](SUPPORT.md)). Report security problems privately as described in [SECURITY.md](SECURITY.md), never in a public issue. Highest-value contributions right now:

1. **Dynamics 365 checks:** the "not measured yet" list above, in `core/d365/`
2. **Salesforce checks:** the "not measured yet" list above, in `core/salesforce/`
3. **HubSpot scanner:** a `core/hubspot/` scan and a `vytal scan hubspot` command
4. **Scanners for other applications**, following [Add a new scanner](#add-a-new-scanner)
5. **Scoring rules:** add rules to `core/scoring/engine.ts`, with tests in `tests/`

Open an issue before starting anything large.

## Citing Vytal

Use GitHub's **Cite this repository** button (from [CITATION.cff](CITATION.cff)), or cite the white paper:

> Vadivel, H. (2026). *Vytal: An Open-Source AI-Powered CRM Health Intelligence Platform* (v1.2). Zenodo. https://doi.org/10.5281/zenodo.20636033

The white paper describes the earlier version, which also included a hosted CRM; the health-check method it describes is what this repository keeps.

## License

MIT. Use it, fork it, build on it.

*Built by [@hareev](https://github.com/hareev)*
