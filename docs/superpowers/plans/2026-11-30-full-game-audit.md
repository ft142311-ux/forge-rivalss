# Forge-Rivals Full Game Audit & Improvement Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Audit and harden the local Forge-Rivals multiplayer game without touching Production, hosted Beta, or resetting the existing Season 1 world.

**Architecture:** Start with read-only inventory and executable smoke checks. Fix only confirmed defects at their authoritative boundary, with focused failing tests before each code change. Keep Firestore mutations limited to explicitly scoped local Emulator repairs.

**Tech Stack:** Next.js 15, React, TypeScript, Firebase Auth/Firestore/Admin, Cloud Functions, Firebase Emulator Suite, Node test runner, TypeScript compiler.

**Spec:** User-provided “FORGE-RIVALS — FULL GAME AUDIT & COMPREHENSIVE IMPROVEMENT PROGRAM”.

## Global Constraints

- Use only Firebase Emulator project `demo-forge-rivals` and local Next.js.
- Do not reset Season 1, delete clubs/profiles/matches/statistics/accounts, or modify backups.
- Do not change Production, hosted Beta, secrets, permissions, or deploy.
- Do not commit or push.
- Preserve canonical Season 1 league and Pyramid Cup rules.

## Review Focus

- Authenticated user without `players_v14` during registration must be a recoverable pending state, not a false fatal error; test `tests/player-sync-missing-profile.test.mjs`.
- Duplicate/concurrent registration must not allocate a second slot or duplicate Cup identity; registration core and Emulator tests.
- Duplicate financial/transfer requests must be idempotent and owner-scoped; existing economy and auction tests plus targeted audit.
- Cup/league identities must remain aligned after registration; `tests/registration-core.test.mjs` and local Emulator invariant checks.
- Scheduler/retry operations must fail closed and preserve completed facts; core, Cup, and lifecycle tests.

### Phase A: Inventory and Baseline

- [x] Verify local-only Firebase and Next configuration, process ports, dependencies, package scripts, rules, indexes, and absence of Git metadata.
- [x] Inventory pages, API routes, Server Actions, Functions, collections, schedulers, tests, and security boundaries.
- [x] Run baseline typecheck, core tests, focused Cup/registration tests, full test command, lifecycle/emulator commands sequentially where safe, and production build with resource limits.
- [x] Record failures as evidence; do not classify unexecuted checks as passing.

### Phase B: Critical Integrity and Security

- [x] Trace registration/profile hydration and idempotency from Auth through API/Admin/Firestore/listener.
- [x] Audit Firestore rules and server ownership checks; no critical bypass was confirmed in the local ruleset.
- [x] Audit economy, auctions, transfers, VIP/license mutations for server authority, atomicity, idempotency, and audit history.
- [x] Fix confirmed data-integrity defects with focused regression tests and local Emulator verification.

### Phase C: Game Systems

- [ ] Verify match simulation inputs, deterministic seed behavior, snapshots, reports, and settlement idempotency.
- [ ] Verify league calendar, standings, season transition, promotion/relegation, archive retention, and Season 1 → Season 2 lifecycle without mutating the current world.
- [ ] Verify Pyramid Cup generation, rounds, snapshots, match routing, recovery, and registration integration.
- [ ] Verify buildings, arena bonuses, licenses, VIP, reports, notifications, social and chat behavior against authoritative server state.

### Phase D: Performance and Operations

- [x] Measure local request latency for startup, home, league, matches, Cup, and health diagnostics; listener-count instrumentation remains outstanding.
- [x] Fix confirmed duplicate subscriptions, redundant reads, unbounded payloads, or unsafe cache behavior without weakening freshness.
- [ ] Add or improve diagnostics for retries, transaction conflicts, scheduler locks, and failed recovery.

### Phase E: Final Verification

- [x] Re-run focused tests sequentially; the full suite remains blocked by host ENOMEM in Node/tsx startup.
- [x] Run TypeScript and production build; report memory/environment blockers explicitly.
- [x] Re-check Emulator-only invariants and changed-file inventory (Git metadata is absent).
- [ ] Produce final status per subsystem: ГОТОВО / ЧАСТИЧНО / НЕ ГОТОВО, with evidence and remaining risks.
