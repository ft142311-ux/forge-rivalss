# Forge Rivals Game Intelligence — Initial Findings

Audit branch: `feature/beta-match-supervision-numeric-ids`
Repository snapshot: 772 tracked files at the start of this review.
Status: partial source audit. No hosted database reads, emulator runs, deployments, resets, or live data writes were performed.

## Confirmed finding

### FR-GI-001 — Control health check accepted non-canonical match IDs

- Severity: Medium
- Status: Fixed in source; CI/runtime verification pending
- Area: Control panel / season health diagnostics
- File: `apps/control/app/api/seasons/route.ts`
- Evidence: The dashboard previously classified IDs with `^[0-9]+$`, which accepts `0` and leading-zero values such as `00042`. The canonical match-ID allocator contract requires positive canonical decimal strings: `^[1-9][0-9]*$`.
- Impact: The health endpoint could report numeric-ID integrity as healthy while one or more match IDs violated the game's canonical format.
- Change: Both current-season fixture IDs and global registry IDs now use `^[1-9][0-9]*$`. Added a source regression assertion in `apps/control/tests/season-control.test.mjs`.
- Commits: `0ce1ea45d8cda56b3dea841925e700f19008495c`, followed by test commit `ba60cf281b5af571dc315919f0b237e539317496`.
- Verification still required: run the Control test suite and TypeScript/build checks in the supported local environment.

## Confirmed maintainability risks

### FR-GI-002 — Legacy registration implementation is unreachable dead code

- Severity: Low
- Status: Confirmed by source reference search
- Area: Registration / code ownership
- File: `src/app/actions/season-init.ts`
- Evidence: `provisionClubComplete` is a private, unexported function and appears only at its definition. The only exported function in this file is `releasePlayerSlot`. The live HTTP registration path is `src/app/api/registration/initialize/route.ts`, which uses the newer registration transaction and performs its reads before writes.
- Important qualification: The old private helper does contain a Firestore transaction read-after-write ordering defect. However, the available source search shows no caller, so this is not evidence that the current live registration endpoint has that defect. The active endpoint has a separate, properly ordered read/validation phase.
- Impact: Two divergent registration implementations remain in the codebase. Future maintainers may repair or extend the wrong path, and stale behavior can confuse audits.
- Recommendation: Trace historical callers and tests, then remove the dead helper or isolate it as an explicitly deprecated compatibility module. Do not remove it until a complete repository-wide reference check confirms no dynamic/import-based use.

### FR-GI-003 — Runtime version mismatch between project and Codespaces

- Severity: Medium
- Status: Confirmed configuration mismatch
- Evidence: Root `package.json` declares Node `24.x`; `.devcontainer/devcontainer.json` uses a Node 22 image.
- Impact: Different Node runtimes can produce inconsistent dependency resolution, test behavior, and build results.
- Recommendation: Select one supported Node major and align package engines, lockfile generation environment, CI, and devcontainer. Validate with clean installs and build/test runs before changing the declared engine.

### FR-GI-004 — Control app has no committed lockfile

- Severity: Medium
- Status: Confirmed
- Evidence: `apps/control/package.json` exists; `apps/control/package-lock.json` is absent on the audited branch.
- Impact: Control dependencies are not pinned reproducibly. The dependency audit workflow must use `npm install` rather than `npm ci` for this app.
- Recommendation: Generate and commit a Control lockfile in a controlled Node/npm environment, then switch its CI job to `npm ci` and lockfile-based caching.

## Operational exposure requiring environment verification

### FR-GI-005 — Firebase Emulator binds to all network interfaces

- Severity: Medium (environment-dependent)
- Status: Confirmed configuration; exposure context partially documented
- Evidence: `firebase.json` binds Auth, Firestore, Functions, and Emulator UI to `0.0.0.0`. The project README/dev scripts describe LAN access as an intended workflow and warn against untrusted networks.
- Impact: Any reachable network peer may be able to connect to emulator services if host firewall and network boundaries do not restrict access. Emulator data is not production data, but exposed admin/test endpoints can still be abused.
- Recommendation: Keep LAN mode explicit and opt-in. Prefer loopback defaults for ordinary local work; document firewall requirements and verify Windows firewall behavior before relying on LAN mode. Do not silently change the intended LAN workflow in this audit.

## Positive controls observed

- Firestore rules deny client writes to the main server-authoritative game collections.
- Control Admin initialization pins the Firebase project to `forge-rivals-beta`, validates the service-account project ID, and requires a verified token with `admin === true`.
- Season Control pause/resume is admin-authenticated and records the operator action in the same Firestore transaction as the configuration change.
- Cron routes share a timing-safe secret comparison helper and fail closed when `CRON_SECRET` is missing.
- The Season One reset endpoint requires Preview environment, the expected branch, the Beta project, a cron secret, and an explicit `RESET_BETA_SEASON_ONE` confirmation. Its GET preflight is read-only.
- The active registration API validates all required documents before writing and commits slot, standings, roster, fixture, Cup projection, and audit changes atomically.

## Next audit targets

1. Enumerate every Server Action and API route; verify authentication, ownership checks, input validation, and rate limiting.
2. Trace economy writers and ledger invariants for duplicate rewards, negative balances, and concurrent purchase/settlement races.
3. Audit season scheduler, leases, rollover and recovery as a single state machine.
4. Map all match resolvers and result writers to one canonical simulation/result pipeline.
5. Build dependency graph and identify duplicated or cyclic business logic.
6. Add disposable-emulator tests for the highest-risk concurrency and recovery paths.

## Verification discipline

A source patch is not a verified fix until the relevant test suite and build pass. Workflow runs for the two latest commits were not yet visible when this report was written. No claim of CI success is made.


## Additional findings — dependency security and gameplay architecture

### FR-GI-006 — Dependency audit is failing on actionable vulnerabilities

- Severity: High (dependency-specific exposure must be assessed)
- Status: Confirmed by GitHub Actions dependency-audit output
- Workflow run: `52174056478` on commit `28876e7ade6e8f37a6df3541e4355b4bfecd270e`.
- Root app: npm audit reports vulnerable dependency chains including Next.js `15.5.29` (the report lists multiple critical/high Next.js advisories affecting versions through `16.3.0-preview.10`) and `@grpc/grpc-js` / transitive Firebase dependencies. The workflow fails at the configured high-severity threshold.
- Control app: npm audit reports **77 vulnerabilities: 68 moderate and 9 high**. The output includes vulnerable Next.js dependency chain, `@grpc/grpc-js`, `tar`, `glob`, and Zod-related dependency chains. Control currently declares Next.js `15.5.9`, Firebase `^11.9.1`, and Firebase Admin `^12.0.0`.
- Impact: Known dependency vulnerabilities are present in the dependency graph. Actual exploitability depends on whether the affected code paths/configurations are reachable, but the current CI gate correctly refuses to call the dependency graph clean.
- Recommendation: Upgrade root and Control dependencies in a dedicated compatibility pass. Start with patched Next.js 15.5.x releases and Firebase SDK/Admin versions compatible with the application; regenerate both lockfiles; run full build, typecheck, unit, Emulator integration and Control tests. Do not run `npm audit fix --force` blindly: the audit output itself indicates major-version changes for some dependency chains.
- Verification: both dependency audit jobs failed. This is a real security backlog, not a CI infrastructure failure.

### FR-GI-007 — Match result settlement has two substantial persistence paths

- Severity: Medium
- Status: Confirmed architecture duplication; impact requires contract-level comparison
- Areas: League settlement / universal match core
- Files: `src/app/actions/autonomous-cycle.ts`, `src/app/actions/universal-match-resolver.ts`, `src/app/lib/match-engine.ts`
- Evidence: The autonomous league cycle runs `runMatchEngine` and persists scores, progression, economy receipts and the final match state in its own transaction. The universal resolver independently runs the same engine and has its own report/result persistence path for other resolvers.
- Positive control: both paths call the same deterministic `runMatchEngine`; simulation seeds derive from the match ID, so retry determinism is explicitly designed.
- Risk: sporting rules are shared, but post-match accounting and report persistence are not fully centralized. A future change to injury, progression, economy or result metadata can be applied to one path and missed in the other.
- Recommendation: Create a shared, pure post-match settlement planner that accepts immutable match/team/simulation snapshots and returns a typed write plan. Keep the actual Firestore transaction and competition-specific standings work in the owning resolver. Migrate only after golden-result fixtures prove parity; do not merge resolver code in one large rewrite.

### FR-GI-008 — Legacy match-economy writer appears unused

- Severity: Low
- Status: No call sites found in repository-wide code search; dynamic invocation not ruled out
- File: `src/app/actions/match-economy.ts`
- Evidence: `recordMatchEconomy` is exported from a server-only module, but repository code search found only its definition. The active autonomous league settlement writes the idempotent receipt directly, and the universal resolver has a separate result/accounting path.
- Impact: An unused alternate writer increases the chance that future code introduces a third settlement contract.
- Recommendation: Confirm no dynamic imports or external scheduled entry points depend on it, then remove it or make it a thin wrapper around the canonical shared settlement planner. No removal performed.

## Dependency audit status

- Match ID allocator validation: success on the latest audited report commit.
- CodeQL: in progress at the time of this report refresh.
- Dependency vulnerability audit: failed on both root and Control jobs due to reported high/critical advisories.
- No dependency upgrades were applied in this pass. Lockfiles and runtime compatibility need a deliberate, tested upgrade rather than an automatic force-fix.


### FR-GI-009 — Legacy Premium purchase action is not idempotent

- Severity: Medium
- Status: Confirmed in source; legacy reachability is limited but the server action remains exported
- File: `src/app/actions/economy.ts` (`purchasePremiumAction`)
- Evidence: The action deducts 5,000 crystals and extends `premiumUntil` inside a transaction, but writes its ledger entry to a random document ID and has no operation ID or receipt. Repeating the same request after a timeout can charge the user again and extend Premium again.
- Important distinction: The current Shop page uses `purchasePremiumShopAction` in `src/app/actions/shop.ts`, which requires a client-generated operation ID, persists it in localStorage, and writes a matching `shop_operation_receipts` receipt in the same transaction. The old action is imported by the global store provider, but repository search found no active UI call site for that provider method. This lowers likelihood, but does not make the exported server action safe.
- Recommendation: Retire the legacy action or route it through the same receipt-backed idempotent implementation. Remove the unused provider method/import only after confirming no external consumers rely on it. Add a retry test proving two calls with the same operation ID debit crystals only once.
- No code change made yet: keep this as a contained compatibility cleanup, not a reason to alter the current Shop flow.

### FR-GI-010 — Rename and country-change retry risk reviewed and rejected

- Status: Not a confirmed defect; false positive withdrawn
- Files: `src/app/actions/shop.ts` (`changeClubNameAction`, `changeClubCountryAction`)
- Correction: Both actions read the current player document inside a Firestore transaction and return an unchanged/no-charge result when the requested normalized club name or country code is already active. Concurrent retries serialize through Firestore transaction retry behavior, so the first successful mutation causes a repeated identical request to take the no-op path.
- Conclusion: An operation receipt could still improve request tracing, but the available evidence does not justify classifying these actions as duplicate-charge vulnerabilities. No fix is required for this finding.


## Latest verification refresh — 2026-12-28

- Audited commit: `536f08b6550cca1e1dfd9a70bc397a1ec61e0e5a`.
- Match ID allocator validation: **success** (workflow run `52174519085`).
- CodeQL security analysis: **success** (workflow run `52174519086`). This means the configured CodeQL scan completed successfully; it does not mean the repository is vulnerability-free.
- Dependency vulnerability audit: **failure** (workflow run `52174519099`; both jobs completed their dependency installation and failed at `npm audit --audit-level=high`).
- Root app audit: **15 vulnerabilities (8 moderate, 6 high, 1 critical)** in the logged dependency graph. The log identifies Next.js, PostCSS, sharp/libvips and Firebase Admin / Google Cloud transitive dependency chains. The root job successfully ran `npm ci`, so its lockfile installation is reproducible in CI.
- Control app audit: **77 vulnerabilities (68 moderate, 9 high)**. The Control job successfully installed dependencies, then failed the audit threshold. Control still has no committed lockfile and currently declares Next.js `15.5.9`, Firebase `^11.9.1`, and Firebase Admin `^12.0.0`.
- This refresh supersedes the earlier note that CodeQL was still in progress. No claim is made that the dependency findings are all remotely exploitable; exposure depends on the affected code paths and runtime configuration.
- No dependency upgrades, emulator runs, hosted database reads, deployments, resets, or live game-data writes were performed during this refresh.

### FR-GI-011 — Dependency audit remains a release-blocking security backlog

- Severity: High
- Status: Confirmed by the latest completed CI run
- Evidence: On commit `536f08b6550cca1e1dfd9a70bc397a1ec61e0e5a`, both dependency audit jobs installed dependencies successfully and then failed on the configured high-severity threshold. Root reports 1 critical and 6 high; Control reports 9 high.
- Impact: The repository cannot currently demonstrate a clean dependency security baseline. The root graph includes advisories in the Next.js / PostCSS / sharp and Firebase Admin transitive chains; Control also retains an older Next.js/Firebase dependency set.
- Recommendation: Treat this as a dedicated dependency remediation workstream. Align Control and root dependency versions, add a Control lockfile, upgrade in small compatibility-tested groups, then run typecheck, builds, unit tests and disposable Emulator integration tests. Do not weaken the CI threshold to make the pipeline green and do not apply a blanket force-upgrade.


## Additional source review — transfer market and season orchestration

### Transfer market controls verified in source and test coverage

- Standard and special-market bid transactions read the lot, bidder, reset marker, seller roster/lock and previous bidder escrow before writes; Firestore transaction retries serialize competing bids against the lot document.
- A bidder is charged only the incremental difference when raising their own already-escrowed bid; a different previous bidder is refunded in the same transaction that installs the new high bid.
- Bid amounts, currencies, balances, expiry values, bidder identity, seller identity, listing ownership and seller lock ownership are validated server-side. Standard/PRO bid ceilings use the shared entitlement-aware resolver; Youth lots retain the four-times cap.
- Expiry settlement re-reads the current lot and reset marker transactionally, validates the seller lock and escrow, and commits player transfer, buyer/seller balances, ledger rows, transfer history and lot deletion atomically. Invalid escrow fails closed before deletion.
- The expiry sweep uses a persisted cursor and lease, does not advance past a partially processed page, and can retry already-settled lots safely. The daily PRO rotation preserves lots with bidders or escrow for the shared settlement worker.
- Existing coverage includes tests/auction-settlement.test.mjs, tests/auction-economy-ledger.test.mjs, and tests/auction-expiry-emulator.integration.test.mjs. The Emulator integration suite was inspected but not executed in this audit pass.
- No confirmed transfer-market accounting defect was found in this source-only pass. Concurrency and recovery still require actual disposable-Emulator execution; static tests alone do not prove Firestore race behavior.

### Season orchestration controls verified

- The global season orchestrator uses a 15-minute lease with a fencing token; the scheduled HTTP request timeout is 270 seconds and the route execution ceiling is 300 seconds.
- Rollover and calendar-build leases use fencing tokens. Bounded write chunks verify the lease and reset fence in the same Firestore transaction as the writes, and renew the lease while committing.
- Season activation is separated from preparation/publication. The orchestrator returns at the activation boundary rather than immediately running another lifecycle transition against the new season.
- The Pyramid Cup rollover gate verifies all 119 fixtures, pairing winners and authoritative match documents before allowing rollover.
- Existing coverage includes tests/season-orchestrator-lock.test.mjs, tests/season-orchestrator-scheduler.test.mjs, tests/season-rollover-safety.test.mjs, and related reconciliation/plan tests. These source-level/unit tests were reviewed; no Emulator or live season transition was executed.

### FR-GI-012 — No new confirmed auction or season-lock defect in source review

- Status: Review result, not a defect
- The reviewed code contains meaningful safeguards for escrow integrity, bid concurrency, reset fencing, scheduler overlap and stale-worker fencing. Do not mark the market or season scheduler as defect-free until the existing unit and Emulator suites are run on the audited branch and failure/retry scenarios are observed.
- Next validation: run the isolated auction expiry Emulator suite with concurrent bidders, competing expiry sweep workers, a reset marker asserted during settlement, and a bidder/seller document missing or malformed. For season lifecycle, test worker timeout beyond lease, expired-token writes, and retry after partial rollover chunks using disposable project IDs only.


## Correction and verification refresh — 2026-12-28

The dependency-audit job logs for run 52175128409 were read directly. The previous FR-GI-011 summary had the root and Control vulnerability totals reversed. Correct mapping by the actual workflow job names:

- Main application (`Audit main application dependencies`, job 161339199614): **77 vulnerabilities: 68 moderate and 9 high**. This includes the root dependency graph, notably `firebase-tools`/`tar`/`glob` chains and Genkit CLI / Zod chains. Some fixes require a major `firebase-tools` change; the Zod advisory in the log reports no fix available in the resolved graph.
- Control (`Audit Control application dependencies`, job 161339199951): **15 vulnerabilities: 8 moderate, 6 high, 1 critical**. The critical finding is in the declared older Next.js line; high findings include PostCSS, sharp/libvips and Firebase/Google Cloud transitive dependencies.
- Both jobs installed dependencies and failed at `npm audit --audit-level=high`; these are dependency findings, not CI setup failures.
- On commit `c0dfa382939ca1bdd19a7f5ec04573249c85f6a0`, Match ID allocator validation succeeded (run `52175128377`), CodeQL succeeded (run `52175128387`), and dependency audit failed (run `52175128409`). CodeQL success is not a declaration that no vulnerabilities exist.

### FR-GI-013 — Legacy premium purchase action is not idempotent

- Severity: Medium; status: confirmed code-path risk, user-facing reachability not established.
- `src/app/actions/economy.ts` exports `purchasePremiumAction(idToken)` and deducts 5,000 crystals while writing a random-ID ledger entry. It has no operation ID, receipt, or stable transaction key. Repeated invocations can deduct repeatedly and extend premium repeatedly.
- `src/app/lib/store.tsx` still imports this action and exposes a `purchasePremium` provider method that invokes it. Repository search found no UI consumer of that provider method; the dedicated Shop page uses `purchasePremiumShopAction` with a persistent operation ID and a `shop_operation_receipts` transaction. Therefore this is a legacy callable path, not a confirmed active Shop UI double-charge bug.
- Recommendation: remove the unused legacy provider API/action after a complete reference check, or make it delegate to the receipt-backed action using a stable operation ID. Add a regression test that retries the same operation and verifies one debit and one ledger receipt.

### FR-GI-014 — Match Engine silently fills incomplete real rosters with synthetic bots

- Severity: Medium; gameplay-policy decision required.
- `calculateTeamModel()` in `src/app/lib/match-simulation.ts` pads any team with fewer than five selected players using a deterministic synthetic bot squad (overall around 25), without returning a warning or marking the match as bot-filled.
- This is deterministic and prevents crashes, but for authoritative league/tournament matches it can silently allow a club with an incomplete roster to compete instead of rejecting the fixture, recording a forfeit, or applying an explicit emergency-substitution rule. The current source does not distinguish an intentional bot team from an incomplete human club at this fallback point.
- Do not change behavior until the product rule is selected. Recommended rule: only bot-owned/system-controlled teams may be auto-filled; a registered human club with fewer than five eligible players should fail preflight or use a clearly recorded emergency-substitute policy. Add tests across league, cup, friendly, trial and training modes before changing simulation behavior.


## Match-engine balance review — 2026-12-28

### FR-GI-015 — Explicit home-side multiplier requires balance validation

- Status: Unconfirmed balance risk; not classified as a defect.
- In `src/app/lib/match-simulation.ts`, the final result computes the relative gap using `home.strength * 1.012` and returns `homeStrength` with the same multiplier, while away strength is unmodified.
- This is a fixed 1.2% home-side strength modifier. The reviewed code does not explain the modifier or scope it to a venue, competition, or home-ground attribute.
- It may be an intentional home advantage. Do not remove it based on source inspection alone.
- Validation needed: run a large deterministic seed matrix with otherwise identical teams swapped home/away; compare win rates, average score, objective control and BO1/BO3 outcomes. Then inspect whether any venue/stadium/competition home advantage is already applied elsewhere to avoid double counting.

### Match resolver overlap — initial source review

- Both `autonomous-cycle.ts` and `universal-match-resolver.ts` call the shared deterministic `runMatchEngine`, but maintain separate orchestration and settlement/report paths.
- The autonomous worker claims a match, checks finished state, and uses a per-match economy receipt during its settlement transaction. The universal resolver checks `isMatchReportFinished` transactionally before simulation and writes the canonical report.
- This is a duplicated orchestration surface and a candidate for race-condition testing, not a confirmed double-settlement bug. Firestore transaction retries and the finished-state guard appear intended to prevent duplicate finalization.
- Required validation: invoke both paths concurrently against the same disposable Emulator match, then verify exactly one final result, one progression award per player, one manager XP receipt per manager, one economy receipt per club, and no duplicate standings contribution. Also test a worker crash between claim and settlement.

### CI refresh — commit e8042dd and following audit run

- The latest queried push run set for the audited branch included Match ID allocator validation **success** (run `52175555540`), CodeQL **success** (run `52175555554`), and Dependency vulnerability audit **failure** (run `52175555565`).
- Both dependency-audit jobs successfully installed dependencies and failed at `npm audit --audit-level=high`; this is not a workflow setup failure.
- Main application: **77 vulnerabilities (68 moderate, 9 high)**. The log includes multiple `node-tar` advisories, `glob`/`minimatch` issues, OpenTelemetry advisories reported as having no fix in the resolved graph, and a Zod advisory reported as having no fix.
- Control application: **15 vulnerabilities (8 moderate, 6 high, 1 critical)**. The critical group is in the declared Next.js 15.5.9 dependency line; the log also reports high findings in PostCSS, sharp/libvips and `@grpc/grpc-js`.
- The audit workflow currently uses Node 24 and `npm ci` for the root app, but Node 22 and `npm install` for Control because Control has no committed lockfile. Control dependency resolution is therefore not reproducible yet.
- Do not use blanket `npm audit fix --force`. Next remediation step is to capture exact resolved package paths and compatible patched versions, then update each app in an isolated branch with lockfile changes and build/typecheck/test validation.


## Match settlement test coverage review — 2026-12-28

### FR-GI-016 — Universal resolver has no dedicated concurrent Emulator regression in the reviewed test set

- Status: Test coverage gap; no confirmed runtime defect.
- Existing `tests/match-settlement-emulator.integration.test.mjs` exercises the autonomous daily league worker against a disposable Firestore Emulator. It verifies generation-change quarantine, recovery, atomic match/player/economy writes, standings update, and replay without duplicate rewards.
- Existing `tests/match-settlement-integrity.test.mjs` statically checks the autonomous worker's processing-token fencing and terminal-state guards.
- Existing `tests/match-economy-emulator.integration.test.mjs` verifies concurrent duplicate calls to the dedicated match-economy action, but does not execute both match resolvers concurrently.
- `resolveUniversalMatchDocument()` runs a Firestore transaction, checks `isMatchReportFinished()`, simulates, optionally updates manager XP, and writes the canonical match report. It does not claim the autonomous worker's `processingToken`; correctness against a competing resolver therefore relies on Firestore transaction conflict/retry and the terminal-state check.
- This design may be safe under Firestore transaction semantics, but the reviewed test set does not prove the cross-resolver race case.
- Required Emulator test: seed one isolated match and valid club profiles; launch `resolveDailyMatches()` and `resolveUniversalMatchDocument(matchId)` concurrently; then assert one canonical terminal result, one manager XP award per eligible manager, one player progression effect per participant, one home revenue receipt, and one standings contribution. Repeat with forced retry/transaction contention and with a simulated worker failure.
- Keep this as a test gap until the Emulator scenario is added and executed. Do not change resolver semantics solely to satisfy a static suspicion.

### Match roster policy — refinement of FR-GI-014

- `buildMatchTeamSnapshot()` has existing tests for duplicate roster identities, duplicate lineup slots, injured players and invalid lineup references.
- The runtime simulator's emergency bot padding remains a separate behavior: the reviewed tests do not establish whether incomplete registered human clubs should be allowed to play with synthetic emergency players.
- Product policy is still required. Bot-owned/system-controlled teams may legitimately need generated players; registered human clubs should not silently receive the same treatment unless an explicit emergency-substitute rule is intended and reported in Match Overview.

### Existing evidence that narrows the risk

- `tests/match-engine-routing.test.mjs` verifies authoritative match handlers route through the single shared Match Engine and that supplied snapshots remain deterministic.
- `tests/match-settlement-emulator.integration.test.mjs` verifies the autonomous league settlement path end-to-end in Emulator when executed with the required environment. The source was reviewed here; the test was not run during this audit turn.
- `tests/match-economy-idempotency.test.mjs` and `tests/match-economy-emulator.integration.test.mjs` cover receipt identity, replay, balance validation and concurrent duplicate revenue calls for the dedicated helper.



## Economy audit tranche — 2026-12-28

### Idempotency and transaction controls reviewed

- The dedicated Shop premium flow in `src/app/actions/shop.ts` requires a client operation ID, validates its format, scopes the receipt to the authenticated UID and operation, and atomically writes the profile debit, ledger entry and receipt. The Shop page persists the pending entitlement operation ID in localStorage and reuses it on retry until success.
- The legacy `purchasePremiumAction(idToken)` in `src/app/actions/economy.ts` remains a separate exported Server Action. It deducts 5,000 crystals and appends a random-ID ledger row without an idempotency receipt. `src/app/lib/store.tsx` still imports it and exposes a provider method that invokes it. The dedicated Shop UI uses the receipt-backed action. The provider method's active UI consumer was not established in this pass, but the exported Server Action remains callable by an authenticated client. FR-GI-013 therefore remains a Medium code-path risk; do not describe the Shop's normal purchase path as affected.
- `processFinancialOperation` in `src/app/actions/finances-server.ts` authenticates the actor, validates a bounded amount and currency enum, rejects all non-negative amounts, scopes a stable receipt and ledger key to the UID, and atomically updates the balance, ledger and receipt. It cannot be used as a client-controlled credit mint through the reviewed action.
- Daily rewards use a deterministic per-user/per-Moscow-date receipt and deterministic ledger document IDs. The profile update, credit/crystal ledger entries and receipt are committed in one Firestore transaction. Replays return the receipt result or an already-claimed response.
- Player-care purchases use an operation-scoped ledger document, validate that a repeated key represents the same currency, amount, operation and target, and atomically persist the profile mutation, balance debit and result receipt.
- Infrastructure construction and arena-capacity expansion run inside profile transactions and write the debit and ledger together. `getConstructionStartBlocker` rejects any pending or in-progress construction, preventing a repeated request from charging again while the first project is active. These actions do not expose a caller-supplied price; the server computes the quote from the current level/profile.
- Transfer-market settlement and Pyramid Cup prize settlement were previously reviewed as transactionally guarded and receipt-keyed; no new contrary evidence was found in this tranche.

### FR-GI-017 — Legacy premium action remains a non-idempotent callable surface

- Severity: Medium; code-path risk confirmed, active UI reachability not established.
- This is the clarified status of FR-GI-013, not a second issue. The legacy action is still exported and imported into the global store provider. A retry or repeated direct invocation can debit another 5,000 crystals and extend VIP again because the action has no stable operation key or receipt.
- The dedicated Shop page uses the safer receipt-backed action and a persistent operation ID. Keep that path unchanged.
- Recommended remediation: after a complete call-site check, remove the legacy provider method and export if unused; otherwise route the provider method through the same receipt-backed action and require a stable operation ID. Add a replay test before closing this finding.

### Economy review limitations

- No confirmed defect was found in the reviewed daily-reward, player-care, generic financial-debit, construction-start or capacity-expansion transaction paths.
- This was a source review only. The relevant Emulator tests were not run here, and the ledger was not reconciled against a disposable database snapshot. Do not treat this as proof that every economy writer is correct.
- Remaining audit targets: staff payroll and player salaries, match revenue and bonuses, season rewards, sponsor income, club bankruptcy/negative-balance policy, all remaining direct balance writers, and full ledger-to-profile reconciliation under concurrent retries.


### Additional economy controls verified — payroll/rewards and infrastructure

- The season-award path in `src/app/actions/season-rollover.ts` uses deterministic ledger IDs scoped by source season and user, checks the rollover lock and profile/ledger state in one transaction, detects accounting conflicts, and records the balance transition and season award atomically. Missing profiles are not silently credited.
- The autonomous league settlement path uses a deterministic match-revenue ledger key per match/home club and reads the existing receipt in the same transaction as the match and profile writes. This supports replay-safe revenue settlement.
- Infrastructure construction and capacity expansion use a server-computed quote and transactionally block starting a second project while any construction remains active or due-but-not-finalized. A retry during the active window is rejected before a second debit.
- The daily settlement Cloud Function is configured with bounded retries. Its comments rely on payroll and match settlement being idempotent, but the salary implementation was not fully traced in this pass; this remains an explicit audit target rather than a verified conclusion.
- The source review did not execute concurrent Firestore transactions, reconcile historical ledger rows, or validate economy totals against real Beta profiles. No Beta or Production data was read or changed.


### Foundation payroll audit — daily salary, staff cost and unpaid amounts

- The active daily settlement route `src/app/api/cron/daily-settlement/route.ts` invokes both the league match resolver and `runFoundationDailyCycle(CRON_SECRET)`. The dedicated Foundation cron route also invokes the same cycle. The per-manager date-keyed cycle/receipt pair makes a same-day second invocation a no-op after validating both records.
- `runFoundationDailyCycle` authenticates with the server cron secret, pages the manager collection in stable document-ID order (200 records/page), and processes each manager in an independent Firestore transaction. Each transaction reads the profile, cycle marker, event and salary receipt before writes; it atomically updates the profile and creates the cycle marker and salary ledger receipt.
- Player salaries are normalized and validated as non-negative safe integers; staff salaries are validated and summed with overflow checks. Total due is checked for safe-integer overflow. The daily period key is derived in Moscow time.
- Payroll debit is capped at available credits: `paid = min(balance, totalDue)`; `unpaid = totalDue - paid`. The current transaction records the unpaid amount in the daily cycle marker and receipt, but the next day's calculation derives a fresh salary due from the current roster/staff and does not add the prior day's unpaid amount to the new due. No salary arrears balance or automatic player/staff consequence is applied in this worker.
- FR-GI-018 — Foundation unpaid salary has no carry-forward or consequence in the daily payroll worker:
  - Severity: Product/economy design decision, not a confirmed implementation bug.
  - Evidence: the worker records `unpaid` for the date but only subtracts `paid`; the next period computes `totalDue` from current salary data and the profile balance, without reading prior unpaid salary as debt.
  - Impact if arrears are intended: clubs can repeatedly underpay salaries without accumulating debt in this payroll path. If unpaid wages are intentionally forgiven daily, the current behavior may be correct but should be documented and reflected consistently in the UI.
  - Decision required before code changes: choose between (A) no arrears, with explicit morale/contract/availability consequences for unpaid salary, or (B) carried arrears with a bounded debt ledger, repayment priority and safeguards against unbounded negative balances.
- The daily cron route is protected by a constant-time Bearer-secret check and the action independently validates the configured cron secret. The Cloud Function schedule runs at 21:00 UTC, corresponding to 00:00 Moscow time, and has bounded retry configuration.
- Existing test evidence found in this branch includes `tests/server-settlement-hardening.test.mjs`, which statically checks cron-secret enforcement, stable pagination, payroll entry point and related settlement protections. No dedicated Foundation payroll Emulator concurrency/replay suite was located in the reviewed test paths, and no Emulator execution was performed.
- Do not conflate this Foundation payroll model with the separate legacy Finance UI report, which displays a weekly 55% club share. The current review has not established that those two views share the same collection or represent the same economy. Their ownership and product relationship need a separate data-flow trace.


### Matchday revenue and arena economics audit — 2026-12-28

- The active authoritative league settlement path in `src/app/actions/autonomous-cycle.ts` calculates home-club revenue from the current home profile and fixture, then atomically writes the profile credit balance, match revenue ledger receipt and final match result. Receipt identity is `match_<matchId>_<homeUid>`; the transaction validates an existing receipt against the same user, match and amount before accepting a replay.
- The calculation is centralized in pure server-side `src/app/lib/match-economy-rules.ts`. Attendance is derived from canonical arena capacity, a base 60% fill rate, opponent/home rank interest, result interest and screen/parking/lighting attendance factors; attendance is capped at capacity.
- Revenue components are ticket, cafe, shop, parking and TV. Infrastructure levels affect attendance or the component multiplier. Inputs and outputs are validated as safe non-negative integers before persistence.
- Baseline arithmetic for a 5,000-seat arena with all six relevant facility levels at 1 and rank 8 vs rank 8: attendance is 3,000 on a draw or 3,060 on a non-draw. Using the current formula, matchday revenue is approximately 123,760 credits on a draw and 125,666 credits on a non-draw. At 14 home league fixtures this implies approximately 1.73–1.76 million credits per season before costs. These are formula-derived examples, not observed game telemetry.
- The TV component is a fixed 30,000-credit base per match, multiplied by press-centre and screen levels. It does not depend on attendance, competition tier, broadcast reach, or an explicit sponsor contract in this calculation. This may be intentional guaranteed media income; it is a major balancing lever and should be validated against salaries, transfer prices and arena costs before changing.
- FR-GI-019 — Matchday TV income is unconditional and large relative to baseline ticket/facility income:
  - Severity: Medium balance risk / design validation, not a confirmed implementation bug.
  - Evidence: `tvRevenue = 30000 * (1 + press * 0.0005) * (1 + screens * 0.0005)` is independent of attendance and match tier; the authoritative league worker applies the resulting total to the home club.
  - Impact: even a low-attendance fixture still receives the full base TV component. Every club's 14 home fixtures can therefore provide at least 420,000 credits in TV income alone before facility modifiers, if all 14 fixtures are settled as league matches.
  - Recommendation: retain current behavior until a 100-season simulation compares revenue against payroll, transfer spending and arena investment. If a rights model is desired, introduce explicit competition/tier contracts and broadcast reach only as a separately approved balance change.
- The separate exported helper `recordMatchEconomy` is receipt-protected and transactionally safe, but the main autonomous league worker currently performs the authoritative settlement inline. The helper's active UI/call-site reachability was not established in this pass; do not treat it as a second live revenue stream.
- Existing test coverage inspected: `tests/match-economy-idempotency.test.mjs` statically checks validation and receipt consistency; `tests/match-economy-emulator.integration.test.mjs` covers concurrent duplicate helper calls, generation fencing and reset fencing; `tests/match-settlement-emulator.integration.test.mjs` exercises the authoritative league worker and match revenue in an isolated Emulator fixture. These tests were inspected, not executed in this audit pass.
- No explicit sponsor-contract payout writer or stadium-ticket-only periodic income writer was found in the focused source paths reviewed. This is not proof that no legacy or dynamically invoked implementation exists; sponsorship and other recurring income remain in the broader writer inventory.


#### Correction to FR-GI-019 calculation

A formula-level recalculation on the exact current source corrected the earlier illustrative figures. With a 5,000-seat arena, all six match-economy facility levels at 1, rank 8 vs rank 8, and the current attendance multiplier from level-1 screens/parking/lighting:
- Draw: 3,003 attendees; ticket 45,180; cafe 15,211; shop 24,337; parking 9,126; TV 30,030; total **123,884 credits**.
- Non-draw: 3,063 attendees; ticket 46,083; cafe 15,515; shop 24,823; parking 9,309; TV 30,030; total **125,760 credits**.
- Fourteen home fixtures: **1,734,376–1,760,640 credits** before expenses.
The earlier 123,760 / 125,666 per-match values and 1.73–1.76m seasonal range were approximate and are superseded by these exact rounded formula outputs.

#### Arena expansion pricing review

- Canonical new-arena baseline is 5,000 seats; 3,000 is retained only as the minimum supported legacy capacity for older profiles.
- Expansion requests are in 500-seat increments, with a maximum single project size of 50,000 seats. The quote adds the requested seats to current capacity.
- Initial quoted tiers: +500 seats = 125,000 credits / 6 hours; +1,000 = 250,000 / 12 hours; +1,500 = 375,000 / 18 hours; +2,000 = 500,000 / 24 hours; +2,500 = 687,500 / 34 hours. Later tiers use a geometric price curve and a long duration schedule.
- This pricing is a substantial capital sink relative to the calculated matchday income. It needs to be evaluated together with salaries, construction discounts, maintenance (if any), and club revenue over multiple seasons. The source reviewed here defines expansion pricing/duration, but this pass has not yet established whether the game charges ongoing arena maintenance.
- No change to the pricing or match revenue formula was made.


### Finance presentation and revenue-model divergence — 2026-12-28

- Reviewed `src/app/finances_page.tsx`. This filename is not a Next.js App Router `page.tsx` route, and a repository-wide call-site/import confirmation was not available from the focused source query. Treat it as a legacy/orphan screen until routing and references are fully traced; do not claim it is currently user-visible.
- The screen contains hard-coded financial presentation values: weekly profit `+1.2M`, chart points generated as fixed percentages of the current balance, and a static “Net Growth +12.5% / Efficiency Optimal” panel. These are not ledger-derived analytics.
- Its “Daily Estimated Revenue” is a separate projection: capacity × 15 ticket base, shop-level merchandise base, fixed 250,000 sponsor base, manager sponsor-skill multiplier, and a 3x premium multiplier. The authoritative match settlement instead uses attendance, ticket/cafe/shop/parking revenue and 30,000 base TV revenue per league fixture. The two calculations do not represent the same accounting model.
- The screen's “Bankruptcy Conditions” copy describes a deficit greater than 1,000,000 for three consecutive matches, but the displayed status is derived only from the current `credits` balance. It does not evaluate match history or a consecutive-match counter in this component. The component also shows a critical state only below -500,000, while the balance presentation itself labels any positive balance safe. This is inconsistent with its own stated rule.
- The salary screen describes weekly payroll and a 45% league subsidy. The reviewed active Foundation payroll worker instead charges player + staff salary daily from the Foundation manager collection, currently with no 45% subsidy in that worker. The exact relationship between the legacy `players_v14` screen and Foundation manager records is not established.
- FR-GI-020 — Legacy finance screen contains non-ledger projections and contradictory bankruptcy/salary descriptions:
  - Severity: Medium if the screen is reachable; reachability is unconfirmed.
  - Risk: a manager could make financial decisions using fictional weekly profit, revenue estimates, or bankruptcy criteria that do not match authoritative settlement.
  - Recommendation: before exposing or reusing this screen, replace projections with ledger-backed aggregation and a single canonical economy policy. Separate forecast from actuals, label both clearly, and make bankruptcy conditions a server-authoritative policy with tests. Do not copy these UI figures into the active economy.
- No changes were made to this screen or to bankruptcy rules. The next source review must trace route wiring and the distinct `players_v14` versus Foundation manager payroll/financial ledgers before proposing consolidation.



### Finance audit correction — active route and shared manager collection — 2026-12-28

The previous Finance note needs a precision correction based on tracing the actual App Router page and the Foundation collection constant.

- The active finance route is `src/app/finances/page.tsx`. It imports `getMyFinanceLedgerAction` and `buildFinanceLedgerAnalytics`; the seven-day chart, recent transaction list, match-revenue list and net-flow summary are derived from the authenticated user's `economy_transactions` rows. Those portions are ledger-backed, not the hard-coded chart described for the separate legacy file.
- `src/app/finances_page.tsx` remains a separate non-route-looking duplicate with the old fabricated chart and projections. Its reachability remains unconfirmed and it should not be described as the active route.
- The active route still retains the same stale bankruptcy copy and current-balance-only status logic. It claims liquidation after a deficit over 1,000,000 for three consecutive matches, but the component does not inspect match history or a streak counter; it instead classifies the status from `credits`, with a critical threshold below -500,000.
- The Foundation collection constant explicitly maps `FOUNDATION_COLLECTIONS.managers` to `players_v14`. Therefore the Foundation payroll worker and the older player profile are not separate manager collections: they address the same Firestore collection and manager document namespace. The worker reads/writes Foundation fields such as `ownedPlayers`, `foundationCycle`, and `credits` on those manager documents. The old finance component also reads profile fields such as `credits`, `ownedPlayers`, `salaryLedger`, and `salaryPayments`.
- This shared collection does not prove that the two payroll algorithms are the same. The Foundation worker calculates and charges daily player + staff salary, while the autonomous league cycle contains another salary-settlement path that writes `salaryLedger` and debits `credits` by `actualPaid`. The current active Finance route displays a daily estimate from current roster and staff, but does not show a canonical historical salary receipt view. The older orphan screen displays weekly/45% subsidy claims. These paths need a deeper call-chain and scheduler audit before any consolidation or balance-rule change.
- The current server-side balance validators in reviewed financial actions and Foundation payroll require non-negative balances; the Foundation worker pays at most the available balance and records the unpaid remainder for that period. This makes the UI's negative-balance bankruptcy threshold especially suspect as a representation of current authoritative policy. It is not, by itself, proof that every historical writer or data migration enforces the same invariant.
- Repository search for bankruptcy/liquidation implementation found the UI copy but no corresponding active liquidation action, status field, or consecutive-match enforcement path in the reviewed source results. This is a bounded search result, not a proof that no dynamically invoked or external process exists.

#### FR-GI-021 — Active Finance bankruptcy panel describes an enforcement rule it does not evaluate

- Severity: Medium (gameplay contract / misleading UI; no data-loss defect established)
- Status: Confirmed UI behavior; backend liquidation implementation not found in reviewed repository search.
- File: `src/app/finances/page.tsx`
- Evidence: The active route's bankruptcy panel repeats the three-consecutive-match / 1,000,000 deficit rule, but the status branch reads only the current `credits` value and uses a separate -500,000 threshold. It does not read match history or a bankruptcy counter.
- Impact: Players can be shown a liquidation policy that the panel cannot calculate, and the displayed status does not correspond to the stated rule. The current reviewed balance writers generally reject negative balances or cap salary payment at available funds, which further conflicts with a negative-credit threshold.
- Recommendation: Do not invent or implement liquidation mechanics during a code audit. First decide the intended product rule: (A) no club liquidation, in which case replace the copy with an accurate liquidity/insolvency warning; or (B) an actual bankruptcy system, in which case define the authoritative trigger, match-count semantics, debt/arrears model, grace period, recovery path, and protected server-side enforcement. Then add state-machine and Emulator tests before changing UI or balance behavior.
- No gameplay rules or balances were changed.




### Economy writer map correction — payroll and premium renewal — 2026-12-28

A fresh direct read of the current branch corrected two earlier assumptions and strengthened one finding.

#### Payroll: only the Foundation worker is active in the autonomous daily cycle

- `src/app/actions/autonomous-cycle.ts` currently sets `const salariesPaid = 0` and explicitly documents that salaries are processed by `foundation-cycle` at 00:00 MSK. The earlier note claiming that this file still has a separate active salary-settlement path was stale and is withdrawn.
- `src/app/api/cron/daily-settlement/route.ts` invokes both match settlement and `runFoundationDailyCycle`; the dedicated Foundation cron route also invokes the same worker. Both paths converge on the same per-manager daily cycle marker and salary receipt in one transaction. The worker's paired marker/receipt validation and deterministic Moscow-date key are intended to make same-day overlap/replay safe.
- The active payroll writer found in this pass is therefore `src/app/actions/foundation-cycle.ts`, operating on `players_v14`. No second current payroll writer was confirmed in `autonomous-cycle.ts`.
- The legacy finance duplicate's `salaryPayments` / `salaryLedger` display remains unverified as a live writer/contract. It must not be interpreted as proof of a second payroll process.

#### Premium renewal: legacy provider path is confirmed reachable through the shared store API

- `src/app/lib/store.tsx` imports `purchasePremiumAction`, defines `purchasePremium`, and includes it in the exported GameState context value. This is a real provider API path, not merely an unreferenced import.
- The legacy action in `src/app/actions/economy.ts` authenticates the user and transactionally debits 5,000 crystals and extends the VIP period, but creates a random-ID `economy_transactions` row and has no operation receipt/idempotency key.
- The newer `purchasePremiumShopAction` in `src/app/actions/shop.ts` does have a user-scoped `shop_operation_receipts` key, validates operation identity, and atomically records debit, ledger and receipt.
- FR-GI-013 is upgraded from “reachability not established” to **confirmed reachable through the GameState provider contract**. The precise screen/component that invokes `purchasePremium()` was not identified in this pass, but any consumer of the provider method reaches the legacy action.
- Risk: duplicate invocation or retry through the legacy provider can charge 5,000 crystals and extend premium more than once. This is a confirmed code-path idempotency gap; occurrence in production is not established.
- Recommended narrow correction: route the provider method through the receipt-backed Shop action and give it a stable pending operation ID that is reused on retry; then remove the legacy action/import once repository-wide consumers and tests are updated. Do not generate a fresh operation ID for every retry.
- No code or balance behavior was changed in this audit pass.

#### Additional current writer observations

- Daily reward credit and crystal grants use deterministic per-user/per-Moscow-date ledger document IDs plus a daily receipt, and update the profile and receipts atomically.
- Crystal-to-credit exchange is restricted to fixed amounts (100 / 500 / 1,000 crystals), uses a user-scoped operation receipt, and atomically debits crystals / credits credits / writes ledger and receipt.
- License purchase, Shop premium, Shop player creation, and emulator diamond grants use operation receipts. Production diamond pack orders remain pending and do not grant crystals before a payment confirmation flow.
- Club rename and country change currently have no operation receipt, but their transactions check the canonical current value and return without another charge when the same requested value is replayed after success. No duplicate charge finding is raised for those actions.
- Generic `processFinancialOperation` accepts only negative amounts (maximum absolute amount bounded by schema) and only the `credits` / `crystals` fields; it cannot mint a positive balance through its public client-callable contract.
- Season awards and association creation are separate authoritative credit writers and create corresponding `economy_transactions` records in their transactions.




### Economy audit — gift accounting and association treasury payments — 2026-12-28

#### FR-GI-022 — Gift ledger omission: previous finding withdrawn after branch reinspection

- Status: **False positive withdrawn; implementation and static regression coverage both exist on the audited branch.**
- Correction: `claimFriendGiftAction` writes a deterministic `economy_transactions/friend_gift_<uid>_<giftId>` row for monetary `grant` and `shard` gifts, including currency, amount, balance before/after, sender reference and `FRIEND_GIFT` type. The ledger row, profile balance mutation, gift removal/history and claim receipt are committed in the same Firestore transaction.
- Regression coverage exists in `tests/friend-gift-finance-ledger.test.mjs` and `tests/firestore-social-security.test.mjs`. The first checks deterministic ledger identity, balance fields and co-location with the claim receipt; the second checks authenticated transactional gift claims and canonical effects.
- No code change is necessary. A dedicated disposable Emulator concurrency/replay test would provide stronger runtime evidence, but its absence is not a current ledger-omission defect.

### FR-GI-023 — Association treasury payments are not operation-idempotent

- Severity: Medium (duplicate-debit risk; UI reachability not established)
- Status: Confirmed server action behavior; no call site for `associationTreasuryPaymentAction` was found in the repository search performed in this pass.
- File: `src/app/actions/foundation-management.ts`, `associationTreasuryPaymentAction`
- Evidence: The action accepts a positive integer amount, reads manager and association balances, then atomically debits manager credits and increases association treasury. It writes a new random-ID `economy_transactions` row. It does not accept an operation ID, create an idempotency receipt, or use a deterministic ledger key.
- Impact: A repeated request after the first commit can debit the same amount again and increase treasury again. This is not a free-credit exploit, but it can cause accidental repeated deposits on client retry/double click. The transaction protects balance consistency, not duplicate intent.
- Recommendation: Before wiring this action into a UI, add a validated client operation ID scoped to UID and association, and create a deterministic receipt/ledger record in the same transaction. On replay, return the original result. If no caller exists and this action is obsolete, remove it only after confirming no external/dynamic invocation.
- No source behavior was changed.

#### Additional controls confirmed in this pass

- Friend-gift claim replay is protected by the deterministic per-recipient gift receipt; all gift effects and receipt creation occur in one transaction.
- Foundation staff hiring uses a deterministic daily role ledger key and changes the candidate status from available to hired in the same transaction. A replay fails because the candidate is no longer available.
- Foundation staff dismissal requires the expected staff ID and uses a deterministic history key (source comments and implementation reviewed); stale requests cannot dismiss a replacement member.
- P2 fatigue/form/healing operations mutate the target player's state and manager balance in one transaction. Replays are blocked by state preconditions (already rested, no longer injured, or form state), and the shared mutation helper writes a ledger row when the balance changes. This is state-based replay protection, not a generic operation receipt.
- Association creation uses a deterministic ledger ID scoped to UID and new association ID, and the association/profile/ledger writes are atomic.
- `associationTreasuryPaymentAction` is a distinct contribution path and must not be conflated with association creation.
- The active autonomous league worker's salary value is explicitly `salariesPaid = 0`; it documents that salary is processed by Foundation cycle. The apparent old salary debit fragment found by broad search was not in the active daily-cycle execution path and should not be counted as a second active payroll writer without further reachability proof.




### Economy ledger follow-up — gift claims, association treasury, and access controls — 2026-12-28

A further pass traced the exact gift-claim transaction, Finance ledger reader, Firestore rules, and current association UI.

#### FR-GI-022 confirmation and scope

- The monetary gift cases are exactly `grant` (credits) and `shard` (crystals). The other supported gifts mutate construction time, player training/form/fatigue, or inventory and are not currency ledger entries.
- For `grant` and `shard`, `claimFriendGiftAction` updates the profile balance, removes the gift, updates gift history, and creates `gift_claim_receipts_v1/{uid}_{giftId}` in one transaction. The receipt includes the applied `effect`, but no `economy_transactions` row is written.
- This is therefore a narrow ledger completeness gap for two gift types, not a missing receipt or replay-protection defect.
- The active Finance reader is deliberately scoped to the previous seven days and caps the result at 500 rows; it returns `truncated` when the cap is reached. The analytics utility aggregates credit flows and excludes crystal amounts from the credit income/expense totals. These are current presentation/query contracts, not evidence that older ledger rows are deleted.
- Firestore rules deny all client writes to `players_v14`. There is no explicit client-write rule for `economy_transactions`; it falls through to the server/admin-only catch-all. Thus clients cannot directly repair or forge these missing ledger rows. The correction must remain in the authenticated server action's transaction.

#### Gift-claim test coverage

- The only gift-specific test file found in the current branch tree is `tests/social-gift-id.test.mjs`, which checks ID uniqueness and Firestore-safe formatting.
- No dedicated test was found for `claimFriendGiftAction` applying a grant/shard, writing the receipt, rejecting malformed gift values, or replaying a claim. This is a separate regression-coverage gap from FR-GI-022.
- Recommended coverage: test both monetary types, non-monetary effects, duplicate receipt replay, invalid amounts, and atomicity of profile/gift-history/receipt/ledger writes. Prefer a disposable Firestore Emulator integration test for transaction behavior; static source assertions alone are insufficient.

#### FR-GI-023 reachability update

- The current `src/app/associations/page.tsx` contains no reference to `associationTreasuryPaymentAction` or a treasury payment control. The association tournament page also does not invoke it.
- This strengthens the earlier finding that the action has no identified in-repository UI caller. It remains an exported server action, so the duplicate-debit behavior is a real callable code-path risk, but user-facing reachability is still unproven.
- No code change is recommended until the intended caller is identified. If the feature is not used, remove it only after checking all dynamic/external references; if it is to be exposed, add operation-scoped idempotency before wiring the UI.

#### Firestore access-control result

- `players_v14/{userId}` is readable only by the signed-in owner and has `allow write: if false`.
- `associations_v4/{associationId}` is signed-in readable and denies client create/update/delete.
- `economy_transactions` has no permissive collection-specific client rule in the reviewed rules file and is covered by the final admin-only catch-all.
- No client-side balance mutation bypass was found in these three rule paths. This is a rules-source review, not a live Emulator rules test.

#### CI status for audit head

For branch head `401dc9b3cb12157d50d27bffe23208c9da4488b6`, the push-triggered workflow runs completed:
- CodeQL Security Analysis: success.
- Match ID Allocator Validation: success.
- Dependency Vulnerability Audit: failure due to dependency advisories already inventoried above.
This confirms the first two workflows completed successfully for that exact head; it does not clear the dependency vulnerabilities or substitute for local/Emulator integration tests.

- No application code, financial balances, Beta data, or Production data were changed in this follow-up.



### Player-care and P2 management follow-up — 2026-12-28

This pass corrected an earlier over-broad concern about paid player-care actions by tracing the current UI callers.

#### Current player-care UI is receipt-backed

- `src/app/roster/contracts/page.tsx` calls `purchasePlayerCareAction` from `src/app/actions/player-care.ts`, generating a UUID operation ID for each user-confirmed care purchase.
- `src/app/roster/fatigue/page.tsx` calls `recoverSquadEnergyAction`, also with a UUID operation ID.
- `player-care.ts` scopes the operation record to the authenticated UID and operation ID, validates currency/cost/type/target on replay, and atomically updates the profile plus a deterministic `economy_transactions/player_care_{uid}_{operationId}` record. Replays return the stored result with the current persisted balance.
- Existing tests cover exact receipt replay, mismatched key reuse, balance refresh, roster safety, market-lock guards and utility-level recovery rules: `tests/player-care-utils.test.mjs`, `tests/player-care-roster-safety.test.mjs`.
- Thus the active paid-care UI path is protected. The previous broad wording that "player care has no common idempotency" should not be read as describing these current UI flows.

#### Legacy P2 actions remain exported but have no identified current UI caller

- `p2-management.ts` still exports `recoverPlayerFatigueCreditsAction`, `recoverPlayerFatigueCrystalsAction`, `boostPlayerFormAction`, and `healPlayerAction`. They route through `mutateOwnedPlayer`, which creates a random ledger document and has no operation ID/receipt.
- Repository search found no UI caller for these four exports. Current fatigue/contracts pages use `player-care.ts` instead.
- The legacy mutations do enforce state preconditions (already-rested, form cap, injury state) in the same profile transaction, so an exact sequential retry after a successful operation normally fails its state precondition rather than charging again. Concurrent duplicate calls serialize on the profile transaction; the second attempt should re-read the changed player state and fail. This reduces the practical duplicate-charge risk for these specific mutations, although the lack of stable receipts still makes ambiguous outcomes and future behavior harder to reconcile.
- `tests/p2-management-recovery-guards.test.mjs` asserts these state guards. It is source-level coverage, not an Emulator concurrency test.
- Classification: legacy API consistency and observability gap; not a confirmed repeat-charge defect under the current state guards. Do not remove until all imports, dynamic calls and external contracts have been checked.

#### Youth scouting is a separate unresolved legacy writer

- `scoutYouthPlayerAction` in `p2-management.ts` deducts 25,000 credits, appends a generated candidate, and writes a random-ID `YOUTH_SCOUTING` ledger row in one transaction. It has no operation ID or receipt.
- No current UI call site was found by repository search. No dedicated youth-scouting idempotency test was found in the focused test inventory.
- Because the action appends a newly generated candidate on every successful call and does not have a one-time state precondition, repeated calls are intended to be repeatable purchases; an ambiguous network retry can charge twice and generate two candidates. This is a confirmed retry-safety gap in the exported action, with user-facing reachability not established.
- Recommended before wiring or retaining it as a public UI action: add caller-persisted operation ID, deterministic receipt, and request-shape validation in the same transaction. A retry must return the original candidate and must not spend again.

#### Shop and player-care test coverage status

- `tests/shop-player-idempotency.test.mjs` checks the Shop player-creation receipt flow, client persistence of the pending operation ID, license sequential-transition guard, premium Shop receipt, diamond-pack request matching and crystal-exchange amount matching.
- The tests reviewed here are Node source/utility tests. No disposable Firestore Emulator test for simultaneous player-care or scouting retries was identified in this focused inventory. Do not report Emulator concurrency as validated.

#### Legacy VIP action remains a distinct reachable path

- The GameState provider still exposes `purchasePremium` and invokes `purchasePremiumAction` from `economy.ts`, while the current Shop has the receipt-backed `purchasePremiumShopAction`.
- The legacy action is therefore still reachable through the provider contract even though the primary Shop path is protected. This remains FR-GI-013 and should be consolidated onto the receipt-backed Shop action after checking all provider consumers and compatibility behavior.



### Economy ledger reconciliation pass — 2026-12-28

This is a source-level writer/reader inventory, not a live balance reconciliation against Beta data.

#### Finance reader contract and limitations

- `getMyFinanceLedgerAction` authenticates the caller, scopes reads to `userId == uid`, limits the query to the previous seven days, orders newest first, and returns at most 500 records with a `truncated` indicator when exactly 500 rows are returned.
- `buildFinanceLedgerAnalytics` validates integer amounts, supported currencies and timestamps; groups the seven-day chart by Moscow day; aggregates only `credits` into income/expenses/net-change; and returns recent transactions from both supported currencies. Crystal transactions are therefore visible in the recent transaction list but do not enter the credit cashflow chart/totals.
- The Finance page is a seven-day operational view, not an account statement or reconciliation engine. A 500-row result can be truncated, and there is no all-time ledger export or opening/closing balance reconciliation in this reader.
- Existing tests cover authentication/UID scoping, query window, composite index, response normalization, malformed rows, future timestamps, Moscow-day boundaries and credit-only chart arithmetic. No test establishes full ledger-to-profile balance reconciliation.

#### Writer paths reviewed

- Daily rewards: profile credit/crystal changes, two deterministic ledger rows with before/after balances, and reward receipt are committed in one transaction.
- Shop license, premium, diamond test purchase, crystal exchange and player creation: transactional ledger writes; current Shop purchase paths use operation receipts for replay protection. Rename/country changes use same-value no-op guards.
- Infrastructure construction, arena expansion and acceleration: profile debit and ledger row in the same transaction, with before/after balance metadata. Construction state guards constrain repeated projects; acceleration still needs an explicit review of duplicate-intent semantics if client retries can create a second acceleration after the first commit.
- Match revenue: autonomous league settlement writes the home profile update, match result and deterministic match revenue ledger row in the same transaction. The dedicated match-economy helper uses the same deterministic ledger identity and a receipt-existence check.
- Foundation payroll: daily Foundation worker updates credits and creates a per-date cycle marker plus `DAILY_SALARY` economy ledger row atomically. The ledger row includes paid/unpaid amounts and balance before/after. Unpaid remainder is recorded for the period but is not carried as debt into the next day's payroll calculation; product policy remains open as previously documented.
- Season awards and Pyramid Cup prizes: balance update and deterministic per-season/per-place ledger row are committed transactionally, with rollover/cup state and reset guards.
- Transfer market: buyer debit and seller net credit are represented by separate ledger rows with before/after balances, alongside player transfer and history in the settlement transaction.
- Player care current UI: operation-keyed receipt and deterministic ledger row; legacy P2 exported actions still use random ledger IDs and state guards, with no identified active UI caller.
- Association creation: crystal debit and deterministic ledger row with before/after values.
- Friend monetary gifts: credits/crystals are granted with a gift claim receipt but no `economy_transactions` row. FR-GI-022 remains confirmed as a reporting completeness gap, not an idempotency defect.
- Association treasury payment: credit debit and ledger row with before/after values, but no caller operation ID or receipt. FR-GI-023 remains a confirmed retry-safety gap in the exported action; no current UI caller found.
- Youth scouting: credit debit and random-ID `YOUTH_SCOUTING` ledger row in the same transaction, but no caller operation ID or receipt. Repeating the exported action can generate and charge for another candidate. No current UI caller found. This is a confirmed retry-safety gap if exposed to a UI or invoked with ambiguous retries.

#### Remaining writer gaps and classification

- FR-GI-013 legacy VIP purchase remains reachable through the GameState provider and can charge repeatedly because it lacks an operation receipt. The Shop premium action is separately protected.
- FR-GI-022 gift grant/shard entries are missing from the unified ledger, so Finance recent activity and analytics cannot show these currency changes.
- FR-GI-023 association treasury payment lacks idempotency receipt. No caller found in the current repository.
- Youth scouting action lacks idempotency. No caller found in the current repository.
- Legacy staff hiring has no operation receipt, but the same transaction checks that the role is empty before debit and assignment. A retry after successful hire fails `STAFF_ROLE_OCCUPIED`; no confirmed double charge under current preconditions.
- Legacy player-care mutations have no operation receipt, but fatigue/form/injury state preconditions are evaluated inside the profile transaction. The current UI uses receipt-backed `player-care.ts` instead.
- No direct client write bypass was found in the reviewed Firestore rules for player profiles or economy ledger. This remains a source review, not an Emulator rules test.

#### Reconciliation conclusion

The current architecture has many strong transaction boundaries and deterministic receipts, but the ledger is not yet a complete accounting source for every balance mutation. The missing gift ledger rows, legacy VIP action, youth scouting and association treasury retry gaps prevent claiming that every credit/crystal change can be reconstructed from `economy_transactions`.

A safe next implementation phase should be narrow and tested:
1. consolidate legacy VIP purchase onto the Shop receipt-backed action;
2. add a stable operation ID and receipt to youth scouting before wiring/reusing it;
3. add an operation ID and receipt to association treasury payment if the feature is retained;
4. add a deterministic ledger row for monetary gift claims in the same transaction;
5. add a disposable Emulator reconciliation test that checks profile balance deltas against ledger rows for each covered operation.

No Beta/Production balances were read or changed for this source-level pass.

#### CI status for audit head `c32eae4f670a0cc2f15591f9e619fb74176bca6c`

- Match ID allocator validation: success.
- CodeQL security analysis: success.
- Dependency vulnerability audit: failure due to known dependency advisories.



### Narrow remediation — legacy VIP purchase path removed — 2026-12-28

The prior review confirmed that `purchasePremiumAction` was imported by the GameState provider and exposed as `purchasePremium()`, despite the current Shop page using the receipt-backed `purchasePremiumShopAction`. Repository-wide search found no caller of the provider method outside its own declaration/default/implementation/context value.

Remediation applied on `feature/beta-match-supervision-numeric-ids`:
- Removed the legacy `purchasePremium()` method from the GameState interface and default context value.
- Removed its provider callback and context-value wiring.
- Removed the `purchasePremiumAction` import and server action from `economy.ts`.
- Removed the now-unused premium timestamp helper from `economy.ts`.
- Kept the Shop purchase flow unchanged: it still requires a validated operation ID, stores a user-scoped receipt in `shop_operation_receipts`, writes the financial ledger row, and atomically debits crystals/extends premium entitlement.
- Added `tests/legacy-premium-path-removed.test.mjs` to prevent the old provider/action path from returning and to assert the receipt-backed Shop action remains present.

This is a narrow removal of a duplicate legacy API, not a change to VIP price, duration, entitlement behavior, balances, or the Shop UX. Static repository search found no remaining import/reference to the removed action. Test execution and CI for the new head are still pending; no claim of runtime validation is made.



### Narrow remediation — obsolete paid youth scouting action removed — 2026-12-28

The earlier `YOUTH_SCOUTING` retry concern was rechecked against the current Youth Academy UI and action routing.

- The active scouting page calls the GameState `scoutCandidates()` method.
- GameState routes that method to `scoutYouthCandidatesAction` in `src/app/actions/youth-academy.ts`, which delegates to `scoutYouthCandidatesWithDb` in `src/app/lib/youth-academy.ts`.
- The active domain action generates a set of youth candidates, updates `scoutingCandidates` and `scoutingRevision` transactionally, and does not charge 25,000 credits.
- The old `scoutYouthPlayerAction` in `p2-management.ts` was an obsolete paid action. Repository-wide search found no caller. It charged 25,000 credits, appended one candidate and wrote a random-ID `YOUTH_SCOUTING` row without an operation receipt.

Remediation:
- Removed the obsolete exported `scoutYouthPlayerAction` function.
- Removed its now-unused `generateScoutedPlayer` import from `p2-management.ts`.
- Added `tests/legacy-youth-scouting-path-removed.test.mjs` to assert the legacy export stays absent and the current Youth Academy route remains wired.

This does not change current Youth Academy pricing or behavior; the active scouting flow was already free and remains unchanged. No current UI feature was removed. Source-level tests have been added but are not yet executed in this environment. No balances or game data were changed.



### Narrow remediation — monetary friend gifts now enter the Finance ledger — 2026-12-28

The earlier FR-GI-022 gap is now addressed in the claim transaction.

- Gift types `grant` and `shard` create a typed monetary ledger payload containing currency, amount, balance before and after.
- The ledger document ID is deterministic and scoped to recipient UID plus gift ID: `friend_gift_{uid}_{giftId}`.
- The ledger row uses type `FRIEND_GIFT`, records the gift reference and sender UID, and is created in the same Firestore transaction as the profile balance mutation, gift removal/history update, and `gift_claim_receipts_v1` claim receipt.
- Non-monetary gifts do not create an economy ledger row.
- The existing gift receipt remains the idempotency authority. A replay returns before attempting a second credit/crystal grant or ledger write.
- `tx.create` on the deterministic ledger path also fails closed if a contradictory orphan ledger record exists without its claim receipt.

Added `tests/friend-gift-finance-ledger.test.mjs` to assert both currency branches, deterministic ledger identity, balance metadata and co-location with the receipt transaction. This is source-level regression coverage only; Emulator transaction/replay tests have not yet been run.

No existing gift amounts, gift rules, or balances were changed. No Beta/Production data was accessed or mutated.



### FR-GI-024 — targeted league recovery rejects valid BO2 draws

- Severity: Medium.
- Status: confirmed source-level defect; regression test added, CI pending.
- Affected system: authoritative league match engine, targeted match recovery, standings.
- Evidence: normal league settlement calls `runMatchEngine(..., bestOf: 2)`, accepts integer scores 0–2, and allows `winnerId === null` for `winnerSide === 'draw'`. The standings reducer explicitly awards one point and increments draws for each side when scores are equal.
- The targeted recovery path previously rejected every equal score and then required a non-null winner ID. A valid BO2 `1-1` draw could therefore be settled by the normal worker but could never be committed by targeted recovery.
- Correction: introduced shared `isValidBo2SeriesResult` validation. It requires exactly two completed games, scores within 0–2, and winner metadata consistent with the series score. It accepts 2-0, 1-1 draw, and 0-2; it rejects 0-0, partial/impossible scores and contradictory winner metadata.
- Both normal settlement and targeted recovery now use the same validator. Recovery permits a null winner ID for a valid draw.
- Regression coverage: `tests/match-result-validation.test.mjs` covers valid outcomes, invalid outcomes and both call sites.
- No existing match records were rewritten. No game rules changed: this aligns recovery with the existing BO2 simulation and standings draw behavior.
- Validation boundary: source and tests reviewed; tests and CI have not yet been executed for the current head.



### Gameplay priority reset — 2026-12-28

The active Game Intelligence workstream is now ordered:
1. Match Engine.
2. League lifecycle and competition integrity.
3. Pyramid Cup.
4. Standings and schedules.

Economy is maintenance-only unless it directly blocks one of these systems. This prioritization is also reflected in `docs/game-intelligence-blueprint.md`.

### League schedule invariant coverage

Added `tests/league-schedule-invariants.test.mjs` to validate the canonical group calendar:
- exactly 56 fixtures across 14 rounds;
- exactly four fixtures per round for eight teams;
- every unordered team pair meets exactly twice;
- every team has seven home and seven away fixtures;
- second-half fixtures reverse the first-half home/away pairing;
- deterministic start times at 15:00 UTC (18:00 Moscow) on the configured season days.

The current `generateSeasonCalendar` implementation satisfies these invariants by source inspection. The new test has not yet been executed in CI/local runtime.

### FR-GI-025 — incomplete human rosters are silently padded with synthetic players

- Severity: Medium.
- Status: confirmed implementation behavior; product-policy question, not yet classified as a defect.
- Affected system: Match Engine, league/cup/friendly/trial eligibility and result integrity.
- Evidence: `calculateTeamModel()` calls `pickFive()` and then pads any roster below five players with a deterministic synthetic bot squad rated around 25. The fallback does not check whether the input team is an intentional system bot or a registered human club with an incomplete eligible roster.
- Impact: an incomplete human roster may silently enter an authoritative match with synthetic players. The report's `playersUsed` count can show five without making the emergency substitutions obvious to the match contract.
- Decision required before changing behavior: should system/bot-owned teams be auto-filled while human clubs fail preflight/forfeit, or should all teams use a documented emergency-substitute policy?
- Proposed safe design: classify team ownership/control in the snapshot; allow deterministic bot fill only for system-controlled teams; for human clubs, fail preflight or apply an explicitly approved and visible emergency-substitution rule. Persist the reason and player provenance in the match report.
- No simulation behavior changed in this pass.

### FR-GI-026 — fixed home-side simulation multiplier needs competitive-balance validation

- Severity: Low / design validation.
- Status: confirmed formula, intended effect not yet established as a defect.
- Evidence: `simulateGame()` multiplies home strength by `1.012`; the final `homeStrength` and `relativeGap` calculations apply the same fixed factor. No venue or competition context is considered in this multiplier.
- Impact: every match mode using the shared engine receives the same 1.2% home-side modifier, including neutral-site or potentially non-league matches unless callers intentionally encode home/away semantics.
- Next validation: deterministic seed matrix with teams swapped home/away; measure win rate, score, objective control and BO1/BO2/BO3 differences. Confirm whether venue/stadium advantage is separately applied before deciding whether to retain, scope or remove the modifier.
- No balance parameter changed.

### FR-GI-024 remediation status

The targeted recovery path previously rejected valid 1-1 BO2 draws and required a non-null winner ID, while normal league settlement and standings support draws. Added `isValidBo2SeriesResult()` and applied it to both normal league settlement and targeted recovery. The helper accepts only complete two-game results (2-0, 1-1 draw, 0-2) and rejects incomplete/impossible scores or contradictory winner metadata.

Regression coverage is in `tests/match-result-validation.test.mjs`. League calendar invariants are covered by `tests/league-schedule-invariants.test.mjs`. Both tests and the current CI head remain pending execution; do not treat them as green yet.


### FR-GI-027 — Match Engine replays the full BO format when resuming an existing score

- Severity: Medium.
- Status: confirmed source-level defect; fix and regression tests added, CI pending.
- Affected system: Match Engine, resumable simulation adapter, match reports.
- Evidence: `runMatchEngine` forwards optional `existingScore` to `simulateMatchCore`. The old core initialized the accumulated series wins from that score but still simulated `bestOf` additional games (up to three for BO3), rather than only the games remaining in the series.
- Impact examples:
  - BO2 at 1-0 should simulate one remaining game; the old code simulated two and could produce an impossible 2-1 series.
  - BO2 at 1-1 is already complete and must remain a draw; the old code simulated two more games.
  - BO3 at 1-1 needs one deciding game; the old code could simulate two.
  - BO1 at 1-0 is already complete; the old code simulated another game.
- Correction: added `getRemainingSeriesGames()` in `src/app/lib/match-series-progress.ts`. It validates existing scores against the selected format and calculates only the remaining games. The simulator now seeds game numbering from the accumulated score and simulates only that remaining count.
- Regression coverage added to `tests/match-result-validation.test.mjs`: BO1/BO2/BO3 remaining-game cases, completed draws, completed wins, invalid/negative/fractional/impossible scores, and source integration checks.
- No stored match result was modified. This corrects the optional resume-score contract; no competition format or scoring rules were changed.
- Validation boundary: source and test files reviewed; test suite and CI have not yet completed for the current head.



### FR-GI-027 — follow-up kill omits player-level gold and experience rewards

- Severity: Medium.
- Status: confirmed source-level defect; narrow correction and regression test added.
- Affected system: Match Engine, individual scoreboard, player progression/reward accounting.
- Evidence: in `simulateGame()`, the first kill increments team gold, actor gold/XP and target XP. The optional follow-up kill in the same minute increments team gold and kill/death/impact statistics, but previously did not increment actor gold, actor XP or second target XP.
- Impact: a player can receive a second kill in the match timeline and scoreboard without the corresponding individual gold/experience rewards. Team-level gold still increased, so team and player reward totals diverged.
- Correction: the follow-up kill now awards the same player-level amounts as the first kill: +300 gold to the killer, +240 XP to the killer and +90 XP to the second target, matching the existing first-kill path.
- Regression coverage: `tests/match-follow-up-kill-rewards.test.mjs` asserts team and player rewards are all present in the follow-up event block.
- No event probabilities, kill chances, match duration, team-level economy, or existing match records were changed.
- Validation boundary: source patch and regression test committed; test execution and CI are pending.



### FR-GI-027 — malformed series format silently defaulted to BO2

- Severity: Medium.
- Status: confirmed source-level validation defect; correction and regression coverage added.
- Affected system: Match Engine, League BO2, Pyramid Cup BO1/BO3, any future match mode.
- Evidence: `simulateMatchCore()` previously converted `input.bestOf` with `Number()` and treated every value other than 1 or 3 as BO2. This included malformed values such as 0, 4, null and arbitrary strings. A corrupt fixture configuration could therefore be simulated under a different competition format instead of failing before simulation.
- Correction: added `resolveBestOfFormat()`. Only an omitted value retains the legacy BO2 default; explicit values must be numeric 1, 2 or 3. `getRemainingSeriesGames()` also rejects unsupported runtime format values rather than treating them as BO3.
- Regression coverage: `tests/match-result-validation.test.mjs` now tests valid formats, omitted legacy default, malformed runtime values and the simulation boundary.
- No existing match records or tournament rules were changed.
- Validation boundary: source and test files reviewed; test execution and CI are pending.



### FR-GI-025 — emergency roster substitutions are now visible in match reports

The automatic five-player fallback remains in place pending a product decision about forfeits versus emergency substitutes. Its provenance is no longer hidden.

- Every synthetic player added because the supplied roster has fewer than five eligible players now carries `isEmergencySubstitute: true` and `substitutionReason: 'incomplete-roster'`.
- The per-game scoreboard serializes these fields so report consumers can distinguish registered players from synthetic emergency fills.
- Existing fully populated bot squads and normal five-player rosters are not marked as emergency substitutions.
- Added `tests/match-emergency-substitution-report.test.mjs` covering a two-player roster, a complete roster, and persisted scoreboard provenance.
- This is additive report metadata. It does not change match outcomes, roster eligibility, player ownership, or the current fallback policy.
- Runtime test/CI execution remains pending.

- Follow-up hardening: the universal match resolver also previously coerced stored `bestOf` values into BO2 before calling the engine. It now calls `resolveBestOfFormat(match.bestOf)`, preserving the legacy default only when the field is absent and rejecting malformed explicit values. Regression coverage asserts this resolver path.



### FR-GI-028 — stale Pyramid Cup tests described a removed technical-winner policy

- Severity: Medium (test/documentation integrity).
- Status: corrected tests; current behavior is fail-closed.
- Evidence: source \`cup-engine.ts\` no longer awards a match by frozen seed or invents a technical score after a deadline. \`leaveCupMatchUnresolved()\` is intentionally read-only and returns false; the fixture stays pending, overdue/undated work remains unhealthy, and the round cannot advance until the Universal Match Core persists a valid winner.
- Problem: \`tests/cup-technical-decision.test.mjs\` and \`tests/cup-technical-fallback.test.mjs\` still asserted the older automatic seed tie-break/technical-score behavior. Those tests were stale and contradicted current source policy.
- Correction: rewrote both tests to assert no invented winner, score, playedAt or technical-decision record; verify that Match Core gets the first opportunity; and verify overdue fixtures keep the competition unhealthy and block advancement.
- Additional coverage: tests now assert Pyramid Cup preliminary/knockout rounds use BO1 and the final uses BO3, based on the canonical fixture builder.
- CI workflow updated to run Match Engine roster/reward tests plus league schedule and Pyramid Cup bracket/transition/deadline invariants.
- No runtime competition behavior or existing match data was changed.

### FR-GI-029 — league schedule invariant test used the wrong fixture ordering assumption

- Severity: Low (test-only).
- Status: corrected.
- Evidence: \`generateSeasonCalendar()\` appends first-leg and reverse-leg fixtures together for each pairing. The test incorrectly treated the first 28 array entries as the complete first half of the season, even though the fixture array is interleaved by pair.
- Correction: the test now selects fixtures by \`tour <= 7\` and checks that each exact pairing is reversed in \`tour + 7\`.
- The earlier CI run did execute 12 combined Match Engine/calendar tests: 11 passed, and this one assertion failed. The failure was in the new test's array-slice assumption, not in the calendar generator. The corrected test has not yet been rerun in CI.



### FR-GI-030 — universal resolver did not validate completed BO1/BO2/BO3 output contract

- Severity: Medium.
- Status: confirmed missing validation guard; fixed in source, regression tests added, CI pending.
- Affected systems: Match Engine, League, Pyramid Cup, all match types resolved through Universal Match Core.
- Evidence: \`universal-match-resolver.ts\` parsed \`simulation.seriesScore\` and wrote a terminal report without checking that the score was a valid completed result for the persisted \`bestOf\` format or that \`winnerSide\` agreed with the score. The simulation engine currently produces valid values, but the persistence boundary trusted its output without an invariant check.
- Correction: added shared \`isValidMatchSeriesResult()\` in \`match-series-progress.ts\`. BO1 requires exactly one decisive game; BO2 requires exactly two games and permits 1-1 draw; BO3 requires a valid clinched series (2-0, 2-1, 0-2, 1-2). Invalid scores, invalid winner metadata, format mismatch or a missing decisive winner fail before report construction/persistence.
- Regression coverage: \`tests/match-result-validation.test.mjs\` now tests valid and invalid BO1/BO2/BO3 results and verifies the Universal resolver validates before constructing the report.
- No existing match records or competition rules were changed.

### CI review — 2026-12-28

- Previous Match Engine block: 12/13 tests passed; the only failure was a brittle source assertion in \`match-follow-up-kill-rewards.test.mjs\` that searched for an exact whitespace/template-literal expression. Updated it to inspect the actual follow-up reward block and verify team/player gold, XP, kills/deaths, rating and assists.
- The next combined League/Cup run exposed four stale test expectations, not runtime failures:
  1. BO1/BO3 test expected the old \`totalGames\` expression rather than \`getRemainingSeriesGames()\`.
  2. Prize tests used a removed \`finishTechnically\` function as a source-section boundary; current boundary is \`leaveCupMatchUnresolved\`.
  3. Fixture compatibility test omitted the now-required \`matchId\` and \`fixtureKey\` identity fields.
  4. Deadline test searched the entire source for a phrase that correctly appears in a comment explaining that no seed-based technical decision is made; it now verifies the deadline handler itself is read-only.
- Updated these test contracts and added the Cup prize idempotency/ledger suites to CI.
- The corrected combined test block has not yet completed on the latest head. No CI success is claimed.
- CodeQL succeeded on the previous head. Dependency audit remains failing due to the already documented dependency advisories.



### FR-GI-031 — league rollover accepted incomplete or overlong BO2 scores

- Severity: High (competition integrity).
- Status: confirmed source-level defect; fixed in active standings preflight and autonomous table rebuild guard; regression coverage added.
- Affected systems: Match Engine result contract, league match settlement, standings rebuild, season rollover.
- Evidence: the league is BO2 (exactly two games), but \`hasCompleteCanonicalFixtureSet()\` and the autonomous finished-match guard previously checked only that each side's score was an integer from 0 to 2 and that the score was not 0-0. This incorrectly accepted partial scores such as 1-0 / 0-1 and overlong scores such as 2-1 / 1-2 / 2-2 as completed league results.
- Impact: an invalid persisted report could be counted in standings and potentially pass the final rollover standings gate.
- Correction: both guards now use the shared BO2 result contract. Valid completed scores are only 2-0, 1-1 draw, or 0-2. Partial, overlong, impossible scores and contradictory winner metadata at the validation boundary are rejected.
- Regression coverage: \`tests/season-rollover-standings.test.mjs\` now tests all six invalid score shapes and the three valid BO2 outcomes. Its canonical fixture generator now uses valid BO2 scores.
- No existing match documents were rewritten. Invalid historical results now fail closed and require reviewed recovery rather than being silently counted.

- Follow-up scope expanded: the same shared BO2 predicate is now used by \`season-recovery-core.ts\`, \`season-rollover.ts\` score extraction, and \`season-rollover-preflight.ts\`. Diagnostic scripts \`audit-season1-all-groups.cjs\` and \`check-all-s1-standings.cjs\` were aligned so their reports do not treat partial series as completed matches. The recovery-core test that previously accepted 2-1 now rejects it and explicitly accepts 2-0, 1-1 and 0-2.
- Added \`tests/league-bo2-integrity.test.mjs\` and included it, the standings suite and recovery-core suite in CI coverage.
- Additional paths found in the follow-up audit: the archive-only \`confirmedScore()\` helper in \`season-recovery.ts\` duplicated the permissive 0–2 check, and \`calculateGroupStandings()\` could aggregate numeric partial/overlong results when called on an incomplete fixture set. Both now use the same BO2 contract; invalid fixture scores are excluded from matches played, points, wins/draws/losses and differential. The incomplete-standings test fixture was corrected from impossible 2-1 to valid 2-0.
- Added regression coverage to \`league-bo2-integrity.test.mjs\` for archive recovery and to \`season-rollover-standings.test.mjs\` for ensuring invalid scores never affect standings.



### FR-GI-034 — report-only resolver could bypass authoritative league settlement

- Severity: High (match integrity and economy).
- Status: confirmed architectural bypass; guard added, regression test added, CI pending.
- Affected systems: Match Engine, League, player progression, manager XP, matchday revenue and economy ledger.
- Evidence: \`resolveUniversalMatchDocument()\` writes a terminal league report and manager XP inside its transaction, but does not execute the autonomous league settlement's player progression, match-player effect receipts, matchday revenue or corresponding economy receipt. The autonomous worker explicitly skips documents for which \`isMatchReportFinished()\` is already true. Thus a direct report-only resolution of an ordinary league fixture could cause the authoritative settlement worker to skip required side effects.
- Call-site review: Pyramid Cup calls the universal resolver with \`expectedCompetition: 'pyramid-cup'\`; season-recovery paths call it with the active rollover owner/token. The ordinary league settlement path is \`resolveDailyMatches()\`.
- Correction: ordinary \`matches_v2\` league fixtures are now rejected by the report-only resolver unless the call is explicitly fenced by the season rollover lease. Cup/other match modes remain routed through the shared Universal Match Core. Season recovery retains its lock-fenced path.
- Regression coverage: \`tests/match-result-validation.test.mjs\` asserts the league guard and the rollover-lock exception. The test is included in Match Engine CI.
- Remaining validation: run the existing disposable Emulator match-settlement integration suite and add a focused concurrent resolver/worker test before claiming the race case is fully proven. No live Beta/Production match or data was modified.



### FR-GI-035 — rollover preflight did not verify persisted winner identity

- Severity: Medium (competition integrity).
- Status: confirmed read-only validation gap; helper and regression tests added, CI pending.
- Evidence: the Season 1 → Season 2 preflight validated BO2 scores but inferred the winner side solely from the score. It did not reject a persisted \`winnerId\` pointing to the losing participant or an unrelated club. Such a contradictory report could pass the preflight's completed-match check even though later consumers might trust \`winnerId\`.
- Correction: \`isCanonicalFinishedLeagueMatchResult()\` now accepts only terminal finished/completed status plus a valid BO2 score; when \`winnerId\` is present, it must match the score-derived participant. Draws cannot carry a winner ID. Legacy results without a winnerId remain accepted if their terminal state and BO2 score are valid.
- Regression coverage: \`tests/season-rollover-preflight-integrity.test.mjs\` covers valid BO2 scores, partial/overlong scores, stale status, correct/foreign/contradictory winner IDs and draw metadata. Added to Match ID validation CI.
- Scope: read-only preflight only. No match documents, standings or season data were modified.



### FR-GI-036 — tournament report projection accepted non-canonical numeric IDs

- Severity: Medium (global match identity consistency).
- Status: confirmed source-level validation gap; fixed by reusing the shared allocator assertion; regression test added and CI pending.
- Evidence: \`tournament-system.ts\` validated the public report projection ID with \`/^[0-9]+$/\`, which accepted zero and leading-zero aliases such as \`00042\`. The global allocator's canonical positive decimal contract is \`/^[1-9][0-9]*$/\`.
- Impact: a malformed/legacy tournament fixture could project an ID that does not belong to the canonical public namespace, creating inconsistent report identity and undermining cross-type uniqueness assumptions.
- Correction: report projection now calls \`assertNumericMatchId()\` from the shared allocator and maps its validation failure to \`TOURNAMENT_PUBLIC_MATCH_ID_INVALID\`.
- Regression coverage: \`tests/tournament-public-match-id.test.mjs\` accepts canonical positive decimal IDs and rejects empty, zero, leading-zero, signed, decimal, exponent and non-numeric forms. Included in Match Engine CI.
- No tournament documents or reports were rewritten.



### FR-GI-036 — Pyramid Cup trusted winner identity without revalidating the persisted series score

- Severity: Medium (bracket integrity).
- Status: confirmed defense-in-depth gap; correction and regression assertion added, CI pending.
- Evidence: Cup progression checked that a finished report named one of the two participants as winner and matched the pairing's stored \`winnerId\`, but did not independently verify the persisted \`bestOf\`, series score or that the score agreed with that winner. The Universal Match Core validates newly simulated results, but corrupted/legacy persisted documents could bypass that simulation-time guarantee.
- Correction: \`isCanonicalFinishedCupMatchResult()\` now enforces BO1 for rounds 1–6 and BO3 for the final, validates the completed series score through \`isValidMatchSeriesResult()\`, and verifies the score-derived winner ID. Both the already-finished pairing path and the freshly-resolved report path use it before bracket advancement.
- Regression coverage: \`tests/cup-bracket-integrity.test.mjs\` asserts the persisted-result validation and both progression call sites.
- No existing Cup result was modified; invalid persisted results now fail closed and block advancement.



### FR-GI-036 follow-up — regression assertion updated

- The first CI run after the Cup guard change correctly exposed two stale source-structure assertions in \`tests/cup-technical-decision.test.mjs\`: they expected the old winner-only helper call, which the new stronger BO1/BO3 validator intentionally replaced.
- Updated the assertion to require \`isCanonicalFinishedCupMatchResult(match, round, homeId, awayId)\` and the new fail-closed error \`CUP_MATCH_RESULT_INVALID\`.
- This was a test expectation mismatch, not a runtime failure. The updated CI run is pending.



### FR-GI-037 — Cup round transactions trusted pairing winner metadata without validating its score

- Severity: Medium (bracket integrity / concurrent recovery).
- Status: confirmed transactional validation gap; guard and regression assertions added, CI pending.
- Evidence: the Cup cycle validated a match document's BO1/BO3 score and winner before updating its in-memory pairing. However, the two transactional writers (\`commitCupRoundTransition\` and \`commitCupRoundState\`) merged the latest persisted pairing using only status, participant identity and winner ID. A malformed persisted finished pairing with a participant winner but invalid/missing score could therefore survive the monotonic merge and be used as an advancing entrant or final completion.
- Correction: added \`isCanonicalFinishedCupPairingResult()\`, which checks finished status, distinct participants, exact BO1/BO3 series score and score-derived winner. Both transaction writers validate every already-finished persisted pairing and every incoming finished pairing before merging or committing. Invalid state fails closed with \`CUP_ROUND_PERSISTED_RESULT_INVALID\`.
- Regression coverage: \`tests/cup-round-transition-fencing.test.mjs\` asserts both transaction writers apply the validator to persisted and incoming pairings.
- No live Cup bracket or prize records were modified.



### FR-GI-038 — Pyramid Cup accepted non-canonical numeric public IDs in recovery paths

- Severity: Medium (global match identity integrity).
- Status: confirmed validation inconsistency; corrected at all three Cup entry points, regression assertions added, CI pending.
- Evidence: the shared allocator and registry require positive canonical decimal IDs (\`/^[1-9][0-9]*$/\`). Three Cup paths (round fixture initialization, prepared-fixture validation and interrupted-round recovery) used the weaker \`/^[0-9]+$/\`, which accepts \`0\` and leading-zero aliases such as \`00042\`.
- Impact: malformed/legacy Cup pairing IDs could pass the local shape check before later contract/registry checks. This did not itself allocate a duplicate ID, but violated the global public-ID format invariant and made Cup recovery less strict than League and the allocator.
- Correction: all three Cup checks now require positive canonical decimal IDs. Legacy malformed IDs fail closed and require reviewed backfill rather than being silently normalized.
- Regression coverage: \`tests/cup-initialization-recovery.test.mjs\` asserts the recovery guard; \`tests/match-id-allocator.test.mjs\` asserts all three Cup entry points use the canonical regex.
- No existing match documents or registry entries were changed.



### FR-GI-039 — standings rebuild did not cross-check persisted BO2 winner identity

- Severity: Medium (standings integrity).
- Status: confirmed read-only validation gap; shared participant validator and regression coverage added, CI pending.
- Evidence: the full standings rebuild validated BO2 score shape and terminal status before aggregation, but did not compare an optional persisted \`winnerId\` to the two participant IDs. A contradictory report could therefore pass the preflight and award three points based on the score while the canonical report named the other team as winner.
- Correction: introduced \`isValidBo2ParticipantResult()\` in the shared match-result validation module and wired it into the standings rebuild preflight. If \`winnerId\` is present, it must identify the score-derived participant; draws cannot carry a winner ID; identical/missing participant IDs fail closed. Legacy records without winnerId remain accepted if score and participants are valid.
- Regression coverage: \`tests/match-result-validation.test.mjs\` covers correct, losing-side, foreign, absent and draw winner IDs, plus identical participant IDs.
- Separate operational note: the narrow \`recoverStuckSeason1MatchAction()\` intentionally marks a recovered fixture finished while explicitly skipping player progression, club credits and economy ledger effects. It is a targeted sporting-result recovery path, not a full settlement replay. Do not treat its result as proof that all settlement side effects were applied; a future recovery workflow should reconcile or explicitly preserve this distinction.
- No live season, standings or player data were modified.



### FR-GI-040 — Match Engine silently fills incomplete team snapshots with emergency bot players

- Severity: Medium (sporting integrity; product-policy decision required).
- Status: confirmed behavior; intentionally not changed pending explicit competition rules.
- Evidence: \`buildMatchTeamSnapshot()\` selects available lineup players and then fills remaining places from the club's owned roster. \`calculateTeamModel()\` then deterministically pads any remaining positions up to five using \`createDeterministicBotSquad(..., 25)\`, marking those entries with \`isEmergencySubstitute: true\` and \`substitutionReason: 'incomplete-roster'\`.
- Positive property: the fallback is deterministic, does not replace valid real players, and avoids a simulation crash.
- Risk: the Match Engine does not itself distinguish a system-owned bot club from a registered human club with an incomplete eligible roster. A league/cup fixture can therefore be simulated with synthetic emergency players rather than being rejected or handled by an explicit forfeit/substitution rule.
- Required product decision: define whether emergency substitutes are permitted in official League/Cup matches, which competitions may use them, maximum count, rating/contract treatment, report visibility and whether the match should instead be postponed/forfeited. Until then, preserve current behavior and do not silently change sporting rules.
- Recommended next technical step after policy approval: add a preflight result describing eligible real-player count and emergency-substitute count; enforce the selected policy in the authoritative resolver before simulation; expose substitute identities in match reports; add League/Cup/Friendly/Trial regression coverage.
- No match results or player rosters were modified.



### FR-GI-041 — rollover standings aggregation did not validate persisted winner identity

- Severity: Medium (final table / season rollover integrity).
- Status: confirmed shared aggregation gap; corrected and regression coverage added, CI pending.
- Evidence: the shared \`calculateGroupStandings()\` function validated BO2 score shape but did not compare an optional persisted \`winnerId\` to the home/away participant IDs. The live autonomous rebuild had a participant-aware preflight, but rollover/recovery/archive and other direct callers use the shared aggregator too. A contradictory persisted report could therefore contribute points in those paths.
- Correction: \`hasCompleteCanonicalFixtureSet()\` now requires participant-aware result validity; \`calculateGroupStandings()\` skips score-valid fixtures with missing/duplicate participant IDs or a contradictory present winner ID. Legacy results without winnerId remain accepted when participants and score are valid.
- Regression coverage: \`tests/season-rollover-standings.test.mjs\` verifies that a contradictory result blocks canonical completion and contributes no match appearance, win or points during aggregation.
- No standings, archives, or live season records were modified.



### FR-GI-042 — standings aggregation could count a scheduled fixture carrying stale valid score fields

- Severity: Medium (table correctness during recovery/rebuild).
- Status: confirmed state-validation gap; fixed in shared standings aggregation and selector, regression coverage added, CI pending.
- Evidence: \`selectFinishedFixtures()\` previously selected solely on \`isFinished === true\`, while \`calculateGroupStandings()\` aggregated any score-valid fixture passed to it without checking terminal status. A contradictory document with \`isFinished: true\`, \`status: 'scheduled'\` and stale BO2 score fields could contribute appearances and points in active rebuilds and direct callers.
- Correction: added \`isTerminalStandingsFixture()\`. Only explicitly finished fixtures with absent legacy status, \`finished\`, or \`completed\` status are eligible. Scheduled, pending, resolved/unknown, and contradictory terminal states are excluded. Both the shared selector and aggregation loop apply the same guard.
- Compatibility: legacy fixtures with \`isFinished === true\` and no status remain accepted; canonical rollover completion continues to require its stricter explicit finished status.
- Regression coverage: \`tests/season-rollover-standings.test.mjs\` verifies that a scheduled fixture carrying a stale valid 2-0 score contributes no match or points, while a finished fixture does.
- No live standings or match records were modified.



### FR-GI-043 — player lifecycle sync could silently replace a malformed roster with an empty list and ignore youth ownership overlap

- Severity: Medium (club roster integrity).
- Status: confirmed source defect; corrected and regression assertion added, CI pending.
- Evidence: \`syncPlayerLifecycleAction()\` previously read \`ownedPlayers\` using \`Array.isArray(data.ownedPlayers) ? data.ownedPlayers : []\`. If the persisted senior roster was malformed, lifecycle synchronization could write an empty roster, silently discarding the malformed value instead of failing closed. It also did not check whether a player ID was duplicated between senior and youth rosters before rewriting the senior list.
- Correction: lifecycle synchronization now calls shared \`readManagerPlayerRosters(data)\` before mapping or writing. Malformed senior/youth roster data and cross-roster duplicate ownership fail closed with the canonical roster-integrity errors.
- Regression coverage: \`tests/player-lifecycle-utils.test.mjs\` asserts the shared ownership-boundary guard is used and the unsafe empty-array fallback is absent.
- Scope: the change does not alter player aging or fatigue recovery formulas; it only prevents lifecycle sync from rewriting an invalid ownership state.
- No live player rosters were modified.



### FR-GI-043 — infrastructure construction trusted malformed persisted balances

- Severity: Medium (infrastructure/economy state integrity).
- Status: confirmed input-validation gap; fixed for construction and acceleration actions, regression assertion added, CI pending.
- Evidence: \`startConstructionAction()\` converted \`p.credits\` with \`Number(p.credits || 0)\` and only compared it to cost. A malformed non-empty value (for example a non-numeric string or NaN) makes the comparison false and can allow a NaN balance to be written. \`accelerateConstructionAction()\` had the same pattern for crystals.
- Correction: added \`readInfrastructureBalance()\`, requiring a non-negative safe integer before either charge. Missing balances retain the legacy default of zero. Construction expansion already had its own safe-integer credits validation.
- Regression coverage: \`tests/infrastructure-construction.test.mjs\` asserts the shared validator is used by both credit construction and crystal acceleration.
- No club balances, construction projects or infrastructure levels were modified.



### FR-GI-044 — paid player-care actions bypassed the shared senior/youth roster ownership guard

- Severity: Medium (roster integrity / player state).
- Status: confirmed code-path gap; corrected in player-care actions and regression coverage added, CI pending.
- Evidence: \`readManagerPlayerRosters()\` validates both senior and youth rosters and rejects duplicate player IDs across the two stores, but \`player-care.ts\` did not use it. Paid energy/form recovery accepted \`ownedPlayers\` through local array fallback; injury treatment similarly defaulted malformed senior or youth storage to an empty array; squad energy recovery also bypassed the cross-roster ownership boundary.
- Impact: malformed roster state could be silently treated as empty during a paid operation, and duplicate ownership across senior/youth storage could be mutated without the common guard. Injury treatment writes both rosters, so silently defaulting one malformed roster could overwrite it with an empty array.
- Correction: all three player-care mutations now call \`readManagerPlayerRosters(profile)\` inside the same transaction before applying the mutation. Malformed senior/youth roster data and duplicate cross-roster IDs fail closed with the shared integrity errors.
- Regression coverage: \`tests/player-care-roster-safety.test.mjs\` asserts that all three mutation paths use the shared ownership guard and no longer coerce persisted roster arrays with local \`Array.isArray(...)?...: []\` fallbacks.
- No player rosters, energy, injuries, balances or market records were modified.



### FR-GI-044 — lineup updates bypassed the canonical cross-roster ownership validator

- Severity: Medium (team/roster integrity).
- Status: confirmed source gap; fixed and regression assertion added, CI pending.
- Evidence: \`updateLineupAction()\` read \`ownedPlayers\` directly with \`pData.ownedPlayers || []\` and wrote that roster back after changing lineup. Other player-management paths use the strict roster reader and \`readManagerPlayerRosters()\`, which validates both senior and youth rosters and rejects malformed/duplicate IDs, including the same player stored in both rosters.
- Risk: a malformed or cross-roster-duplicated player record could pass the lineup action's simple Set membership check and be preserved through a lineup write, bypassing the shared ownership invariant.
- Correction: lineup updates now call \`readManagerPlayerRosters(pData)\` before building the owned-ID set or writing the lineup. Invalid ownership state fails closed before writes.
- Regression coverage: \`tests/foundation-roster-integrity.test.mjs\` asserts the canonical cross-roster reader is invoked before the lineup transaction write.
- No player rosters or lineups were changed in live data.



### FR-GI-045 — Youth operations did not consistently enforce cross-roster ownership uniqueness

- Severity: Medium (roster integrity / progression).
- Status: confirmed shared-boundary gap; youth service now uses the common senior+academy ownership reader, Emulator regression added, CI pending.
- Evidence: \`readManagerPlayerRosters()\` already rejects malformed rosters and any player ID duplicated across \`ownedPlayers\` and \`youthAcademyPlayers\`, but the Youth Academy service had its own per-roster reader. Promotion, recruitment, training start/completion and scouting could therefore read and rewrite one roster without consistently validating the other as part of the same ownership boundary.
- Correction: all Youth Academy write operations now obtain senior and academy rosters through \`readManagerPlayerRosters()\`. A cross-roster duplicate fails closed with \`PLAYER_OWNERSHIP_AMBIGUOUS\` before any profile write. Existing promotion/recruitment idempotency and age/market/training checks remain unchanged.
- Regression coverage: \`tests/youth-academy-emulator.integration.test.mjs\` now seeds a duplicated player ID across both rosters and asserts promotion and training start fail without changing either roster. The test is guarded to run only against loopback Firestore Emulator project \`demo-forge-rivals\`; it has not yet been executed in this session.
- No player rosters or live player documents were modified.

### Additional domain review — Team, Infrastructure and Staff

- Team / roster: \`player-care.ts\` already uses the shared cross-roster reader for senior/youth mutations. Youth service now uses it too. Transfer-market and match-selection cross-system reconciliation remains in scope.
- Infrastructure: construction start, capacity expansion, acceleration and finalization are server-authoritative transactions with server-computed quotes, balance checks, reset fences and active/due-project blockers. The blocker prevents a second construction from overwriting an unfinished target. No confirmed construction double-charge path found in the reviewed functions; no operation-receipt scheme is present, but state preconditions provide the main replay protection.
- Staff: hiring validates role, recruiter requirement, building level, HR capacity, candidate ownership/status and balance; candidate status, staff assignment, deterministic hire ledger key are committed together. Dismissal is keyed to the exact expected staff ID and has a deterministic history receipt. Daily payroll is separately receipt-backed. No confirmed duplicate-hire/dismissal path found in this source pass.
- These are source-review findings, not full concurrency/Emulator sign-off.



### FR-GI-046 — paid player-care actions coerced malformed rosters to empty arrays

- Severity: High (roster data integrity).
- Status: confirmed and corrected; regression tests added, CI pending.
- Evidence: \`purchasePlayerCareAction\`, \`treatPlayerInjuryAction\` and \`recoverSquadEnergyAction\` previously used \`Array.isArray(profile.ownedPlayers) ? ... : []\` (and the injury path did the same for youth players). A malformed persisted roster could be silently replaced by an empty array when the action writes the profile, potentially erasing player ownership.
- Correction: all player-care mutations now pass through \`readManagerPlayerRosters()\`, which strictly validates both senior and youth rosters and rejects cross-roster duplicate player IDs before any mutation. This preserves the shared ownership boundary even for actions that only mutate the senior squad.
- Regression coverage: \`tests/player-care-roster-safety.test.mjs\` asserts every player-care mutation uses the shared reader; \`tests/foundation-roster-integrity.test.mjs\` tests malformed rosters and duplicate ownership across senior/youth storage.
- No player profiles or rosters were modified.

### FR-GI-047 — infrastructure balance parsing accepted coercible malformed values

- Severity: Medium (infrastructure/economy state integrity).
- Status: confirmed and corrected; regression tests added, CI pending.
- Evidence: the local infrastructure balance parser used \`Number(value ?? 0)\`. This accepts values such as an empty string or boolean as numeric balances, rather than treating malformed persisted state as corrupt.
- Correction: infrastructure balance validation now delegates to the shared strict \`readCurrencyBalance()\` parser and maps failures to the action-specific error code. Missing legacy balances retain the shared parser's zero default; blank strings, booleans, fractional values, negatives and unsafe integers fail closed.
- Regression coverage: \`tests/infrastructure-construction.test.mjs\` asserts use of the strict shared parser.
- No balances or construction records were modified.

### FR-GI-048 — youth scouting candidate refresh has no enforced cadence

- Severity: Low / product-policy question.
- Status: behavior confirmed; no code change pending game-design decision.
- Evidence: \`scoutYouthCandidatesWithDb()\` writes a new candidate set and increments \`scoutingRevision\` on each authorized invocation. It records \`lastScoutDate\` but does not check it to enforce a daily or other cooldown, and the reviewed path does not charge a scouting fee.
- Impact: if the intended rule is one scouting refresh per day, repeated requests can reroll the candidate pool. If scouting is intended to be freely repeatable, this is expected behavior and the unused date field is only informational.
- Decision required: define whether scouting is daily, paid, infrastructure-limited or freely repeatable before adding a restriction. No player or candidate records were modified.



### FR-GI-049 — Shop player creation bypassed the shared senior/youth roster ownership boundary

- Severity: Medium (club roster integrity).
- Status: confirmed active server-action gap; fixed and regression assertion added, CI pending.
- Evidence: \`createShopPlayerAction()\` used local \`Array.isArray(...)?...:[]\` fallbacks for both \`ownedPlayers\` and \`youthAcademyPlayers\`. It checked squad capacity and duplicate names but did not reject malformed roster data or the same player ID existing in both senior and youth rosters.
- Impact: a paid player-creation transaction could preserve an ambiguous cross-roster ownership state and continue adding another player, while other roster mutation paths fail closed.
- Correction: Shop creation now reads both rosters through \`readManagerPlayerRosters(data)\` inside the same Firestore transaction before checking capacity/name and writing the new player. Existing operation receipt, crystal debit and ledger transaction remain atomic.
- Regression coverage: \`tests/shop-player-idempotency.test.mjs\` asserts the shared ownership reader is used and the permissive array fallbacks are absent.
- No live player profiles, crystals, or rosters were modified.



### FR-GI-044 — private-message UI bypassed the transactional server rate limit

- Severity: Medium (abuse prevention / messaging integrity).
- Status: confirmed and fixed in source, Firestore rules and regression test; CI pending.
- Evidence: \`sendPrivateMessageAction()\` enforces a per-sender 1.5-second cooldown and a 20-message rolling 60-second window inside the same Firestore transaction that creates the message. However, \`src/app/chats/private/page.tsx\` did not call that action: it used \`addDocumentNonBlocking()\` to create \`private_messages_v3\` directly from the client. The Firestore create rule validated sender identity/profile fields but did not enforce the server rate-limit state.
- Impact: an authenticated client could bypass the intended application-level cooldown/window by creating messages directly, while still satisfying the identity checks.
- Correction: the private-message UI now obtains the Firebase ID token and calls \`sendPrivateMessageAction()\`. Direct client creation of \`private_messages_v3\` is denied in Firestore rules; recipient-only read acknowledgements remain allowed.
- Regression coverage: \`tests/firestore-social-security.test.mjs\` now verifies server-only creation, rate-limit enforcement and UI routing through the server action.
- Caveat: server-side rate limiting is per sender, not per recipient; blocking/reporting and moderation workflows remain a separate product/security review.
- No message records or user accounts were modified.



### FR-GI-045 — production diamond orders have no verified payment-confirmation endpoint in the reviewed app routes

- Severity: Medium (commerce completeness; not a balance-integrity defect).
- Status: open verification item.
- Evidence: \`purchaseDiamondPackAction()\` creates a \`shop_orders\` record with \`status: 'pending_payment'\` in non-Emulator environments and deliberately does not grant crystals. Emulator mode grants test crystals transactionally with an idempotency receipt.
- Review: the current \`src/app/api\` route tree contains no route named for shop orders, diamond payments, payment confirmation or a payment webhook. This is a bounded route-tree inspection, not proof that no external/manual admin process exists.
- Impact: production purchase orders remain pending unless another verified operator or external integration changes their status and grants the purchased crystals. A completed payment could therefore require manual fulfillment or remain unfulfilled.
- Recommendation: document the intended payment provider/manual workflow and verify its trusted confirmation path before enabling real-money sales. Any payment callback must authenticate provider signatures, verify order amount/product/currency, be idempotent, and grant crystals plus ledger/receipt in one transaction. Never trust a client-supplied “paid” flag.
- No payment, balance or order records were changed.

### FR-GI-046 — fan metrics loading blocks the entire screen instead of showing page structure

- Severity: Low (UX/perceived performance).
- Status: fixed in source; CI pending.
- Evidence: \`src/app/fans/page.tsx\` returned the full-screen \`LoadingScreen\` while waiting for the authenticated \`getFoundationFansAction()\` request, despite the page structure being known.
- Correction: authentication/application boot still uses the global loader; once the user and game state are ready, the fan page renders a content-shaped skeleton for the summary, fan action rows and recent attendance while metrics load. Added \`aria-busy\` and a regression assertion.
- Scope deliberately limited to the fan page. The global app loader remains unchanged; replacing it broadly requires page-by-page loading/error-state review to avoid hydration and stale-data regressions.



### FR-GI-047 — private chat page referenced undeclared GameState identity fields

- Severity: Medium (build blocker).
- Status: fixed in source; CI pending.
- Evidence: \`src/app/chats/private/page.tsx\` rendered the sender's current club name, logo and premium badge from \`clubName\`, \`clubLogo\` and \`isPremium\`, but its \`useGameState()\` destructuring only selected \`language\` and \`isLoaded\`.
- Impact: TypeScript validation failed with TS2304 for all three names; the Match ID validation workflow failed at its repository-wide TypeScript step even though its 84 focused tests passed.
- Correction: select the three fields from the existing GameState context. No data model or message authorization behavior changed.
- CI evidence before correction: Match ID allocator workflow failed only at TypeScript validation; its 84 Node tests passed. A new run was queued after the correction; success is not yet confirmed.

### FR-GI-048 — fan page could briefly expose previous account metrics and hide load errors

- Severity: Medium (cross-account data isolation / UX correctness).
- Status: fixed in source; CI pending.
- Evidence: \`src/app/fans/page.tsx\` kept the prior \`fans\` state when the authenticated user changed, and the previous implementation stopped showing the loading screen after a failed request, leaving default values on screen without a recovery action.
- Impact: during account switching in a still-mounted page, the prior manager's fan metrics could remain visible until the next request completed. A failed request could also be mistaken for valid default fan metrics.
- Correction: associate loaded fan data with the authenticated UID; keep the skeleton visible until data for the current UID is loaded; expose a distinct error state and retry action. The error branch is evaluated before the UID-mismatch loading guard so failures cannot leave the page in an endless skeleton.
- Regression assertions cover UID scoping, error state and retry. No Firestore data was changed.



### FR-GI-049 — Match Engine deterministic simulation lacked an executed behavioral regression suite

- Severity: Low (test coverage gap).
- Status: regression suite added to CI; first execution pending.
- Evidence: existing Match Engine tests validated deterministic-core source constraints, format/result helpers and handler routing, but did not call \`simulateMatchCore()\` repeatedly with concrete snapshots and compare actual result objects.
- Correction: added \`tests/match-engine-determinism.test.mjs\` to execute the real pure simulation with fixed five-player snapshots. It checks byte-for-byte repeatability for the same match ID and input, validates terminal BO1/BO2/BO3 score contracts across a deterministic seed sample, and confirms the output retains the supplied match identity as its seed.
- CI: added the suite to the Match Engine validation step in \`.github/workflows/match-id-allocator-validation.yml\`.
- Validation boundary: CI for the new head is pending. No claim is made that the test passed before the workflow completes.
- No simulation formulas, match rules, saved results, or live game data were changed.



### FR-GI-050 — BO3 Match Engine continued simulating after a team had already won the series

- Severity: High (authoritative match-result correctness).
- Status: fixed in source; CI pending.
- Evidence: \`simulateMatchCore()\` calculated the number of remaining BO3 games once before entering its game loop. It did not stop the loop when either side reached two wins. A team could therefore win two games, then the engine would simulate a third game anyway; this could produce an impossible terminal score such as 3-0 or 3-1, which the shared series validator correctly rejects.
- Detection: the new executable deterministic Match Engine regression suite failed on a real BO3 seed during CI. The same run passed 20 of 21 focused tests; the failure was specifically the BO3 terminal series contract.
- Correction: the Match Engine now checks the BO3 win threshold before each additional game and stops as soon as either team reaches two wins. BO2 remains fixed-length and BO1 remains one game.
- Regression: \`tests/match-engine-determinism.test.mjs\` exercises multiple deterministic seeds for BO1/BO2/BO3 and validates the terminal series score and game count.
- CI: new Match ID Validation, CodeQL and Dependency Audit runs were queued for commit \`7c79c3f975a093f8e13dd3d65afeac9b14d4f474\`; no pass is claimed yet.
- No persisted matches, standings, rewards or live game data were changed.



### FR-GI-051 — multi-game series generated non-sequential internal game numbers

- Severity: Medium (series replay and event identity correctness).
- Status: fixed in source; CI pending.
- Evidence: the game loop calculated each new game number from the already-mutated wins total plus the loop index. After the first game, this double-counted progress; a fresh series could generate game numbers 1, 3, 5 instead of 1, 2, 3. Resumed series could skip numbers as well.
- Impact: simulation seeds include the game number (\`<matchId>:g<gameNumber>\`), so the sequence changed the deterministic seed assigned to each game and made series game identity discontinuous.
- Correction: capture the initial played-game count once and number each newly simulated game as \`initialPlayedGames + index + 1\`. The BO3 early-stop fix remains in place.
- Regression: deterministic tests now assert sequential game numbers for fresh BO1/BO2/BO3 and resumed BO3 from an existing 1-0 score.
- No persisted game results were rewritten.



### FR-GI-052 — Match Engine player combat scoreboard reconciles with map kill totals

- Severity: Informational (regression coverage).
- Status: CI verified.
- Evidence: a deterministic sample of 18 BO3 simulations now checks each generated map's five-player home and away scoreboards against the authoritative team kill score.
- Assertions: home player kills sum to home map kills; away player kills sum to away map kills; home player deaths sum to away map kills; away player deaths sum to home map kills.
- Result: all assertions passed in Match ID Validation run \`52313722046\`.
- Scope: this validates combat scoreboard aggregation only; it does not yet validate every XP/gold/MVP/report projection or persisted Firestore settlement.



### FR-GI-053 — isolated season/match Emulator acceptance was not wired into CI

- Severity: Medium (release validation gap).
- Status: workflow added; first execution pending.
- Evidence: the repository already contained integration suites for authoritative match settlement, full Season 1 → Season 2 lifecycle, and complete Pyramid Cup progression, but the main Match ID validation workflow only ran unit/static tests.
- Correction: added \`.github/workflows/isolated-emulator-acceptance.yml\` with three independent Firestore Emulator jobs. Each uses its own exact test project ID, Java 21, Node 24, and \`npm ci\`.
- Suites: \`match-settlement-emulator.integration.test.mjs\`, \`cup-preparation-emulator.integration.test.mjs\`, and \`full-season-one-to-two-emulator.integration.mjs\`.
- Safety: test projects are pinned to \`demo-forge-rivals-match-economy-test\`, \`demo-forge-rivals-cup-test\`, and \`demo-forge-rivals-season-lifecycle-test\`. No Beta/Production project is used. The tests seed and clean their own emulator collections.
- Validation: workflow first execution pending. Any failure must be inspected before treating the season lifecycle as launch-ready.

### FR-GI-054 — initial Season 1 Cup verifier still expected legacy textual match IDs

- Severity: High (first-world publication blocker).
- Status: fixed in source; isolated Emulator rerun pending.
- Evidence: the first pristine-world Emulator acceptance failed with INITIAL_CUP_PAIRINGS_INVALID. verifyInitialPyramidCup() still constructed IDs such as cup_S1_R1_M01, while the Cup writer now allocates globally unique positive numeric IDs and stores the fixture identity separately in fixtureKey.
- Correction: verify each opening pairing's allocated positive numeric matchId and non-empty fixtureKey; load the authoritative fixture by that allocated ID; verify its id, matchId, and fixtureKey agree with the bracket.
- This is a genuine stale-contract bug, not a reason to revert the global numeric ID design.

### FR-GI-055 — valid recovery left stale settlement-quarantine metadata on a finished match

- Severity: Low (state/report consistency).
- Status: fixed in source; Emulator rerun pending.
- Evidence: the match settlement Emulator scenario intentionally quarantines a fixture after detecting a replaced participant generation, restores the original generation, then successfully settles the match. The finished match still retained settlementBlocked: true, because the successful settlement transaction did not clear the prior quarantine metadata.
- Correction: both autonomous and universal successful settlement projections now delete settlementBlocked, settlementBlockedReason, and settlementBlockedAt in the same terminal write.
- No settlement eligibility rule was relaxed; the quarantine must still be resolved before a result can commit.

### FR-GI-056 — full-season acceptance fixture asserted that source Cup matches were absent

- Severity: Low (integration test fixture defect).
- Status: fixed in test; Emulator rerun pending.
- Evidence: the full Season 1 → Season 2 acceptance test now seeds a complete 119-match historical Pyramid Cup, but a leftover assertion still expected the cup_matches collection to be empty immediately before Season 2 preparation.
- Correction: assert exactly 119 Season 1 Cup fixtures exist before rollover. This aligns the test with the real rollover gate, which requires all 119 authoritative results.
- The test still validates the complete Cup gate; it no longer contradicts its own fixture setup.

### FR-GI-057 — participant-generation protection must cover both authoritative match resolvers

- Severity: Medium (stale participant settlement risk).
- Status: source and regression assertion added; CI pending.
- Evidence: the autonomous daily worker already compared fixture-captured club generations with live profiles, but the universal/manual resolver did not. A manually triggered resolution could therefore bypass the same stale-club protection.
- Correction: universal resolver now performs the same generation check before simulation, progression, manager XP, or settlement writes. A mismatch is quarantined with MATCH_PARTICIPANT_GENERATION_CHANGED.
- Regression coverage asserts that both authoritative resolvers enforce the generation contract.
- New league fixtures and calendar-repair-created fixtures capture the participant generations. Generated and repaired bot profiles receive a stable createdAt marker when missing.

### FR-GI-058 — universal resolver quarantine used an undefined transaction reference

- Severity: High (TypeScript build blocker).
- Status: fixed in source; CI pending.
- Evidence: TypeScript validation reported TS2304 because the participant-generation guard referenced matchRef, while the canonical transaction document reference in this resolver is named ref.
- Correction: use the already-established canonical ref for the quarantine update. The guard remains transactionally scoped to the same match document.

### FR-GI-059 — match progression receipt did not reliably persist the fixture's validated generation

- Severity: Medium (receipt provenance).
- Status: fixed in source; Emulator rerun pending.
- Evidence: the settlement Emulator test found clubCreatedAtMs missing from the progression receipt even though the fixture generation guard had passed.
- Correction: for generation-versioned fixtures, persist the exact homeClubCreatedAtMs/awayClubCreatedAtMs values that were validated against the live club profiles; legacy fixtures continue to use the live profile timestamp conversion.

### FR-GI-060 — Season 1 → Season 2 acceptance expected a Cup trophy for the wrong club

- Severity: Low (test expectation defect).
- Status: corrected in test; Emulator rerun pending.
- Evidence: the synthetic historical Cup bracket in this test contains only BOT_* participants and deterministically advances the home participant each round. The human acceptance club is not a Cup participant, so expecting two trophies was inconsistent with the seeded fixture.
- Correction: assert one league trophy for the human club and document why the synthetic Cup does not award it a Cup trophy. Production award logic was not changed.

### FR-GI-061 — dependency audit remains a release blocker

- Severity: High (supply-chain risk).
- Status: open.
- Evidence: dependency audit still fails in both root and Control app jobs. Earlier confirmed totals were 77 vulnerabilities in the main app (68 moderate, 9 high) and 15 in Control (8 moderate, 6 high, 1 critical).
- Next action: map each advisory to its exact dependency path and minimum safe version, then upgrade in isolated groups with lockfile, typecheck, build and Emulator regression checks. Do not run blanket npm audit fix --force.

### FR-GI-062 — match revenue receipt omitted the validated home-club generation

- Severity: Medium (settlement provenance and audit consistency).
- Status: fixed in source; Emulator rerun pending.
- Evidence: after the progression receipts were corrected, the match-settlement Emulator test advanced to the revenue receipt assertion and found clubCreatedAtMs missing from the MATCH_REVENUE economy transaction.
- Correction: the revenue receipt now stores the fixture-captured homeClubCreatedAtMs for generation-versioned matches, matching the generation value already validated against the live profile; legacy fixtures retain the converted live profile timestamp.
- No credit amount, settlement eligibility, or revenue calculation changed.

### Latest isolated acceptance status (2026-12-28)

- CodeQL: passed.
- Match ID allocator validation: passed.
- Isolated Emulator acceptance: four of five scenarios passed; match-settlement scenario exposed the missing revenue receipt generation field. Fix committed; full rerun pending.
- Dependency vulnerability audit: failed in both root and Control app jobs; previously measured advisory counts remain open pending dependency-path review.

### FR-GI-063 — incomplete human rosters are automatically padded by the Match Engine

- Severity: Medium (competitive integrity; product-policy decision required).
- Status: open; no gameplay behavior changed.
- Evidence: calculateTeamModel() calls pickFive() and deterministically fills any remaining slots with createDeterministicBotSquad(..., 25). Scoreboard entries expose isEmergencySubstitute and substitutionReason, but the match can still proceed for an incomplete human club.
- Risk: a registered club with fewer than five eligible players may compete using synthetic emergency substitutes instead of being blocked, forfeiting, or following an explicit emergency-substitution policy.
- Decision required: restrict automatic padding to system/bot-owned clubs; for human clubs choose either a pre-match roster failure/forfeit or a clearly logged emergency substitute with eligibility, count, and competitive penalty rules.
- Do not change this behavior until the game rule is selected. The new 840-match season matrix uses complete five-player rosters and does not mask this issue.

### FR-GI-064 — home-side strength multiplier needs a competitive balance study

- Severity: Low/Medium (balance; not a confirmed defect).
- Status: open for simulation analysis.
- Evidence: Match Engine applies a fixed 1.012 multiplier to home strength when calculating relative gap and returned homeStrength. No venue, league tier, or stadium-specific scope was found in the reviewed calculation.
- Risk: if other venue or infrastructure modifiers also encode home advantage, the effects may stack; if not, a fixed advantage may be too strong or too weak across roster gaps.
- Next validation: deterministic side-swapped match matrix across equal-strength and uneven-strength teams; compare win rates, average score, objective control, and BO1/BO2/BO3 outcomes before considering any tuning.
- No multiplier or sporting rule was changed.

### FR-GI-065 — full-season Match Engine matrix added

- Severity: release-gate coverage improvement.
- Status: committed; GitHub Actions run pending at time of review.
- Evidence: tests/match-engine-season-matrix.test.mjs generates 15 groups of 8 clubs, verifies the 14-tour double round robin (56 fixtures per group), and runs all 840 league fixtures through runMatchEngine with full five-player snapshots.
- Assertions cover 10 unique scoreboard participants per match, finite player statistics/ratings, valid BO1 result, finite team strengths, non-empty timeline, and deterministic replay of one fixture per group.
- Dedicated job match-engine-season-matrix added to isolated-emulator-acceptance.yml with a 25-minute timeout.
- This is CPU-only simulation coverage; it does not mutate Firebase or prove live service throughput.


### FR-GI-065 — full-season Match Engine matrix passed

- Validation update: GitHub Actions run 52347896823 completed successfully.
- Dedicated job `match-engine-season-matrix` passed: 840/840 fixtures simulated, 1 test passed, 0 failed, 0 skipped.
- Measured test duration: approximately 1.19 seconds (Node test duration 1.37 seconds including harness).
- The same workflow run also passed match settlement Emulator, season rollover Emulator, Cup lifecycle, pristine Season 1 bootstrap, and missing-Cup fail-closed acceptance jobs.
- This is verified CI evidence for deterministic simulation and the isolated acceptance suites. It is not a production load test and does not establish real-time multiplayer capacity.


### FR-GI-066 — paired home-advantage balance matrix added

- Status: committed; CI pending.
- Added tests/match-engine-home-advantage-balance.test.mjs and a dedicated workflow job.
- The test runs paired side-swapped simulations for equal-strength and moderate-strength-gap cohorts in BO1 and BO3, using identical match seeds for each pair. It reports each club's win rate and aggregate home/away win rates.
- The test intentionally records measurements rather than enforcing an arbitrary balance threshold. A design threshold should be chosen only after reviewing the distribution and expected variance.
- No home multiplier or game balance rule was changed.

### FR-GI-067 — incomplete-roster emergency fallback regression added

- Status: committed; CI pending; gameplay policy remains open.
- Added a regression proving that a one-player roster deterministically receives four synthetic substitutes, retains the real player, uses unique IDs, and marks each substitute with isEmergencySubstitute and substitutionReason=incomplete-roster.
- This makes the current fallback behavior explicit and testable. It does not decide whether human-controlled incomplete clubs should be allowed to play; that remains a product rule and no gameplay behavior was changed.


### FR-GI-068 — paired home-advantage test initially attributed swapped-side wins to the wrong club

- Severity: Medium (test measurement validity; no production gameplay defect established).
- Status: corrected; rerun pending.
- Evidence: the first home-advantage job passed, but its diagnostic reported a 100% win rate for club A in all cohorts. Review showed the test counted a home win by club B in the side-swapped fixture as a win by club A.
- Correction: count club A as winning only when it wins at home in the first fixture or wins away in the swapped fixture. Report A's home and away win rates separately.
- The earlier 100% club-A diagnostic is invalid and must not be used for balance decisions. Aggregate home/away win rates were separately calculated but still require a corrected paired-cohort rerun.
- No Match Engine gameplay code or home advantage multiplier was changed.

### FR-GI-069 — latest CI state after paired-metric correction

- Commit: bd94b294e0cae3b560209fc28c25cf0e84ad0cfe.
- CodeQL: in progress at review time.
- Match ID allocator validation, isolated season/match Emulator acceptance, and dependency audit: queued at review time.
- Previous commit 69c1569326035cb58b73eddb282bcb43db14e00f had CodeQL, Match ID validation, and Emulator acceptance pass; dependency audit failed.
- Previous Emulator run passed both new engine jobs and the 840-fixture season matrix. The home-advantage metric correction is awaiting a fresh run.


### FR-GI-070 — corrected home-advantage measurements show a material home-side skew

- Severity: Medium (competitive balance; not yet a confirmed root cause).
- Status: measured; root-cause analysis open.
- Corrected paired simulation results from Emulator acceptance run 52350941989:
  - BO1 equal-strength: home win rate 64.4%; club A wins 61.0% when home vs 32.2% when away.
  - BO3 equal-strength: home win rate 67.6%; club A wins 63.2% when home vs 28.0% when away.
  - Moderate strength gap: club A wins 96.4% in BO1 and 99.6% in BO3, indicating the current cohort gap may be too large to isolate home advantage cleanly.
- Interpretation: home-side skew is large enough to investigate. The 1.012 multiplier is one explicit factor, but match draft, side-specific event logic, seed coupling, and other modifiers must be isolated before tuning.
- Next experiment: remove/neutralize only the home multiplier in a test-only calculation or add an injectable home-advantage parameter; run paired same-seed comparisons across many independent roster identities and strengths. Do not change production sporting rules until results and intended design target are reviewed.

### FR-GI-071 — concurrent autonomous settlement worker race regression added

- Status: committed; isolated Emulator rerun pending.
- The existing match-settlement Emulator integration now restores a quarantined fixture and invokes resolveDailyMatches() twice concurrently.
- It asserts both worker calls return successfully and the sum of committed fixture counts is exactly one, then retains existing assertions for a single result, one progression receipt per club, one revenue receipt, one XP effect, and one standings contribution.
- This validates concurrent invocations of the autonomous worker. It does not yet test a race between autonomous and universal resolver paths; the universal resolver intentionally rejects ordinary league fixtures without the rollover fence.

### FR-GI-072 — CI after concurrent settlement regression

- Commit e8104acc5f96fa95ce379d3eadf091ab8c9c9a47.
- CodeQL, Match ID validation, dependency audit, and isolated season/match Emulator acceptance were queued at review time.
- The prior run for commit d640dea12610d96c0037a016e2ac77a626910e28 passed CodeQL and Match ID validation; the isolated Emulator workflow was still running when inspected; dependency audit failed.


### FR-GI-073 — concurrent autonomous settlement race regression passed

- Validation: isolated Emulator workflow run 52351818825 completed successfully.
- The match-settlement job passed with two concurrent resolveDailyMatches() calls racing against one restored due fixture; combined committed count was exactly one.
- Existing assertions also passed for a single canonical result, one progression receipt per club, one match revenue receipt, one manager XP effect per club, one standings contribution, and safe replay.
- This validates concurrent autonomous worker invocations in the disposable Emulator. It does not claim that every external resolver/trigger path has been race-tested.

### FR-GI-074 — explicit home multiplier isolated for balance analysis

- Status: source/test instrumentation committed; CI pending.
- The explicit home advantage multiplier was previously hard-coded as 1.012 in simulateGame(), relative-gap reporting, and homeStrength reporting.
- simulateMatchCore() now accepts an optional homeAdvantageMultiplier, defaulting to the exact previous value 1.012 and clamped to [1.0, 1.05]. The default gameplay behavior is unchanged.
- Added paired same-seed tests comparing multiplier 1.0 against 1.012 for equal-strength and moderate-gap teams in BO1 and BO3.
- This isolates the incremental effect of the explicit multiplier from the other deterministic match factors. It does not itself isolate any remaining side-index/seed asymmetry; results must be interpreted alongside the paired side-swap matrix.
- No balance value was changed in the default engine path.

### FR-GI-075 — CI after multiplier instrumentation

- Commit: 3cce51dc71e6920936d4aae65596087555373e55.
- CodeQL was queued; Match ID validation, dependency audit, and isolated Emulator acceptance were pending at review time.
- The immediately preceding source/test baseline (47ceb7bbd1cf3772e765df62b2df3cfb570d69cf) passed CodeQL, Match ID validation, and all eight isolated Emulator jobs. Dependency vulnerability audit remained failed.


### FR-GI-076 — isolated home-multiplier experiment confirms material incremental effect

- Validation: isolated Emulator workflow run 52353672710, job match-engine-home-advantage-balance, passed (2 tests, 0 failures).
- Paired same-seed comparison with equal-strength teams:
  - BO1: home win rate 50.5% at multiplier 1.000 vs 59.9% at 1.012; 94/1000 outcomes changed.
  - BO3: home win rate 57.5% at multiplier 1.000 vs 67.8% at 1.012; 41/400 outcomes changed.
- Moderate-gap cohort: BO1 97.8% vs 98.2% (4/1000 changed); BO3 99.8% vs 99.8% (0/400 changed). This cohort is near ceiling and is not useful for measuring small balance shifts.
- Interpretation: the explicit 1.012 multiplier materially shifts outcomes for equal-strength teams, approximately +9.4 percentage points BO1 and +10.3 points BO3 in this deterministic sample. The multiplier is not the only source of the full 64.4%/67.6% home win rate observed in side-swapped runMatchEngine matrix; other side-index/seed/draft effects remain to be isolated.
- No default gameplay value changed. Recommend a separate design decision on whether the target is neutral 50/50 for equal teams or a deliberate, smaller home advantage. Until approved, keep existing 1.012 and do not claim balance is release-ready.

### FR-GI-077 — complete parallel season acceptance suite passed

- Validation: isolated Emulator workflow run 52353672710 completed successfully across all eight jobs:
  - home advantage balance and multiplier isolation
  - concurrent match settlement
  - 840-fixture season matrix
  - missing Cup gate
  - Cup lifecycle
  - season rollover
  - incomplete-roster fallback policy
  - pristine Season 1 Cup initialization
- Match settlement Emulator test passed with one test and zero failures; it races two worker calls against one fixture and verifies exactly one committed result and settlement effects.
- Season calendar invariant tests independently assert 15 groups × 56 fixtures = 840 matches, 14 appearances per team, four matches per group per round, every pair meets twice with reversed home/away, deterministic dates, and unique fixture identities.
- Existing rollover standings tests validate canonical 8-team tables, stale rows, slot/fixture mismatch rejection, completed-result aggregation, and fail-closed rollover preflight.

### FR-GI-078 — CI status for baseline commit

- Commit: 59ee684376fd376d648bed42aac8c92df83eab18.
- CodeQL: success.
- Match ID allocator validation: success.
- Isolated season and match Emulator acceptance: success (8/8 jobs).
- Dependency vulnerability audit: failure due to known dependency advisories; this remains a release blocker requiring a separately planned dependency remediation.


### FR-GI-079 — deterministic home-favoring equality branches corrected

- Severity: Medium (competitive balance).
- Status: source correction committed; fresh CI validation pending.
- The isolated neutral-multiplier experiment measured equal-strength home win rates of 50.5% BO1 and 57.5% BO3 at 1.000, increasing to 59.9% and 67.8% at 1.012.
- Source review found objective-power ties, tower-siege ties, and exact final end-power ties always selected side index 0 (home).
- Changed only exact-equality resolution to deterministic seeded 50/50 tie-breaks. Non-tied comparisons and default 1.012 home multiplier remain unchanged. Jungle tie-break was already seeded.
- Do not tune the multiplier until the updated paired matrix is green and its neutral baseline has been reviewed.

### FR-GI-080 — full-season schedule and standings coverage confirmed

- The isolated acceptance workflow already contains a dedicated full-season-schedule-standings-matrix job. Its test validates all 15 groups, 840 fixtures, 120 standings rows, 14 appearances per club, four fixtures per round, double round-robin reversals, points/result consistency, goal-difference conservation and standings ordering.
- A duplicate standalone test was created during parallel work and removed after discovering the existing broader test. No duplicate workflow job remains.
- Source tie-break correction commit: 27ee22d09b331ebbb4b23e907f5a9646e302a799. Duplicate cleanup commit: a5285bb52bff1431fbb7e61745cd0e45e04abcda.
- CI for the cleanup commit was pending at review time. Do not mark the tie-break correction validated until all four workflows finish.


### FR-GI-081 — standings and BO3 release-gate assertions expanded

- Status: committed; fresh CI run required.
- Strengthened the existing full-season schedule/standings matrix with explicit per-club points = wins × 3 + draws and aggregate points consistency.
- Expanded the existing BO1/BO2/BO3 release gate to reject negative scores, scores beyond the BO3 terminal bound, incorrect winner metadata, and to accept valid away 2-0 and 2-1 BO3 wins.
- Duplicate standalone test files were removed; existing release-gate jobs remain the single source of CI coverage.

### FR-GI-082 — current branch validation must be rerun after final source and test commits

- The earlier baseline commit 59ee684376fd376d648bed42aac8c92df83eab18 passed CodeQL, Match ID validation, and all eight isolated Emulator jobs; dependency audit failed.
- A subsequent source change removed deterministic home-favoring equality branches in objective, tower siege, and exact end-power tie resolution, replacing them with seeded 50/50 tie-breaks. The default home multiplier remains 1.012.
- This correction is intended to remove an unintended systematic home bias from exact ties. It is not yet validated by a fresh complete CI run.
- The latest branch head at this update is f015a6c296a1caf4714ed281c3d17bc4888dd34d. Its previous CI attempts were cancelled by later pushes; Match ID validation passed, but CodeQL and Emulator acceptance were cancelled before completion.
- Do not use the prior home-win-rate measurements as post-fix measurements. Re-run the paired side-swap and multiplier-isolation matrix on the corrected source before making a balance decision.


### FR-GI-081 — side-index randomness was confounded with home position in paired balance test

- Severity: Medium (balance measurement validity).
- Status: test methodology corrected; fresh CI pending.
- Evidence: the first paired side-swap reused the exact match seed for both orientations. Match simulation random keys include side indices (for example side:minute and farm:minute:side), so the same seed keeps the same random stream attached to the home-side index after swapping team identities.
- Correction: the swapped fixture now uses an independent deterministic seed. Added a neutral-multiplier equal-strength cohort check for BO1 and BO3 across 2,000 independent match IDs each, with a 45–55% home-win acceptance band.
- This neutral test is intentionally a diagnostic gate: if it fails, remaining side-index asymmetry must be investigated before interpreting the 1.012 multiplier results or tuning balance.
- No default gameplay multiplier or sporting rule was changed.

### FR-GI-082 — duplicate standings matrix cleanup

- A new local reconciliation test was briefly added, but inspection found an existing broader full-season-schedule-standings-matrix job already covers the same and more: all 15 groups, 840 fixtures, 120 standings rows, 14 appearances per club, four fixtures per round, pair reversals, points, goal difference and ordering.
- Removed the duplicate test file and workflow job to avoid redundant CI cost. Retained the existing broader canonical matrix as the release-gate test.

### FR-GI-083 — current parallel CI after test cleanup

- Commit: 8f622c88a736708b3ba563e1a47b57c9194d39c7.
- Dependency vulnerability audit: failed.
- CodeQL, Match ID validation, and isolated season/match Emulator acceptance were in progress at the time of review.
- The neutral side-index bias diagnostic was added after this run and awaits fresh CI.


### FR-GI-084 — neutral home-side test exposed a residual draft-order advantage

- Severity: Medium (competitive balance; review before season release).
- Status: source correction committed; fresh CI validation pending.
- Evidence: isolated acceptance run 52357295834 measured neutral-multiplier BO1 home win rate at 55.55%, just outside the 45–55% acceptance band. The earlier neutral BO3 cohort was also elevated at 57.5% in a smaller sample.
- Source review found resolveMatchDraft() always selected the home side first in every alternating pick sequence. This gave home a systematic first-pick advantage independent of the explicit 1.012 strength multiplier.
- Correction: first-pick side is now selected deterministically from the match seed; each match remains fully reproducible, while the first-pick advantage is distributed across home and away. The summary records firstPickSide.
- Added tests/hero-draft-side-order.test.mjs over 512 match seeds and a dedicated CI job.
- No default home multiplier change. Re-run the neutral BO1/BO3 matrix after this draft-order correction before deciding whether any further balance tuning is needed.

### FR-GI-085 — BO3 engine matrix assertion omitted a valid away sweep

- Severity: Low (test assertion defect; engine behavior not implicated).
- Status: corrected; fresh CI pending.
- Evidence: the first actual Match Engine BO1/BO2/BO3 matrix failed because its BO3 assertion accepted away wins at 1–2 but omitted the valid away sweep score 0–2.
- Correction: accept both valid terminal away scores 0–2 and 1–2; added an assertion message with the actual series score and fixture ID.
- The separate resumed BO3 case passed. The existing series-format release gate also passed.

### FR-GI-086 — season schedule and standings integrity matrix passed

- Validation: isolated acceptance run 52357295834, job full-season-schedule-standings-matrix passed.
- The matrix verified 15 groups, 840 fixtures, 120 standings rows, 14 appearances per club, four fixtures per round, double round-robin pairings, match totals, points, goal-difference conservation and standings ordering.
- In the same run, the 840-match Match Engine matrix, incomplete-roster regression, series-format utility gate, pristine Season 1, missing-Cup gate, Cup lifecycle, season rollover and concurrent match-settlement Emulator jobs passed.
- Two new jobs failed for test reasons described in FR-GI-084 and FR-GI-085; source/test corrections are committed and await fresh CI.

### FR-GI-087 — actual BO1/BO2/BO3 Match Engine matrix added

- Added tests/match-engine-series-matrix.test.mjs and its dedicated workflow job.
- Exercises 150 deterministic matches for each of BO1, BO2 and BO3 through runMatchEngine; validates terminal game counts, scores, winner/draw metadata and exact replay determinism.
- Includes a resumed BO3 case beginning at 1–0 and verifies only the remaining games are simulated.
- The first run exposed only an incomplete expected-score assertion for away 0–2; corrected in commit 8d9bf6746aaa088e6884570c172eacd002c43e34.

### FR-GI-088 — current CI after draft-order fairness correction

- Latest code/test commits: 4651c557d1d1085b25c2d7d7a9193f7ceac4aa78 (seeded first-pick rotation), 222bad70ae16eb1d33e0ed216baf5344c13cab6b (draft-order regression), bfd6a3bae31f196830b45fc84a172a51048b6e3c (workflow job), and 8d9bf6746aaa088e6884570c172eacd002c43e34 (BO3 assertion correction).
- A fresh CI run is expected after these changes. In the previous Emulator run, 9 of 11 jobs passed and 2 failed for the test issues documented above. Match ID validation passed; CodeQL was still running when last inspected. The dependency audit failed due to dependency advisories.


### FR-GI-089 — asymmetric map-control updates discarded away-side gains

- Severity: High (competitive balance; authoritative match outcomes).
- Status: source correction validated; neutral Emulator matrix passed. Multiplier calibration with corrected identical-roster cohorts is pending.
- Root cause: the simulator enforces `state.control[1] = 100 - state.control[0]` after each minute, which assumes all control changes are zero-sum. Kill and follow-up-kill paths changed both sides symmetrically, but save, objective, neutral jungle camp and tower paths increased only the event winner/actor side.
- When the away side gained control from one of those events, its increment was overwritten by the complement assignment. The equivalent home-side increment remained in `state.control[0]`, creating a structural home-side advantage even with home multiplier 1.000 and balanced draft order.
- Correction: introduced `shiftControl(state, side, delta)`, which adds the delta to the gaining side and subtracts it from the opponent. Applied it to kills, saves, objectives, jungle camps and tower captures. The existing bounded complementary control normalization can now operate on a valid zero-sum state.
- Added neutral-cohort diagnostics reporting first-pick split and home win rate conditional on first-pick side. The cohort now uses identical player attributes on both sides, rather than separately seeded squads with equal displayed overall ratings.
- Do not tune the default 1.012 home multiplier until the corrected neutral BO1/BO3 matrix passes and paired side-swapped measurements are reviewed.

### FR-GI-090 — finance Firestore client-write boundary confirmed

- `firestore.rules` restricts `players_v14` reads to the authenticated owner and denies all client writes.
- No explicit `economy_transactions` or `gift_claim_receipts_v1` match rule exists in the reviewed rules file, so these collections fall under Firestore's default deny behavior.
- Balance and ledger mutations reviewed in Shop, daily rewards, player-care, finance operations and gifts therefore rely on trusted server-side actions rather than direct client writes.
- This confirms the direct Firestore client boundary only. It does not replace authorization review of every callable Server Action/API route or service-account path.


### FR-GI-091 — zero-sum map-control correction passed neutral side-bias validation

- Validation commit: d46aec4894e591e99d32761bd648320fdfa7512b; isolated acceptance run 52361269392; job match-engine-home-advantage-balance passed.
- With homeAdvantageMultiplier=1.000 and byte-for-byte identical player attributes on both sides, BO1 home win rate was 49.65% (993/2,000) and BO3 was 49.60% (992/2,000).
- First-pick allocation was exactly balanced: 1,000 home-first and 1,000 away-first for each format. Home wins conditional on first pick were 477/1,000 vs 516/1,000 in BO1 and 499/1,000 vs 493/1,000 in BO3.
- This confirms the asymmetric control update was a real root cause and the zero-sum correction restores neutral outcomes within the 45–55% acceptance band.
- The paired test's earlier `equal-strength` cohort used independently seeded squads with the same displayed overall but different underlying skill attributes. It was not a truly identical-strength cohort. The test now shares one deterministic roster seed across both teams; recalibration of the 1.012 multiplier is pending a fresh run.


### FR-GI-092 — home-advantage multiplier calibration measured on identical rosters

- Validation run 52361656840, job match-engine-home-advantage-balance passed.
- In identical-roster multiplier isolation, BO1 home wins were 47.9% at 1.000 and 56.0% at 1.012 (81/1,000 outcomes changed). BO3 home wins were 53.0% at 1.000 and 64.8% at 1.012 (47/400 outcomes changed).
- The separate 2,000-match neutral cohort measured 49.65% BO1 and 49.60% BO3 at 1.000, supporting the zero-sum map-control correction.
- Interpretation: 1.012 is a meaningful advantage, especially in BO3. It remains a game-design decision rather than a correctness defect. No default multiplier change was made.
- Increased both paired and multiplier-isolation BO3 samples from 400 to 1,000 to reduce sampling noise; the larger matrix is pending CI validation.


## Dependency remediation refresh — 2026-12-28

### FR-GI-093 — Control app direct dependency baseline patched; lockfile still missing

- Previous CI on commit `3090ba27ad27a884803611f92b5164d15bbf36d1` confirmed Control had 15 vulnerabilities (8 moderate, 6 high, 1 critical), including the declared Next.js 15.5.9 line and vulnerable Firebase / Firebase Admin transitive dependencies.
- Updated `apps/control/package.json` to Next.js `15.5.31`, Firebase `13.5.1`, Firebase Admin `14.7.0`, and Node `24.x`. Updated the Control dependency-audit job to Node 24 for consistency with the root app.
- No `apps/control/package-lock.json` exists yet. The workflow still installs with `npm install`, so the resolved transitive graph is not reproducible and the direct-version patch is not considered validated until CI completes and Control typecheck/build/tests pass.
- Root app already declares Next.js `15.5.29`, Firebase `13.5.1`, Firebase Admin `14.7.0`, and overrides for `@grpc/grpc-js` and PostCSS; the committed root lockfile resolves Next.js `15.5.29`, `@grpc/grpc-js` `1.14.7`, PostCSS `8.5.35`, and sharp `0.35.6`. Despite those updates, the root dependency audit still reports 77 findings (68 moderate, 9 high), primarily in the Genkit / OpenTelemetry / Firebase Tools transitive graph.
- Do not force-upgrade Genkit, Firebase Tools, Next.js or Firebase Admin as a single operation. Next remediation is to regenerate a committed Control lockfile, run Control build/typecheck/tests, and isolate the remaining root high-severity dependency paths.
- No application runtime, Firestore data, production deployment, or season state was changed.

- Follow-up after the first patched audit: Control's vulnerability count dropped from 15 to 2. The remaining high issue was PostCSS pulled through Next.js; added a Control PostCSS override at `^8.5.23`. A new CI job now runs Control typecheck, unit tests and production build in addition to the dependency audit. These checks are pending on the latest commit.


### FR-GI-094 — End-to-end Season 1 → Season 2 acceptance strengthened

- Scope: only the requested release path: full Season 1 league, Season 1 Pyramid Cup, and rollover/activation into Season 2.
- Updated `tests/full-season-one-to-two-emulator.integration.mjs` to stop seeding a synthetic already-completed Season 1 Cup. The test now creates the Season 1 Cup with `generatePyramidCup(1)`, runs all six BO1 rounds through `runPyramidCupCycle()`, resolves the BO3 final, and checks all 119 authoritative Cup fixtures contain actual Match Core simulation results.
- The same journey now allocates all 840 Season 1 league fixtures using the global numeric allocator, then allocates Cup fixtures from the same sequence. It validates all 959 Season 1 league/Cup IDs are canonical numeric strings, globally unique, and backed by matching registry reservations.
- After Season 1 Cup completion, the same test performs the existing Season 1 archive/rollover, prepares the 840-match Season 2 calendar and 119-match Cup, publishes and activates Season 2, and verifies the Season 1 awards remain consistent.
- The Season 2 calendar is now allocated from the same global sequence; the test checks 1,799 unique numeric IDs across Season 1 league + Cup and Season 2 league, and 1,799 registry entries.
- All clock changes and Firestore writes occur only in the dedicated demo Firestore Emulator test project. No Beta or Production data is accessed.
- Status: implementation committed in `95161e69a30da27ac51aa373c0d92cc4f883e965` and follow-up registry assertions in `6959990e6a67fea0cf89cbf2d127a93eac821e4e`. Latest CI for the follow-up commit is queued/in progress; this combined scenario is **not yet validated**.
- This replaces the earlier weaker lifecycle evidence where the Season 1 Cup was synthetically pre-completed and legacy text IDs were deliberately excluded from allocator coverage.


### FR-GI-095 — full parallel engine/league/Cup acceptance run passed

- Validation commit: 0d6d3c7f4a441f754c510512eedef5c2a070432f; isolated acceptance run 52377903058.
- All 12 isolated Emulator acceptance jobs passed, including: neutral home/away balance, deterministic draft side order, incomplete-roster handling, concurrent match settlement, actual BO1/BO2/BO3 engine matrix, series-format gate, full 840-fixture schedule and 120-row standings matrix, 840-match season engine matrix, Cup lifecycle, season rollover, missing-Cup gate and pristine Season 1 Cup setup.
- Neutral multiplier=1.000 results: BO1 home win rate 49.65%, BO3 49.60%; first-pick side split exactly 1000/1000 for each 2000-sample cohort. Conditional results also remained close to neutral.
- Paired identical-seed multiplier isolation: equal-strength BO1 home win rate 47.9% at 1.000 versus 56.0% at 1.012; BO3 51.9% versus 63.4%. This confirms 1.012 is a material home advantage. No default tuning change was made; this remains a product balance decision.

### FR-GI-096 — security and Match ID gates passed; root dependency audit remains release blocker

- On commit 0d6d3c7f4a441f754c510512eedef5c2a070432f, CodeQL succeeded and Match ID allocator validation succeeded.
- Control dependency audit succeeded and Control compatibility validation succeeded.
- Root app dependency audit still failed: 77 vulnerabilities (68 moderate, 9 high). High findings include node-tar symlink/path containment advisories. This remains unresolved; no force upgrade was applied.
- The isolated acceptance pass does not replace a real Beta smoke test with disposable season data, a full browser registration/club setup flow, and operational observation of one complete season lifecycle.

### FR-GI-097 — combined Season 1 league + Pyramid Cup + Season 2 end-to-end journey still pending

- The strengthened test `tests/full-season-one-to-two-emulator.integration.mjs` now generates and runs the actual 119-fixture Season 1 Cup, resolves its BO3 final, allocates the 840 league fixtures and Cup fixtures through one numeric ID allocator, archives Season 1, prepares and activates Season 2, and validates 1,799 unique IDs through Season 2 league publication.
- Validation confirmed in isolated acceptance run 52512053403: the `season-rollover` job ran `tests/full-season-one-to-two-emulator.integration.mjs` and passed. This is separate from the earlier 12-job acceptance run.


### FR-GI-098 — concurrent standings rebuild could overwrite newer results

- Severity: High; source-level race reproduced by the isolated Emulator integration test.
- Evidence: On 2026-12-29, the `match-settlement` test raced two autonomous league workers and the universal resolver. One worker settled the fixture and rebuilt standings from one finished match; the competing worker subsequently rebuilt from zero finished matches. The test observed `matchesPlayed = 0` for both clubs despite the canonical match, player progression and match-economy receipt being committed.
- Root cause: `rebuildLeagueTablesFromFinishedMatches()` built standings from a query snapshot outside the table write. A concurrent settlement could commit after that snapshot but before a stale batch write, allowing the stale projection to overwrite the newer table.
- Impact: standings could temporarily or persistently omit an already-settled match until a later rebuild. This did not indicate duplicate rewards; the match result, progression and revenue were committed.
- Fix: each group's standings are now recalculated from fresh group match and slot queries inside the same Firestore transaction that writes that group's table. Concurrent match changes conflict with the transaction and cause a retry. Added composite indexes for the group queries.
- Regression coverage: the existing Emulator concurrency scenario asserts one match settlement and both teams' standings contribution. Added a static integrity test requiring transactional reads of table, matches and slots before the projection write.
- Status: fix committed in `05775bf2e3fdc4dffd646936f3f2ac7f3228938e`, indexes in `a3dfc3eadecffe9691dc53910fe5712b93c42782`, regression assertion in `fa4473d91d0f51930bc898fe54b601ad13498390`. Validated in acceptance run 52512053403: `match-settlement` and the complete 13-job isolated acceptance workflow passed. The concurrent standings assertions now pass. Closed for this reproduced race; retain ongoing monitoring in later runs.


### FR-GI-099 — final 13-job acceptance rerun passed after transactional standings fix

- Branch head: `4a7cfef274716c172791816c74a22b03d9275893`.
- Isolated season and match Emulator acceptance run: `52512053403`; all 13 jobs succeeded, including `match-settlement`, the full Season 1 → Season 2 lifecycle test, 840-match schedule/standings matrix, Cup lifecycle, engine matrices, and main-app TypeScript/production build.
- Match ID allocator validation run `52512053390` succeeded. CodeQL run `52512053375` succeeded.
- Root dependency audit run `52512053393` failed; Control dependency audit and compatibility validation passed, while the main app dependency audit remains unresolved.
- No Beta/Production database, live season, or deployment was accessed or mutated.


### FR-GI-100 — Dependency remediation preview reduced one advisory but exposed missing CI build configuration

- Preview run `52519665263` installed the committed lockfile in an isolated runner, ran non-forced `npm audit fix`, and changed only the temporary CI workspace: 6 packages removed, 3 changed. The audit count moved from 77 (68 moderate, 9 high) to 76 (67 moderate, 9 high). No high-severity count reduction was achieved.
- The preview then reached production build and failed during static prerender of `/shop` because Firebase Web environment variables were absent. This is a CI environment configuration gap, not evidence that the dependency changes broke application code.
- Follow-up commit `3aba07616e88a96bf23c5da4989ba480e3f80ae5` supplies clearly non-secret build-only Firebase placeholders for the preview build. They do not point to a real Firebase project or enable runtime access. Re-run pending.
- The original committed `package-lock.json` was not changed by the preview workflow; its post-fix temporary copy was uploaded as a workflow artifact for inspection.
- Season acceptance run `52519665467` again passed all 13 jobs, including full Season 1 → Season 2 Emulator lifecycle, 840-match schedule/standings matrix, Cup lifecycle and match settlement. Match ID allocator and CodeQL passed. Root dependency audit failed; Control dependency audit and compatibility validation passed.
- Do not merge any temporary lockfile changes until exact package diffs, full audit output, app/control build compatibility and season Emulator acceptance are reviewed.


### FR-GI-101 — latest isolated acceptance and dependency preview results

- Branch head `5a106ad45465e481d088a446a3ef2be9e9120964` completed all five workflows.
- Isolated season/match Emulator acceptance run `52521641658`: all 13 jobs succeeded, including `match-settlement`, the 840-match season schedule/standings matrix, Cup lifecycle/pristine S1/missing-gate checks, match format/engine matrices, Season 1 → Season 2 rollover, TypeScript and production build.
- Match ID allocator validation run `52521641514`: both allocator and Control validation jobs passed.
- CodeQL run `52521641532`: passed.
- Dependency remediation preview run `52521641506`: passed its compatibility pipeline, including production build and targeted match identity/standings tests. In the temporary CI workspace `npm audit fix` removed 6 packages and changed 3; audit count moved from 77 (68 moderate, 9 high) to 76 (67 moderate, 9 high). The 9 high findings remain. The committed root lockfile was not changed.
- Main dependency audit run `52521641645`: failed as expected due to remaining advisories. Control dependency audit and compatibility validation passed.
- The earlier stale static test extraction was corrected by matching `resolveDailyMatches(` including its options parameter. The new targeted tests pass.
- Remaining non-blocking lint warnings seen during build include a custom-font placement warning and an unused `Building2` import in `fresh-season-one-world-builder.ts`; track for cleanup, not a season correctness blocker.
- No production data, Beta live data, live season, or deployment was accessed or mutated.


### FR-GI-102 — dependency preview graph mapped to direct upgrade decisions

- Downloaded and inspected the successful preview artifact from run `52521641506` (temporary post-fix `package-lock.json` plus JSON audit report).
- The preview lockfile resolves `firebase-tools` 15.40.0, `genkit` 1.45.0, `@genkit-ai/google-genai` 1.45.0, `genkit-cli` 1.46.0, `zod` 3.25.76, and `tar` 7.5.24. The committed manifest still declares `firebase-tools ^15.34.0`, `genkit ^1.28.0`, `@genkit-ai/google-genai ^1.28.0`, `genkit-cli ^1.28.0`, and `zod ^3.24.2`.
- Remaining high-severity audit packages include `zod` (direct dependency, vulnerable range `<4.6.6`, no non-major fix reported), `genkit-cli` (direct dev dependency), `@genkit-ai/core`, `@genkit-ai/telemetry-server`, `@genkit-ai/tools-common`, `@opentelemetry/propagator-jaeger`, `@opentelemetry/sdk-trace-node`, `@asteasolutions/zod-to-openapi`, and `tar`.
- `firebase-tools` is a direct dev dependency. Several moderate transitive advisories (including `@google-cloud/pubsub`, `archiver`, `archiver-utils`, `exegesis`, `gaxios`, `glob`, `minimatch`, `zip-stream`) report a fix through `firebase-tools 16.0.1`, which npm classifies as a SemVer-major update. Do not apply without emulator CLI compatibility tests.
- Genkit is used by `src/ai/genkit.ts` and the repo contains a Genkit skill/reference corpus. `genkit`/provider packages are direct runtime dependencies; Genkit CLI is a direct development dependency. Avoid removing these by assumption; trace flow entry points and deployment use before deciding.
- The preview completed TypeScript, production build and targeted identity/standings tests successfully with its temporary lockfile, but the audit remains 76 (67 moderate, 9 high). The original committed lockfile was not changed.
- Recommended remediation is split into isolated changes: (1) assess Zod v4 compatibility against all schema imports and Genkit APIs; (2) test `firebase-tools` 16 in a dedicated Emulator-only CI matrix; (3) inspect Genkit CLI and OpenTelemetry advisory chains and determine whether optional CLI telemetry can be removed/disabled or needs an aligned upgrade. Re-run the complete 13-job season acceptance after each dependency family change.


### FR-GI-103 — Zod v4 and Firebase CLI v16 compatibility previews passed

- Branch head `afea700db60cc7deac1aa5f17fcc2d4d9b0391c9` passed both matrix jobs in workflow run `52526463588`.
- Zod v4 candidate `zod@4.6.6`: TypeScript, production build and targeted match identity/settlement/economy tests passed after changing `rolePreferences` from one-argument `z.record(valueSchema)` to explicit `z.record(z.string(), valueSchema)` in `src/app/actions/gameplay.ts`.
- Firebase CLI candidate `firebase-tools@16.0.1`: TypeScript, production build, targeted tests and Firestore Emulator CLI smoke test passed using demo project `demo-forge-rivals-dependency-preview`.
- The isolated season/match Emulator acceptance run `52526463557` passed all 13 jobs, including 840-match schedule/standings matrix, Cup lifecycle, match settlement, full Season 1 → Season 2 rollover, TypeScript and production build.
- Match ID allocator validation run `52526463493` passed both allocator and Control validation. CodeQL run `52526463514` passed. Dependency remediation preview run `52526463631` passed.
- Main application dependency audit run `52526463599` remains failed at 77 vulnerabilities (68 moderate, 9 high); Control audit and compatibility validation passed. Do not equate candidate compatibility with advisory remediation. Candidate installs were isolated; committed package manifest and lockfile were not upgraded.
- Next: prepare a dedicated dependency-upgrade branch/PR for Zod v4 and Firebase CLI v16 with reviewed lockfile diff, then rerun the complete acceptance matrix. Separately remediate the remaining nine high advisories and retest. No production/Beta live data or deployment was accessed.


### FR-GI-104 — latest Firebase CLI v16 and full season rerun

- On branch head `7a3658dee2f63ee67bb1250bff6e8f54afa6b78d`, Firebase CLI v16 compatibility job in run `52527545318` completed successfully, including Firestore Emulator startup and smoke command.
- Full isolated season/match acceptance run `52527545309` passed all 13 jobs, including main TypeScript/production build, match settlement, 840-match schedule/standings, Cup lifecycle and Season 1 → Season 2 rollover.
- Match ID allocator, CodeQL and non-forced dependency remediation preview all passed on this head. Main dependency audit remains failed at 77 findings (68 moderate, 9 high); Control audit and compatibility validation passed.
- Zod v4 compatibility rerun was still in progress at the time of this note; do not mark it passed based on the prior candidate run alone. Candidate package installs remain isolated and committed manifests/lockfile are unchanged.
- No production/Beta live data, deployments, resets or live season transitions were performed.


### FR-GI-105 — Zod v4 and Firebase CLI v16 final compatibility rerun passed

- Compatibility workflow run `52527545318` completed successfully for both candidate jobs.
- Zod `4.6.6`: TypeScript, production build and 49 targeted tests passed (49/49), including Match ID allocator, match settlement integrity and match-economy idempotency.
- Firebase CLI `16.0.1`: TypeScript, production build, same 49 targeted tests and Firestore Emulator startup/smoke test passed. The CLI smoke test used disposable project `demo-forge-rivals-dependency-preview`.
- Full season/match Emulator acceptance run `52527545309` passed all 13 jobs, including 840-match schedule/standings, Cup lifecycle, match settlement, incomplete-roster policy, match-engine series and home-advantage matrices, and full S1 → S2 rollover.
- Match ID allocator validation, CodeQL, and isolated non-forced dependency remediation preview all passed. Root dependency audit remains failing at 77 findings (68 moderate, 9 high); Control audit and compatibility validation passed.
- Both candidate package installs were temporary CI workspace changes. `package.json` and committed `package-lock.json` were not upgraded. No Beta live data, Production, deployments or live season transitions were touched.
- CI logs additionally warn that `actions/checkout@v4` and `actions/setup-node@v4` use Node 20 and are being forced to Node 24 by the runner. Track a separate workflow maintenance task to upgrade and validate GitHub Actions runtime versions; this is a CI maintenance warning, not a game runtime defect.
