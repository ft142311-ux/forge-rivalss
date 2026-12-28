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


## Follow-up pass — 2026-12-28

### CI confirmation
For the prior implementation commit:
- Match ID allocator validation: passed.
- Separate Control app validation: passed.
- CodeQL: passed.
- Dependency vulnerability audit: failed because the dependency graph still contains advisories; this is not a source-test failure.

### League schedule
- Added a pure generator-level invariant covering the canonical 15-group distribution (D1:1, D2:2, D3:4, D4:8).
- The test requires 56 fixtures per group, 840 total, unique group/round/home/away fixture coordinates, and 14 appearances per team.
- The Firestore writer now rejects duplicate derived fixture identities and persisted fixtureKey mismatches before reusing existing league match documents.
- CI for these newest assertions is pending; do not mark the 840-fixture test passed until its workflow finishes.

### Match Engine policy finding
- Recorded FR-GI-040: official matches can be padded to five players with deterministic emergency bots when the eligible roster is incomplete.
- This is not changed in code because it changes sporting rules. A product decision is required on whether League/Cup should reject, forfeit, postpone or permit emergency substitutes, and under what limits.
- Existing deterministic seeded simulation remains intact; no random source or match result logic was changed.

### Emulator boundary
- Existing Cup preparation integration tests are guarded to require a local loopback Firestore Emulator host and skip when it is absent.
- The reviewed GitHub CI success above does not prove that the full Emulator integration lifecycle ran. Full League/Cup integration remains pending a verified disposable Emulator session.


### Additional standings hardening — 2026-12-28
- Shared \`calculateGroupStandings()\` previously validated BO2 score shape but did not validate an optional persisted winner identity. The live autonomous rebuild had a separate participant-aware preflight, while rollover/recovery/archive callers also use the shared aggregator.
- Added participant-aware validation to both canonical completion checks and the shared points aggregation. Contradictory winner metadata is now excluded from match appearances and points and blocks canonical rollover completion.
- Added regression coverage for a score-valid but winner-contradictory fixture.
- Latest change is committed; CI pending. This closes a source-level validation gap, not an end-to-end Emulator sign-off.


### Standings terminal-state guard — 2026-12-28
- Confirmed a second standings integrity gap: a fixture marked \`isFinished: true\` but \`status: 'scheduled'\` could still be selected and aggregated if stale score fields formed a valid BO2 result.
- Added a shared terminal-state predicate used by both \`selectFinishedFixtures()\` and \`calculateGroupStandings()\`.
- Regression coverage added for scheduled fixture with stale valid score and for a properly finished fixture.
- Latest CI status for the prior HEAD: Match ID validation and CodeQL passed; Dependency Audit failed on dependency advisories. New commits are pending CI.
