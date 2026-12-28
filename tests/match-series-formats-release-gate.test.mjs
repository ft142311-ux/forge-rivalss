import test from 'node:test';
import assert from 'node:assert/strict';

test('BO1, BO2 and BO3 series stop at their exact terminal score and reject impossible states', async () => {
  const { getRemainingSeriesGames, isValidMatchSeriesResult, resolveBestOfFormat } =
    await import('../src/app/lib/match-series-progress.ts');

  assert.equal(resolveBestOfFormat(1), 1);
  assert.equal(resolveBestOfFormat(2), 2);
  assert.equal(resolveBestOfFormat(3), 3);
  assert.equal(resolveBestOfFormat(undefined), 2);
  assert.throws(() => resolveBestOfFormat(5), /MATCH_SERIES_FORMAT_INVALID/);

  assert.equal(getRemainingSeriesGames(1, { a: 0, b: 0 }), 1);
  assert.equal(getRemainingSeriesGames(1, { a: 1, b: 0 }), 0);
  assert.equal(getRemainingSeriesGames(2, { a: 1, b: 0 }), 1);
  assert.equal(getRemainingSeriesGames(2, { a: 1, b: 1 }), 0);
  assert.equal(getRemainingSeriesGames(3, { a: 1, b: 0 }), 2);
  assert.equal(getRemainingSeriesGames(3, { a: 2, b: 0 }), 0);
  assert.equal(getRemainingSeriesGames(3, { a: 1, b: 1 }), 1);
  assert.throws(() => getRemainingSeriesGames(3, { a: 2, b: 2 }), /MATCH_SERIES_SCORE_INVALID/);
  assert.throws(() => getRemainingSeriesGames(1, { a: 1, b: 1 }), /MATCH_SERIES_SCORE_INVALID/);

  assert.equal(isValidMatchSeriesResult(1, { a: 1, b: 0 }, 'home'), true);
  assert.equal(isValidMatchSeriesResult(2, { a: 1, b: 1 }, 'draw'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 1 }, 'home'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 0 }, 'home'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 1, b: 1 }, 'draw'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 2 }, 'draw'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 0, b: 1 }, 'away'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 0, b: 2 }, 'away'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 1, b: 2 }, 'away'), true);
  assert.equal(isValidMatchSeriesResult(3, { a: 3, b: 0 }, 'home'), false);
  assert.equal(isValidMatchSeriesResult(3, { a: 2, b: 1 }, 'away'), false);
  assert.throws(() => getRemainingSeriesGames(3, { a: -1, b: 0 }), /MATCH_SERIES_SCORE_INVALID/);
  assert.throws(() => getRemainingSeriesGames(3, { a: 3, b: 0 }), /MATCH_SERIES_SCORE_INVALID/);
});
