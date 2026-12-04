import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const store = read('../src/app/lib/store.tsx');
const trialAction = read('../src/app/actions/trial-match-resolver.ts');
const proPage = read('../src/app/transfers/pro/page.tsx');
const youthTransferPage = read('../src/app/youth-academy/transfers/page.tsx');
const youthSquadPage = read('../src/app/youth-academy/squad/page.tsx');
const specialMarketAction = read('../src/app/actions/pro-market.ts');
const auctionBid = read('../src/app/lib/auction-bid.ts');
const auctionPolicy = read('../src/app/lib/auction-settlement.ts');
const settlement = read('../src/app/lib/auction-expiry-sweep.ts');

function blockBetween(source, start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, 'missing block start: ' + start);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, 'missing block end: ' + end);
  return source.slice(from, to);
}

test('trial match creation is server-authoritative and the client no longer queries all managers', () => {
  const clientTrial = blockBetween(store, 'const runTrialMatch = useCallback', '// Keep world-sync callbacks');
  assert.ok(clientTrial.includes('createTrialMatchAction(idToken, requestId)'));
  assert.ok(clientTrial.includes('pendingTrialMatchRequestRef.current?.uid === user.uid'));
  assert.ok(clientTrial.includes('pendingTrialMatchRequestRef.current = { uid: user.uid, requestId }'));
  assert.equal(clientTrial.includes('getDocs('), false);
  assert.equal(clientTrial.includes('setDoc('), false);
  assert.equal(clientTrial.includes("collection(db, 'players_v14')"), false);
  assert.ok(trialAction.includes('export async function createTrialMatchAction'));
  assert.ok(trialAction.includes('tx.create(matchRef'));
  assert.ok(trialAction.includes('requireServerActor(idToken)'));
});

test('PRO and youth market mutations are routed through authenticated server actions', () => {
  assert.ok(proPage.includes('placeProMarketBidAction'));
  assert.ok(proPage.includes('ensureProMarketDailyDropAction'));
  assert.equal(proPage.includes("setDoc(doc(db, 'market_v7'"), false);
  assert.ok(youthTransferPage.includes('placeYouthMarketBidAction'));
  assert.equal(youthTransferPage.includes("updateDoc(doc(db, 'market_v7'"), false);
  assert.ok(youthSquadPage.includes('listYouthPlayerOnMarketAction'));
  assert.equal(youthSquadPage.includes("setDoc(doc(db, 'market_v7'"), false);
});

test('special market server actions validate market type, authoritative balance and existing escrow', () => {
  assert.ok(auctionBid.includes("lot.isPro === true && lot.currency === 'crystals'"));
  assert.ok(auctionBid.includes('lot.isYouth === true'));
  assert.ok(auctionBid.includes('bidder[currency]'));
  assert.ok(auctionBid.includes('SPECIAL_AUCTION_BID_ESCROW'));
  assert.ok(auctionBid.includes('SPECIAL_AUCTION_OUTBID_REFUND'));
  assert.ok(specialMarketAction.includes('placeSpecialMarketBidWithDb'));
  assert.ok(auctionBid.includes('resolvePreviousAuctionBidEscrow('));
  assert.ok(specialMarketAction.includes('requireServerActor(idToken)'));
  assert.ok(auctionPolicy.includes('AUCTION_ESCROW_CURRENCY_MISMATCH'));
  assert.ok(auctionPolicy.includes('AUCTION_ESCROW_AMOUNT_MISMATCH'));
  assert.ok(auctionPolicy.includes('AUCTION_ESCROW_BIDDER_UNAVAILABLE'));
});

test('auction settlement supports system PRO lots and youth player arrays', () => {
  assert.ok(settlement.includes('isSystemAuctionSeller(sellerId, lot.isSystem)'));
  assert.ok(settlement.includes('resolveAuctionCurrency(lot.currency)'));
  assert.ok(settlement.includes("lot.isYouth === true ? 'youthAcademyPlayers' : 'ownedPlayers'"));
  assert.ok(settlement.includes('hasValidEscrow'));
  assert.ok(settlement.includes('settlementEventPrefix}_SETTLEMENT_REFUND'));
  assert.match(settlement, /const settlementEventPrefix = lot\.isPro === true \|\| lot\.isYouth === true\s*\? 'SPECIAL_AUCTION'\s*: 'STANDARD_AUCTION'/);
});

test('legacy tournament routes redirect to the canonical daily tournament catalog', () => {
  for (const route of ['iron-kettle', 'iron-brick', 'iron-globe']) {
    const source = read('../src/app/tournaments/' + route + '/page.tsx');
    assert.ok(source.includes("redirect('/tournaments/open')"));
  }
});
