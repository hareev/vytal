## What and why

<!-- What does this change, and what problem does it solve? Link the issue: Closes #123 -->

## How it was tested

<!-- Commands you ran, fake orgs or fixtures you added, screenshots for UI changes. -->

## Checklist

- [ ] `npm run type-check`, `npm run type-check:api` and `npm run type-check:cli` pass
- [ ] `npm test` passes, and new logic has tests (scans and rules are tested against fake orgs in `tests/`)
- [ ] Scans stay read-only, and anything a scan cannot read is reported as not measured, never healthy
- [ ] No credentials, tokens, real org URLs or real record data in code, fixtures, screenshots or logs
- [ ] `CHANGELOG.md` updated under `[Unreleased]`
- [ ] Docs updated (README, CONTRIBUTING) if behaviour or setup changed
