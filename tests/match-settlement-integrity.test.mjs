import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { isMatchReportFinished } from '../src/app/lib/match-report-utils.ts';

const source = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
const start = source.indexOf('export async function resolveDailyMatches()');
const end = source.indexOf('export async function ', start + 1);
const resolver = source.slice(start, end === -1 ? undefined : end);

test('league settlement claims a per-attempt processing token transactionally', () => {
  assert.ok(resolver.includes('const processingToken = randomUUID();'));
  assert.ok(resolver.includes('const claimed = await db.runTransaction'));
  assert.ok(resolver.includes('processingToken,'));
  assert.ok(resolver.includes('if (isMatchReportFinished(current)) return false;'));
  assert.ok(resolver.includes('if (!stale) return false;'));
});

test('league settlement fences stale workers before applying any result or rewards', () => {
  assert.ok(resolver.includes('m.processingToken !== processingToken || m.isProcessing !== true'));
  assert.ok(resolver.includes("throw new Error('MATCH_PROCESSING_LOCK_LOST')"));
  assert.ok(resolver.includes("status: 'finished'"));
  assert.ok(resolver.includes('isFinished: true'));
  assert.ok(resolver.includes('processingToken: FieldValue.delete()'));
  assert.ok(resolver.includes('latest.processingToken !== processingToken'));
});

test('match result, player progression and home revenue share one Firestore transaction', () => {
  assert.ok(resolver.includes('const settled = await db.runTransaction'));
  assert.ok(resolver.includes('match_player_effects_v1'));
  assert.ok(resolver.includes('economy_transactions'));
  assert.ok(resolver.includes('balanceBefore: before'));
  assert.ok(resolver.includes('balanceAfter: after'));
  assert.ok(resolver.includes('tx.create(homeEffectRef!'));
  assert.ok(resolver.includes('tx.create(awayEffectRef!'));
  assert.ok(resolver.includes('tx.create(economyTxRef!'));
  assert.ok(resolver.includes('tx.update(matchDoc.ref, {'));
});

test('league worker scans all active-season fixtures and rebuilds standings before and after settlement', () => {
  assert.ok(resolver.includes(".where('season', '==', currentSeason)"));
  assert.ok(resolver.includes(".where('version', '==', 140)"));
  assert.ok(resolver.includes('const standingsBeforeResolve = await rebuildLeagueTablesFromFinishedMatches(db, currentSeason)'));
  assert.ok(resolver.includes('const standingsSync = await rebuildLeagueTablesFromFinishedMatches(db, currentSeason)'));
});
test('league match claims and settlement are fenced against rollover and active-season changes', () => {
  assert.ok(source.includes("import { isSeasonRolloverLockStale, SEASON_ROLLOVER_LOCK_ID } from './season-rollover-lock'"));
  assert.ok(resolver.includes('tx.get(configRef)'));
  assert.ok(resolver.includes('tx.get(rolloverLockRef)'));
  assert.ok(resolver.includes("reason: 'SEASON_ROLLOVER_IN_PROGRESS'"));
  assert.ok(resolver.includes("throw new Error('MATCH_ROLLOVER_IN_PROGRESS')"));
  assert.ok(resolver.includes('Number(freshConfig.activeSeasonNumber || 0) !== currentSeason'));
  assert.ok(resolver.includes('Number(settlementConfig.activeSeasonNumber || 0) !== currentSeason'));
  assert.ok(resolver.includes('freshLifecycle.leagueMatchesPaused'));
  assert.ok(resolver.includes('settlementLifecycle.leagueMatchesPaused'));
});
test('completed matches are terminal and cannot be claimed, recovered, or settled again', () => {
  assert.ok(resolver.includes('isMatchReportFinished(m)'));
  assert.ok(resolver.includes('isMatchReportFinished(current)'));
  assert.ok(resolver.includes('isMatchReportFinished(latest)'));
  assert.equal((resolver.match(/isMatchReportFinished\(/g) || []).length, 4);
  assert.doesNotMatch(resolver, /\['finished', 'completed'\]\.includes/);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'resolved' }), true);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'completed' }), true);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'scheduled' }), false);
});


test('universal match resolution fences generation-bound live profiles before simulation and XP', () => {
  const universal = readFileSync(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8');
  const profilesRead = universal.indexOf('const [homeSnap, awaySnap]');
  const generationGuard = universal.indexOf("throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED')");
  const simulation = universal.indexOf('const simulation = runMatchEngine');
  assert.ok(profilesRead >= 0);
  assert.ok(generationGuard > profilesRead);
  assert.ok(simulation > generationGuard);
  assert.match(universal, /isMatchParticipantGenerationCurrent\(\s*match, String\(homeId\), homeData\.createdAt/);
  assert.match(universal, /isMatchParticipantGenerationCurrent\(\s*match, String\(awayId\), awayData\.createdAt/);
  assert.match(universal, /homeParticipantGenerationCurrent/);
  assert.match(universal, /awayParticipantGenerationCurrent/);
});


test('daily league settlement fences recycled club generations before simulation, player progression, XP and revenue', () => {
  const autonomous = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
  const profileRead = autonomous.indexOf('const [homeSnap, awaySnap]');
  const generationGuard = autonomous.indexOf("throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED')", profileRead);
  const teamSnapshot = autonomous.indexOf('const teamA = buildMatchTeamSnapshot', generationGuard);
  const simulation = autonomous.indexOf('const simulation = runMatchEngine', generationGuard);
  const economy = autonomous.indexOf('const homeEconomy = await calculateMatchEconomy', generationGuard);
  const managerXp = autonomous.indexOf('const homeManagerXpAttempt', generationGuard);
  assert.ok(profileRead >= 0);
  assert.ok(generationGuard > profileRead);
  assert.ok(teamSnapshot > generationGuard);
  assert.ok(simulation > generationGuard);
  assert.ok(economy > generationGuard);
  assert.ok(managerXp > generationGuard);
  assert.match(autonomous, /isMatchParticipantGenerationCurrent\(m, homeId, homePlayerData\.createdAt, true\)/);
  assert.match(autonomous, /isMatchParticipantGenerationCurrent\(m, awayId, awayPlayerData\.createdAt, true\)/);
});


test('targeted Season 1 recovery validates both generations before simulation and again inside the commit transaction', () => {
  const recoveryStart = source.indexOf('export async function recoverStuckSeason1MatchAction');
  const resolverStart = source.indexOf('export async function resolveDailyMatches()', recoveryStart);
  const recovery = source.slice(recoveryStart, resolverStart);
  const claimGenerationGuard = recovery.indexOf('isMatchParticipantGenerationCurrent(m, homeId, homeData.createdAt, true)');
  const simulation = recovery.indexOf('runMatchEngine({ mode: \'league\'');
  const commit = recovery.indexOf('const commit = await db.runTransaction');
  const commitGenerationGuard = recovery.indexOf('isMatchParticipantGenerationCurrent(latest, homeId, latestHomeData.createdAt, true)');
  assert.ok(claimGenerationGuard >= 0 && claimGenerationGuard < simulation);
  assert.ok(commit > simulation && commitGenerationGuard > commit);
  assert.match(recovery, /isMatchParticipantGenerationCurrent\(m, awayId, awayData\.createdAt, true\)/);
  assert.match(recovery, /isMatchParticipantGenerationCurrent\(latest, homeId, latestHomeData\.createdAt, true\)/);
  assert.match(recovery, /isMatchParticipantGenerationCurrent\(latest, awayId, latestAwayData\.createdAt, true\)/);
  assert.match(recovery, /tx\.get\(configRef\)/);
  assert.match(recovery, /tx\.get\(rolloverLockRef\)/);
});

test('daily settlement quarantines generation mismatches and retries only after both original generations validate', () => {
  const start = source.indexOf('export async function resolveDailyMatches()');
  const end = source.indexOf('export async function ', start + 1);
  const resolver = source.slice(start, end === -1 ? undefined : end);
  assert.match(resolver, /m\.settlementBlocked === true && m\.settlementBlockedReason !== 'MATCH_PARTICIPANT_GENERATION_CHANGED'/);
  assert.match(resolver, /current\.settlementBlockedReason !== 'MATCH_PARTICIPANT_GENERATION_CHANGED'/);
  assert.match(resolver, /isMatchParticipantGenerationCurrent\(current, blockedHomeId, blockedHomeData\.createdAt, true\)/);
  assert.match(resolver, /isMatchParticipantGenerationCurrent\(current, blockedAwayId, blockedAwayData\.createdAt, true\)/);
  assert.match(resolver, /settlementBlockedReason: FieldValue\.delete\(\)/);
  assert.match(resolver, /settlementBlockedAt: FieldValue\.delete\(\)/);
  assert.match(resolver, /generationMismatch \? \{/);
  assert.match(resolver, /settlementBlockedReason: 'MATCH_PARTICIPANT_GENERATION_CHANGED'/);
});


test('match progression and revenue receipts are bound to the exact club generation', () => {
  assert.match(resolver, /timestampToMillis\(homePlayerData\.createdAt\)/);
  assert.match(resolver, /timestampToMillis\(awayPlayerData\.createdAt\)/);
  assert.match(resolver, /isValidMatchPlayerEffectReceipt\(homeEffectSnap\.data\(\),[\s\S]*?clubCreatedAtMs: homeClubCreatedAtMs/);
  assert.match(resolver, /isValidMatchPlayerEffectReceipt\(awayEffectSnap\.data\(\),[\s\S]*?clubCreatedAtMs: awayClubCreatedAtMs/);
  assert.match(resolver, /tx\.create\(homeEffectRef!,[\s\S]*?clubCreatedAtMs: homeClubCreatedAtMs/);
  assert.match(resolver, /tx\.create\(awayEffectRef!,[\s\S]*?clubCreatedAtMs: awayClubCreatedAtMs/);
  assert.match(resolver, /isValidMatchEconomyReceipt\(economyTxSnap\.data\(\),[\s\S]*?clubCreatedAtMs: homeClubCreatedAtMs/);
  assert.match(resolver, /clubCreatedAtMs: homeClubCreatedAtMs,[\s\S]*?timestamp: FieldValue\.serverTimestamp\(\)/);
});

test('generation-conflicted progression or economy receipts quarantine the match instead of retrying it forever', () => {
  assert.match(resolver, /const receiptConflict = settlementErrorCode === 'MATCH_PLAYER_EFFECT_RECEIPT_CONFLICT'[\s\S]*?settlementErrorCode === 'MATCH_ECONOMY_RECEIPT_CONFLICT'/);
  assert.match(resolver, /receiptConflict \? \{[\s\S]*?settlementBlockedReason: settlementErrorCode/);
  assert.match(resolver, /m\.settlementBlocked === true && m\.settlementBlockedReason !== 'MATCH_PARTICIPANT_GENERATION_CHANGED'/);
});


test('targeted Season 1 recovery uses a shared fail-closed config and match eligibility policy', () => {
  const recoveryStart = source.indexOf('export async function recoverStuckSeason1MatchAction');
  const resolverStart = source.indexOf('export async function resolveDailyMatches()', recoveryStart);
  const recovery = source.slice(recoveryStart, resolverStart);
  assert.match(source, /getSeasonOneRecoveryConfigGateError/);
  assert.match(source, /getSeasonOneRecoveryMatchGateError/);
  assert.match(recovery, /getSeasonOneRecoveryConfigGateError\(config\)/);
  assert.match(recovery, /getSeasonOneRecoveryMatchGateError\(m, Date\.now\(\)\)/);
  assert.match(recovery, /getSeasonOneRecoveryConfigGateError\(latestConfig\)/);
});
