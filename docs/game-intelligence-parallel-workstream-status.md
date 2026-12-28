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


## Expanded parallel audit — eight workstreams (2026-12-28)

The audit now tracks eight coordinated domains. The original four remain active; the following four have been added.

| Added domain | Source/test review | Remaining validation |
|---|---|---|
| Club / roster | Shared senior-youth ownership guard, canonical roster readers, player care and injury/availability tests; FR-GI-043 fixed lifecycle sync's unsafe malformed-roster fallback | Full mutation matrix across transfers, injuries, training, contracts, match selection, and roster repair; disposable Emulator concurrency |
| Infrastructure | Server-side construction quotes, transaction-bound balance debit and construction state, one-active-project blocker, due-project finalization guard, arena capacity quote tests | Concurrent construction/acceleration tests, retries, quote-vs-persisted-state reconciliation and UI projection |
| Staff | Role/building/HR-capacity requirements; hire checks recruiter and candidate status in transaction; deterministic daily candidate/hire ledger key; dismissal binds expected staff ID and history key | Concurrent hire/dismiss and daily payroll integration; verify bonuses, salary and capacity stay aligned across all role changes |
| Youth academy | Transactional scouting/recruitment/promotion/training; academy capacity, age-18 promotion, market lock, injury and training guards; youth/senior ownership overlap checks; retention in daily cycle | Full Emulator scouting/recruitment/promotion/auction/retention lifecycle; test simultaneous promotion and transfer/market operations |

### Club roster correction
- \`syncPlayerLifecycleAction()\` now reads both senior and youth rosters through \`readManagerPlayerRosters()\` before writing the senior roster.
- Malformed roster state and duplicate ownership across senior/youth storage now fail closed instead of being silently replaced by an empty array.
- Added regression assertion in \`tests/player-lifecycle-utils.test.mjs\`.
- Finding: FR-GI-043.

### Infrastructure / staff / youth source review notes
- Infrastructure construction and arena expansion update profile state and a corresponding ledger row in the same Firestore transaction. A single active/due-but-not-finalized construction blocker exists. Operation-level receipt idempotency is not present for start/acceleration calls; current state guards reduce immediate duplicate requests, but delayed client retries after a completed project deserve a dedicated operation-ID design/test before changing behavior.
- Staff hiring is bound to the manager, role, day, candidate state and transactional credit debit; candidate status and deterministic ledger key prevent a second hire from the same daily candidate. Dismissal is expected-staff-ID-bound and history-keyed.
- Youth scouting increments a transactional revision and derives candidates from scan ID + revision; recruitment, promotion and daily training use profile transactions and roster/capacity/ownership guards. The product policy for scouting frequency and candidate refresh remains to be verified against UI expectations.

### CI note
- The previous HEAD had Match ID allocator validation and CodeQL passing; Dependency Audit remains failing due to dependency advisories.
- New roster changes are committed and await their own CI run. No Emulator or live-data mutation is claimed by this source review.


## Expanded parallel audit — 2026-12-28

Eight active workstreams are now tracked: Match Engine, League, Pyramid Cup, Tables & Schedule, Club/Roster, Infrastructure, Staff, and Youth Academy.

### Infrastructure finding FR-GI-043
- Construction and crystal acceleration previously coerced persisted balances with \`Number(value || 0)\` and relied on a less-than comparison. Non-numeric values can make that comparison false and allow invalid arithmetic to be persisted.
- Added a shared non-negative safe-integer balance reader to \`infrastructure.ts\`; construction validates credits and acceleration validates crystals before writes. Arena expansion already had explicit validation.
- Added focused regression source assertions in \`tests/infrastructure-construction.test.mjs\`.
- CI for the new change is pending.

### Additional area review
- Club/Roster: shared integrity reader checks malformed rosters and cross-ownership between senior and youth lists; transfer and youth promotion paths re-read both lists transactionally. Continue auditing all roster writers and match snapshot availability.
- Staff: hire/dismiss flows use transactional candidate state, deterministic hire ledger identity, role/capacity/building checks, and exact staff-ID dismissal history. Continue checking salary integration and effects on gameplay.
- Youth: scouting candidate generation is deterministic per scan/revision, recruitment enforces capacity and duplicate ownership, promotion enforces age/roster limit/market/training locks, and training checks injury and reservation state. Continue testing daily career departures, injury recovery, training completion and market interaction.
- Infrastructure: shared construction quotes and bounded effect calculations exist; continue auditing completion, acceleration, facility effects, and malformed legacy levels across all consumers.

### Latest prior CI
- Match ID allocator validation: passed.
- CodeQL: passed.
- Dependency audit: failed due to dependency advisories.
- New infrastructure changes have not yet been validated by CI.


## Expanded parallel audit — 2026-12-28

Four additional domains have been added alongside Engine, League, Pyramid Cup and Tables/Schedule:

### Team / roster
- Audited shared senior/youth roster ownership helper and player-care write paths.
- Found and fixed FR-GI-046: paid player energy/form recovery, injury treatment and squad energy recovery now validate both rosters and reject malformed or duplicate cross-roster ownership before writing.
- Regression assertions added. Broader roster lifecycle, lineup, injuries, transfer locks and player-care Emulator concurrency remain to be tested.

### Infrastructure
- Reviewed construction quote/finalization helpers, arena capacity expansion and acceleration transaction paths.
- Positive controls: server-computed quotes, one active/due project blocker, transactionally coupled balance debit and construction target writes, canonical 5,000-seat baseline with legacy support.
- Remaining: full facility-level matrix, stale construction finalization/retry, concurrent start/accelerate/finalize Emulator tests, verify every infrastructure effect consumer.

### Staff
- Reviewed daily role candidate generation, hiring and dismissal.
- Positive controls: stable daily candidate document, candidate status checked inside hire transaction, deterministic hire ledger key, role/building/HR capacity validation, dismissal bound to exact staff ID and immutable history.
- Remaining: payroll/bonus integration with training and daily settlement, concurrent hire/dismiss/retry Emulator tests, candidate rollover and role capacity transitions.

### Youth academy
- Reviewed scouting, recruitment, training start/completion, promotion, roster capacity and market reservation checks.
- Positive controls: scouting revision, deterministic candidate generation from scan identity/revision, transactionally checked capacity, promotion age and squad-limit checks, training/market/injury guards, senior/youth roster ownership checks in promotion and training paths.
- Remaining: run guarded Emulator suite in isolated environment; test concurrent recruit/promote/train/market listing; verify scouting cooldown and candidate expiry policy; reconcile academy infrastructure bonuses with UI and actual training outcomes.

### CI and safety
- Previous HEAD \`21794b29\`: Match ID allocator validation and CodeQL were in progress when checked; Dependency Audit failed on dependency advisories.
- Newest commits are pending CI; no new run is declared successful.
- No Production deployment, live Beta data writes, reset or migrations performed.


## Parallel expansion — team, infrastructure, staff and youth academy

### Team / roster
- FR-GI-043: \`updateLineupAction()\` bypassed the canonical cross-roster ownership validator.
- Fixed by validating senior and youth rosters together through \`readManagerPlayerRosters()\` before lineup writes.
- Added regression assertion in \`tests/foundation-roster-integrity.test.mjs\`.
- Still to verify: lineup slot/role compatibility, bench and reserve assignment, injuries, player transfer locks, role-change interactions, and match-snapshot consistency.

### Infrastructure
- Reviewed authoritative construction start, capacity expansion, acceleration and finalization paths plus construction quote/effect helpers.
- Existing safeguards include server-side quotes, strict balance parsing, a single active/due project blocker, target-level validation, bounded infrastructure effects and transactional balance writes.
- No confirmed infrastructure correctness defect in this source-only pass.
- Remaining: replay/idempotency behavior after client timeout, full construction lifecycle Emulator tests, and cross-check every facility bonus against actual gameplay consumers.

### Staff
- Reviewed candidate generation, hiring, dismissal, payroll, staff capacity and bonus resolution.
- Existing controls include role/building/recruiter prerequisites, canonical staff record validation, HR capacity, deterministic daily hire receipt, exact-staff dismissal history, and bonus/payroll removal after dismissal.
- No confirmed staff defect in this source-only pass.
- Remaining: hire/dismiss concurrency Emulator tests, candidate expiry/day rollover behavior, and ensure every advertised staff bonus has a real gameplay consumer.

### Youth academy
- Reviewed scouting, recruitment, training, promotion, capacity, market locks, age progression and daily career retention.
- Existing controls include unique candidate IDs, youth capacity, senior/youth ownership checks in academy operations, injury and market locks, training completion timestamps, age-18 promotion gate, squad entitlement limit, and daily retention cycle.
- No confirmed youth defect in this source-only pass.
- Remaining: concurrent scouting/recruitment/promotion Emulator tests, candidate reroll policy/cooldown (confirm intended design), and validate all youth bonuses against actual consumers.

### Scope
- These are parallel audit additions; they do not replace the four core Engine/League/Cup/Tables workstreams.
- No live data, Production, season reset, or deployment was touched.


## Additional four gameplay domains — 2026-12-28

### Team / roster
- Senior and youth rosters are now treated as one ownership boundary by Youth Academy writes. Duplicate player IDs across the two arrays fail closed before mutation.
- Player-care actions already used the same shared reader.
- Remaining: audit every roster writer (lineup, role assignment, transfer listing/settlement, injury, training, match snapshot) and verify cross-system references against market locks and active matches.

### Infrastructure
- Source review covered construction start, arena expansion, acceleration and finalization.
- Existing safeguards: server-calculated price/duration, balance validation, one-active-or-due-project blocker, transactionally stored target/start/finish, reset fence.
- No confirmed double-charge defect found in reviewed paths. Remaining: Emulator concurrency/replay tests, completion-vs-new-project race, and verify every infrastructure effect is applied consistently to Match Engine, youth, attendance and staff capacity.

### Staff
- Hiring validates role prerequisites, recruiter requirement, building level, HR capacity, candidate status/ownership and balance. Candidate status, manager staff assignment and deterministic ledger key are written transactionally.
- Dismissal requires the exact expected staff ID and uses a deterministic history record; payroll is handled by the receipt-backed daily cycle.
- Remaining: Emulator concurrent hire/dismiss/replacement tests, verify staff bonuses affect all intended systems and no stale client state can dismiss a replacement.

### Youth Academy
- Confirmed gap FR-GI-045: Youth Academy used per-roster readers rather than the shared senior+academy ownership boundary.
- Fixed all Youth Academy write paths to use \`readManagerPlayerRosters()\`; added a loopback-only Emulator regression for duplicate ownership.
- Existing rules reviewed: academy capacity, candidate uniqueness, age validation, market/training locks, promotion to senior roster, deterministic daily career departure and daily payroll-cycle retention.
- Remaining: run Emulator suite; test concurrent promotion vs market listing, training completion vs promotion, academy capacity races, scouting retries and daily retention replay.

### CI and safety
- Previous HEAD \`13f19db\`: Match ID allocator validation passed, CodeQL passed, dependency audit failed on dependency advisories.
- Newest commits are awaiting CI. Emulator integration has not been run in this pass.
- Beta branch only. No Production access, live data writes, season reset or deployment.

## Expanded parallel audit — 8 workstreams (2026-12-28)

The audit now tracks eight coordinated domains. A source guard is not equivalent to full Emulator or gameplay sign-off.

| Workstream | Reviewed / strengthened | Remaining |
|---|---|---|
| Match Engine | Deterministic seeded simulation, result/participant checks, incomplete-roster emergency-bot behavior documented as a rules decision | Seed matrix, resolver concurrency, incomplete-roster product policy |
| League | 15-group / 840-fixture schedule invariant; fixture identity and BO2 winner guards; terminal-state filtering in standings | Full 840-match Emulator season, crash recovery, standings/archive reconciliation |
| Pyramid Cup | BO1/BO3, canonical IDs, persisted result validation and transactional round fencing | Full 119-fixture Emulator lifecycle, restart after every round, exactly-once prizes |
| Tables & Schedule | Winner identity and terminal-state guards in shared standings aggregation | Reconcile active fixtures, tables and archives after interrupted settlement |
| Team & Roster | Shared senior/youth ownership boundary; player-care actions now reject malformed/overlapping rosters rather than coercing to empty arrays | Audit every roster writer/reader, transfer locks, contracts, lineup eligibility and full roster lifecycle |
| Infrastructure | Construction quote/finalization checks; strict shared currency parser now used for construction/acceleration balance validation | Audit every facility effect against UI and gameplay consumers; concurrency/replay Emulator tests |
| Staff | Candidate/hiring/dismissal transactions, capacity/building prerequisites, validated staff records and salary parsing reviewed | Verify every staff bonus is applied exactly once to match/training/scouting/payroll; concurrency and payroll Emulator tests |
| Youth Academy | Candidate identity/capacity, senior/youth ownership, promotion age, market lock and training guards reviewed | Full academy lifecycle Emulator tests, scouting cadence rule, youth career/retention and auction reconciliation |

### New findings / code changes
- FR-GI-043: paid player-care actions previously coerced malformed senior/youth rosters to empty arrays. All three actions now use the shared readManagerPlayerRosters() ownership boundary; tests cover malformed rosters and cross-roster duplicate IDs.
- FR-GI-044: infrastructure balance parser previously accepted coercible malformed values. It now delegates to strict readCurrencyBalance(); blank strings, booleans, fractions, negatives and unsafe integers are rejected.
- FR-GI-045: scouting can refresh candidates repeatedly because lastScoutDate is recorded but not enforced. This is documented as a low-severity product-rule decision; no cooldown has been invented.
- Regression tests updated/added in player-care-roster-safety.test.mjs, foundation-roster-integrity.test.mjs, and infrastructure-construction.test.mjs.

### Validation status
- Changes are on feature/beta-match-supervision-numeric-ids.
- CI for the new commits is pending; do not mark these new tests passed until the run completes.
- No live Beta/Production records, player rosters, staff records, academy candidates, balances or construction records were changed.


### Team / roster follow-up — Shop player creation
- Found and fixed FR-GI-049: the active Shop player-creation transaction previously used permissive array fallbacks for both rosters and did not validate the shared ownership boundary.
- It now calls \`readManagerPlayerRosters(data)\` in the same transaction before capacity/name checks and the player/receipt/ledger writes.
- Added regression assertion to \`tests/shop-player-idempotency.test.mjs\`; existing operation receipt and crystal debit semantics are preserved.
- Remaining team audit: inspect every direct roster writer and any legacy exported action path, then run the cross-roster mutation matrix on a disposable Emulator.

### Legacy team action review
- \`src/app/actions/p2-management.ts\` contains older exported handlers for market purchase, daily training completion, youth promotion/release, and staff hire/fire. Repository-wide code search did not surface active callers outside that file.
- Do not delete these handlers yet: confirm dynamic/server-action reachability and whether legacy routes still depend on them. If obsolete, remove or delegate them to canonical actions in a separate reviewed change.
- Their direct array fallbacks and older staff/training rules are not considered validated by the canonical paths above.

### Readiness update
- The four core systems (Match Engine, League, Pyramid Cup, Tables & Schedule) remain in parallel validation.
- Four additional domains (Team/Roster, Infrastructure, Staff, Youth Academy) are now active audit workstreams.
- Source-level safeguards are improving, but no full season, cup, staff or youth lifecycle Emulator run is claimed until an isolated loopback Emulator run is observed.


## Second parallel expansion — transfers, associations, chats and managers

### Transfers
- Reviewed standard listing creation and special PRO/Youth market bid paths, shared bid-limit resolver, escrow validation/refunds, expiry settlement and system-lot rotation.
- Confirmed safeguards: seller/player ownership locks, one active listing lock per player, transactional bid escrow, outbid refund, seller proceeds, strict amount/currency checks, and preservation of system lots with bids/escrow.
- Standard listing retry is guarded by the persisted player market lock; a second request does not create a second active listing for the same player.
- Existing unit and Emulator test files cover bid limits, escrow integrity, settlement and expiry. Source reviewed; Emulator suite not executed in this audit pass.
- Remaining: concurrent standard/PRO/Youth bid races, seller account retirement during listing, partial failure recovery, and market history/projection consistency.

### Associations
- Reviewed creation, join requests, acceptance/rejection, leave, kick, deputy appointment, disband and member roster reads.
- Confirmed server actor authentication, transactional membership changes, entitlement checks, 14-day join/leave cooldown, owner/deputy authorization and server-only Firestore writes.
- Existing tests cover action authentication, role gates, membership-only roster exposure and Firestore read/write rules.
- Remaining: concurrent request acceptance vs joining another association, disband vs concurrent membership actions, request/member array growth limits, and treasury operation idempotency (FR-GI-023 remains open).

### Chats
- FR-GI-044: private-message UI bypassed the server-side per-user cooldown/window by writing directly to Firestore. Fixed UI to call the rate-limited server action and denied direct client creates in Firestore rules.
- Global chat already uses a server action with atomic cooldown/window accounting and client writes denied.
- Private-message read access is participant-only; read acknowledgements are recipient-only.
- Remaining: private conversation query pagination currently loads at most 500 messages without an explicit chronological query cursor; inspect retention and conversation scale. Also review report/block/moderation behavior and end-to-end message delivery/read state.

### Managers
- Reviewed public manager directory, cursor pagination, public field projection, online presence and manager XP progression.
- Directory returns a bounded page and excludes bot/invalid display-name profiles; private profile fields such as balances, email and roster are not projected.
- Presence returns derived online booleans rather than raw heartbeat timestamps; manager XP progression validates levels/XP, preserves overflow and records source/level transition receipts at award call sites.
- Existing tests cover manager progression boundaries, invalid profile values, XP award wiring and bot exclusion.
- Remaining: verify all manager XP award sources against a single match terminal state, directory cursor edge cases, retired-account presence behavior, and whether blacklist/ignore/report controls are actually implemented or intentionally deferred.

### Scope
- The four added domains are now part of the parallel audit alongside team, infrastructure, staff and youth academy.
- No Production deployment, live game data mutation, reset or season transition was performed.


## Third parallel expansion — Shop, Club Fans and UI performance

### Shop
- Reviewed license purchases, VIP renewal, diamond packs, crystal-to-credit exchange, player creation and club identity changes.
- License/VIP/player creation/diamond order/exchange use user-scoped operation receipts inside Firestore transactions. Shop UI persists pending operation IDs and reuses them after ambiguous network failures for the relevant flows.
- Diamond packs intentionally behave differently by environment: Emulator mode grants test crystals with a ledger entry and receipt; non-Emulator mode creates a \`pending_payment\` order and grants no crystals. The reviewed app API route tree has no named payment/webhook confirmation endpoint. Logged as FR-GI-045 open verification, not a confirmed missing external/manual process.
- Remaining: verify order fulfillment/payment provider integration, admin reconciliation/refunds, abandoned pending orders, and all operation-ID lifecycle behavior across tabs/devices.

### Club Fans
- Legacy \`/fanclub\` redirects to the server-backed \`/fans\` page.
- Fan metrics are loaded through authenticated \`getFoundationFansAction\`; fan actions are server-side, transactionally update the manager profile and create a daily action marker scoped by manager/date/action.
- Repeating the same action on the same Moscow date is blocked by its marker; fan groups growth uses infrastructure fan-growth multiplier; attendance is calculated with arena capacity/facility effects.
- Remaining: test daily action concurrency in Emulator, validate/canonicalize legacy fan profile shapes before UI consumption, model fan growth/mood over multiple seasons, and check match attendance vs fan snapshot consistency.

### UI performance, loading and skeletons
- Shared Skeleton primitive already exists at \`src/components/ui/skeleton.tsx\`; global \`app/loading.tsx\` and \`LoadingScreen\` are separate but visually near-duplicate boot loaders.
- FR-GI-046: changed fan-page data loading from a full-screen loader to a content-shaped skeleton while preserving the global loader for authentication/app boot. Added a focused regression assertion.
- Shop still uses the global boot loader while the game store initializes; do not replace this with a page skeleton until store hydration boundaries are measured and verified.
- Broader optimization plan: inventory all 83 route pages, map loading/error/empty states, identify oversized client components and repeated Firestore subscriptions, then introduce route-specific skeletons and lazy boundaries in small batches. Measure bundle size, route transition time, Firestore reads and interaction responsiveness before/after.
- No broad loader refactor or speculative performance rewrite was applied.


## Follow-up verification and corrective fixes

- CI for the preceding head \`55601a339320a45176390b243fdf6e0a89c8753a\` completed: CodeQL passed; Match ID allocator workflow failed at TypeScript validation; Dependency Audit failed because the existing vulnerable dependency graph remains.
- The Match ID workflow's focused Node test step passed all 84 tests. The TypeScript failure was concrete: private chat referenced \`clubName\`, \`clubLogo\`, and \`isPremium\` without selecting them from GameState. Fixed the destructuring in \`src/app/chats/private/page.tsx\`.
- Additional fan-page review found account-switch stale-data exposure and a failed-load state masked by the UID-scoped skeleton. Fixed with per-UID loaded state and a retryable error state.
- New CI runs for head \`6bbbc0466db240111865a7041b51bcef66dd6758\` were queued/pending at review time: CodeQL run 52310461129, Dependency Audit 52310461076, Match ID validation 52310461023. No success is claimed yet.


## Match Engine behavioral test expansion

- Rechecked the latest completed CI for head \`d045ce7615e708a51322030cde8f4d114e83583b\`: Match ID Validation passed, CodeQL passed, Dependency Audit failed on existing dependency vulnerabilities.
- Reviewed the shared Match Engine, autonomous league settlement, universal resolver, league standings rebuild and Pyramid Cup round progression source.
- Existing league schedule invariants cover 56 fixtures per group, 14 rounds, 4 fixtures per round, 7 home/7 away per team, reversed second-half pairings and the canonical 840-fixture 15-group shape.
- Existing Cup invariants cover the 56/32/16/8/4/2/1 round pairing shape, D1 opening-round rest, no byes, BO1 rounds, BO3 final, persisted result identity and fail-closed round progression.
- Added an executable behavioral test suite that invokes \`simulateMatchCore()\` with concrete five-player snapshots. It checks repeatability for the same match identity, valid terminal score contracts for BO1/BO2/BO3 across a deterministic sample, and seed identity.
- Added this suite to the Match Engine CI step. New head \`f10000058e1a2fb5ad9ed097aa22cc7e85d7b512\` triggered Match ID Validation run 52311945322, CodeQL run 52311945345 and Dependency Audit run 52311945340. They were pending/queued at the time of this note.
- No gameplay rules or simulation balance values were changed; no Emulator, Production, reset, deployment or season transition was run.


## Newly detected Match Engine defect — BO3 over-simulation

- The first CI execution of the new behavioral simulation suite exposed a real defect: BO3 computed \`remainingGames=3\` once and did not stop after a team reached two wins. One deterministic sample produced a series result rejected by the shared BO3 result validator.
- Fixed the simulation loop in \`src/app/lib/match-simulation.ts\`: BO3 now stops immediately once either side reaches two wins; BO2 remains fixed at two games.
- The regression suite checks 12 deterministic seeds per format and validates final series score, winner metadata and game count.
- Source fix commit: \`7c79c3f975a093f8e13dd3d65afeac9b14d4f474\`.
- CI for that source commit was queued: Match ID Validation 52312739251, CodeQL 52312739163, Dependency Audit 52312739266. Results must be refreshed before declaring success.
- The prior CI run for \`e9cb09dd6cbf2c1a12c7aa23fde145c09ea27502\` had CodeQL success; Match ID Validation failed only in the newly added BO3 behavioral assertion after 20/21 focused tests passed; the separate Control validation job passed. Dependency Audit remained red on known advisories.


## Follow-up Match Engine correction — sequential game identity

- During review of the BO3 stop fix, found a second issue in the same loop: game number used the mutable wins total plus loop index. This double-counted earlier games, so a series could use game seeds 1, 3, 5 instead of 1, 2, 3.
- Corrected by capturing the initial completed-game count once and assigning each newly simulated game \`initialPlayedGames + index + 1\`.
- Added assertions for sequential game numbers in new BO1/BO2/BO3 runs and a resumed BO3 that starts from 1-0.
- Source fix commit \`41ba1fbcee72b55e1e9d924969d87a5e0b3c029c\`; regression test commit \`3815a44b35ec45d6627839e4eb70bc056d17c6fc\`.
- These changes follow the prior BO3 early-stop correction. CI is pending for the updated head; no success is claimed yet.


## Latest CI result and season-launch readiness

- Commit \`6baf181b3771a921746cc544f903f8492794d92e\` completed:
  - Match ID allocator validation: **success** (run 52313722046). Both allocator and separate Control validation jobs passed. The focused Node suite reported **84 passed, 0 failed**; repository TypeScript \`tsc --noEmit\` also passed.
  - CodeQL: **success** (run 52313722058).
  - Dependency vulnerability audit: **failure** (run 52313722108), caused by known dependency advisories: main app 77 (68 moderate, 9 high), Control 15 (8 moderate, 6 high, 1 critical). No blanket force upgrade applied.
- The new deterministic Match Engine sample checks 18 BO3 simulations and reconciles each map's player kills/deaths to team kill totals; it passed in the 84-test CI run.
- League tests assert 15 groups × 56 fixtures = 840 unique fixtures, 14 rounds, four matches per group per round, every team appears 14 times, each pairing occurs twice with reversed home/away, and the calendar uses the configured Moscow slot.
- Pyramid Cup tests assert 56/32/16/8/4/2/1 pairings (119 total), 112 opening participants with D1 rest, no byes, BO1 rounds, BO3 final, persisted winner/result consistency and fail-closed round progression.
- Season rollover code has read-only preflight for canonical league groups and all 119 Cup results before archive/rollover publication. These are source/test findings, not proof of a real Beta season has been built.
- Season build remains **not authorized / not executed**. Before launch: verify Beta project and branch, confirm intended Season 1 reset vs normal rollover, verify active season/config and expected start boundary, ensure all 896 match IDs (840 league + 56 Cup) pass the shared allocator registry audit, run disposable Emulator integration/concurrency/recovery tests, verify calendar/table/Cup projections, then request explicit user approval for the exact Beta build/reset action. Production must remain untouched.


## Isolated Emulator acceptance added

- Added \`.github/workflows/isolated-emulator-acceptance.yml\` with separate Firestore Emulator jobs for:
  1. match settlement and replay/recovery;
  2. full Pyramid Cup preparation, concurrent round progression and BO3 final;
  3. full Season 1 → Season 2 rollover, publication, activation and cleanup.
- Aligned each emulator CLI project ID with the hard-coded test fixture project ID after inspecting test setup. This avoids accidental project mismatch.
- Each job uses Java 21, Node 24, \`npm ci\`, and the repository's existing Firebase CLI dependency. No credentials/secrets or external Firebase project are used.
- Workflow run for branch head \`bfab1363992ac7c3546c5f12ba411988577c285a\`: isolated Emulator acceptance run 52315998057; Match ID validation 52315997954; dependency audit 52315997951; CodeQL 52315998027. All were pending at note time.
- Season launch remains blocked until Emulator acceptance succeeds, the exact Beta target/reset mode is verified, and the 896 initial public Match IDs pass the real registry audit.


## Season 1 → Season 2 acceptance — 2026-12-28

### Confirmed CI run for commit `5aee3b97d53a1b57a51039a49db6237b204eeecf`
- Isolated season and match Emulator acceptance: **passed**, 12/12 jobs.
- Match ID allocator validation: **passed**.
- CodeQL: **passed**.
- Dependency vulnerability audit: **failed** on the existing dependency advisory findings; Control compatibility and Control dependency audit subjobs passed.

### Full lifecycle evidence
- The disposable Emulator scenario completed Season 1 league/Cup processing, rollover, Season 2 world preparation, Cup preparation, publication, activation, and cleanup.
- Season 1: 840 league fixtures + 119 Cup fixtures; all 959 IDs canonical, globally unique and backed by allocator registry reservations.
- Season 2: 840 league fixtures prepared; 56 opening Cup fixtures allocated in the same global namespace. The integration test verifies 1,855 unique IDs and sequence nextId = 1856.
- Added post-activation assertions that the Season 1 archive retains all 840 finished league results, all 119 authoritative Cup match documents, completed Cup champion identity, and all 15 historical league tables.
- The new archive-retention assertions passed in the full Emulator run.

### Remaining release blockers
- Cross-resolver concurrency (autonomous league worker vs universal match resolver) still needs a dedicated Emulator test.
- Fault injection during archive chunking/publication and restart recovery needs a direct end-to-end Emulator test; current lease/chunk unit coverage is not equivalent.
- Final Beta build/runtime smoke test has not been run as part of this acceptance pass.
- Dependency advisories remain open; no blanket force-upgrade was performed.
- This is not authorization to reset, publish, activate or deploy a real Beta world. Only the disposable Emulator world was exercised.
