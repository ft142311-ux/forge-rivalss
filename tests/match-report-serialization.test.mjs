import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { serializeMatchReportValue } from '../src/app/lib/match-report-serialization.ts';

test('match report serialization converts valid Date and Firestore Timestamp values', () => {
  const serialized = serializeMatchReportValue({
    kickoff: new Date('2026-12-02T18:00:00.000Z'),
    nested: {
      resolvedAt: {
        toDate: () => new Date('2026-12-02T18:05:00.000Z'),
      },
    },
  });

  assert.deepEqual(serialized, {
    kickoff: '2026-12-02T18:00:00.000Z',
    nested: { resolvedAt: '2026-12-02T18:05:00.000Z' },
  });
});

test('malformed Date and throwing Firestore Timestamp values do not break the report', () => {
  const serialized = serializeMatchReportValue({
    invalidDate: new Date(Number.NaN),
    invalidTimestamp: { toDate: () => { throw new RangeError('invalid timestamp'); } },
    invalidDateResult: { toDate: () => new Date(Number.NaN) },
    validFallback: new Date('2026-12-02T18:10:00.000Z'),
  });

  assert.deepEqual(serialized, {
    invalidDate: null,
    invalidTimestamp: null,
    invalidDateResult: null,
    validFallback: '2026-12-02T18:10:00.000Z',
  });
});

test('match report serialization recursively preserves arrays and ordinary values', () => {
  const input = {
    games: [
      { playedAt: new Date('2026-12-02T18:00:00.000Z'), score: 2 },
      { playedAt: { toDate: () => { throw new Error('bad timestamp'); } }, score: 1 },
    ],
    winner: 'club-1',
    isFinished: true,
  };

  assert.deepEqual(serializeMatchReportValue(input), {
    games: [
      { playedAt: '2026-12-02T18:00:00.000Z', score: 2 },
      { playedAt: null, score: 1 },
    ],
    winner: 'club-1',
    isFinished: true,
  });
});

test('the authenticated report action uses the resilient serializer', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  assert.ok(action.includes("import { serializeMatchReportValue } from '@/app/lib/match-report-serialization';"));
  assert.ok(action.includes('match: serializeMatchReportValue(selected.match)'));
  assert.doesNotMatch(action, /function serializeMatchReport\(/);
});
