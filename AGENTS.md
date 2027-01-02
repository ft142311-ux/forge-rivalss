# Forge Rivals — Agent Instructions

## Project safety
- Work only on the Beta branch or an explicitly approved feature branch based on Beta.
- Never access, modify, deploy to, or run migrations against Production.
- Local development and verification use Next.js plus Firebase Emulator Suite. Do not switch the project to PostgreSQL.
- Never reset, reseed, import, or overwrite the canonical local world unless the user explicitly requests it and a verified backup exists.
- Do not expose emulator ports to public networks. LAN mode is restricted to trusted private Wi-Fi.

## Engineering workflow
- Read the relevant source files and trace callers before editing.
- Prefer the smallest safe change. Do not perform speculative refactors or dependency upgrades.
- For logic involving money, match IDs, identity/lifetime, season rollover, archives, or tournament transitions, add or update behavioral tests.
- Preserve globally unique numeric-only match IDs across every match type and season.
- Keep match simulation deterministic for a stable match ID and input snapshots.
- Preserve existing league structure: 15 groups, 8 teams per group, 14 rounds, 840 league fixtures.
- Pyramid Cup rules: BO1 rounds, BO3 final, D1 skips the first round.
- Standard arena starts at 5,000 seats.
- Treat Firebase Emulator as the local source of truth during development.

## Verification
- Inspect recent CI results before rerunning checks. Do not repeat green checks without relevant code changes.
- Run the narrowest relevant tests first, then the required emulator acceptance and TypeScript/build checks.
- Never weaken tests merely to make CI green. Update source-contract tests only when the intended behavior is independently verified.
- Report exactly what was changed, what was tested, what failed, and what remains unverified.
- Do not claim the user's local machine or emulator is running unless its output was observed.