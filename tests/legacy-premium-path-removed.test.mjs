import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
const economy = readFileSync(new URL('../src/app/actions/economy.ts', import.meta.url), 'utf8');
const shop = readFileSync(new URL('../src/app/actions/shop.ts', import.meta.url), 'utf8');

test('GameState does not expose the legacy non-idempotent premium purchase path', () => {
  assert.doesNotMatch(store, /purchasePremiumAction|purchasePremium\\s*:/);
  assert.doesNotMatch(store, /const\\s+purchasePremium\\s*=/);
  assert.doesNotMatch(economy, /export async function purchasePremiumAction/);
});

test('premium purchases remain available only through the receipt-backed Shop action', () => {
  assert.match(shop, /export async function purchasePremiumShopAction/);
  assert.match(shop, /shop_operation_receipts/);
  assert.match(shop, /operationId/);
  assert.match(shop, /IDEMPOTENCY_KEY_REUSED/);
  assert.match(shop, /t\\.create\\(receiptRef/);
});
