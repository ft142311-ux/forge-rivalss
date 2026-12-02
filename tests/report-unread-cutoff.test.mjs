import test from 'node:test';
import assert from 'node:assert/strict';
import { getReportTimestamp, resolveReportUnreadCutoff } from '../src/app/lib/report-unread-cutoff.ts';

test('unread cutoff keeps a valid stored baseline but clamps a future browser timestamp', () => {
  assert.equal(resolveReportUnreadCutoff('1000', 2000), 1000);
  assert.equal(resolveReportUnreadCutoff('3000', 2000), 2000);
  assert.equal(resolveReportUnreadCutoff('invalid', 2000), 2000);
  assert.equal(resolveReportUnreadCutoff(0, 2000), 2000);
});

test('report timestamp uses the first canonical completion timestamp and fails closed when absent', () => {
  assert.equal(getReportTimestamp({
    resolvedAt: new Date('2026-02-02T00:00:00.000Z'),
    playedAt: new Date('2026-02-01T00:00:00.000Z'),
  }), Date.parse('2026-02-02T00:00:00.000Z'));
  assert.equal(getReportTimestamp({}), 0);
});

test('malformed higher-priority report timestamps fall back to the next valid completion timestamp', () => {
  const playedAt = Date.parse('2026-02-03T00:00:00.000Z');
  assert.equal(getReportTimestamp({
    resolvedAt: 'not-a-date',
    playedAt: new Date(playedAt),
    finishedAt: new Date(playedAt - 1000),
  }), playedAt);
  assert.equal(getReportTimestamp({
    resolvedAt: { toMillis() { throw new Error('malformed timestamp'); } },
    playedAt: new Date(playedAt),
  }), playedAt);
  assert.equal(getReportTimestamp({
    resolvedAt: 0,
    playedAt: new Date(playedAt),
  }), playedAt);
});
