# Post-promotion validation: Genkit scaffold removal

- Beta branch: `feature/beta-match-supervision-numeric-ids`
- Promotion commit: `8503e5344f22b5d81fbbae7d3149ca6cd9be603d`
- Parent: `47e68e62c727afa8fb1a0e221c413f8651b8e138`
- Scope: dependency manifests and lockfile, plus removal of the unused `src/ai/genkit.ts` and `src/ai/dev.ts` scaffold.
- Retained: `src/ai/flows/simulate-moba-match.ts`, which is a Forge Rivals compatibility adapter and not a Genkit runtime entry point.
- Guarded promotion checks: typecheck, production build, core tests, match-ID tests, dependency audit, and season/Cup/registration Emulator acceptance completed successfully before the commit was pushed.
- Registration and season activation Emulator regression: 92 tests passed, 0 failed.
- The separate full regression preview remains a known baseline failure: its 68 failing tests matched the parent baseline and were not waived or hidden.
- Production and live Firestore data were not touched. No real season was started.
