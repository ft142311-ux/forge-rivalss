# Forge Rivals Match Supervision and Numeric Match IDs

## Locked product contract

- Every official match ID contains ASCII digits only: `^[0-9]+$`.
- Match IDs are globally unique across every competition, season, and match collection.
- IDs are immutable after fixture creation and are never recycled, including after archival.
- League and Pyramid Cup share one ID namespace and one allocation mechanism.
- Match reports, player statistics, standings settlement receipts, bracket entries, and archives retain the same canonical match ID.
- Retries and recovery reuse the original ID. They never allocate a replacement ID.

## Current implementation findings (Beta source audit)

- `src/app/lib/match-id.ts` currently validates Firestore path safety, not the digits-only product contract.
- `src/app/lib/leagues-data.ts::generateSeasonCalendar` returns 56 fixtures per group without assigning a document ID. The persistence writer must allocate IDs when materializing fixtures.
- `src/app/actions/cup-engine.ts::matchId` generates textual IDs such as `cup_S1_R1_M01`. Cup IDs are persisted in bracket pairings and cup match documents.
- `src/app/actions/universal-match-resolver.ts` accepts a caller-provided ID and uses it to address the canonical match document.
- Existing report identity and storage helpers use the ID as a string. This is compatible with digit-only IDs stored as strings and avoids JavaScript safe-integer precision loss.
- Existing tests explicitly permit textual IDs. They must be revised only alongside the migration and all call-site changes, not in isolation.

## Allocation design

Use one Firestore sequence document for the entire game, independent of season and competition. Allocation must occur inside the same Firestore transaction that creates the fixture documents and updates the bracket/calendar references.

The sequence must be initialized only after a read-only inventory of every match collection and every numeric legacy ID. Initialization chooses a high-water mark above every existing numeric ID. If the sequence document is missing or malformed after rollout, allocation fails closed; it must not silently restart from a default value.

For each fixture batch:
1. Read the global sequence document in the transaction.
2. Validate its schema and next numeric value.
3. Reserve a contiguous range for the complete batch.
4. Write match documents with those IDs and update every fixture/bracket reference in the same transaction.
5. Advance the sequence in the same transaction.
6. On retry, detect already-materialized fixtures by their stable fixture identity and reuse their stored IDs rather than reserving another range.

Store IDs as strings containing digits only. Display them without prefixes or formatting. Do not convert long IDs to JavaScript Number.

## Migration requirements

- First inventory all match collections, bracket documents, schedule documents, report references, and archive references.
- Produce a collision and reference report before any writes.
- Preserve old IDs as `legacyMatchId` metadata during migration.
- Build an explicit old-ID-to-new-ID mapping scoped by source collection where legacy IDs collide.
- Update all references atomically in bounded batches, with checkpoints and a resumable migration ledger.
- Do not mutate Beta Firestore or Production during development. Test migration against emulator fixtures and backups first.
- Do not delete legacy metadata or archives.

## Match supervision contract

Official league and cup matches follow:
`SCHEDULED -> DUE -> PROCESSING -> VALIDATING -> FINISHED`

Failures remain visible as `FAILED` with attempt history and a recoverable reason. A match can become `FINISHED` only after Universal Match Core has produced and persisted a valid simulation result and report. No seed-, rating-, deadline-, or fallback-generated score/winner is allowed.

A round, table settlement, bracket advancement, or season rollover must wait until all required official matches have validated terminal results.

## Important existing conflict

Pyramid Cup currently calls `finishTechnically` when a round deadline passes, and it can manufacture a score/winner based on team seed. Existing tests assert this behavior. The replacement must update the engine and those tests together, while defining an explicit unresolved/tie state for a real simulated draw. A draw must not be silently converted into a fabricated winner.

## Rollout gates

1. Complete read-only call-site and reference audit.
2. Implement allocator and unit tests.
3. Integrate every fixture writer and report/reference path.
4. Replace technical cup fallback with supervised retry/failure handling.
5. Add cross-collection uniqueness, idempotency, concurrency, recovery, and migration emulator tests.
6. Run typecheck, lint, focused tests, full regression suite, and Beta Preview build.
7. Only then prepare a separate migration plan and request approval before any Beta data write.

No Production deployment, Production data, live Beta data, or season reset is part of this work.


## Verified writer and identity call sites

The following locations were verified against the current `feature/beta-fresh-season-one` source during the follow-up audit:

| Area | File / function | Current behavior | Required change |
|---|---|---|---|
| League season publication | `src/app/actions/season-calendar.ts`, around calendar materialization | Builds `match_v140_...` IDs and writes to `matches_v2` in batches | Allocate stable numeric IDs and persist fixture-key mapping before publication |
| Season recovery | `src/app/actions/season-recovery-core.ts::buildSeasonRecoveryDocuments` | Pure builder synthesizes textual document IDs | Separate pure fixture description from persistence-time ID allocation; preserve recovery idempotency |
| Calendar repair | `src/app/actions/repair-league-calendar.ts::repairGroup` | Reconstructs textual IDs and writes missing fixtures through a lease | Must use the same allocator and never create a second ID for an existing fixture |
| Cup round publication | `src/app/actions/cup-engine.ts`, round fixture transaction paths | `matchId(season, round, index)` produces `cup_S..._R..._M...`; ID is also stored in bracket pairing | Allocate through the global sequence and update pairing + match document atomically |
| Match resolution | `src/app/actions/universal-match-resolver.ts` | Uses caller-provided string as the match document key | Validate digits-only canonical ID and resolve legacy aliases only through a controlled compatibility layer during migration |
| Match report and storage | `src/app/lib/match-storage.ts` and report query/action callers | Match ID is passed as a string and used to find the corresponding report | Keep numeric string identity end-to-end; audit all report collection paths and deep links |
| Cup progression | `src/app/actions/cup-engine.ts::runPyramidCupCycle` | Reads pairing.matchId and can advance bracket after technical fallback | Require validated simulated result and report before advancing |

### League generation transaction boundary

League publication currently uses Firestore batch writes under the season-calendar orchestration lease. A standalone counter transaction followed by a batch write is not fully atomic: a crash can leave allocated gaps, which are acceptable, but retry must not allocate a second ID for the same fixture. Therefore the allocator needs a durable fixture-key registry, not merely a global counter. The registry write and counter reservation must be transactionally committed before the fixture batch is published; publication must be resumable from the registry without changing assigned IDs.

### Recovery builder boundary

`buildSeasonRecoveryDocuments` is currently a pure function used for canonical validation and emulator tests. It should not reach into Firestore or allocate IDs itself. Its output should describe fixture identity independently of public match ID. The persistence layer should attach IDs from the same registry used by normal season publication and calendar repair.

### Cup publication boundary

Cup pairing IDs are persisted in the bracket before/alongside dedicated match documents. The global allocation must update the pairing's `matchId`, the canonical cup document ID, and any mirrored `matches_v2` compatibility record in one idempotent transaction. The round generator must not recompute a public ID from season/round/index.

### Migration blocker

Existing textual IDs are embedded in bracket pairings and may be referenced by reports, player effects, settlement/economy records, notifications, and archived season snapshots. A code-only switch would orphan these references. Before enabling digits-only validation in the resolver, inventory every collection and reference path and provide a compatibility lookup for unmigrated historical records. No live migration is authorized by this branch.

## Supervision implementation guardrails

- Do not use a timeout as a sporting result. A timeout may mark an attempt failed/stale and schedule recovery, but it cannot write score, winner, `isFinished`, `playedAt`, or settlement effects.
- A real draw is a valid simulation outcome only if the competition format allows it. If the cup format requires a winner, resolve it through a real additional simulation/approved tiebreak procedure and record that simulation. Never infer the winner from seed.
- The match attempt log must distinguish resolver failure, validation failure, lease expiry, missing report, and persistence conflict.
- A bracket transition must consume a validated immutable result receipt, not just `pairing.status === 'finished'` or a non-empty `winnerId`.
- League standings settlement must be idempotent and keyed by canonical numeric match ID. Replays must detect an existing settlement receipt before changing standings or player/economy effects.


## Expanded scope: every match type uses the same global identity

The numeric-ID contract applies to **every match type**, not only official league and Pyramid Cup fixtures. This includes, without limitation:

- League matches.
- Cup and tournament matches, including every tournament format.
- Friendly matches.
- Trial, test, scrimmage, and sandbox matches.
- Bot-vs-bot and other internal simulation matches if they are represented as match records.
- Future match types added later.

No match type may create a match record without first obtaining a canonical numeric-only Match ID from the same global allocator. No match type may maintain a private counter, textual ID namespace, or fallback ID generator.

The allocator registry key must include the match domain/type and stable fixture identity so that two distinct matches cannot accidentally share a registry entry. The public Match ID itself must not encode type, season, competition, or any letters: it remains digits only.

The global uniqueness inventory and migration must therefore cover **all match collections**, not only `matches_v2` and `cup_matches`. This includes friendly/trial collections, tournament-specific collections, simulation queues, archived matches, and any collection that stores an independently addressable match record. If multiple collections are merely projections of one canonical match, they must retain the same canonical ID rather than allocate their own.

Any test/sandbox match that is intentionally ephemeral still receives a globally unique ID. Deleting or expiring that match does not release its ID for reuse. If a test fixture is generated repeatedly, its stable fixture key must reuse the same ID only when it represents the same logical match; a genuinely new test match receives a new ID.

The allocator rollout is blocked until every match creation entry point has been inventoried and routed through the shared allocator. A missed match type is a contract violation.

## Follow-up audit: non-league match creation paths

The additional collection and writer audit found concrete violations that must be migrated before the numeric-ID contract can be enabled:

| Match domain | Verified creation path | Current identity behavior | Required change |
|---|---|---|---|
| Friendly matchmaking | `src/app/actions/friendly-matchmaking.ts` | Creates `friendly_matches_v1` with `.doc()`, allowing Firestore to generate a non-numeric random ID; lobby documents store that ID | Allocate a numeric ID before creating the match; persist the same ID in both participant lobby references |
| CW Basket / association | `src/app/actions/cw-basket.ts` | Creates `association_matches_v1` with `.doc()`; queue records store the generated ID | Use the global allocator and preserve the ID in both queue records |
| Trial matches | `src/app/actions/trial-match-resolver.ts::createTrialMatchAction` | Uses `buildTrialMatchId(uid, requestId)` as the Firestore document ID; retry stability is based on user/request identity | Keep the request identity as an internal fixture key, allocate the public numeric ID once, and persist the mapping so retries return the same ID |
| Tournament fixtures/reports | `src/app/actions/tournament-system.ts` | Tournament match state is stored under a tournament subcollection; a separate `tournament_matches_v1` report document currently uses `tournament_${tournamentId}_${matchId}` | Establish one canonical numeric ID per logical match and reuse it in the nested state, report projection, and tournament bracket |
| Pyramid Cup | `src/app/actions/cup-engine.ts` | Uses generated textual IDs such as `cup_S...`; pairing and cup document share that textual identity | Allocate numeric IDs from the global registry and write the same ID to pairing and match document |
| League season calendar | `src/app/actions/season-calendar.ts` | Generates `match_v140_...` document IDs | Allocate from the global registry at persistence time |
| League calendar repair | `src/app/actions/repair-league-calendar.ts` | Reconstructs `match_v140_...` IDs independently | Resolve the existing stable fixture key through the registry; never synthesize a replacement ID |

### Important identity distinctions

- A Firestore `.doc()` without an explicit ID is not acceptable for a persisted match because the generated ID is not guaranteed to contain digits only.
- Tournament report documents and nested tournament state may be projections of the same logical fixture. They must share one canonical Match ID; they must not independently allocate IDs.
- The internal request/fixture key may contain letters and separators. It is not a public Match ID and must never be shown as one.
- Simulation-engine-only identifiers used for deterministic randomization are not persisted Match IDs unless they are also exposed or stored as a match record. Any persisted or independently addressable match record must use the canonical numeric ID.
- Match type must be part of the stable internal fixture identity (or be encoded unambiguously in it), while the public ID remains digits only.

### Verification status and next blockers

- The allocator and focused unit tests exist on this feature branch, but no GitHub Actions run was returned for the allocator commit. Test/build status is therefore **not verified**.
- The allocator is not yet integrated into any writer. Existing league, cup, friendly, association, tournament, and trial creation paths still need coordinated changes.
- The allocator registry and sequence are intentionally uninitialized. No live Beta or Production data has been read or changed by this implementation.
- Before integration, add explicit coverage for concurrent allocation, retry after registry commit but before match publication, duplicate fixture keys across different match types, and projection copies sharing one canonical ID.
- Do not turn on digits-only validation for all existing resolver/report paths until the legacy inventory, compatibility lookup, and backfill migration are complete.

## Deeper writer audit: atomic creation and fixture identity

Further source inspection clarified the exact transaction boundaries:

- Friendly match acceptance creates the match and updates the host lobby in one Firestore transaction. A stable allocator key can be derived from the accepted lobby identity and challenger identity. The numeric ID must be allocated before the acceptance transaction or via a transaction-aware allocator primitive; if allocated separately, the registry mapping intentionally survives a failed acceptance attempt and the retry must reuse it.
- CW Basket creates one canonical association match and writes its ID to both participants' queue documents in the same transaction. The internal fixture key must be canonicalized by participant pair (stable ordering) plus a queue/match generation token. A plain pair-only key would incorrectly reuse an ID if the same two users meet again later.
- Trial creation already has a stable request identity, `buildTrialMatchId(uid, requestId)`. Preserve that identity as an internal key, but do not expose or persist it as the public Match ID. Allocate the numeric ID from the registry and use it for the match document, report `id`, simulation seed, and all returned match references. A retry of the same request must resolve to the same numeric ID.
- Tournament initialization creates all group fixtures inside a transaction after acquiring an initialization lease. Each fixture currently receives a textual ID such as `groups_A_1_1`. The numeric allocations must be tied to tournament ID + initialization generation + stage/group/round/pair. The generation/lease identity must remain stable for retries of one initialization, but change if a genuinely new tournament instance is created.
- Tournament report projection uses a separate document in `tournament_matches_v1` and currently derives its ID from tournament ID and nested match ID. That projection must carry the same numeric canonical Match ID in its document payload and report links; a projection's Firestore document key may remain an internal scoped key only if every public-facing field and API contract uses the numeric Match ID. Prefer numeric document IDs where compatible with current query/read paths.
- `training_matches_v1` is used for trial matches through `MATCH_COLLECTIONS.trial`; `training` is an alias to the same collection. It is not a separate ID namespace.
- Match-engine calls that do not persist a match document (for example a pure in-memory simulation) are not themselves a separately addressable match record. If the result is persisted, returned as a match, or included in history/reports, it must first receive a global numeric ID.

### Test harness caveat

The allocator module imports `server-only`. Node's `server-only` package intentionally throws under the default Node export condition. Tests that import this module must run with the React Server condition, for example:

```sh
node --conditions=react-server --import tsx --test tests/match-id-allocator.test.mjs
```

The general `npm test` script currently uses `tsx --test tests/*.test.mjs` without that condition. Do not claim the allocator test is part of a passing general test run until the runner configuration is corrected or the dedicated test is wired into a compatible CI command.

## Branch progress update — 2026-12-27

The isolated feature branch now contains the first allocator implementation and two consumer integrations:

- `src/app/actions/trial-match-resolver.ts::createTrialMatchAction` reserves a global numeric string ID after validating the profile and five-player starting lineup. The trial report uses that ID as its document key and payload identity. A retry for the same authenticated user and request key reuses the registry reservation and returns an existing committed report when its club generation still matches.
- `src/app/actions/friendly-matchmaking.ts::respondFriendlyChallengeAction` reserves an ID for an accepted challenge using the host, challenger, and challenge timestamp as the stable fixture identity. The acceptance transaction revalidates that the challenge generation is unchanged before publishing the match.
- `src/app/lib/match-id-allocator.ts` now rejects duplicate public IDs found across the requested registry entries and rejects an existing registry ID that is greater than or equal to the sequence's next value. These checks fail closed rather than attempting an implicit repair.
- `tests/match-id-allocator.test.mjs` includes unit cases for registry duplicate-ID corruption and sequence drift. Its fake Firestore mutex is a deterministic unit-test model only; it is not a Firestore Emulator concurrency test.

Validation status at this update:
- Allocator unit tests passed in GitHub Actions run [52132797975](https://github.com/ft142311-ux/forge-rivalss/actions/runs/52132797975).
- TypeScript validation was still running when this update was authored. Do not treat the workflow as fully green until the job concludes successfully.
- An earlier run was cancelled during dependency installation; it did not report a test or TypeScript failure.
- No Firestore Emulator integration test has been completed for this branch.
- The global sequence has not been initialized and no live Beta or Production Firestore writes have been made.

Remaining integrations include CW Basket, tournament group and knockout fixtures, Pyramid Cup, league calendar publication and repair, and all report/reference projections. The cup `finishTechnically` seed/deadline fallback remains an unresolved contract violation and must not be mistaken for an implemented supervision fix.
## Fixture identity helper

`src/app/lib/match-fixture-identity.ts::buildMatchFixtureKey` now provides a versioned, delimiter-safe internal fixture key format (`fixture:v1:` plus a JSON-encoded component array). It validates namespace and identity components, rejects unsafe numeric components, and enforces the allocator's 500-character key limit. The helper does not allocate or expose public Match IDs. Every future caller must include a competition generation plus all coordinates needed to distinguish a rematch from a retry.

Unit tests cover delimiter-collision resistance, invalid components, and key length. This helper is not yet wired into CW Basket, tournament, cup, or league writers.

## CW Basket integration preparation — 2026-12-27

The CW Basket action has been re-read in full before changing its transaction boundaries. Its current implementation selects a candidate, checks both managers' active friendly/association state, creates the association match with an auto-generated Firestore document ID, and updates both queue documents inside one Firestore transaction. This preserves atomic pairing today, so simply calling the allocator from inside that callback would introduce an unsupported nested transaction and is not an acceptable shortcut.

Added `buildCwBasketFixtureKey` to `src/app/lib/match-fixture-identity.ts`. It canonicalizes participant ordering and incorporates both immutable queue-generation IDs. Unit tests verify order independence, generation-sensitive rematches, and invalid input rejection.

This is preparation only: `cw-basket.ts` still uses its existing random document ID and does not yet allocate a numeric public Match ID. The safe integration requires a staged flow:
1. Persist or recover an immutable generation token for the caller's active queue.
2. Select a candidate and capture that candidate's immutable queue generation.
3. Reserve the global ID outside the final pairing transaction using the canonical pair+generation key.
4. In the final transaction, re-read and validate both queue generations, statuses, profiles, and active-match constraints before creating the association match with the reserved numeric ID and updating both queue records.
5. On a race, leave the reservation unused but never recycle it; retries of the same two generations reuse it, while a new generation receives a new ID.

The final transaction and its concurrency tests remain outstanding. No CW queue documents or match records were written.


## Validation refresh — 2026-12-27

The push workflow for commit `8730a54927a7b034fbe62aac0831232baf9be691` completed successfully in GitHub Actions run [52133650592](https://github.com/ft142311-ux/forge-rivalss/actions/runs/52133650592). The allocator unit-test step and TypeScript validation step both completed with success. This validates the allocator/helper/test/documentation state on that commit; it does not validate any CW Basket, tournament, cup, or league integration because those writers have not yet been changed, and it is not a Firestore Emulator test.

The dedicated test command is configured as `node --conditions=react-server --import tsx --test tests/match-id-allocator.test.mjs`, avoiding the default `server-only` export-condition failure. The general `npm test` command has not been changed.

The feature branch comparison currently reports 27 commits ahead of `feature/beta-fresh-season-one` and 0 behind. The branch remains isolated; no merge, deployment, sequence initialization, migration, or Firestore writes were performed.


## CW Basket and Tournament numeric ID integration — 2026-12-27

### CW Basket

The CW Basket writer now uses a staged flow:
- A queue generation UUID is persisted and retained while the same search remains active.
- Candidate discovery occurs outside the final pairing transaction.
- A canonical pair key includes both user IDs and both queue generation IDs.
- The global allocator reserves the numeric public ID before the final transaction.
- The final transaction re-reads both queue documents and profiles, verifies both generations/status/expiry, rechecks active friendly state, then creates the association match and updates both queue documents.
- The match document stores numeric `id` and `matchId`, plus `fixtureKey`. Queue records share the same numeric `matchId`.
- A losing concurrent worker may leave an unused reservation; it cannot publish a duplicate pair. A retry of the same pair generations resolves to the same reserved ID.

The CW Basket source-level tests cover allocator integration, generation revalidation, and allocation outside the final transaction. Actual Firestore Emulator concurrency tests remain outstanding.

### Tournaments

Tournament group-stage fixture creation now reserves public IDs through the global allocator using the tournament ID/generation and group/round/index coordinates. Nested `tournaments_v1/{tournamentId}/matches/{internalFixtureId}` document paths remain internal storage keys; their public `id` and `matchId` fields are numeric strings. The internal path is retained separately as `internalFixtureId`.

Knockout stage fixture creation (round of 16/quarterfinal/semi/final transitions) also reserves IDs through the same allocator, using tournament generation, stage, round, and index. The stage commit transaction still fences the expected stage and validates fixture compatibility. Compatibility now includes public `matchId` and `fixtureKey`, so a retry cannot silently accept a fixture whose public identity differs.

Tournament Match Engine invocation uses the numeric public Match ID. The `tournament_matches_v1` report projection is written under the same numeric document ID and carries the same `id`/`matchId`; the internal nested fixture path is retained as `internalFixtureId`.

### Remaining gaps and safety

- Pyramid Cup still uses textual IDs and has not been integrated with the global allocator.
- League calendar creation and repair still generate textual IDs and have not been integrated.
- Existing match inventory/backfill and global registry initialization are not performed.
- No Firestore data writes, sequence initialization, migration, deployment, merge, or Production operations were performed.
- The allocator workflow triggered by the latest code commits was pending at the last status check; no PASS is claimed for those commits yet.


## Pyramid Cup ID integration and result integrity — 2026-12-27

### Numeric Match IDs

Pyramid Cup now reserves public IDs from the same global allocator for:
- Opening-round fixtures (56 pairings).
- Every subsequently generated round (32, 16, 8, 4, 2, and final fixtures).

Fixture keys are stable and scoped by cup ID/season, round, and pairing index. Match documents store the same numeric string in `id` and `matchId`, plus `fixtureKey`. Bracket pairings carry that same public ID. Allocation occurs before the bracket transaction; the transaction revalidates the current round and canonical pairing participants before publishing fixtures.

Prepared-cup validation now checks numeric public IDs and resolves fixture documents by the bracket's public ID. Recovery refuses to silently rewrite legacy textual IDs and returns `CUP_LEGACY_MATCH_ID_REQUIRES_BACKFILL` until an explicit inventory/backfill plan maps historical references safely. This is intentional fail-closed behavior.

### No fabricated results

Removed the old deadline fallback behavior that could:
- Award a winner by seed after a completed draw.
- Invent a score and winner when Match Core missed a deadline.
- Write synthetic `playedAt`/`resolvedAt` timestamps and technical-decision flags.

The overdue handler now leaves the match unresolved. The bracket remains on the current round until Match Core persists a real valid result. No score, winner, or played timestamp is fabricated.

### Validation status

Added source-level regression tests for Cup allocator use, numeric bracket identity, legacy-backfill fail-closed behavior, and the no-fabricated-result contract. The CI run triggered by commit `161e0d44cdab7a7f2cf3a447aa3345e346732dcd` was still pending at the last poll; no PASS is claimed for that run.

### Remaining

League calendar and repair writers still generate legacy textual IDs. Historical Cup/League ID backfill, registry initialization, Firestore Emulator concurrency tests, and full end-to-end regression remain outstanding. No Firestore data writes, sequence initialization, migrations, deployment, merge, or Production operations were performed.


## League/Cup unfinished-match supervision — 2026-12-27

### League catch-up across the offseason boundary

The normal daily league resolver remains paused after the configured offseason boundary. A separate, explicit recovery option was added to `resolveDailyMatches({ allowOffseasonRecovery: true })`. It bypasses only the lifecycle pause checks; it retains the existing active-season, world-ready, staging-reset, rollover-lock, match-processing-token, due-time, result-validation, and idempotent settlement checks.

The season orchestrator invokes this recovery mode only when:
- the canonical world reports `waitingForSeasonResults`;
- the source season is still the active season;
- the configured lifecycle boundary has been reached;
- rollover cannot proceed until source-season results are complete.

The orchestrator blocks rollover if the catch-up resolver returns an error. It then retries the strict rollover preflight. The rollover implementation still requires exactly 840 canonical fixtures, all finished with valid scores, 15 valid tables, and no duplicate canonical fixtures before archive/placements/awards can proceed.

This avoids silently freezing unfinished official league fixtures forever after Day 15 while preserving the normal pause for ordinary daily settlement.

### Pyramid Cup

Cup cycle continues to resolve every due scheduled pairing through Universal Match Core, reloads the persisted document, and advances only when every required pairing has a valid persisted winner. Missing match documents trigger current-round repair; legacy textual public IDs fail closed pending approved backfill. Overdue matches remain unresolved rather than receiving a synthetic score or winner.

### Tests and remaining validation

Added regression coverage for explicit offseason recovery gates and strict 840-match rollover completion. The latest source changes have not yet passed CI at the time of this documentation update. Firestore Emulator integration, real concurrent recovery, and a complete audit of every caller that can emit `SLOT_MATCH_DUE` remain outstanding. No production or Firebase data writes were performed.


## Current implementation status — 2026-12-27

This section supersedes earlier "current behavior" tables above where they conflict with the verified source state on `feature/beta-match-supervision-numeric-ids`.

### Writers now using the shared global allocator

- **League publication** (`season-calendar.ts`): builds a stable `league` fixture key from season, league, division, group, tour, home rank, and away rank; allocates IDs from the global registry; persists `id`, `matchId`, and `fixtureKey`.
- **League calendar repair** (`repair-league-calendar.ts`): uses the same fixture-key contract and allocator. It now fails closed if a matching existing fixture still has a nonnumeric document ID.
- **Season Recovery** (`season-recovery-core.ts`, `season-recovery.ts`): the pure builder now describes fixtures with stable fixture keys. All three active recovery paths resolve the 840 fixtures through the global allocator before using document IDs. Existing legacy IDs are detected and block recovery with `SEASON_RECOVERY_LEGACY_MATCH_ID_REQUIRES_BACKFILL`; no automatic document rename occurs.
- **Friendly matches** (`friendly-matchmaking.ts`): acceptance reserves a numeric ID using the immutable challenge generation and uses it for the match document and lobby reference.
- **CW Basket / Association** (`cw-basket.ts`): reserves a numeric ID using canonical participant ordering plus both queue generation IDs, then uses it for the canonical association match and both queue references.
- **Trial matches** (`trial-match-resolver.ts`): preserves the user/request identity as an internal fixture key, allocates a numeric public ID, and stores the match under that ID.
- **Pyramid Cup** (`cup-engine.ts`): opening fixtures and subsequent round fixtures use the shared allocator; pairing references and match documents carry the same public numeric ID.
- **Tournament** (`tournament-system.ts`): tournament fixtures receive numeric public IDs; nested fixture document IDs remain internal implementation keys, and report projections reuse the fixture's public numeric ID.

### Additional safety behavior

- League calendar publication and repair no longer silently preserve a nonnumeric legacy ID as if it satisfied the new contract. They stop and require reviewed backfill.
- Season Recovery performs the same legacy-ID preflight before writing recovered match documents.
- Pyramid Cup deadline handling is not a sporting result. The legacy technical-result helper is now a no-op; a round cannot advance until the Universal Match Core has persisted a real validated result.
- The active Season Recovery paths are covered by the focused recovery/archive CI suite.

### Verified CI

- Run `52151961937`: PASS, including global allocator, minute scheduler, season recovery/archive integrity, Trial supervision, Friendly/Association supervision, and TypeScript validation.
- A later run is required to validate the newest League legacy-ID fail-closed guards and their tests. Do not treat those changes as CI-verified until that run completes successfully.

### Remaining blockers before any data migration or rollout

1. **Global read-only inventory:** enumerate every match document and every reference across canonical collections, nested tournament state, cup pairings, reports, player effects, economy receipts, archives, notifications, and histories. Detect duplicate numeric IDs across collections and legacy textual IDs.
2. **Registry/sequence bootstrap:** calculate a safe global high-water mark from the complete inventory, then test a resumable emulator-only backfill. The allocator intentionally fails when the sequence is not initialized.
3. **Legacy backfill:** produce an old-ID-to-new-ID mapping and update every reference with checkpoints. Preserve `legacyMatchId`; never delete archives or release IDs.
4. **Resolver compatibility:** decide how historical links and APIs resolve legacy aliases during the migration window. Do not reject existing historical links before compatibility is in place.
5. **Local emulator rebuild script:** `scripts/rebuild-season1-emulator.cjs` still contains a legacy textual League ID builder and must be updated before using it to generate a fresh test world.
6. **Cross-collection integration tests:** verify all match types share one namespace, projection copies share one ID, and rematches receive a new fixture generation.
7. **Full regression and Beta Preview build:** run after the remaining writers, migration dry-run, and compatibility checks are complete.

No live Beta/Production Firestore sequence initialization, ID migration, document rename, deployment, merge, or season reset has been performed by this feature work.


## Deep inventory expansion — 2026-12-27

A source-path audit found two additional canonical match locations that the first top-level collection inventory did not enumerate:

- Tournament fixtures are stored at `tournaments_v1/{tournamentId}/matches/{internalFixtureId}`. Their nested Firestore document key is an internal implementation key; the canonical public identity is the numeric `matchId` payload. The `tournament_matches_v1/{numericMatchId}` record is a projection of that same fixture and must not be counted as a second logical match.
- Archived league fixtures are stored at `league_season_archives_v1/{seasonId}/matches/{matchId}`. These snapshots must be included in global uniqueness and legacy-reference analysis because archived IDs are never reusable.

Added `scripts/audit-nested-match-references.cjs`, a read-only recursive Firestore Emulator inventory. It is hard-fenced to project `demo-forge-rivals` and emulator host `127.0.0.1:8080`; it traverses top-level collections and all nested subcollections, inventories canonical match records, extracts match-ID reference fields without printing full document payloads, and distinguishes same-fixture projections from cross-fixture public-ID collisions.

The validation workflow now runs `node --check` against the new script. This confirms syntax only; it does not claim that the deep inventory has been executed against the local Emulator. The actual inventory output, nested archive/reference reconciliation, and a dry-run backfill remain outstanding. No Firestore data, allocator sequence, Beta, or Production records were changed.


## Follow-up audit findings — 2026-12-27

### Deep inventory script correction

The first CI run after adding the nested inventory script failed at its syntax-check step: the generated template literal contained escaped backticks. The script was corrected, and its archive identity handling now follows the actual reader contract in `season-calendar.ts`: archived match IDs are read from the archive document path and assigned as `matchId: doc.id`. The reference-key matcher also recognizes `canonicalMatchId` fields.

The deep inventory script now supports two explicit read-only targets: the local Emulator (`FORGE_RIVALS_AUDIT_TARGET=emulator`, hard-fenced to `demo-forge-rivals` and `127.0.0.1:8080`) or the isolated hosted Beta project (`FORGE_RIVALS_AUDIT_TARGET=beta`, hard-pinned to `forge-rivals-beta`, refusing any emulator host, and requiring matching service-account credentials or explicit ADC). It never accepts a Production project ID. The cloud mode has not yet been executed because this session has no authenticated Firebase credentials or Firestore connector.

### Tournament knockout result integrity

A source audit found that `resolveTournamentMatch` could manufacture a knockout winner from `simulation.homeStrength` and `simulation.awayStrength` when the match engine returned no winner. That is not a simulated result. The fallback was removed: a knockout fixture without a simulation-produced winner now fails with `TOURNAMENT_KNOCKOUT_RESULT_UNRESOLVED` and cannot publish a finished report or advance the bracket.

Tournament group and knockout fixture keys now also include the ordered home/away participant IDs. This prevents a regenerated pairing at the same tournament stage/index from silently inheriting the ID of a different logical fixture.

A regression assertion was added to `tests/match-id-allocator.test.mjs` for the no-fabricated-winner rule and participant-bound fixture identities.

### Cloud Beta audit boundary

The connected GitHub tools can inspect source and CI, but this session has no Firebase/Firestore data connector or authenticated cloud database query capability. No claim is made that live Beta Firestore collections, sequence state, registry contents, or archived documents have been inspected. The cloud inventory remains a required gate before sequence initialization or any migration. No Firestore writes, Beta data changes, Production changes, or Vercel deployment were performed.


### Global registry and sequence consistency checks

The deep inventory now also reads `match_id_registry_v1` and reports:
- non-numeric or malformed registry entries;
- registry document IDs that do not match the SHA-256 hash of their fixture key;
- duplicate public IDs inside the registry;
- canonical match documents whose fixture key is missing from the registry or maps to a different public ID;
- registry reservations that do not yet have a published canonical match document;
- a sequence counter whose next ID is not strictly greater than every numeric registry ID.

Registry reservations without a published match document are reported for triage rather than automatically treated as corruption: the allocator intentionally commits reservations before publishing match documents so interrupted publication can safely retry the same ID.

The Beta project ID used by the script was cross-checked against `src/lib/firebase-admin.ts`, which pins hosted Admin access to `forge-rivals-beta`. This is a source-level consistency check only; it does not prove that the current Firebase credentials can access that project.

## Existing-ID registry enforcement and archive provenance — 2026-12-27

A second-pass review found that the normal League calendar and repair paths reused an existing numeric Firestore document ID without proving that the ID was already bound to the same fixture in the global registry. A numeric-looking legacy ID is not proof of a valid global allocation.

The allocator now exposes a read-only reservation validator. It verifies, in bounded batches, that:
- the global sequence exists and is initialized;
- every existing match fixture key has its exact registry entry;
- the registry entry's public ID exactly matches the existing match document ID;
- the sequence's next ID is strictly greater than every verified reservation;
- no duplicate IDs are supplied in the existing-fixture validation batch.

League calendar publication and calendar repair now fail closed if an existing fixture has no registry entry, a mismatched mapping, or a sequence inconsistency. They do not allocate a replacement ID for an existing match.

Season Recovery now validates existing fixture reservations before writing and allocates IDs only for genuinely missing fixtures. This avoids consuming new IDs merely to discover that an existing numeric document ID was never backfilled.

New League season archives and Season 2 recovery archives preserve the source fixture key when it is present, keeping the canonical ID-to-fixture provenance available in immutable archive snapshots.

### Validation

GitHub Actions run [52155618022](https://github.com/ft142311-ux/forge-rivalss/actions/runs/52155618022) completed successfully for commit `6625aace758aad35c2cc8ad36ea6f4eb7eeb569d`. The workflow passed:
- deep inventory script syntax validation;
- global Match ID allocator tests;
- minute scheduler and tournament result tests;
- season recovery and archive integrity tests;
- Trial supervision tests;
- Friendly/Association supervision tests;
- TypeScript validation.

This remains source/CI validation only. The read-only inventory has not yet been executed against hosted Beta because no authenticated Firebase credential is available in this session. No Firestore data, registry, sequence, Beta, or Production records were changed; no deployment or merge was performed.
