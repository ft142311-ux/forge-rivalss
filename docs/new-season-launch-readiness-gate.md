# Forge Rivals — New Season Launch Readiness Gate

**Scope:** Beta-only season readiness and controlled stress acceptance. This checklist is a release gate, not permission to reset or publish a world.

## Non-negotiable safety boundaries

- Target branch: `feature/beta-match-supervision-numeric-ids` for audit fixes; any season-build branch must be explicitly confirmed before execution.
- Firebase target must be an isolated Beta project or a disposable `demo-*` Emulator project.
- Production projects, Production data, user accounts, and live season state are out of scope.
- Never clear or reset `match_id_registry_v1` or `system_v1/match_id_sequence_v1` in an existing world.
- No Fresh Season One reset, rollover, publication, activation, or deployment without a separate explicit approval naming the exact operation and target.
- Emulator tests must assert localhost/127.0.0.1 and the expected demo project ID before writes.

## Gate A — source and build integrity

- [ ] Match ID allocator unit suite passes; IDs are canonical positive decimal strings.
- [ ] Global ID reservation audit passes for all fixture types; no duplicates, missing reservations, malformed IDs, or sequence regression.
- [ ] Root TypeScript check passes.
- [ ] Control TypeScript check and production build pass.
- [ ] CodeQL passes.
- [ ] Dependency advisories are reviewed; critical/high findings have an explicit accepted-risk or remediation record. No blanket `npm audit fix --force`.
- [ ] No unreviewed changes in the working tree or unexpected branch/head.

## Gate B — Match Engine

- [ ] BO1/BO2/BO3 stop conditions and series score validation pass.
- [ ] Per-map game numbers are sequential and deterministic on replay/recovery.
- [ ] Player scoreboard kills/deaths reconcile with team map totals.
- [ ] Five-player roster eligibility and emergency substitutions are explicit and tested.
- [ ] XP, fatigue, form, injuries, manager XP, MVP/report fields reconcile with the canonical result.
- [ ] Two resolvers invoked concurrently produce one terminal result and one set of side effects.
- [ ] Worker crash/retry cannot duplicate player progression, manager XP, revenue, or standings.

## Gate C — League, standings, and schedule

- [ ] 15 groups, 120 slots, 840 fixtures, 14 tours, 4 fixtures/group/tour.
- [ ] Every club plays 14 fixtures; each pair meets twice with reversed home/away.
- [ ] Schedule dates and Moscow kickoff slots match the configured season window.
- [ ] Finished match results rebuild exactly one authoritative table contribution.
- [ ] Points, wins/draws/losses, scores, and differential reconcile against finished fixtures.
- [ ] Rebuild/retry is idempotent and does not double-count.
- [ ] Missing, duplicate, malformed, or conflicting fixtures fail closed.

## Gate D — Pyramid Cup

- [ ] 120 participants; 56/32/16/8/4/2/1 pairings; 119 total fixtures.
- [ ] Eight D1 teams enter in round 2; no BYEs.
- [ ] Rounds 1–6 are BO1; final is BO3.
- [ ] Pairings, fixture identities, participant snapshots, and winner progression remain immutable and consistent.
- [ ] Concurrent Cup workers advance exactly one round.
- [ ] Missing/unresolved results do not invent a winner or advance the bracket.
- [ ] Cup settlement cannot mutate league standings.

## Gate E — full season lifecycle in disposable Emulator

- [ ] Full S1 → S2 lifecycle test passes from a clean, dedicated demo project.
- [ ] 840 source fixtures archive and rollover preflight succeeds.
- [ ] Target world contains 15 tables, 120 slots, and 840 league fixtures.
- [ ] Season 2 Cup is prepared before publication: 120 participants and 119 fixtures.
- [ ] Publication and activation occur only after both league and Cup gates pass.
- [ ] Interrupted preparation can resume safely; cleanup/archive behavior is verified.
- [ ] Fresh Season One reset is tested separately from normal S1 → S2 rollover.

## Gate F — Match ID namespace

- [ ] Initial new-season schedule reserves 840 league fixtures and 56 opening Cup fixtures.
- [ ] All 896 IDs are canonical numeric-only values, unique across the global namespace, and mapped to stable fixture keys.
- [ ] Registry and sequence provenance reconcile; nextId is greater than every reserved ID.
- [ ] Retries reuse the same fixture reservation; no sequence or registry reset is performed.

## Gate G — controlled stress test

- [ ] Concurrent league and Cup workers.
- [ ] Concurrent duplicate resolver requests.
- [ ] Simulated worker interruption after claim, after ID reservation, and before publication.
- [ ] Retry/recovery after partial writes and stale leases.
- [ ] Duplicate scheduler invocations at season boundary.
- [ ] Missing profile, replaced club generation, incomplete roster, malformed result, and stale schedule scenarios.
- [ ] Table/bracket/archive/report projections reconcile after recovery.
- [ ] No unexpected duplicate rewards, progression, revenue, or match IDs.

## Launch decision

- **READY:** all mandatory gates A–G pass; exact Beta target, branch, season mode, and start time are confirmed.
- **BLOCKED:** any failed, skipped, unexecuted, or ambiguous mandatory gate.
- **APPROVAL REQUIRED:** readiness report is complete, but world build/reset/publication/activation has not started.

A green build alone is not launch readiness. The final report must list exact commit SHA, workflow run IDs, test counts, Emulator project IDs, season mode, 896-ID audit summary, and unresolved risks.
