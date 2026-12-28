import test from 'node:test';
import assert from 'node:assert/strict';
import { isCanonicalFinishedLeagueMatchResult } from '../src/app/actions/season-rollover-preflight.ts';

test('rollover preflight accepts only finished canonical BO2 scores', () => {
  for (const [homeScore, awayScore] of [[2, 0], [1, 1], [0, 2]]) {
    assert.equal(isCanonicalFinishedLeagueMatchResult({
      status: 'finished', isFinished: true, homeScore, awayScore,
      homeId: 'home', awayId: 'away',
    }), true);
  }
  for (const [homeScore, awayScore] of [[0, 0], [1, 0], [0, 1], [2, 1], [1, 2], [2, 2]]) {
    assert.equal(isCanonicalFinishedLeagueMatchResult({
      status: 'finished', isFinished: true, homeScore, awayScore,
      homeId: 'home', awayId: 'away',
    }), false, `${homeScore}-${awayScore}`);
  }
});

test('rollover preflight rejects stale or contradictory winner metadata', () => {
  const base = { status: 'finished', isFinished: true, homeScore: 2, awayScore: 0, homeId: 'home', awayId: 'away' };
  assert.equal(isCanonicalFinishedLeagueMatchResult({ ...base, winnerId: 'home' }), true);
  assert.equal(isCanonicalFinishedLeagueMatchResult({ ...base, winnerId: 'away' }), false);
  assert.equal(isCanonicalFinishedLeagueMatchResult({ ...base, winnerId: 'foreign' }), false);
  assert.equal(isCanonicalFinishedLeagueMatchResult({ ...base, winnerId: 'home', status: 'scheduled', isFinished: false }), false);
  assert.equal(isCanonicalFinishedLeagueMatchResult({ ...base, homeScore: 1, awayScore: 1, winnerId: 'home' }), false);
  assert.equal(isCanonicalFinishedLeagueMatchResult({ ...base, status: 'completed', isFinished: false }), true);
});
