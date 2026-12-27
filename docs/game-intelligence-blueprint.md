# Forge Rivals Game Intelligence Blueprint

Status: initial working blueprint; evidence gathering is in progress.
Scope: the complete Forge Rivals repository and its gameplay contracts, not only the match-ID workstream.

## Mission

Build a repeatable, evidence-backed system that can:
- map the application, Firebase Functions, Next.js Server Actions/API routes, Control app, data model, scheduled jobs, and tests;
- detect correctness, security, reliability, scalability, maintainability, and game-balance risks;
- trace how a proposed code or gameplay change affects other systems;
- propose new mechanics with explicit trade-offs and validation plans;
- preserve a human approval gate for gameplay rule changes, data migrations, resets, Beta writes, and deployments.

The system must distinguish verified defects, probable risks, design questions, and creative proposals. It must never present an untested hypothesis as a confirmed bug.

## Safety boundaries

- Work on the Beta audit branch and isolated local Firebase Emulator unless a separately approved scope says otherwise.
- Never access Firebase Production or perform Production deployments.
- Never reset, reseed, import, migrate, or mutate the canonical emulator world as part of routine analysis.
- Do not write to hosted Beta data, merge branches, publish deployments, or alter live game rules without explicit approval.
- Read-only inventory and static analysis are the default.
- Any future data-changing test must use a disposable, explicitly pinned emulator project and prove its target before execution.
- Preserve the existing match-ID invariants: one global numeric-only namespace for every match type; IDs are immutable, never reused, and retries reuse the original fixture reservation.

## Analysis domains

1. **Platform architecture** — dependency graph, module boundaries, circular imports, duplicated logic, server/client boundaries, environment configuration, build/runtime topology.
2. **Identity and access** — Firebase Auth verification, Server Action/API authorization, Firestore Rules, Admin SDK boundaries, secrets, rate limits, abuse cases.
3. **World and lifecycle** — season clock, phase transitions, publication, activation, rollover, recovery, leases, idempotency, archives, reset fences.
4. **Competition** — divisions, groups, slots, fixtures, standings, promotion/relegation, Pyramid Cup, tournaments, associations, schedule completeness.
5. **Match core** — fixture identity, scheduling, simulation, result validation, report persistence, player statistics, settlement, retries, failure recovery.
6. **Club and roster** — registration, slot claiming/release, roster limits, player state, contracts, training, transfers, retirement and reactivation.
7. **Economy** — balances, ledgers, rewards, salaries, transfers, auctions, market pricing, idempotency, money creation/destruction and exploit paths.
8. **Progression and balance** — player ratings, development, fatigue/injuries if present, club growth, competitive fairness, bot strength and long-term progression.
9. **Social and multiplayer** — friends, chat, presence, invitations, concurrency, abuse and privacy.
10. **Product experience** — navigation, onboarding, notifications, mobile behavior, accessibility, localization and operational admin tools.
11. **Operations and observability** — scheduled functions, health checks, logs, metrics, backups, CI, deployment guards and incident recovery.

## Evidence model

Every finding must contain:
- stable finding ID and severity (critical/high/medium/low/informational);
- status: confirmed, probable, needs-reproduction, or design-question;
- exact file/function/route/data collection and relevant code evidence;
- affected game systems and player-facing impact;
- reproduction or verification procedure;
- proposed correction and regression test;
- confidence and any missing evidence.

Every mechanic proposal must contain:
- player problem or opportunity;
- design hypothesis and intended player behavior;
- at least two viable implementation options where useful;
- impact on economy, competition, progression, matchmaking, UI and existing data;
- abuse/exploit analysis and balance risks;
- complexity estimate, telemetry needed and acceptance tests;
- a reversible rollout plan.

## Tooling strategy

Use layered tools rather than trusting one scanner:
- TypeScript/compiler, ESLint and repository-specific tests for correctness;
- CodeQL for security-oriented static analysis;
- dependency audit for vulnerable and stale packages;
- Semgrep for targeted security and reliability patterns;
- dependency-cruiser or an equivalent graph tool for import boundaries and cycles;
- targeted Firestore Emulator integration tests for transactions, authorization and lifecycle behavior;
- deterministic scenario simulation for season, competition and economy behavior;
- AI-assisted review for cross-system reasoning and mechanic proposals.

Tool availability, configuration and successful execution must be verified before reporting a scanner as active.

## Validation strategy

Build disposable-emulator tests for:
- simultaneous registrations and slot releases;
- duplicate/retried match creation and global ID collisions;
- interrupted match processing and result recovery;
- incomplete rounds and cup progression with unresolved results;
- season rollover interruption at each lifecycle boundary;
- concurrent transfers, auctions, rewards and market purchases;
- invalid or unauthorized Server Action/API calls;
- long-running season and economy scenarios.

Use deterministic seeds and record scenario inputs, outputs and invariants. Multi-season simulations are a later phase, after the rules and expected outcomes are documented.

## Delivery sequence

1. Repository inventory and architecture map.
2. Domain/data dictionary and authoritative gameplay invariants.
3. Static-analysis and dependency-boundary baseline.
4. Security and authorization path audit.
5. Gameplay subsystem audits with evidence-backed findings.
6. Disposable-emulator concurrency and lifecycle scenarios.
7. Economy and multi-season simulation.
8. Mechanic proposal pipeline and change-impact review.
9. CI reporting and periodic re-audit.

## Preliminary repository observations (not a completed audit)

- Root `package.json` declares Node.js `24.x`, while the Codespaces devcontainer image is Node 22. This is a reproducibility mismatch that needs an explicit supported-version decision and a tested alignment.
- `apps/control/package.json` exists, but `apps/control/package-lock.json` is absent on the audited branch. The current dependency-audit workflow installs that app with `npm install`, so its dependency audit is not reproducible from a committed lockfile.
- `firebase.json` binds Emulator services to `0.0.0.0`. The README documents this for trusted-LAN play and warns against untrusted networks; the setup should be tested to ensure the exposure is intentional and safely constrained.
- The match-ID migration document contains older textual-ID descriptions. It must be reconciled against the current implementation before being treated as authoritative.

These are initial evidence-backed review items, not a complete list of defects. No runtime tests, emulator writes, hosted database access, deployments, or resets are performed by this blueprint commit.
