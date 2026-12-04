import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const market = readFileSync(new URL('../src/app/actions/pro-market.ts', import.meta.url), 'utf8');
const cycle = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
const expirySweep = readFileSync(new URL('../src/app/lib/auction-expiry-sweep.ts', import.meta.url), 'utf8');
const proMarket = readFileSync(new URL('../src/app/actions/pro-market.ts', import.meta.url), 'utf8');
const bidCore = readFileSync(new URL('../src/app/lib/auction-bid.ts', import.meta.url), 'utf8');
const bidLimitsCore = readFileSync(new URL('../src/app/lib/auction-settlement.ts', import.meta.url), 'utf8');

test('PRO and Youth auction bid ceilings are enforced by the shared server/UI resolver', () => {
  assert.ok(bidCore.includes('const minimumBid = Math.ceil(currentBid * 1.03)'));
  assert.equal(bidCore.split('resolveAuctionBidLimits({').length - 1, 2);
  assert.ok(bidCore.includes('maxBidMultiplier: resolveClubEntitlements(bidder).maxBidMultiplier'));
  assert.ok(bidCore.includes('maxBidMultiplier: resolveClubEntitlements(bidderData).maxBidMultiplier'));
  assert.ok(bidLimitsCore.includes("marketKind === 'youth'"));
  assert.ok(bidLimitsCore.includes('Math.max(currentBid, resolveAuctionMaxBid(startingPrice, currentBid))'));
  assert.ok(bidLimitsCore.includes('Math.floor(maxBidBase * maxBidMultiplier)'));
  assert.ok(bidLimitsCore.includes('Math.min(currentBid * 4, entitlementMaxBid)'));
  assert.ok(bidLimitsCore.includes('Math.min(resolveAuctionMaxBid(configuredMaxBid, defaultMaxBid), entitlementMaxBid)'));
  assert.ok(bidCore.includes("if (bid < minimumBid) throw new Error('BID_TOO_LOW')"));
  assert.ok(bidCore.includes("if (bid > maxBid) throw new Error('BID_TOO_HIGH')"));
  assert.ok(bidCore.includes("typeof amount !== 'number'"));
  assert.ok(bidCore.includes("typeof marketId !== 'string'"));
});

test('special auction bid and outbid refund ledger entries include exact before and after balances', () => {
  const block = bidCore;
  assert.match(block, /balanceBefore: bidderBalance,[\s\S]*balanceAfter: bidderBalance - chargeAmount/);
  assert.match(block, /const previousBalance = money\(previousBidder\[currency\]\);[\s\S]*const refundedBalance = previousBalance \+ refundAmount;/);
  assert.match(block, /balanceBefore: previousBalance,[\s\S]*balanceAfter: refundedBalance/);
});

test('auction settlement records fallback debit, seller proceeds and escrow refund with balances', () => {
  const block = expirySweep;
  assert.match(block, /const settlementEventPrefix = lot\.isPro === true \|\| lot\.isYouth === true\s*\? 'SPECIAL_AUCTION'\s*: 'STANDARD_AUCTION'/);
  assert.match(block, /\$\{settlementEventPrefix\}_SETTLEMENT_DEBIT[\s\S]*balanceBefore: buyerBalance,[\s\S]*balanceAfter: buyerBalance - price/);
  assert.match(block, /\$\{settlementEventPrefix\}_SETTLEMENT_CREDIT[\s\S]*balanceBefore: sellerBefore,[\s\S]*balanceAfter: sellerAfter/);
  assert.match(block, /\$\{settlementEventPrefix\}_SETTLEMENT_REFUND[\s\S]*balanceBefore: buyerBalance,[\s\S]*balanceAfter: refundedBalance/);
  assert.match(block, /auction_settlement_\$\{candidate\.id\}_seller/);
  assert.match(block, /auction_settlement_\$\{candidate\.id\}_refund/);
});

test('expired auction settlement uses strict price validation before any transaction writes', () => {
  assert.match(expirySweep, /resolveAuctionPrice\(lot\.currentBid, lot\.startingPrice, lot\.price\)/);
  assert.match(cycle, /import \{ runTransferMarketExpirySweepWithDb \} from '\@\/app\/lib\/auction-expiry-sweep'/);
});

test('ambiguous auction escrow is rejected before the expired lot can be deleted', () => {
  const start = expirySweep.indexOf('async function settleCandidate');
  const end = expirySweep.indexOf('export async function runTransferMarketExpirySweepWithDb', start);
  const block = expirySweep.slice(start, end);
  const escrowGuard = block.indexOf('resolveAuctionEscrow({');
  const firstLotDelete = block.indexOf('tx.delete(lotRef)');
  assert.ok(escrowGuard >= 0, 'settlement must validate recorded escrow');
  assert.ok(firstLotDelete > escrowGuard, 'lot deletion must follow escrow validation');
  assert.match(block, /if \(hasRecordedEscrow && buyerRef && buyerSnap\?\.exists\)/);
});


test('daily PRO rotation preserves system lots with a bidder or escrow for shared settlement', () => {
  const start = proMarket.indexOf('export async function ensureProMarketDailyDropAction');
  const end = proMarket.indexOf('/** Places a bid on a special auction', start);
  const block = proMarket.slice(start, end);
  assert.match(block, /canPruneUnbidSystemAuctionLot\(oldLotData\)/);
  assert.match(block, /retainedWithBids\+\+/);
  assert.match(block, /tx\.delete\(oldLot\.ref\)/);
  assert.doesNotMatch(block, /for \(const oldLot of systemLots\.docs\) \{\s*if \(oldLot\.id !== lotId\) tx\.delete/);
});

test('quarantined lots are rejected by both bid paths and counted separately by PRO rotation', () => {
  assert.equal((bidCore.match(/if \(isAuctionLotRecoveryLocked\(lot\)\) throw new Error\('MARKET_ESCROW_RECOVERY_REQUIRED'\)/g) || []).length, 2);
  const start = proMarket.indexOf('export async function ensureProMarketDailyDropAction');
  const end = proMarket.indexOf('/** Places a bid on a special auction', start);
  const block = proMarket.slice(start, end);
  const recoveryGuard = block.indexOf('if (isAuctionLotRecoveryLocked(oldLotData))');
  const pruneGuard = block.indexOf('if (canPruneUnbidSystemAuctionLot(oldLotData))');
  assert.ok(recoveryGuard >= 0 && pruneGuard > recoveryGuard, 'recovery lock must be checked before pruning');
  assert.match(block, /retainedForRecovery\+\+/);
  assert.match(block, /retainedForRecovery/);
});

test('new special-market bids validate existing escrow before charging or replacing it', () => {
  const block = bidCore;
  const guard = block.indexOf('resolvePreviousAuctionBidEscrow({');
  const charge = block.indexOf('const chargeAmount =');
  assert.ok(guard >= 0 && charge > guard);
  assert.match(block, /resolveAuctionBidderId\(lot\)/);
  assert.match(block, /resolveAuctionPrice\(lot\.currentBid, lot\.startingPrice, 0\)/);
});


test('auction bid, refund and settlement receipts retain the exact club generation', () => {
  assert.match(bidCore, /tx\.set\(bidderLedgerRef, \{[\s\S]*?clubCreatedAtMs: bidderClubCreatedAtMs/);
  assert.match(bidCore, /tx\.set\(refundLedgerRef, \{[\s\S]*?clubCreatedAtMs: previousBidderClubCreatedAtMs/);
  const receiptBlock = (marker, label) => {
    const start = expirySweep.indexOf(marker);
    assert.ok(start >= 0, `missing ${label} receipt`);
    const end = expirySweep.indexOf('});', start);
    assert.ok(end > start, `unterminated ${label} receipt`);
    return expirySweep.slice(start, end);
  };
  assert.match(expirySweep, /const settlementEventPrefix = lot\.isPro === true \|\| lot\.isYouth === true\s*\? 'SPECIAL_AUCTION'\s*: 'STANDARD_AUCTION'/);
  const buyerDebit = receiptBlock("tx.set(db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_buyer`)", 'buyer debit');
  const sellerCredit = receiptBlock("tx.set(db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_seller`)", 'seller credit');
  const buyerRefund = receiptBlock('tx.set(refundRef, {', 'buyer refund');
  assert.match(buyerDebit, /clubCreatedAtMs: buyerClubCreatedAtMs/);
  assert.match(buyerDebit, /type: `\$\{settlementEventPrefix\}_SETTLEMENT_DEBIT`/);
  assert.match(sellerCredit, /clubCreatedAtMs: sellerClubCreatedAtMs/);
  assert.match(sellerCredit, /type: `\$\{settlementEventPrefix\}_SETTLEMENT_CREDIT`/);
  assert.match(buyerRefund, /clubCreatedAtMs: buyerClubCreatedAtMs/);
  assert.match(buyerRefund, /type: `\$\{settlementEventPrefix\}_SETTLEMENT_REFUND`/);
});

test('standard transfer-market bids use distinct ledger event types from PRO and Youth auctions', () => {
  const standardStart = bidCore.indexOf('export async function placeStandardMarketBidWithDb');
  assert.ok(standardStart >= 0);
  const standard = bidCore.slice(standardStart);
  assert.match(standard, /type: 'STANDARD_AUCTION_BID_ESCROW'/);
  assert.match(standard, /type: 'STANDARD_AUCTION_OUTBID_REFUND'/);
  assert.doesNotMatch(standard, /type: 'SPECIAL_AUCTION_(?:BID_ESCROW|OUTBID_REFUND)'/);
  const special = bidCore.slice(0, standardStart);
  assert.match(special, /type: 'SPECIAL_AUCTION_BID_ESCROW'/);
  assert.match(special, /type: 'SPECIAL_AUCTION_OUTBID_REFUND'/);
});
