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
