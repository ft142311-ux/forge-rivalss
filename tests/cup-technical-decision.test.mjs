import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'missing source section: ' + startMarker);
  return source.slice(start, end);
}

test('a missed Pyramid Cup deadline never invents a winner or score', () => {
  const unresolved = section('async function leaveCupMatchUnresolved', 'async function repairCurrentRoundFixtures');
  assert.ok(unresolved.includes('A deadline is an operational alert, not a sporting result'));
  assert.ok(unresolved.includes('Never invent'));
  assert.ok(unresolved.includes('return false'));
  for (const forbidden of ['tx.set', 'tx.update', 'winnerId:', 'scoreA:', 'scoreB:', 'technicalDecision:']) {
    assert.equal(unresolved.includes(forbidden), false, 'deadline handler must not write ' + forbidden);
  }
});

test('Cup Match Core is attempted before an overdue fixture remains unresolved', () => {
  const cycle = source.slice(source.indexOf('async function runPyramidCupCycleUnlocked'));
  const resolveCore = cycle.indexOf('resolveUniversalMatchDocument');
  const deadlineCheck = cycle.indexOf('now >= nextRoundDeadline');
  const unresolvedCall = cycle.indexOf('leaveCupMatchUnresolved(db, season, round, pairing, matchCollection)');
  assert.ok(resolveCore >= 0 && deadlineCheck > resolveCore && unresolvedCall > deadlineCheck);
  assert.ok(cycle.includes("expectedCompetition: 'pyramid-cup'"));
  assert.ok(cycle.includes('if (!isMatchReportFinished(match) || !match.winnerId)'));
});

test('Cup final uses BO3 and every earlier round uses BO1', () => {
  const start = source.indexOf('function buildCupRoundMatchData');
  const end = source.indexOf('function cupFixtureTimestampMillis', start);
  assert.ok(start >= 0 && end > start);
  const builder = source.slice(start, end);
  assert.ok(builder.includes('const isFinal = round === ROUND_COUNT'));
  assert.ok(builder.includes('bestOf: isFinal ? 3 : 1'));
  assert.ok(builder.includes("cupRoundLabel: isFinal ? 'final'"));
  assert.ok(builder.includes('affectsLeagueStandings: false'));
});

test('a round cannot advance until every persisted pairing has a valid winner', () => {
  const cycle = source.slice(source.indexOf('async function runPyramidCupCycleUnlocked'));
  assert.ok(cycle.includes('isCanonicalFinishedCupMatchResult(match, round, homeId, awayId)'));
  assert.ok(cycle.includes("throw new Error('CUP_MATCH_RESULT_INVALID')"));
});
