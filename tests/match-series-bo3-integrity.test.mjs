import test from 'node:test';
import assert from 'node:assert/strict';
import { getRemainingSeriesGames, isValidMatchSeriesResult, resolveBestOfFormat } from '../src/app/lib/match-series-progress.ts';

test('BO3 accepts only decisive 2-0 or 2-1 series and rejects unfinished or impossible scores', () => {
  assert.equal(resolveBestOfFormat(3), 3);
  assert.equal(getRemainingSeriesGames(3, { a: 0, b: 0 }), 3);
  assert.equal(getRemainingSeriesGames(3, { a: 1, b: 0 }), 2);
  assert.equal(getRemainingSeriesGames(3, { a: 1, b: 1 }), 1);
  assert.equal(getRemainingSeriesGames(3, { a: 2, b: 0 }), 0);
  assert.equal(getRemainingSeriesGames(3, { a: 1, b: 2 }), 0);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 0 }, 'home'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 1 }, 'home'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 0, b: 2 }, 'away'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 1, b: 2 }, 'away'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 1, b: 1 }, 'draw'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 2 }, 'draw'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 3, b: 0 }, 'home'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 1 }, 'away'), false);
  assert.throws(() => getRemainingSeriesGames(3, { a: 2, b: 2 }), /MATCH_SERIES_SCORE_INVALID/);
  assert.throws(() => getRemainingSeriesGames(3, { a: -1, b: 0 }), /MATCH_SERIES_SCORE_INVALID/);
  assert.throws(() => resolveBestOfFormat('BO3'), /MATCH_SERIES_FORMAT_INVALID/);
});
