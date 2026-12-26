import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFinanceLedgerAnalytics } from '../src/app/lib/finance-ledger-utils.ts';

const now = Date.parse('2026-11-29T00:00:00.000Z');
const at = (hoursAgo) => new Date(now - hoursAgo * 60 * 60 * 1000).toISOString();

test('weekly finance analytics aggregates real credit inflows and outflows by Moscow day', () => {
  const result = buildFinanceLedgerAnalytics([
    { id: 'sale', amount: 1000, currency: 'credits', type: 'MATCH_REVENUE', description: 'Match', timestamp: at(2) },
    { id: 'salary', amount: -300, currency: 'credits', type: 'PLAYER_SALARY', description: 'Payroll', timestamp: at(3) },
    { id: 'crystals', amount: 50, currency: 'crystals', type: 'DAILY_REWARD', timestamp: at(2) },
    { id: 'old', amount: 9999, currency: 'credits', type: 'MATCH_REVENUE', timestamp: at(200) },
  ], now);

  assert.equal(result.income, 1000);
  assert.equal(result.expenses, 300);
  assert.equal(result.netChange, 700);
  assert.equal(result.transactionCount, 2);
  assert.equal(result.matchRevenue.length, 1);
  assert.equal(result.matchRevenue[0].id, 'sale');
  assert.equal(result.recentTransactions.some(row => row.id === 'old'), false);
  assert.equal(result.chartData.length, 7);
  assert.equal(result.hasActivity, true);
  assert.equal(result.chartData.reduce((sum, day) => sum + day.netChange, 0), 700);
});

test('finance analytics rejects malformed rows and future-dated ledger entries', () => {
  const result = buildFinanceLedgerAnalytics([
    { id: 'fraction', amount: 1.5, currency: 'credits', type: 'BAD', timestamp: at(1) },
    { id: 'unknown-currency', amount: 500, currency: 'diamonds', type: 'BAD', timestamp: at(1) },
    { id: 'missing-date', amount: 500, currency: 'credits', type: 'BAD' },
    { id: 'future', amount: 500, currency: 'credits', type: 'BAD', timestamp: new Date(now + 60 * 60 * 1000).toISOString() },
  ], now);

  assert.equal(result.transactionCount, 0);
  assert.equal(result.income, 0);
  assert.equal(result.expenses, 0);
  assert.equal(result.hasActivity, false);
  assert.equal(result.chartData.every(day => day.netChange === 0), true);
});

test('negative cashflow remains negative instead of being presented as profit', () => {
  const result = buildFinanceLedgerAnalytics([
    { id: 'expense', amount: -900, currency: 'credits', type: 'STAFF_SALARY', timestamp: at(1) },
    { id: 'income', amount: 100, currency: 'credits', type: 'MATCH_REVENUE', timestamp: at(2) },
  ], now);

  assert.equal(result.netChange, -800);
  assert.equal(result.expenses, 900);
  assert.equal(result.income, 100);
});

test('Moscow midnight separates transactions into different game days', () => {
  const result = buildFinanceLedgerAnalytics([
    { id: 'before-midnight', amount: 10, currency: 'credits', type: 'MATCH_REVENUE', timestamp: '2026-11-28T20:30:00.000Z' },
    { id: 'after-midnight', amount: 20, currency: 'credits', type: 'MATCH_REVENUE', timestamp: '2026-11-28T21:30:00.000Z' },
  ], Date.parse('2026-11-29T12:00:00.000Z'));

  const nonZero = result.chartData.filter(day => day.netChange !== 0);
  assert.deepEqual(nonZero.map(day => [day.day, day.netChange]), [['11-28', 10], ['11-29', 20]]);
});

test('recent transactions are sorted newest first and match revenue is isolated', () => {
  const result = buildFinanceLedgerAnalytics([
    { id: 'older', amount: 100, currency: 'credits', type: 'MATCH_REVENUE', timestamp: at(5) },
    { id: 'newer', amount: -50, currency: 'credits', type: 'TRANSFER_FEE', timestamp: at(1) },
  ], now);

  assert.deepEqual(result.recentTransactions.map(row => row.id), ['newer', 'older']);
  assert.deepEqual(result.matchRevenue.map(row => row.id), ['older']);
});
