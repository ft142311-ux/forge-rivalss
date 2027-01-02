import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/economy.ts', import.meta.url), 'utf8');
const shopSource = readFileSync(new URL('../src/app/actions/shop.ts', import.meta.url), 'utf8');

test('daily reward validates both stored currency balances and safe resulting balances', () => {
  assert.match(source, /function readCurrencyBalance\\(value: unknown\\)/);
  assert.match(source, /typeof value !== 'number' && typeof value !== 'string'/);
  assert.match(source, /typeof value === 'string' && value\\.trim\\(\\)\\.length === 0/);
  assert.match(source, /!Number\\.isSafeInteger\\(balance\\) \\|\\| balance < 0/);
  assert.match(source, /const creditsBefore = readCurrencyBalance\\(p\\.credits\\)/);
  assert.match(source, /const crystalsBefore = readCurrencyBalance\\(p\\.crystals\\)/);
  assert.match(source, /!Number\\.isSafeInteger\\(creditsAfter\\) \\|\\| !Number\\.isSafeInteger\\(crystalsAfter\\)/);
});

test('premium shop purchase rejects malformed crystal balances before charging', () => {
  const start = shopSource.indexOf('export async function purchasePremiumShopAction');
  const end = shopSource.indexOf('export async function purchaseDiamondPackAction', start);
  assert.ok(start >= 0 && end > start, 'premium purchase action must exist in the shop module');
  const action = shopSource.slice(start, end);
  assert.match(action, /const crystals = readCurrencyBalance\\(data\\.crystals\\)/);
  assert.ok(action.indexOf('readCurrencyBalance(data.crystals)') < action.indexOf('t.update(ref'));
});
