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
