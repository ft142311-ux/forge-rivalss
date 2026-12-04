import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const action = readFileSync(new URL('../src/app/actions/economy.ts', import.meta.url), 'utf8');

test('legacy premium purchase activates the entitlement in the same transaction as the debit', () => {
  const start = action.indexOf('export async function purchasePremiumAction');
  assert.notEqual(start, -1);
  const purchase = action.slice(start);
  assert.match(purchase, /const currentUntil = player\.isPremium === true \? readTimestampMillis\(player\.premiumUntil\) : 0/);
  assert.match(purchase, /crystals: crystals - cost,[\s\S]*isPremium: true,[\s\S]*premiumUntil,/);
  assert.match(purchase, /const extensionBase = currentUntil > now \? currentUntil : now/);
  assert.match(purchase, /extensionBase \+ 30 \* 24 \* 60 \* 60 \* 1000/);
  assert.match(purchase, /balanceBefore: crystals,[\s\S]*balanceAfter: crystals - cost/);
  assert.match(purchase, /db\.runTransaction/);
  assert.doesNotMatch(purchase, /applyTransaction/);
});


test('legacy store VIP purchase reuses a persisted operation id and the server records an idempotency receipt', () => {
  const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
  const start = action.indexOf('export async function purchasePremiumAction');
  const purchase = action.slice(start);
  assert.match(store, /getPendingPremiumOperationId\(userId\)/);
  assert.match(store, /purchasePremiumAction\(idToken, operationId\)/);
  assert.match(store, /clearPendingPremiumOperationId\(userId\)/);
  assert.match(store, /pendingPremiumOperationIds = new Map/);
  assert.match(store, /try \{[\s\S]*localStorage\.getItem\(key\)[\s\S]*catch \{/);
  assert.match(store, /localStorage\.setItem\(key, operationId\)[\s\S]*catch \{/);
  assert.match(store, /pendingPremiumOperationIds\.delete\(key\)/);
  assert.match(purchase, /shop_operation_receipts/);
  assert.match(purchase, /IDEMPOTENCY_KEY_REUSED/);
  assert.match(purchase, /receiptSnap\.exists/);
  assert.match(purchase, /t\.create\(receiptRef/);
  assert.match(purchase, /INVALID_OPERATION_ID/);
});
