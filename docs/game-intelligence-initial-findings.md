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
