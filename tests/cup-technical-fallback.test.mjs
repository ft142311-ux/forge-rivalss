import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

test('Cup deadline handling is intentionally read-only and leaves unresolved fixtures pending', () => {
  const start = source.indexOf('async function leaveCupMatchUnresolved');
  const end = source.indexOf('async function repairCurrentRoundFixtures', start);
  assert.ok(start >= 0 && end > start);
  const handler = source.slice(start, end);
  assert.ok(handler.includes('return false'));
  for (const forbidden of ['runTransaction', 'tx.set', 'tx.update', 'winnerId:', 'scoreA:', 'scoreB:', 'playedAt:', 'technicalDecision:']) {
    assert.equal(handler.includes(forbidden), false, 'deadline handler must not contain ' + forbidden);
  }
  assert.ok(handler.includes('The pairing remains scheduled'));
});

test('overdue fixtures remain unhealthy and scheduled pairings block advancement', () => {
  const start = source.indexOf('async function runPyramidCupCycleUnlocked');
  const cycle = source.slice(start);
  assert.ok(cycle.includes('overdueUnfinished++'));
  assert.ok(cycle.includes('success: overdueUnfinished === 0 && undatedUnfinished === 0'));
  assert.ok(cycle.includes("p.status === 'scheduled'"));
  assert.ok(cycle.includes('advanced: 0'));
});

test('Pyramid Cup final has a bounded operational deadline without an automatic result', () => {
  assert.ok(source.includes('const deadlineDay = ROUND_DAYS[round] ?? (ROUND_DAYS[ROUND_COUNT - 1] + 1)'));
  assert.ok(source.includes('const nextRoundDeadline = roundDate(seasonStart, deadlineDay).getTime()'));
  const start = source.indexOf('async function leaveCupMatchUnresolved');
  const end = source.indexOf('async function repairCurrentRoundFixtures', start);
  assert.ok(start >= 0 && end > start);
  const handler = source.slice(start, end);
  assert.ok(handler.includes('return false'));
  assert.doesNotMatch(handler, /winnerId:|scoreA:|scoreB:|playedAt:|technicalDecision:/);
});
