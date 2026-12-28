# Forge Rivals — Parallel Workstream Status

Updated: 2026-12-28
Branch: `feature/beta-match-supervision-numeric-ids`

This is an evidence-based progress snapshot, not a declaration that the game is launch-ready.

## Workstreams

| Workstream | Completed in source / static tests | Still required before sign-off |
|---|---|---|
| Match Engine | Shared deterministic seeded simulation; BO1/BO2/BO3 series validation; participant/winner validation; routing tests; league report-only bypass guard | Run deterministic seed matrix; test incomplete human rosters against explicit product policy; concurrent autonomous/universal resolver Emulator test; verify progression and rewards exactly once |
| League | 15×8 structure checks; 14-round/56-fixture generator tests; canonical numeric IDs; fixtureKey reservation checks; BO2 validation; winner identity validation in standings rebuild and rollover preflight | Full 840-match season in disposable Emulator; duplicate/mismatched persisted fixture identity rejection; concurrent schedule repair; standings rebuild/replay after interrupted settlement |
| Pyramid Cup | BO1 rounds and BO3 final validation; D1 opening-round rest rules covered by existing source/tests; canonical positive numeric IDs in all three Cup entry points; persisted report and pairing score/winner validation; transactional round fencing | Full 119-fixture lifecycle in disposable Emulator; restart after each round boundary; verify no duplicate fixture/ID; validate final champion and exactly-once prize settlement |
| Tables & Schedule | League schedule shape and home/away balance tests; canonical BO2 score checks; invalid reports excluded from standings; winner/participant identity checks; rollover preflight validation | Reconcile active match docs, schedule, table rows and archives end-to-end; simulate crash between match settlement and projection update; verify deterministic rebuild and archive consistency |

## New work in this pass

### League fixture identity guard
- `season-calendar.ts` now rejects two existing documents that collapse to the same derived fixture identity.
- If a persisted `fixtureKey` is present, it must equal the key derived from season, league, division, group, round and participant ranks.
- Fail-closed errors: `LEAGUE_DUPLICATE_FIXTURE_IDENTITY` and `LEAGUE_EXISTING_FIXTURE_KEY_MISMATCH`.
- Regression source assertions added to `tests/league-schedule-invariants.test.mjs`.
- This does not mutate or rename existing documents. Records with no stored fixtureKey retain the previous compatibility behavior and remain covered by allocator registry validation.

### CI repair
- The previous Match ID workflow failed because `league-bo2-integrity.test.mjs` still asserted the old BO2-only validator call after the standings preflight switched to the participant-aware validator.
- Updated the assertion to require `isValidBo2ParticipantResult` and `winnerId` validation.
- Latest CI for the previous commit: CodeQL passed; Match ID workflow failed on that stale assertion; dependency audit failed due to dependency advisories.
- New CI for the current HEAD is pending and must be checked before treating the changes as validated.

## Readiness interpretation

- `Implemented`: code and focused static/unit assertions exist.
- `Partially validated`: focused CI passed, but full integration lifecycle has not been run.
- `Pending`: requires disposable Firebase Emulator execution or product-rule decision.
- No percentage is assigned because source-level coverage is not equivalent to end-to-end gameplay readiness.

## Safety boundary

- Beta branch only.
- No Production deployment.
- No writes to live Beta game data.
- No season reset, archive mutation, migration, or player/economy data mutation.
- Emulator integration tests must use an isolated disposable project and must verify the configured project/host before any write.
