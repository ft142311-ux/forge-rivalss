# Beta validation snapshot after Genkit removal

- Validated commit: `847502d5c2c771efd8b2cdb1b9fb115bfbcca646`
- Branch: `feature/beta-match-supervision-numeric-ids`

## Passed on this commit

- Main application TypeScript and production build.
- Isolated season and match Emulator acceptance matrix: all 13 jobs succeeded.
- Match ID allocator validation, including the separate Control app validation.
- CodeQL JavaScript/TypeScript analysis.
- Major dependency compatibility preview: Zod v4 and Firebase CLI v16 both succeeded.
- Reviewed combined dependency upgrade candidate.
- Dependency remediation preview.
- Main and Control dependency audit jobs completed; Control compatibility validation passed.

## Known regression-suite failure

The Genkit-removal verification job's broad core/regression command reports 1,486 tests, 1,321 passed and 68 failed (the remaining tests are skipped/todo as reported by the runner). The 68 failures are pre-existing source-contract/static assertions and environment assertions, not Genkit import failures. The same 68 failures were previously reproduced on the parent baseline during isolated candidate comparison. They remain visible as failures; no continue-on-error or suppression was introduced.

The targeted acceptance suites still pass: 29 focused checks, 1 tournament scheduler check, 3 Cup checks, and 92 registration/season lifecycle checks.

## Dependency audit

The committed dependency graph reports 7 Moderate vulnerabilities and 0 High/Critical. The audit is invoked with `--audit-level=high`, so it succeeds while the moderate findings remain documented. No forced fix or Firebase CLI downgrade was applied.

## Safety boundary

All work is limited to the Beta branch and isolated CI/Emulator environments. Production, live Firestore data, and real season state were not changed.
