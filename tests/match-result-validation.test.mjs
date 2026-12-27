import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidBo2SeriesResult } from '../src/app/lib/match-result-validation.ts';

test('BO2 accepts a valid 1-1 draw and both decisive series outcomes', () => {
  assert.equal(isValidBo2SeriesResult({ homeScore: 1, awayScore: 1, winnerSide: 'draw' }), true);
  assert.equal(isValidBo2SeriesResult({ homeScore: 2, awayScore: 0, winnerSide: 'home' }), true);
  assert.equal(isValidBo2SeriesResult({ homeScore: 0, awayScore: 2, winnerSide: 'away' }), true);
});

test('BO2 rejects incomplete, impossible and contradictory series results', () => {
  for (const result of [
    { homeScore: 0, awayScore: 0, winnerSide: 'draw' },
    { homeScore: 1, awayScore: 0, winnerSide: 'home' },
    { homeScore: 2, awayScore: 1, winnerSide: 'home' },
    { homeScore: 1, awayScore: 1, winnerSide: 'home' },
    { homeScore: 2, awayScore: 0, winnerSide: 'away' },
    { homeScore: 3, awayScore: 0, winnerSide: 'home' },
    { homeScore: 1.5, awayScore: 0.5, winnerSide: 'home' },
  ]) assert.equal(isValidBo2SeriesResult(result), false);
});

test('both normal league settlement and targeted recovery use the same BO2 result validator', () => {
  const source = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
  assert.match(source, /import \\{ isValidBo2SeriesResult \\} from '@\\/app\\/lib\\/match-result-validation'/);
  assert.equal((source.match(/isValidBo2SeriesResult\\(/g) || []).length, 2);
  assert.doesNotMatch(source, /scoreA === scoreB/);
  assert.doesNotMatch(source, /SIMULATION_WINNER_MISSING/);
});
