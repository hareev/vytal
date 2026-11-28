# Security policy

Vytal reads CRM orgs (Dynamics 365, Salesforce) with credentials that can see a company's configuration and records, and it stores scan results. Please report security problems privately so they can be fixed before they are public.

## Reporting a vulnerability

**Email hareev@gmail.com** with the subject line `[vytal security]`.

Please do not open a public GitHub issue, pull request or discussion for a security problem.

Include what you can of:

- what the problem is and what an attacker could do with it
- the affected area (CLI, API route, app page, a `core/` scan) and the version or commit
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
| 0.3.x | ✅ |
| older | ❌ |

## Scope

In scope:

- the API server (`server/`, `api/`): authentication, authorisation, organisation scoping, input validation
- the CLI (`cli/`): handling of the saved API token and CRM credentials
- the CRM scans (`core/`): anything that could make a scan write to a CRM org, or leak record contents or tokens into evidence files, logs or pushed results
- the web app (`src/`): cross-site scripting, token handling, data shown to the wrong organisation
- secrets or personal data committed to this repository

Out of scope:

- vulnerabilities in a CRM platform itself (report those to Microsoft or Salesforce)
- issues that need a compromised machine, CI runner or CRM admin account
- missing hardening on demo (mock mode) deployments, which hold no real data
- reports from automated scanners with no demonstrated impact

## How Vytal handles credentials

These are design commitments; a way to break any of them is a vulnerability worth reporting.

- **Scans are read-only.** Dataverse and Salesforce calls are GET only. Microsoft Graph reads use GET, plus `/$batch` carrying GET requests only.
- **CRM credentials stay with the developer.** The CLI reads the Salesforce token from the Salesforce CLI and the Dynamics 365 client secret from the `D365_CLIENT_SECRET` environment variable, never from a flag. Neither is written to disk or sent to the Vytal API.
- **Pushed scans hold no record contents.** They carry counts, setup names, stage names and record IDs.
- **The Vytal API token** is saved to `~/.vytal/config.json` with owner-only permissions.
- **The Anthropic API key** lives on the server only. The AI diagnosis prompt carries scores and issue titles, never record contents.
