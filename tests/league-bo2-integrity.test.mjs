import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidBo2SeriesResult } from '../src/app/lib/match-result-validation.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('BO2 canonical results are only 2-0, 1-1 draw, or 0-2', () => {
  for (const [homeScore, awayScore, winnerSide] of [
    [2, 0, 'home'],
    [1, 1, 'draw'],
    [0, 2, 'away'],
  ]) {
    assert.equal(isValidBo2SeriesResult({ homeScore, awayScore, winnerSide }), true);
  }
  for (const [homeScore, awayScore, winnerSide] of [
    [0, 0, 'draw'],
    [1, 0, 'home'],
    [0, 1, 'away'],
    [2, 1, 'home'],
    [1, 2, 'away'],
    [2, 2, 'draw'],
    [2, 0, 'away'],
    [1, 1, 'home'],
  ]) {
    assert.equal(isValidBo2SeriesResult({ homeScore, awayScore, winnerSide }), false);
  }
});

test('autonomous standings rebuild rejects invalid finished BO2 reports', () => {
  const source = read('../src/app/actions/autonomous-cycle.ts');
  assert.ok(source.includes('return !isValidBo2ParticipantResult({'));
  assert.ok(source.includes('winnerId: match.winnerId'));
});

test('standings completion and rollover score extraction share the canonical BO2 validator', () => {
  const standings = read('../src/app/actions/season-rollover-standings.ts');
  const rollover = read('../src/app/actions/season-rollover.ts');
  assert.ok(standings.includes('isValidMatchSeriesResult(2, { a: homeScore, b: awayScore }, winnerSide)'));
  assert.ok(rollover.includes('if (!isValidBo2SeriesResult({'));
});

test('season recovery and rollover preflight reject partial BO2 results', () => {
  const recovery = read('../src/app/actions/season-recovery-core.ts');
  const archiveRecovery = read('../src/app/actions/season-recovery.ts');
  const preflight = read('../src/app/actions/season-rollover-preflight.ts');
  assert.ok(recovery.includes('isValidBo2SeriesResult({'));
  assert.ok(archiveRecovery.includes('isValidBo2SeriesResult({ homeScore: home, awayScore: away, winnerSide }'));
  assert.ok(preflight.includes('export function isCanonicalFinishedLeagueMatchResult('));
  assert.ok(preflight.includes('if (!isCanonicalFinishedLeagueMatchResult(m)) invalidMatches.push(match.id)'));
  assert.ok(preflight.includes('winnerId === homeId'));
  assert.ok(preflight.includes('winnerId === awayId'));
});
