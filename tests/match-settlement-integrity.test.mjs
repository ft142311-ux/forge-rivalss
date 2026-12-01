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
  assert.ok(resolver.includes('tx.set(homeEffectRef!'));
  assert.ok(resolver.includes('tx.set(awayEffectRef!'));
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
  const profileRead = autonomous.indexOf('const [homeSnap, awaySnap, homeEffectSnap');
  const generationGuard = autonomous.indexOf("throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED')");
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
