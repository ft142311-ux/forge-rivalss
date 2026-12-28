import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidBo2SeriesResult, isValidBo2ParticipantResult } from '../src/app/lib/match-result-validation.ts';
import { getRemainingSeriesGames, isValidMatchSeriesResult, resolveBestOfFormat } from '../src/app/lib/match-series-progress.ts';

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

test('normal league settlement, targeted recovery and standings rebuild share the BO2 result validator', () => {
  const source = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
  assert.ok(source.includes("import { isValidBo2SeriesResult, isValidBo2ParticipantResult } from '@/app/lib/match-result-validation';"));
  assert.equal(source.split('isValidBo2SeriesResult(').length - 1, 2);
  assert.ok(source.includes('return !isValidBo2ParticipantResult({'));
  assert.ok(source.includes('winnerId: match.winnerId'));
  assert.doesNotMatch(source, /scoreA === scoreB/);
  assert.doesNotMatch(source, /SIMULATION_WINNER_MISSING/);
});

test('existing BO1/BO2/BO3 scores simulate only the games still required', () => {
  assert.equal(getRemainingSeriesGames(1, { a: 0, b: 0 }), 1);
  assert.equal(getRemainingSeriesGames(1, { a: 1, b: 0 }), 0);
  assert.equal(getRemainingSeriesGames(2, { a: 0, b: 0 }), 2);
  assert.equal(getRemainingSeriesGames(2, { a: 1, b: 0 }), 1);
  assert.equal(getRemainingSeriesGames(2, { a: 1, b: 1 }), 0);
  assert.equal(getRemainingSeriesGames(2, { a: 2, b: 0 }), 0);
  assert.equal(getRemainingSeriesGames(3, { a: 0, b: 0 }), 3);
  assert.equal(getRemainingSeriesGames(3, { a: 1, b: 1 }), 1);
  assert.equal(getRemainingSeriesGames(3, { a: 2, b: 0 }), 0);
  assert.equal(getRemainingSeriesGames(3, { a: 0, b: 2 }), 0);
});

test('existing series scores outside their format are rejected', () => {
  for (const [bestOf, score] of [
    [1, { a: 2, b: 0 }],
    [1, { a: 1, b: 1 }],
    [2, { a: 2, b: 1 }],
    [2, { a: 1, b: 2 }],
    [3, { a: 2, b: 2 }],
    [3, { a: 3, b: 0 }],
    [3, { a: 1, b: 3 }],
    [3, { a: -1, b: 0 }],
    [3, { a: 0.5, b: 1 }],
  ]) assert.throws(() => getRemainingSeriesGames(bestOf, score), /MATCH_SERIES_SCORE_INVALID/);
});

test('Match Engine uses the remaining-game contract instead of replaying the full format', () => {
  const source = readFileSync(new URL('../src/app/lib/match-simulation.ts', import.meta.url), 'utf8');
  assert.ok(source.includes("import { getRemainingSeriesGames, resolveBestOfFormat } from './match-series-progress';"));
  assert.ok(source.includes('const remainingGames=getRemainingSeriesGames(bestOf,{a:winsA,b:winsB});'));
  assert.ok(source.includes('for(let i=0;i<remainingGames;i++)'));
  assert.ok(source.includes('const firstGameNumber=winsA+winsB+1;'));
  assert.ok(source.includes('const gameNumber=firstGameNumber+i;'));
  assert.ok(source.includes("if(bestOf===3&&(winsA===2||winsB===2))break;"));
});

test('only an omitted series format defaults to BO2; invalid runtime values fail closed', () => {
  assert.equal(resolveBestOfFormat(undefined), 2);
  assert.equal(resolveBestOfFormat(1), 1);
  assert.equal(resolveBestOfFormat(2), 2);
  assert.equal(resolveBestOfFormat(3), 3);
  for (const invalid of [null, 0, 4, -1, '2', 'BO3', true, {}]) {
    assert.throws(() => resolveBestOfFormat(invalid), /MATCH_SERIES_FORMAT_INVALID/);
  }
  assert.throws(() => getRemainingSeriesGames(4, { a: 0, b: 0 }), /MATCH_SERIES_FORMAT_INVALID/);
});

test('simulation boundary uses strict best-of format resolution', () => {
  const source = readFileSync(new URL('../src/app/lib/match-simulation.ts', import.meta.url), 'utf8');
  assert.ok(source.includes('resolveBestOfFormat(input.bestOf)'));
  assert.doesNotMatch(source, /requestedBestOf === 1 \|\| requestedBestOf === 3 \? requestedBestOf : 2/);
});

test('universal match resolver does not coerce malformed stored formats into BO2', () => {
  const source = readFileSync(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8');
  assert.ok(source.includes("import { isValidMatchSeriesResult, resolveBestOfFormat } from '@/app/lib/match-series-progress';"));
  assert.ok(source.includes('bestOf,\n    });'));
  assert.ok(source.includes('isValidMatchSeriesResult(bestOf, { a: scoreA, b: scoreB }, simulation.winnerSide)'));
  assert.ok(source.includes("throw new Error('SIMULATION_RESULT_INVALID')"));
  assert.ok(source.includes("if (simulation.winnerSide !== 'draw' && !winnerId) throw new Error('SIMULATION_WINNER_MISSING')"));
  assert.doesNotMatch(source, /Number\(match\.bestOf\) === 1 \? 1 : Number\(match\.bestOf\) === 3 \? 3 : 2/);
});

test('shared series result contract validates BO1, BO2 and BO3 outcomes and winner metadata', () => {
  const valid = [
    [1, { a: 1, b: 0 }, 'home'],
    [1, { a: 0, b: 1 }, 'away'],
    [2, { a: 1, b: 1 }, 'draw'],
    [2, { a: 2, b: 0 }, 'home'],
    [2, { a: 0, b: 2 }, 'away'],
    [3, { a: 2, b: 0 }, 'home'],
    [3, { a: 2, b: 1 }, 'home'],
    [3, { a: 0, b: 2 }, 'away'],
    [3, { a: 1, b: 2 }, 'away'],
  ];
  for (const [bestOf, score, winner] of valid) assert.equal(isValidMatchSeriesResult(bestOf, score, winner), true);

  const invalid = [
    [1, { a: 0, b: 0 }, 'draw'],
    [1, { a: 1, b: 1 }, 'draw'],
    [1, { a: 1, b: 0 }, 'away'],
    [2, { a: 0, b: 0 }, 'draw'],
    [2, { a: 1, b: 0 }, 'home'],
    [2, { a: 1, b: 1 }, 'home'],
    [2, { a: 2, b: 0 }, 'away'],
    [3, { a: 1, b: 1 }, 'draw'],
    [3, { a: 2, b: 2 }, 'draw'],
    [3, { a: 3, b: 0 }, 'home'],
    [3, { a: 1, b: 2 }, 'home'],
    [3, { a: -1, b: 2 }, 'away'],
    [3, { a: 1.5, b: 1.5 }, 'draw'],
  ];
  for (const [bestOf, score, winner] of invalid) assert.equal(isValidMatchSeriesResult(bestOf, score, winner), false);
});

test('universal resolver validates completed series before writing the match report', () => {
  const source = readFileSync(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8');
  const validate = source.indexOf('isValidMatchSeriesResult(bestOf, { a: scoreA, b: scoreB }, simulation.winnerSide)');
  const report = source.indexOf('const report: Record<string, any> = {');
  assert.ok(validate >= 0 && report > validate);
  assert.ok(source.includes('simulation.bestOf !== bestOf'));
});

test('universal resolver refuses report-only resolution for ordinary league fixtures', () => {
  const source = readFileSync(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8');
  assert.ok(source.includes("if (collectionName === 'matches_v2' && matchType === 'league' && !options?.rolloverLock)"));
  assert.ok(source.includes("throw new Error('LEAGUE_MATCH_REQUIRES_AUTONOMOUS_SETTLEMENT')"));
  assert.ok(source.includes('options?.rolloverLock'));
});

test('persisted BO2 standings results must agree with participant winner identity', () => {
  const base = { homeScore: 2, awayScore: 0, homeId: 'home', awayId: 'away' };
  assert.equal(isValidBo2ParticipantResult({ ...base, winnerId: 'home' }), true);
  assert.equal(isValidBo2ParticipantResult({ ...base, winnerId: 'away' }), false);
  assert.equal(isValidBo2ParticipantResult({ ...base, winnerId: 'foreign' }), false);
  assert.equal(isValidBo2ParticipantResult({ ...base, winnerId: null }), true);
  assert.equal(isValidBo2ParticipantResult({ ...base, homeScore: 1, awayScore: 1, winnerId: 'home' }), false);
  assert.equal(isValidBo2ParticipantResult({ ...base, homeId: 'same', awayId: 'same' }), false);
});
