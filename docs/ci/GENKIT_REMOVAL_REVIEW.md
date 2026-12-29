# Genkit removal review

The isolated Beta CI candidate removed `genkit`, `@genkit-ai/google-genai`, and `genkit-cli`, plus the unused `src/ai/genkit.ts` and `src/ai/dev.ts` scaffold. The compatibility adapter at `src/ai/flows/simulate-moba-match.ts` remains because it is application code backed by the Forge Rivals match engine and Zod, not Genkit.

Validation evidence on the parent and isolated candidate was compared: the full Node test suite reported the same 68 failures across the same test cases on both revisions (1,321 passed, 68 failed in the candidate run). No additional failing tests were introduced by removal. TypeScript, production build, core tests, match-ID tests, and season/Cup/registration Emulator acceptance are required again in the guarded Beta promotion job.

The candidate dependency audit reported 7 Moderate vulnerabilities and 0 High or Critical vulnerabilities, compared with 75 total including 8 High on the committed dependency graph.

This review authorizes the guarded Beta-only CI promotion. It does not authorize Production changes, live Firestore changes, season resets, or a real season launch.

The guarded promotion workflow's source-import scan was hardened to use a Node-based parser-safe text scan after the initial shell-quoted check failed before scanning any source files. No application files or dependency manifests were committed by that failed attempt.
