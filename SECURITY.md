# Security policy

Vytal reads applications (today the CRMs Dynamics 365 and Salesforce) with credentials that can see a company's configuration and records, and it writes scan results to local files. Please report security problems privately so they can be fixed before they are public.

## Reporting a vulnerability

**Email hareev@gmail.com** with the subject line `[vytal security]`.

Please do not open a public GitHub issue, pull request or discussion for a security problem.

Include what you can of:

- what the problem is and what an attacker could do with it
- the affected area (CLI, a `core/` scanner, the report) and the version or commit
- steps to reproduce, or a proof of concept
- any logs or screenshots, with credentials, tokens and real org data removed

### What to expect

| Step | Target |
|---|---|
| Acknowledge your report | within 3 working days |
| First assessment (accepted or not, and severity) | within 10 working days |
| Fix or mitigation for a confirmed high or critical issue | within 30 days |

You will be kept informed until the issue is fixed. If you would like credit, you will be named in the release notes and in `CHANGELOG.md` once the fix is released; say if you would rather stay anonymous.

## Supported versions

Vytal is pre-1.0. Security fixes go into the `main` branch and the next release only.

| Version | Supported |
|---|---|
| `main` | ✅ |
| 0.4.x | ✅ |
| older | ❌ |

## Scope

In scope:

- the CLI (`cli/`): handling of the credentials it reads
- the scanners (`core/`): anything that could make a scan write to an application, or leak record contents or tokens into evidence files, reports or logs
- the HTML report (`core/report/`): script injection through values read from a scanned application
- secrets or personal data committed to this repository

Out of scope:

- vulnerabilities in a CRM platform itself (report those to Microsoft or Salesforce)
- issues that need a compromised machine, CI runner or CRM admin account
- the mock orgs in `tests/`, which hold no real data
- versions before 0.4.0 that included the hosted web app and API, which are no longer maintained
- reports from automated scanners with no demonstrated impact

## How Vytal handles credentials

These are design commitments; a way to break any of them is a vulnerability worth reporting.

- **Scans are read-only.** Dataverse and Salesforce calls are GET only. Microsoft Graph reads use GET, plus `/$batch` carrying GET requests only.
- **Credentials stay with the person running the scan.** The CLI reads the Salesforce token from the Salesforce CLI and the Dynamics 365 client secret from the `D365_CLIENT_SECRET` environment variable, never from a flag. Neither is written to disk or sent anywhere but the application being scanned.
- **Nothing is uploaded.** There is no Vytal service; evidence files and reports are written locally.
- **Evidence files and reports hold no record contents.** They carry counts, setup names, stage names and record IDs.
- **The Anthropic API key**, if you use the modules in `core/ai/`, is read from the environment. The AI diagnosis prompt carries scores and issue titles, never record contents.
