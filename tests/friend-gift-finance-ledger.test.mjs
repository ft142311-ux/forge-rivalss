import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const social = readFileSync(new URL('../src/app/actions/social.ts', import.meta.url), 'utf8');

test('monetary friend gift claims write a deterministic ledger row in the claim transaction', () => {
  assert.match(social, /case 'grant':[\\s\\S]*?monetaryLedgerEntry = \\{[\\s\\S]*?currency: 'credits'/);
  assert.match(social, /case 'shard':[\\s\\S]*?monetaryLedgerEntry = \\{[\\s\\S]*?currency: 'crystals'/);
  assert.match(social, /friend_gift_\\$\\{uid\\}_\\$\\{cleanGiftId\\}/);
  assert.match(social, /type: 'FRIEND_GIFT'/);
  assert.match(social, /balanceBefore: monetaryLedgerEntry\\.balanceBefore/);
  assert.match(social, /balanceAfter: monetaryLedgerEntry\\.balanceAfter/);
  assert.match(social, /tx\\.create\\(ledgerRef/);
});

test('gift ledger creation is conditional and co-located with the claim receipt transaction', () => {
  assert.match(social, /if \\(monetaryLedgerEntry\\) \\{[\\s\\S]*?tx\\.create\\(ledgerRef/);
  assert.match(social, /tx\\.create\\(receiptRef, \\{[\\s\\S]*?giftId: cleanGiftId/);
  assert.match(social, /gift_claim_receipts_v1/);
});
