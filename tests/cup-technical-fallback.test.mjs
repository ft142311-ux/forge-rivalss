import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

test('Cup deadline handling is intentionally read-only and leaves unresolved fixtures pending', () => {
  const start = source.indexOf('async function leaveCupMatchUnresolved');
  const end = source.indexOf('async function repairCurrentRoundFixtures', start);
  assert.ok(start >= 0 && end > start);
  const handler = source.slice(start, end);
  assert.match(handler, /return false/);
  assert.doesNotMatch(handler, /runTransaction|tx\.set|tx\.update|winnerId:|scoreA:|scoreB:|playedAt:|technicalDecision:/);
  assert.match(handler, /The pairing remains scheduled/);
});

test('overdue fixtures remain unhealthy and cannot advance the Pyramid Cup round', () => {
  const start = source.indexOf('export async function runPyramidCupCycle');
  const cycle = source.slice(start);
  assert.match(cycle, /if \(!isMatchReportFinished\(match\) \|\| !match\.winnerId\)/);
  assert.match(cycle, /overdueUnfinished\+\+/);
  assert.match(cycle, /success: overdueUnfinished === 0 && undatedUnfinished === 0/);
  assert.match(cycle, /if \(pairings\.some\(pairing => pairing\.status !== 'finished'\)\)/);
  assert.match(cycle, /return \{ generated: false, resolved, advanced: 0, completed: false/);
});

test('Pyramid Cup final has a bounded operational deadline without an automatic result', () => {
  assert.match(source, /const deadlineDay = ROUND_DAYS\[round\] \?\? \(ROUND_DAYS\[ROUND_COUNT - 1\] \+ 1\)/);
  assert.match(source, /const nextRoundDeadline = roundDate\(seasonStart, deadlineDay\)\.getTime\(\)/);
  assert.doesNotMatch(source, /seed-based technical decision|deterministic seed tie-break/);
});
