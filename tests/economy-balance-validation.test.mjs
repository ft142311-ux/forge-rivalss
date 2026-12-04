import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('club management validates every currency balance before paid actions and ledger writes', async () => {
  const source = await readFile(new URL('../src/app/actions/p2-management.ts', import.meta.url), 'utf8');
  assert.match(source, /function readCurrencyBalance\(value: unknown\): number/);
  assert.match(source, /!Number\.isSafeInteger\(balance\) \|\| balance < 0/);
  assert.match(source, /typeof value !== 'number' && typeof value !== 'string'/);
  assert.match(source, /typeof value === 'string' && value\.trim\(\)\.length === 0/);
  assert.match(source, /const before=readCurrencyBalance\(p\.credits\)/);
  assert.match(source, /const balanceBefore = readCurrencyBalance\(manager\[currency\]\)/);
  assert.match(source, /const balanceAfter = readCurrencyBalance\(managerUpdates\[currency\]\)/);
  assert.match(source, /const balance = readCurrencyBalance\(manager\.credits\)/);
  assert.match(source, /const balance = readCurrencyBalance\(manager\.crystals\)/);
  for (const unsafe of [
    'money(p.credits)',
    'money(manager.credits)',
    'money(manager.crystals)',
    'money(manager[currency])',
  ]) assert.ok(!source.includes(unsafe), 'unsafe balance conversion remains: ' + unsafe);
});

test('idempotent player-care purchases reject malformed currency balances before charging', async () => {
  const source = await readFile(new URL('../src/app/actions/player-care.ts', import.meta.url), 'utf8');
  assert.match(source, /function readCurrencyBalance\(value: unknown\): number/);
  assert.match(source, /!Number\.isSafeInteger\(balance\) \|\| balance < 0/);
  assert.match(source, /const balance = readCurrencyBalance\(profile\[currency\]\)/);
  assert.ok(!source.includes('safeNumber(profile[currency])'));
  assert.match(source, /if \(balance < cost\) throw new Error\('INSUFFICIENT_FUNDS'\)/);
});

test('strict currency balance parsing keeps legacy missing balances at zero but rejects corrupt values', async () => {
  const [management, care] = await Promise.all([
    readFile(new URL('../src/app/actions/p2-management.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/player-care.ts', import.meta.url), 'utf8'),
  ]);
  for (const source of [management, care]) {
    assert.match(source, /if \(value === undefined \|\| value === null\) return 0/);
    assert.match(source, /Number\.isSafeInteger\(balance\)/);
    assert.match(source, /balance < 0/);
  }
});


test('association creation rejects malformed crystal balances before charging', async () => {
  const source = await readFile(new URL('../src/app/actions/associations.ts', import.meta.url), 'utf8');
  assert.match(source, /function readCurrencyBalance\(value: unknown\): number/);
  assert.match(source, /!Number\.isSafeInteger\(balance\) \|\| balance < 0/);
  assert.match(source, /const crystals = readCurrencyBalance\(profile\.crystals\)/);
  assert.match(source, /if \(crystals < 500\) throw new Error\('INSUFFICIENT_CRYSTALS'\)/);
  assert.ok(!source.includes('Number(profile.crystals || 0)'));
});
