import test from 'node:test';
import assert from 'node:assert/strict';
import { isClubGenerationCurrent, resolveClubGeneration } from '../src/app/lib/club-generation.ts';

test('club generation resolves Date, ISO strings and Firestore Timestamp representations', () => {
  const expected = Date.parse('2026-01-01T00:00:00.000Z');
  assert.equal(resolveClubGeneration(new Date(expected)), expected);
  assert.equal(resolveClubGeneration('2026-01-01T00:00:00.000Z'), expected);
  assert.equal(resolveClubGeneration({ toMillis: () => expected }), expected);
  assert.equal(resolveClubGeneration({ toDate: () => new Date(expected) }), expected);
});

test('club generation rejects missing, malformed, unsafe and throwing timestamps', () => {
  for (const value of [undefined, null, '', 'invalid', 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, {}, { toMillis: () => { throw new Error('bad'); } }]) {
    assert.equal(resolveClubGeneration(value), null);
  }
});

test('club generation comparison requires two valid equal lifetime markers', () => {
  const generation = '2026-01-01T00:00:00.000Z';
  assert.equal(isClubGenerationCurrent(generation, Date.parse(generation)), true);
  assert.equal(isClubGenerationCurrent(generation, '2026-02-01T00:00:00.000Z'), false);
  assert.equal(isClubGenerationCurrent(undefined, generation), false);
  assert.equal(isClubGenerationCurrent(generation, undefined), false);
});
