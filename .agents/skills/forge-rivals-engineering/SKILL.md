---
name: forge-rivals-engineering
description: Safe engineering workflow for the Forge Rivals Beta codebase. Use for bug fixes, architecture changes, match engine, leagues, tournaments, economy, season lifecycle, Firebase Emulator work, and regression testing.
---

# Forge Rivals Engineering

1. Confirm the current repository, branch, and working tree. Stay on Beta-derived branches.
2. Read AGENTS.md and inspect the relevant implementation, callers, tests, and recent CI history.
3. Classify findings as confirmed defect, stale test contract, or hypothesis. Never blur these categories.
4. For a confirmed defect, write a focused behavioral test first when practical.
5. Make the smallest safe implementation change. Avoid unrelated formatting, dependency upgrades, migrations, and broad refactors.
6. Verify locally with Firebase Emulator Suite. Never reset canonical emulator data during ordinary work.
7. For match identity, preserve one global numeric-only allocator across all match types and seasons.
8. For season/tournament lifecycle, verify idempotency, transaction boundaries, generation identity, and archive retention.
9. For economy, validate persisted balances as finite non-negative safe integers before any debit or ledger write.
10. Review the diff for Production references, secrets, destructive commands, and unrelated changes.
11. Run targeted tests; then consult recent CI and run only checks affected by the change.
12. Report changed files, test commands/results, remaining risks, and anything not verified.

## Forge Rivals domain invariants
- League: 15 groups × 8 teams, 14 rounds, 840 fixtures.
- Pyramid Cup: BO1 rounds, BO3 final, D1 skips round one.
- Standard arena capacity starts at 5,000 seats.
- Match reports must respect club identity/lifetime and direct UID ownership.
- Production is always out of scope.