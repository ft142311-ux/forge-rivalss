import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync(new URL('../src/app/api/admin/staging-cup-diagnostics/route.ts', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../.github/workflows/beta-season-one-preflight.yml', import.meta.url), 'utf8');

test('Beta read-only preflight runs after a Preview deployment and is manually dispatchable on the Beta branch', () => {
  assert.doesNotMatch(workflow, /\bon:\s*\n\s+push:/);
  assert.match(workflow, /deployment_status:/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/feature\/beta-fresh-season-one'/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /npx --yes vercel@latest curl[\s\S]*--request GET/);
  assert.doesNotMatch(workflow, /--request POST|RESET_BETA_SEASON_ONE/);
  assert.match(workflow, /status_file="\$\(mktemp\)"/);
  assert.match(workflow, /summary_file="\$\(mktemp\)"/);
  assert.match(workflow, /const summaryFile = process\.argv\[4\]/);
  assert.match(workflow, /cat "\$summary_file"/);
});

test('manual and automatic Beta preflight require an immutable READY Preview for the exact commit SHA', () => {
  assert.doesNotMatch(workflow, /default:\s*["']https:\/\/forge-rivalss-git-/);
  assert.match(workflow, /url\.hostname\.startsWith\('forge-rivalss-git-'\)/);
  assert.match(workflow, /forge-rivals-beta-preview-\[a-z0-9\]\+-fr-753f\\\.vercel\\\.app/);
  assert.match(workflow, /--meta "githubCommitSha=\$GITHUB_SHA"/);
  assert.match(workflow, /item\.meta\?\.githubCommitSha !== expectedSha/);
  assert.match(workflow, /item\.meta\?\.githubCommitRef !== 'feature\/beta-fresh-season-one'/);
  assert.match(workflow, /deployment_sha=/);
  assert.match(workflow, /DEPLOYMENT_SHA !== process\.env\.EXPECTED_SHA/);
});

test('immutable Preview lookup targets the connected Beta project and team', () => {
  assert.match(workflow, /list forge-rivals-beta-preview/);
  assert.match(workflow, /--scope fr-753f/);
  assert.doesNotMatch(workflow, /list forge-rivalss|--scope forge-rivals/);
});

test('Beta diagnostics explicitly identify the Firebase project and remain read-only', () => {
  assert.match(route, /EXPECTED_PROJECT = 'forge-rivals-beta'/);
  assert.match(route, /projectId: EXPECTED_PROJECT/);
  assert.match(route, /export async function GET/);
  assert.match(route, /isCronAuthorized\(request\)/);
  assert.match(route, /readOnly: true/);
  assert.doesNotMatch(route, /\b(?:db|tx)\.(?:set|create|update|delete)\s*\(|\.runTransaction\s*\(/);
});

test('Beta Cup preflight exposes full sequential round and fixture integrity', () => {
  const integrity = readFileSync(new URL('../src/app/lib/cup-participant-integrity.ts', import.meta.url), 'utf8');
  assert.match(route, /expectedPairings = \[56, 32, 16, 8, 4, 2, 1\]/);
  assert.match(route, /fixtureIntegrity/);
  assert.match(integrity, /Number\(fixture\.bestOf\)/);
  assert.match(integrity, /inspectCupFixtureIntegrity/);
  assert.match(route, /roundSummary\.every/);
  assert.match(route, /cupMustBeCompleted = activeSeason > 1/);
  assert.match(route, /cupOpeningFieldValid/);
  assert.match(route, /cupSnapshotsValid/);
  assert.match(route, /expectedMatchId = 'cup_S1_R'/);
  assert.match(workflow, /SEASON_ONE_CUP_INTEGRITY_FAILED/);
  assert.match(workflow, /SEASON_ONE_CUP_PARTICIPANT_COUNT_INVALID/);
  assert.match(workflow, /SEASON_ONE_CUP_OPENING_ROUND_INVALID/);
});

test('Beta preflight diagnoses current league, rollover, archive retention and prepared successor', () => {
  assert.match(route, /diagnoseSeasonRolloverPreflight\(db, activeSeason\)/);
  assert.match(route, /validateRolloverPlan\(plan, activeSeason, activeSeason \+ 1\)/);
  assert.match(route, /validateSeasonArchiveRolloverPlan/);
  assert.match(route, /retainedArchiveMatchesPolicy/);
  assert.match(route, /activeSeason === 1\s*\? archiveSeasons\.length === 0/);
  assert.match(route, /preparedSeason:/);
  assert.match(route, /transitionPrerequisitesReady/);
  assert.match(route, /readActiveSeasonCupIntegrity\(db, activeSeason, seasonStart\)/);
  assert.match(route, /activeCupIntegrity\.ready === true/);
  assert.match(route, /expectedCupKickoffMillis\(seasonStart, round\)/);
  assert.match(route, /preparedCupScheduleValid/);
  assert.match(route, /cupFixtureScheduleValid/);
  assert.match(route, /Number\.isInteger\(currentRound\) && currentRound >= 1 && currentRound <= 7/);
  assert.match(route, /fixtureCollectionsUnambiguous = false/);
  assert.match(route, /allFixtureDocs\.length === expectedFixtureDocuments/);
  assert.match(route, /allFixtureDocs\.length === expectedCupFixtureDocuments/);
  assert.match(route, /activeCup: activeCupIntegrity/);
  assert.match(workflow, /ACTIVE_SEASON_PYRAMID_CUP_INVALID/);
  assert.match(route, /seasonTimelineValid/);
  assert.match(route, /retainedArchiveIntegrity/);
  assert.match(route, /preparedCupFixtureIntegrity/);
  assert.match(route, /maxDuration = 300/);
  assert.match(workflow, /SEASON_TIMELINE_INVALID/);
  assert.match(route, /mode !== 'recovery_carry_forward'/);
  assert.match(workflow, /ACTIVE_SEASON_LEAGUE_COUNTS_INVALID/);
  assert.match(workflow, /SEASON_HISTORY_CLEANUP_PENDING/);
});


test('Beta diagnostics reuse the publication-grade prepared Cup validator and inspect both fixture collections', () => {
  assert.match(route, /inspectPreparedPyramidCupIntegrity\(/);
  assert.match(route, /preparedLegacyCupMatches/);
  assert.match(route, /preparedCupDiagnostics\.ready/);
  assert.match(route, /pyramidCupFixtureMetadataValid/);
  assert.match(route, /pyramidCupFixtureSnapshotsValid/);
  assert.match(route, /pyramidCupFixtureCollectionsUnambiguous/);
  assert.match(route, /pyramidCupFixtureScheduleValid/);
  assert.match(route, /timestampMillis\(fixture\?\.scheduledAt\) === expectedKickoff/);
  assert.match(route, /inspectCupFixtureIntegrity\(fixture/);
  assert.match(route, /isCupParticipantSnapshotRecordCompatible\(/);
  assert.match(route, /cupProgressionValid/);
});

test('prepared Cup integrity remains a publication prerequisite, not a cosmetic diagnostic', () => {
  const cupEngine = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  const calendar = readFileSync(new URL('../src/app/actions/season-calendar.ts', import.meta.url), 'utf8');
  assert.match(cupEngine, /inspectPreparedPyramidCupIntegrity\(/);
  assert.match(cupEngine, /if \(!preparedIntegrity\.ready\)/);
  assert.match(calendar, /preparePyramidCupForSeason\(targetSeason\)/);
  assert.match(calendar, /PYRAMID_CUP_PREPARATION_BLOCKED/);
});
