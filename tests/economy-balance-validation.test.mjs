import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readCurrencyBalance } from '../src/app/lib/currency-balance.ts';

test('club management validates every currency balance before paid actions and ledger writes', async () => {
  const source = await readFile(new URL('../src/app/actions/p2-management.ts', import.meta.url), 'utf8');
  assert.match(source, /readCurrencyBalance\(buyer\.credits\)/);
  assert.match(source, /readCurrencyBalance\(seller\.credits\)/);
  assert.match(source, /const before=readCurrencyBalance\(p\.credits\)/);
  assert.match(source, /const balanceBefore = readCurrencyBalance\(manager\[currency\]\)/);
  assert.match(source, /const balanceAfter = readCurrencyBalance\(managerUpdates\[currency\]\)/);
  assert.match(source, /const balance = readCurrencyBalance\(manager\.credits\)/);
  assert.match(source, /const balance = readCurrencyBalance\(manager\.crystals\)/);
  for (const unsafe of [
    'money(buyer.credits)',
    'money(seller.credits)',
    'money(p.credits)',
    'money(manager.credits)',
    'money(manager.crystals)',
    'money(manager[currency])',
  ]) assert.ok(!source.includes(unsafe), 'unsafe balance conversion remains: ' + unsafe);
});

test('idempotent player-care purchases reject malformed currency balances before charging', async () => {
  const source = await readFile(new URL('../src/app/actions/player-care.ts', import.meta.url), 'utf8');
  assert.match(source, /readCurrencyBalance\(profile\[currency\]\)/);
  assert.ok(!source.includes('safeNumber(profile[currency])'));
  assert.match(source, /if \(balance < cost\) throw new Error\('INSUFFICIENT_FUNDS'\)/);
});

test('strict currency balance parsing keeps legacy missing balances at zero but rejects corrupt values', async () => {
  assert.equal(readCurrencyBalance(undefined), 0);
  assert.equal(readCurrencyBalance(null), 0);
  assert.equal(readCurrencyBalance(120), 120);
  assert.equal(readCurrencyBalance('120'), 120);
  for (const corrupt of ['', ' ', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, true, {}, []]) {
    assert.throws(() => readCurrencyBalance(corrupt), /CURRENCY_BALANCE_INVALID/);
  }
});

test('association creation rejects malformed crystal balances before charging', async () => {
  const source = await readFile(new URL('../src/app/actions/associations.ts', import.meta.url), 'utf8');
  assert.match(source, /const crystals = readCurrencyBalance\(profile\.crystals\)/);
  assert.match(source, /if \(crystals < 500\) throw new Error\('INSUFFICIENT_CRYSTALS'\)/);
  assert.ok(!source.includes('Number(profile.crystals || 0)'));
});
