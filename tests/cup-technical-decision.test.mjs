import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing source section: ${startMarker}`);
  return source.slice(start, end);
}

test('a missed Pyramid Cup deadline never invents a winner or score', () => {
  const unresolved = section('async function leaveCupMatchUnresolved', 'async function repairCurrentRoundFixtures');
  assert.match(unresolved, /A deadline is an operational alert, not a sporting result/);
  assert.match(unresolved, /Never invent[\\s\\S]*?score, winner, playedAt timestamp/);
  assert.match(unresolved, /return false/);
  assert.doesNotMatch(unresolved, /tx\\.set|tx\\.update|winnerId:|scoreA:|scoreB:|technicalDecision:/);
});

test('Cup Match Core is attempted before an overdue fixture remains unresolved', () => {
  const cycle = source.slice(source.indexOf('export async function runPyramidCupCycle'));
  const resolveCore = cycle.indexOf('resolveUniversalMatchDocument');
  const deadlineCheck = cycle.indexOf('now >= nextRoundDeadline');
  const unresolvedCall = cycle.indexOf('leaveCupMatchUnresolved(db, season, round, pairing, matchCollection)');
  assert.ok(resolveCore >= 0 && deadlineCheck > resolveCore && unresolvedCall > deadlineCheck);
  assert.match(cycle, /expectedCompetition: 'pyramid-cup'/);
  assert.match(cycle, /if \\(!isMatchReportFinished\\(match\\) \\|\\| !match\\.winnerId\\)/);
});

test('Cup final uses BO3 and every earlier round uses BO1', () => {
  const start = source.indexOf('function buildCupRoundMatchData');
  const end = source.indexOf('function cupFixtureTimestampMillis', start);
  assert.ok(start >= 0 && end > start);
  const builder = source.slice(start, end);
  assert.match(builder, /const isFinal = round === ROUND_COUNT/);
  assert.match(builder, /bestOf: isFinal \\? 3 : 1/);
  assert.match(builder, /cupRoundLabel: isFinal \\? 'final'/);
  assert.match(builder, /affectsLeagueStandings: false/);
});

test('a round cannot advance until every persisted pairing has a valid winner', () => {
  const cycle = source.slice(source.indexOf('export async function runPyramidCupCycle'));
  assert.match(cycle, /if \\(!isMatchReportFinished\\(match\\) \\|\\| !match\\.winnerId\\)/);
  assert.match(cycle, /if \\(!isValidPyramidCupWinner\\(match, homeId, awayId\\)\\)/);
  assert.match(cycle, /throw new Error\\('CUP_MATCH_WINNER_INVALID'\\)/);
});
