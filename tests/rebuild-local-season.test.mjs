import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRebuildSeasonStart } from '../scripts/rebuild-config-helper.cjs';

test('fresh local world schedules its first kickoff at the next 15:00 UTC', () => {
  const now = new Date('2026-12-13T10:00:00.000Z');
  const start = resolveRebuildSeasonStart({}, now, true);
  assert.ok(start.getTime() > now.getTime());
  assert.equal(start.toISOString(), '2026-12-13T15:00:00.000Z');
});

test('fresh local world moves a missed kickoff to the following day', () => {
  const now = new Date('2026-12-13T16:00:00.000Z');
  const start = resolveRebuildSeasonStart({}, now, true);
  assert.ok(start.getTime() > now.getTime());
  assert.equal(start.toISOString(), '2026-12-14T15:00:00.000Z');
});

test('normal rebuild preserves the configured season start', () => {
  const configured = '2026-09-21T15:00:00.000Z';
  const start = resolveRebuildSeasonStart({ seasonStart: configured }, new Date('2026-12-13T10:00:00.000Z'), false);
  assert.equal(start.toISOString(), configured);
});
