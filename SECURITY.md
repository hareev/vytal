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

- vulnerabilities in a scanned platform itself (report those to Microsoft, Salesforce or HubSpot)
- issues that need a compromised machine, CI runner or CRM admin account
- the mock orgs in `tests/`, which hold no real data
- versions before 0.4.0 that included the hosted web app and API, which are no longer maintained
- reports from automated scanners with no demonstrated impact

## How Vytal handles credentials

These are design commitments; a way to break any of them is a vulnerability worth reporting.

- **Scans are read-only.** Dataverse and Salesforce calls are GET only. Microsoft Graph reads use GET, plus `/$batch` carrying GET requests only.
- **Credentials stay with the person running the scan.** The CLI reads the Salesforce token from the Salesforce CLI and the Dynamics 365 client secret from the `D365_CLIENT_SECRET` environment variable, never from a flag. Neither is written to disk or sent anywhere but the application being scanned.
- **Nothing is uploaded by default.** There is no Vytal service; evidence files and reports are written locally. The opt-in `--diagnose` flag sends scores, check coverage and finding titles and descriptions to the Anthropic API, never record contents, record IDs, setup names, the org name or its URL.
- **Tokens only go where they belong.** The HubSpot token is read from `HUBSPOT_ACCESS_TOKEN` and sent in the `Authorization` header only, never in a URL. Clients refuse to follow a paging link or path to another host, the Dynamics 365 org URL must be `https://`, and the Salesforce instance URL from the Salesforce CLI must be `https://`.
- **Evidence files are untrusted input to `vytal report`.** It validates the file, re-scores the measured values and escapes all text, so a crafted file cannot inject script into a report.
- **Evidence files and reports hold no record contents.** They carry counts, setup names, stage names and record IDs.
- **Anthropic credentials** for `--diagnose` are read by the Anthropic SDK from `ANTHROPIC_API_KEY` or an `ant auth login` profile; Vytal never stores them.
