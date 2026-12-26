import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../src/app/finances/page.tsx', import.meta.url), 'utf8');

test('finance dashboard uses the authenticated ledger instead of synthetic weekly values', () => {
  assert.match(page, /getMyFinanceLedgerAction/);
  assert.match(page, /buildFinanceLedgerAnalytics/);
  assert.match(page, /financeAnalytics\.netChange/);
  assert.doesNotMatch(page, /\+1\.2M/);
  assert.doesNotMatch(page, /\+12\.5%/);
  assert.doesNotMatch(page, /Optimal/);
});

test('financial reports and match revenue tabs render persisted ledger entries', () => {
  assert.match(page, /case 'reports':[\s\S]*financeAnalytics\.recentTransactions/);
  assert.match(page, /case 'match_reports':[\s\S]*financeAnalytics\.matchRevenue/);
  assert.doesNotMatch(page, /Section data is being synthesized/);
});

test('transfer budget shows balance after the current estimated payroll', () => {
  assert.match(page, /case 'budget':/);
  assert.match(page, /const nextPayroll = playerSalary \+ staffSalary/);
  assert.match(page, /const afterPayroll = credits - nextPayroll/);
});
