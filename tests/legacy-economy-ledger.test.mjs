import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = new URL('../src/app/actions/', import.meta.url);
const cycle = readFileSync(new URL('foundation-cycle.ts', app), 'utf8');
const p2 = readFileSync(new URL('p2-management.ts', app), 'utf8');
const transitions = readFileSync(new URL('../src/app/lib/player-roster-transitions.ts', import.meta.url), 'utf8');
const shop = readFileSync(new URL('shop.ts', app), 'utf8');

test('foundation daily salary ledger records the manager balance transition', () => {
  assert.match(cycle, /type: 'DAILY_SALARY',[\s\S]*balanceBefore: before,[\s\S]*balanceAfter: before - paid/);
});

test('legacy transfer-market purchase delegates to the generation-safe atomic ledger settlement', () => {
  assert.match(p2, /buyMarketPlayerWithDb\(getAdminDb\(\), buyerId, marketId\)/);
  assert.match(transitions, /doc\('market_' \+ marketId \+ '_buyer'\)/);
  assert.match(transitions, /type: 'TRANSFER_MARKET_PURCHASE',[\s\S]*balanceBefore: buyerBalance,[\s\S]*balanceAfter: buyerAfter/);
  assert.match(transitions, /doc\('market_' \+ marketId \+ '_seller'\)/);
  assert.match(transitions, /type: 'TRANSFER_MARKET_SALE',[\s\S]*balanceBefore: sellerBalance,[\s\S]*balanceAfter: sellerAfter/);
  assert.match(transitions, /doc\('market_' \+ marketId \+ '_transfer'\)/);
});

test('legacy scouting, staff hiring and player care debits have ledger balances', () => {
  assert.match(p2, /type:'YOUTH_SCOUTING',[\s\S]*balanceBefore:before,balanceAfter:after/);
  assert.match(p2, /type:'STAFF_HIRE',[\s\S]*balanceBefore:before,balanceAfter:after/);
  assert.match(p2, /type: 'PLAYER_CARE_PURCHASE',[\s\S]*balanceBefore,[\s\S]*balanceAfter/);
});

test('shop player creation records crystal balance transition', () => {
  assert.match(shop, /type: 'SHOP_PLAYER_CREATION',[\s\S]*balanceBefore: crystals,[\s\S]*balanceAfter: crystals - creationCost/);
});
