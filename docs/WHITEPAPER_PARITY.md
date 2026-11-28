# White paper parity

How the code compares with the Vytal white paper. Updated when either changes.

- **Paper:** Hariprasad Vadivel, *Vytal: An Open-Source AI-Powered CRM Health Intelligence Platform*, Zenodo, record version 1.2, published 11 June 2026. [doi:10.5281/zenodo.20636033](https://doi.org/10.5281/zenodo.20636033). The PDF describes software **v0.3.0**.
- **Code:** `main` plus branch `claude/white-paper-parity` (package version 0.3.0).
- **Checked:** 28 November 2026.

The paper says *"All architectural descriptions in this paper correspond to the main branch as of the publication date."* That no longer holds in either direction. Since publication the code has grown past the paper (process fit, the Salesforce scan, evidence export). This branch builds most of what the paper described for Dynamics 365 but the code lacked. The rest is listed below, either as still to build or as text the paper should change.

### Status key

| Mark | Meaning |
|---|---|
| ✅ | Code matches the paper |
| 🆕 | Built on this branch to match the paper |
| ✏️ | Code differs on purpose: the paper should be updated |
| ❌ | In the paper, not in the code yet |

---

## 1. Architecture (paper §III, §VI)

| Paper claim | Code | Status |
|---|---|---|
| React SPA with Vite, TypeScript, Zustand, Recharts | Same | ✅ |
| Four modules: Vytal Scan, Sales, Marketing, Service | Those four plus Knowledge Base, Webhooks, Channel Capture (preview) and CRM Validator (preview) | ✅ (code has more) |
| Mock mode renders **all four modules** on fixture data | 🆕 Vytal Scan (CRM Health) runs the real scans and engine over four mock CRM orgs, so the demo shows exactly what the code computes. Sales, Marketing and Service pages are API references, not fixture-driven UIs. | 🆕 / ❌ |
| Hono REST API, JWT on all endpoints | Same, apart from register, login and the public `/api/ingest/:source` | ✅ |
| Drizzle ORM on Neon serverless Postgres | Same; any Postgres works | ✅ |
| One scan endpoint runs the adapter calls, scores, calls Claude and returns everything | 🆕 Scans run in the CLI (`vytal scan ... --push`), which scores them with the shared engine. The API stores each pushed scan and runs the Claude diagnosis on it; the app only reads results. | ✏️ |
| `BaseAdapter` is an abstract class with `fetchSchema()`, `fetchFlows()`, `fetchUsers()`, `fetchSecurityConfig()` returning `SchemaReport`, `FlowReport`, `UserReport`, `SecurityReport` | `BaseAdapter` is an interface with `connect()`, `validateConnection()`, `fetchHealthPayload()`. They return one `RawHealthPayload`, in which every metric may be `null` (not measured). Server-side scans live in `core/d365` and `core/salesforce`. | ✏️ |
| No CRM SDK type crosses the adapter boundary; the engine is platform-agnostic | Same | ✅ |
| D365 auth: OAuth 2.0 client credentials with Entra ID | Same | ✅ |
| All D365 calls run in parallel via `Promise.all()` | The independent reads run in parallel. Reads that depend on them (record counts, view columns, Graph) follow. | ✅ |
| A mock adapter is the default in **all CI/CD runs** | 🆕 CI added (`.github/workflows/ci.yml`: type-checks, tests, build). Tests use fake orgs, not a mock adapter. | 🆕 / ✏️ |
| Salesforce adapter in progress, using the REST and **Metadata** APIs | Salesforce scan works from the command line (`npm run scan`). It uses the REST, Tooling and limits APIs, not the Metadata API, and writes an evidence file. | ✏️ |
| HubSpot, Zoho, SugarCRM, Pega, Freshsales, Pipedrive planned | Manifests registered. HubSpot adapter stubbed. | ✅ |

## 2. Scoring model (paper §IV)

| Paper claim | Code (`src/lib/scoring/engine.ts`) | Status |
|---|---|---|
| Each dimension starts at 100 and loses points per violation | Same | ✅ |
| **Five** dimensions weighted 25 / 25 / 20 / 20 / 10 | **Six** dimensions: Process fit (25%) was added. When process fit is not measured (all D365 scans today), the other five keep exactly 25 : 25 : 20 : 20 : 10. | ✏️ |
| Composite is the weighted sum | Weighted over **measured** dimensions only. A check with no data is "not measured", never healthy. | ✏️ |
| Health bands, e.g. "Good (70–84)" | Dashboard: Healthy ≥ 80, Watch ≥ 65, Needs attention ≥ 50, Critical below 50 | ✏️ |

### Sub-metrics

| Dimension | Paper sub-metric | Code | Status |
|---|---|---|---|
| Schema | Custom entity ratio | Rule above 50% custom. Measured on D365 and Salesforce. | ✅ |
| Schema | Naming convention violations | 🆕 D365: own custom entities on a default publisher prefix (`new_`, CDS Default Publisher `cr…`) or on no declared publisher's prefix. Microsoft publisher entities are left out. | 🆕 |
| Schema | Deprecated field density | 🆕 D365: columns with `DeprecatedVersion` set that active public views still use (a count, not a density) | 🆕 |
| Automation | Circular dependencies by graph traversal | 🆕 D365: trigger graph of active cloud flows (a write to a table fires another flow's Dataverse trigger on that table and message, with update filtering columns respected). Loops found by depth-first search (Tarjan). Classic workflows and plugins are not in the graph. | 🆕 |
| Automation | Inactive flow ratio with a **90-day** threshold | Ratio of turned-off flows (above 15%). There is no "not run in 90 days" check. | ❌ |
| Automation | Error handling coverage | 🆕 D365: active cloud flows with no action set to run after `Failed` or `TimedOut` | 🆕 |
| Data quality | Duplicate contact / account rate | 🆕 D365: up to 5,000 active contacts (by email) and accounts (by name) | 🆕 |
| Data quality | Required field completion % | 🆕 D365: business-required columns empty, same sample | 🆕 |
| Data quality | Record staleness, **180-day** threshold | 🆕 New rule: records not modified in 180 days above 25% of the sample. Measured on D365. | 🆕 |
| Security | Dormant admins, **60-day** threshold | 🆕 D365 via Graph `signInActivity`. The threshold is **90 days**, the same as the Salesforce scan, so counts compare across CRMs. | 🆕 / ✏️ |
| Security | Admin spread, 10% threshold | Same (with more than 3 admins). D365 now counts System Administrators in every business unit. | ✅ |
| Security | MFA enforcement | 🆕 New rule. D365 via Graph `userRegistrationDetails`: users with **no MFA method registered**. That checks registration, not a Conditional Access policy. Dataverse's Organization entity has no MFA setting, so the paper's source is wrong. | 🆕 / ✏️ |
| Security | Audit logging status | Same | ✅ |
| Adoption | Active user ratio (30-day window) | 🆕 D365: licensed users with a *User Access via Web* audit event in 30 days (needs user access auditing). Salesforce uses `LastLoginDate`. | 🆕 |
| Adoption | Feature utilisation breadth | A rule exists, but no connector measures it | ❌ |
| Adoption | Login frequency | No rule, not measured | ❌ |

## 3. AI diagnostic layer (paper §III-D, §V)

| Paper claim | Code (`server/lib/healthDiagnosis.ts`) | Status |
|---|---|---|
| Claude Sonnet, called from the server | Same (`ANTHROPIC_MODEL`, default `claude-sonnet-4-6`) | ✅ |
| No record-level content or PII in the prompt | Same: scores, coverage and issue titles and descriptions only | ✅ |
| Prompt includes record counts, licensed user count and scan timestamp | Sends platform, org name, scores, check coverage and the top 8 critical and high issues | ✏️ |
| Output is an array of findings with `dimension`, `severity`, `title`, `description`, `recommended_action` | Output is `summary`, `riskLevel` and 1–8 ranked `recommendations` with `title`, `rationale`, `effort`, `impact`, `dimension` | ✏️ |
| If Claude is unavailable, scores stay and the diagnosis is marked pending for retry | 🆕 The scan is stored with its scores either way. The CLI reports the diagnosis error, and the report says no diagnosis was saved; pushing the next scan retries. | 🆕 |
| The score can be tracked over time | 🆕 Each pushed scan is stored in full (`scan_history`). CRM Health shows every org with a sparkline, and each org's report has a score history chart and table. | 🆕 |

## 4. Channel Capture (paper §VII)

| Paper claim | Code | Status |
|---|---|---|
| Channel listeners on Microsoft Graph (Teams, Outlook), Slack Events, Zoom webhooks, LinkedIn messaging | Preview adapters for Gmail, Outlook, Slack, Teams and web forms. No Zoom or LinkedIn. | ❌ (partly) |
| LLM extraction of participants, commitments and deal signals | Preview: `server/lib/captureProcessor.ts` extracts contacts and deals | ✅ (preview) |
| CRM writes with no user intervention | Each capture is accepted or dismissed by a user | ✏️ |
| Bidirectional: CRM context shown back in the channel | Not built | ❌ |
| Health Feedback layer checking Channel Capture writes in real time | Not built (the paper presents it as the platform's direction) | ❌ |

## 5. Evaluation (paper §VIII)

The Contoso case study (score 74, nine AI findings) cannot be reproduced from the published code. The D365 scan on `main` at publication measured only the custom entity ratio, inactive flows, admin ratio and auditing. On this branch the D365 scan measures nearly every sub-metric the case study reports. The case study still needs to be run again on a real org, with the evidence file kept, before its numbers can be cited as reproducible. Two specifics would differ: the dormant admin window is 90 days rather than 60, and "MFA enforced" becomes "users without an MFA method registered".

## 6. Future work in the paper (§IX)

| Item | Status |
|---|---|
| Calibrate dimension weights from a multi-org dataset | Not started; scan history now stores the scores this would need |
| Channel Capture adapters for Teams (Graph), Slack Events and Zoom | Teams and Slack in preview; no Zoom |
| Real-time write validation of Channel Capture against the scoring model | Not started |
| Longitudinal rescan studies | Scans are now saved per org (🆕); no analysis yet |
| SLA-aware health scoring | Not started |

## 7. In the code but not in the paper

- **Process fit**, the sixth dimension (25% when measured). It covers skipped stages, backward stage moves and deals entered already closed, read from Salesforce opportunity history.
- **Not measured, never healthy.** Unmeasured checks are listed and left out of the score.
- **Salesforce scan from the command line**, with an evidence file listing the query behind each metric and sample record IDs. It also reports the Security Health Check, org limits and licences.
- **Evidence trail for D365 (🆕).** The request behind each metric and the reason a metric was not measured, in the Evidence JSON export.
- **Client report export** as self-contained HTML and evidence JSON.
- **Headless platform modules:** Knowledge Base, signed webhooks, sequence scheduler, CRM Validator.

## 8. Still to do

In code:

1. Flows not run in 90 days, for the paper's inactive flow definition.
2. Login frequency and feature utilisation for adoption.
3. A live-org run of the D365 scan, to replace the fake-org tests as the only check.

In the next version of the paper (suggested v1.3):

1. Six dimensions, the process fit rationale, renormalisation over measured dimensions, and the "not measured" rule.
2. The CLI-onboard, app-read model, and connectors as `core/` scans instead of the `BaseAdapter` classes.
3. The diagnosis output schema (summary, risk level, ranked recommendations with effort and impact).
4. Dormant admins at 90 days. MFA as registration through Graph, not an Organization setting.
5. Dashboard bands (80 / 65 / 50) instead of "Good 70–84".
6. Salesforce scan through the REST and Tooling APIs from the command line.
7. Mock mode and CI described as they are, and the "corresponds to the main branch" sentence tied to a tag or commit.
8. Make the record title and the PDF title the same. The record says *Health Intelligence Platform*, while the PDF file name and metadata say *Health and Headless Platform*.
