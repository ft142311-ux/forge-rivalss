import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const cycle = readFileSync(new URL('../src/app/actions/foundation-cycle.ts', import.meta.url), 'utf8');
const route = readFileSync(new URL('../src/app/api/cron/daily-settlement/route.ts', import.meta.url), 'utf8');
const legacyMatchEngine = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');

test('daily payroll paginates every manager by stable document ID', () => {
  assert.match(cycle, /const pageSize = 200;/);
  assert.match(cycle, /managers\.orderBy\(FieldPath\.documentId\(\)\)\.limit\(pageSize\)/);
  assert.match(cycle, /if \(cursor\) query = query\.startAfter\(cursor\);/);
  assert.match(cycle, /cursor = page\.docs\[page\.docs\.length - 1\];/);
  assert.match(cycle, /if \(page\.size < pageSize\) break;/);
});

test('daily payroll includes player and staff salaries and uses matching idempotency receipts', () => {
  assert.ok(cycle.includes('calculateDailyPlayerSalary(players)'));
  assert.ok(cycle.includes('readFoundationStaff(data.staff)'));
  assert.ok(cycle.includes('readFoundationStaffSalary(member.salary)'));
  assert.ok(cycle.includes('const totalDue = grossPlayerSalary + staffSalary'));
  assert.ok(cycle.includes('foundation_salary_${ref.id}_${periodKey}'));
  assert.ok(cycle.includes('t.create(cycleRef'));
  assert.ok(cycle.includes('t.create(txRef'));
  assert.ok(cycle.includes('assertFoundationDailyPayrollLedger(cycleRecord, payrollRecord, ref.id, periodKey)'));
  assert.ok(cycle.includes("type: 'DAILY_SALARY'"));
});

test('daily settlement cron endpoint executes both match settlement and Foundation daily cycle', () => {
  assert.ok(route.includes('resolveDailyMatches()'));
  assert.ok(route.includes("runFoundationDailyCycle(process.env.CRON_SECRET || '')"));
  assert.ok(route.includes('isCronAuthorized(request)'));
});

test('obsolete weekly player-only payroll sweep is not retained in the match engine', () => {
  assert.doesNotMatch(legacyMatchEngine, /processDueSalaries|SALARY_PERIOD_MS|SALARY_CLUB_SHARE/);
});
