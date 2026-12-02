import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

test('cup fixture creation and round advancement share one fenced transaction', () => {
  const start = source.indexOf('async function commitCupRoundTransition');
  const end = source.indexOf('async function commitCupRoundState', start);
  assert.ok(start >= 0 && end > start);
  const transition = source.slice(start, end);
  assert.match(transition, /db\.runTransaction\(async \(tx: any\) =>/);
  assert.match(transition, /Number\(current\.currentRound \|\| 1\) !== expectedRound/);
  assert.match(transition, /resolveCupRoundTransition\(/);
  assert.match(transition, /buildRoundPairings\(nextRound, advancingTeams\)/);
  assert.match(transition, /isPyramidCupRoundProgressionValid\(/);
  assert.match(transition, /\[roundKey\(expectedRound\)\]: mergedPairings\.map\(publicPairing\)/);
  assert.match(transition, /CUP_ROUND_ADVANCEMENT_CONFLICT/);
  assert.match(transition, /tx\.get\(entry\.dedicatedRef\)/);
  assert.match(transition, /tx\.get\(entry\.legacyRef\)/);
  assert.match(transition, /tx\.create\(entry\.dedicatedRef/);
  assert.match(transition, /\[roundKey\(nextRound\)\]: nextPairings\.map\(publicPairing\)/);
  assert.match(transition, /currentRound: nextRound/);
  assert.ok(transition.indexOf('Promise.all(entries.map') < transition.indexOf('entries.forEach'));
  assert.doesNotMatch(transition, /batch\.set\(/);
});

test('next-round creation rejects a duplicate dedicated and legacy fixture before reusing either copy', () => {
  const start = source.indexOf('async function commitCupRoundTransition');
  const end = source.indexOf('async function commitCupRoundState', start);
  assert.ok(start >= 0 && end > start);
  const transition = source.slice(start, end);
  const duplicateGuard = transition.indexOf(
    'if (snapshots[index].dedicated.exists && snapshots[index].legacy.exists)'
  );
  const fixtureSelection = transition.indexOf('const existing = snapshots[index].dedicated.exists');
  assert.ok(duplicateGuard >= 0 && fixtureSelection > duplicateGuard);
  assert.match(transition, /CUP_FIXTURE_COLLECTION_AMBIGUOUS/);
});

test('Cup publication revalidates every participant profile and frozen club generation in its transaction', () => {
  const start = source.indexOf('export async function commitPyramidCupCreation');
  const end = source.indexOf('export async function generatePyramidCup', start);
  assert.ok(start >= 0 && end > start);
  const creation = source.slice(start, end);
  assert.match(creation, /participants\.length !== TOTAL_TEAMS/);
  assert.match(creation, /tx\.get\(db\.collection\('players_v14'\)\.doc\(participantId\)\)/);
  assert.match(creation, /CUP_PARTICIPANT_PROFILE_MISSING_DURING_COMMIT/);
  assert.match(creation, /CUP_PARTICIPANT_PROFILE_GENERATION_CHANGED/);
  assert.ok(creation.indexOf('participantProfiles') < creation.indexOf('tx.create(snapshot.ref'));
});

test('cup round state commits only when the persisted round still matches the worker snapshot', () => {
  const start = source.indexOf('async function commitCupRoundState');
  const end = source.indexOf('export async function generatePyramidCup', start);
  assert.ok(start >= 0 && end > start);
  const commit = source.slice(start, end);
  assert.match(commit, /db\.runTransaction\(async \(tx: any\) =>/);
  assert.match(commit, /Number\(current\.currentRound \|\| 1\) !== expectedRound/);
  assert.match(commit, /return false/);
  assert.match(commit, /mergeCupRoundPairings\(rounds\[roundKey\(expectedRound\)\], pairings\)/);
  assert.match(commit, /mergedPairings\.some\(pairing => pairing\.status !== 'finished'\)/);
  assert.match(commit, /rounds\[roundKey\(expectedRound\)\] = mergedPairings\.map\(publicPairing\)/);
  assert.match(commit, /if \(options\.nextRound\) patch\.currentRound = options\.nextRound/);
});

test('cup waiting, advancing and final branches use the fenced state commit', () => {
  const start = source.indexOf('export async function runPyramidCupCycle');
  const cycle = source.slice(start);
  assert.match(cycle, /commitCupRoundState\(db, cup\.ref, round, pairings\)/);
  assert.match(cycle, /commitCupRoundTransition\([\s\S]*?round, pairings, nextRound, nextPairs/);
  assert.match(cycle, /completion: \{/);
  assert.doesNotMatch(cycle, /createRoundMatches\(/);
  assert.doesNotMatch(cycle, /cup\.ref\.update\(\{ rounds/);
});

test('existing next-round cup fixtures must match the complete immutable match contract', () => {
  const helperStart = source.indexOf('function cupFixtureTimestampMillis');
  const helperEnd = source.indexOf('async function commitCupRoundTransition', helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart);
  const compatibility = source.slice(helperStart, helperEnd);
  assert.match(compatibility, /isCanonicalPyramidCupMatchContract\(expected, expectedId\)/);
  assert.match(compatibility, /isCanonicalPyramidCupMatchContract\(existing, expectedId\)/);
  assert.match(compatibility, /\['id', 'type', 'cupId', 'homeId', 'awayId'\]/);
  assert.match(compatibility, /\['season', 'cupRound', 'bestOf'\]/);
  assert.match(compatibility, /\['scheduledAt', 'startTime', 'scheduledStartAt'\]/);
  assert.match(compatibility, /return \['scheduled', 'processing', 'finished', 'completed', 'resolved'\]/);
  const transitionStart = source.indexOf('async function commitCupRoundTransition');
  const transitionEnd = source.indexOf('async function commitCupRoundState', transitionStart);
  const transition = source.slice(transitionStart, transitionEnd);
  assert.match(transition, /expectedFixture: buildCupRoundMatchData|const expectedFixture = buildCupRoundMatchData/);
  assert.match(transition, /isCupRoundFixtureCompatible\(existing, entry\.expectedFixture\)/);
  assert.match(transition, /CUP_STAGE_FIXTURE_CONFLICT/);
});


test('Cup fixtures preserve and repair immutable participant generation markers', () => {
  assert.match(source, /homeClubCreatedAtMs: pairing\.home!\.clubCreatedAtMs \?\? null/);
  assert.match(source, /awayClubCreatedAtMs: pairing\.away!\.clubCreatedAtMs \?\? null/);
  assert.match(source, /participantGenerationVersion: 1/);
  assert.match(source, /function resolveCupParticipantGenerationMarker/);
  assert.match(source, /resolveCupParticipantGenerationMarker\(snapshotData, pairing\.home, season\)/);
  assert.match(source, /resolveCupParticipantGenerationMarker\(snapshotData, pairing\.away, season\)/);
  assert.match(source, /buildCupFixtureGenerationPatch\(existing, entry\.expectedFixture\)/);
  const repairStart = source.indexOf('async function repairCurrentRoundFixtures');
  const repairEnd = source.indexOf('function assertValidCupRoundPairings', repairStart);
  const repair = source.slice(repairStart, repairEnd);
  assert.match(repair, /clubCreatedAtMs/);
  assert.match(repair, /tx\.update\(existingRef, generationPatch\)/);
});

test('Cup progression rejects foreign winners and requires the final result before prize settlement', () => {
  const cycle = source.slice(source.indexOf('export async function runPyramidCupCycle'));
  assert.match(cycle, /isValidPyramidCupWinner\(match, homeId, awayId\)/);
  assert.match(cycle, /throw new Error\('CUP_MATCH_WINNER_INVALID'\)/);
  assert.match(cycle, /throw new Error\('CUP_FINAL_RESULT_INVALID'\)/);
  const finalResultCommit = cycle.indexOf('const finalRoundCommitted = await commitCupRoundState(db, cup.ref, round, pairings)');
  const championSettlement = cycle.indexOf("payCupPrize(db, season, winnerTeam, 'champion', expectedFinal)");
  assert.ok(finalResultCommit >= 0, 'the final pairing must be committed through the fenced round writer');
  assert.ok(championSettlement > finalResultCommit, 'prizes must follow the persisted final result');
  assert.ok(cycle.includes('if (!finalRoundCommitted)'), 'a stale final-round commit must stop settlement');
  assert.match(cycle, /expectedCompetition: 'pyramid-cup'/);
  assert.match(source, /if \(!id \|\| !name \|\| typeof value\.isBot !== 'boolean'/);
});
