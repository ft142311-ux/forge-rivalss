import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { runTransferMarketExpirySweepWithDb } from '../src/app/lib/auction-expiry-sweep.ts';
import {
  buyMarketPlayerWithDb,
  promoteYouthPlayerWithDb,
  releaseOwnedPlayerWithDb,
  releaseYouthPlayerWithDb,
} from '../src/app/lib/player-roster-transitions.ts';
import { placeSpecialMarketBidWithDb, placeStandardMarketBidWithDb } from '../src/app/lib/auction-bid.ts';
import { createStandardMarketListingWithDb, createYouthMarketListingWithDb } from '../src/app/lib/market-listing.ts';
import { canPruneUnbidSystemAuctionLot, normalizeAuctionUserId, resolveAuctionBidderId } from '../src/app/lib/auction-settlement.ts';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT || 'demo-forge-rivals';

async function withIsolatedFirestore(t) {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  assert.equal(projectId, 'demo-forge-rivals');
  const app = initializeApp({ projectId }, `auction-expiry-test-${randomUUID()}`);
  const firestore = getFirestore(app);
  const prefix = `auctionExpiryTest_${randomUUID().replaceAll('-', '')}_`;
  const names = ['market_v7', 'players_v14', 'economy_transactions', 'transfer_history', 'notifications_v7', 'system_v1', 'system_jobs_v1'];
  const db = {
    collection: name => {
      const collection = firestore.collection(prefix + name);
      if (name !== 'players_v14') return collection;
      // Auction integration fixtures default to S-Tier so these scenarios test
      // escrow, refunds and settlement independently of bid-cap policy.
      // Dedicated bid-limit tests cover the lower license tiers.
      const originalDoc = collection.doc.bind(collection);
      collection.doc = (...args) => {
        const ref = originalDoc(...args);
        const originalSet = ref.set.bind(ref);
        ref.set = (data, ...options) => originalSet({
          activeLicenseTier: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          ...data,
        }, ...options);
        return ref;
      };
      return collection;
    },
    runTransaction: callback => firestore.runTransaction(callback),
  };
  t.after(async () => {
    await Promise.all(names.map(async name => {
      const snapshot = await db.collection(name).get();
      if (!snapshot.empty) {
        const batch = firestore.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }));
    await deleteApp(app);
  });
  return { db, names };
}

function expiredLot(overrides = {}) {
  return {
    sellerId: 'seller-1',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    highestBidderId: 'buyer-1',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    heroData: { id: 'hero-1', name: 'Test Hero', power: 50 },
    isYouth: false,
    ...overrides,
  };
}


test('Firestore Emulator blocks standard and special bids while a fresh Season 1 reset is active', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  await db.collection('system_v1').doc('season_config').set({
    stagingSeasonOneResetInProgress: true,
    worldReady: false,
  });
  await db.collection('players_v14').doc('standard-buyer').set({ credits: 1000, activeLicenseTier: 1, ownedPlayers: [] });
  await db.collection('players_v14').doc('pro-buyer').set({ crystals: 1000, activeLicenseTier: 1, ownedPlayers: [] });
  await db.collection('market_v7').doc('standard-reset-fence').set({
    sellerId: 'seller', currentBid: 100, startingPrice: 100, currency: 'credits',
    expiresAt, highestBidderId: null, bidders: [],
  });
  await db.collection('market_v7').doc('pro-reset-fence').set({
    sellerId: 'seller', currentBid: 100, startingPrice: 100, currency: 'crystals',
    isPro: true, expiresAt, highestBidderId: null, bidders: [],
    heroData: { id: 'pro-reset-player', name: 'Pro Reset Player' },
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'standard-buyer', 'standard-reset-fence', 103),
    /STAGING_SEASON_ONE_RESET_IN_PROGRESS/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, 'pro-buyer', 'pro-reset-fence', 103, 'pro'),
    /STAGING_SEASON_ONE_RESET_IN_PROGRESS/,
  );

  assert.equal((await db.collection('players_v14').doc('standard-buyer').get()).get('credits'), 1000);
  assert.equal((await db.collection('players_v14').doc('pro-buyer').get()).get('crystals'), 1000);
  assert.equal((await db.collection('market_v7').doc('standard-reset-fence').get()).get('highestBidderId'), null);
  assert.equal((await db.collection('market_v7').doc('pro-reset-fence').get()).get('highestBidderId'), null);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('notifications_v7').get()).size, 0);
});

test('Firestore Emulator skips expiry sweeps when either fresh Season 1 reset marker is already active', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const lotRef = db.collection('market_v7').doc('reset-blocked-expiry');
  const configRef = db.collection('system_v1').doc('season_config');
  await lotRef.set(expiredLot({ sellerId: '', highestBidderId: null }));

  for (const marker of ['stagingSeasonOneResetInProgress', 'stagingFreshSeasonOneReset']) {
    await configRef.set({ [marker]: true }, { merge: true });
    const result = await runTransferMarketExpirySweepWithDb(db);
    assert.equal(result.success, true);
    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    assert.equal(result.scanned, 0);
    assert.equal((await lotRef.get()).exists, true);
    assert.equal((await db.collection('system_jobs_v1').doc('market_expiry_sweep').get()).exists, false);
    await configRef.set({ [marker]: false }, { merge: true });
  }
});

test('Firestore Emulator rechecks the fresh reset marker when it appears after sweep preflight', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const lotRef = db.collection('market_v7').doc('reset-race-expiry');
  const configRef = db.collection('system_v1').doc('season_config');
  const firestore = db.collection('system_v1').firestore;
  await lotRef.set(expiredLot({ sellerId: '', highestBidderId: null }));
  await configRef.set({ stagingFreshSeasonOneReset: false });

  const racedDb = {
    collection: name => db.collection(name),
    runTransaction: async callback => {
      // The initial config read has completed. Assert the reset marker before
      // the sweep tries to claim its transactionally fenced lease.
      await configRef.set({ stagingFreshSeasonOneReset: true }, { merge: true });
      return firestore.runTransaction(callback);
    },
  };

  const result = await runTransferMarketExpirySweepWithDb(racedDb);
  assert.equal(result.success, true);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, 'STAGING_SEASON_ONE_RESET_IN_PROGRESS');
  assert.equal((await lotRef.get()).exists, true);
  assert.equal((await db.collection('system_jobs_v1').doc('market_expiry_sweep').get()).exists, false);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});



test('Firestore Emulator rejects new auction bids without a stable bidder club generation before reserving escrow', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('missing-generation-standard-seller');
  const standardBidderRef = db.collection('players_v14').doc('missing-generation-standard-bidder');
  const specialBidderRef = db.collection('players_v14').doc('missing-generation-special-bidder');
  const standardLotRef = db.collection('market_v7').doc('missing-generation-standard-lot');
  const specialLotRef = db.collection('market_v7').doc('missing-generation-special-lot');

  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [{
      id: 'missing-generation-standard-player',
      transferMarketId: standardLotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await standardBidderRef.set({ createdAt: null, credits: 1000, ownedPlayers: [] });
  await specialBidderRef.set({ createdAt: null, crystals: 1000, ownedPlayers: [] });
  await standardLotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    currentBid: 200,
    startingPrice: 200,
    currency: 'credits',
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'missing-generation-standard-player', name: 'Standard Player' },
  });
  await specialLotRef.set({
    sellerId: 'system',
    isSystem: true,
    isPro: true,
    currency: 'crystals',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'missing-generation-special-player', name: 'Special Player' },
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, standardBidderRef.id, standardLotRef.id, 300),
    /MARKET_BIDDER_GENERATION_MISSING/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, specialBidderRef.id, specialLotRef.id, 300, 'pro', now),
    /MARKET_BIDDER_GENERATION_MISSING/,
  );

  assert.equal((await standardBidderRef.get()).get('credits'), 1000);
  assert.equal((await specialBidderRef.get()).get('crystals'), 1000);
  assert.equal((await standardLotRef.get()).get('highestBidderId'), null);
  assert.equal((await standardLotRef.get()).get('escrowedAmount'), undefined);
  assert.equal((await specialLotRef.get()).get('highestBidderId'), null);
  assert.equal((await specialLotRef.get()).get('escrowedAmount'), undefined);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator rejects standard and Youth bids on legacy seller lots without a generation snapshot before charging escrow', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const standardSellerRef = db.collection('players_v14').doc('legacy-standard-seller-no-generation');
  const youthSellerRef = db.collection('players_v14').doc('legacy-youth-seller-no-generation');
  const standardBuyerRef = db.collection('players_v14').doc('legacy-standard-buyer-no-generation');
  const youthBuyerRef = db.collection('players_v14').doc('legacy-youth-buyer-no-generation');
  const standardLotRef = db.collection('market_v7').doc('legacy-standard-lot-no-generation');
  const youthLotRef = db.collection('market_v7').doc('legacy-youth-lot-no-generation');

  await standardSellerRef.set({
    credits: 0,
    ownedPlayers: [{
      id: 'legacy-standard-player-no-generation',
      transferMarketId: standardLotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await youthSellerRef.set({
    credits: 0,
    youthAcademyPlayers: [{
      id: 'legacy-youth-player-no-generation',
      transferMarketId: youthLotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await standardBuyerRef.set({ credits: 1000, ownedPlayers: [] });
  await youthBuyerRef.set({ credits: 1000, youthAcademyPlayers: [] });

  await standardLotRef.set({
    sellerId: standardSellerRef.id,
    currentBid: 200,
    startingPrice: 200,
    currency: 'credits',
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'legacy-standard-player-no-generation', name: 'Legacy Standard Player' },
  });
  await youthLotRef.set({
    sellerId: youthSellerRef.id,
    isYouth: true,
    currentBid: 100,
    startingPrice: 100,
    currency: 'credits',
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'legacy-youth-player-no-generation', name: 'Legacy Youth Player' },
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, standardBuyerRef.id, standardLotRef.id, 300),
    /MARKET_SELLER_GENERATION_UNVERIFIABLE/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, youthBuyerRef.id, youthLotRef.id, 150, 'youth', now),
    /MARKET_SELLER_GENERATION_UNVERIFIABLE/,
  );

  assert.equal((await standardBuyerRef.get()).get('credits'), 1000);
  assert.equal((await youthBuyerRef.get()).get('credits'), 1000);
  assert.equal((await standardLotRef.get()).get('highestBidderId'), null);
  assert.equal((await youthLotRef.get()).get('highestBidderId'), null);
  assert.equal((await standardLotRef.get()).get('escrowedAmount'), undefined);
  assert.equal((await youthLotRef.get()).get('escrowedAmount'), undefined);
  assert.equal((await standardSellerRef.get()).get('ownedPlayers')[0].transferMarketId, standardLotRef.id);
  assert.equal((await youthSellerRef.get()).get('youthAcademyPlayers')[0].transferMarketId, youthLotRef.id);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator refunds the outbid manager and charges only the incremental amount for a same-bidder raise', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('seller-1').set({ crystals: 0, ownedPlayers: [] });
  await db.collection('players_v14').doc('bidder-1').set({ crystals: 1000, displayName: 'First', ownedPlayers: [] });
  await db.collection('players_v14').doc('bidder-2').set({ crystals: 1000, displayName: 'Second', ownedPlayers: [] });
  await db.collection('market_v7').doc('pro-lot').set({
    sellerId: 'seller-1', isPro: true, currency: 'crystals',
    currentBid: 200, startingPrice: 200, highestBidderId: null,
    bidders: [], expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'pro-player', name: 'Pro Player' },
  });

  await placeSpecialMarketBidWithDb(db, 'bidder-1', 'pro-lot', 300, 'pro', now);
  await placeSpecialMarketBidWithDb(db, 'bidder-2', 'pro-lot', 500, 'pro', now);
  await placeSpecialMarketBidWithDb(db, 'bidder-2', 'pro-lot', 600, 'pro', now);

  assert.equal((await db.collection('players_v14').doc('bidder-1').get()).get('crystals'), 1000);
  assert.equal((await db.collection('players_v14').doc('bidder-2').get()).get('crystals'), 400);
  const lot = await db.collection('market_v7').doc('pro-lot').get();
  assert.equal(lot.get('highestBidderId'), 'bidder-2');
  assert.equal(lot.get('currentBid'), 600);
  assert.equal(lot.get('escrowedAmount'), 600);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'pro-lot').get();
  const rows = ledger.docs.map(doc => doc.data());
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 900);
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_OUTBID_REFUND').reduce((sum, row) => sum + row.amount, 0), 300);
  assert.equal((await db.collection('notifications_v7').where('userId', '==', 'bidder-1').get()).size, 1);
});



test('Firestore Emulator completes a PRO bid, outbid, incremental raise and expiry settlement as one economy flow', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('seller-1').set({
    crystals: 100,
    ownedPlayers: [{ id: 'pro-player', name: 'Pro Player', onTransferUntil: 'reserved', transferMarketId: 'pro-flow' }],
  });
  await db.collection('players_v14').doc('bidder-1').set({ crystals: 1000, ownedPlayers: [] });
  await db.collection('players_v14').doc('bidder-2').set({ crystals: 1000, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('pro-flow');
  await lotRef.set({
    sellerId: 'seller-1', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isPro: true, currency: 'crystals',
    currentBid: 200, startingPrice: 200, highestBidderId: null,
    bidders: [], expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'pro-player', name: 'Pro Player' },
  });

  await placeSpecialMarketBidWithDb(db, 'bidder-1', 'pro-flow', 300, 'pro', now);
  await placeSpecialMarketBidWithDb(db, 'bidder-2', 'pro-flow', 500, 'pro', now);
  await placeSpecialMarketBidWithDb(db, 'bidder-2', 'pro-flow', 600, 'pro', now);

  assert.equal((await db.collection('players_v14').doc('bidder-1').get()).get('crystals'), 1000);
  assert.equal((await db.collection('players_v14').doc('bidder-2').get()).get('crystals'), 400);
  await lotRef.update({ expiresAt: new Date(now - 1).toISOString() });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.equal(result.expiredWithoutSale, 0);
  assert.equal((await lotRef.get()).exists, false);

  const seller = await db.collection('players_v14').doc('seller-1').get();
  const firstBidder = await db.collection('players_v14').doc('bidder-1').get();
  const winner = await db.collection('players_v14').doc('bidder-2').get();
  assert.equal(seller.get('crystals'), 670, 'seller receives 600 less the 5% commission');
  assert.deepEqual(seller.get('ownedPlayers'), []);
  assert.equal(firstBidder.get('crystals'), 1000, 'outbid manager receives the full escrow refund');
  assert.equal(winner.get('crystals'), 400, 'winner is not charged a second time at settlement');
  assert.deepEqual(winner.get('ownedPlayers').map(player => player.id), ['pro-player']);

  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'pro-flow').get();
  const rows = ledger.docs.map(doc => doc.data());
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 900);
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_OUTBID_REFUND').reduce((sum, row) => sum + row.amount, 0), 300);
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_SETTLEMENT_CREDIT').reduce((sum, row) => sum + row.amount, 0), 570);
  assert.equal(rows.some(row => row.type === 'SPECIAL_AUCTION_SETTLEMENT_DEBIT'), false);
  const expectedGeneration = Date.parse('2026-01-01T00:00:00.000Z');
  assert.ok(rows.every(row => row.clubCreatedAtMs === expectedGeneration), 'every escrow, refund and seller-credit receipt is bound to its account generation');
  const transfer = (await db.collection('transfer_history').get()).docs[0];
  assert.equal(transfer.get('buyerClubCreatedAtMs'), expectedGeneration);
  assert.equal(transfer.get('sellerClubCreatedAtMs'), expectedGeneration);
});


test('Firestore Emulator settles a system PRO drop without requiring or crediting a manager seller', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('system-buyer').set({
    crystals: 700,
    credits: 1200,
    ownedPlayers: [],
  });
  const lotRef = db.collection('market_v7').doc('system-pro-drop');
  await lotRef.set({
    sellerId: 'system',
    sellerName: 'System',
    isSystem: true,
    isPro: true,
    currency: 'crystals',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'system-pro-player', name: 'System PRO Player', isBot: true },
  });

  await placeSpecialMarketBidWithDb(db, 'system-buyer', 'system-pro-drop', 300, 'pro', now);
  assert.equal((await db.collection('players_v14').doc('system-buyer').get()).get('crystals'), 400);
  await lotRef.update({ expiresAt: new Date(now - 1).toISOString() });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.equal((await lotRef.get()).exists, false);

  const buyer = await db.collection('players_v14').doc('system-buyer').get();
  assert.equal(buyer.get('crystals'), 400, 'system auction winner is not charged twice');
  assert.equal(buyer.get('credits'), 1200, 'system PRO auction never touches credits');
  assert.deepEqual(buyer.get('ownedPlayers').map(player => player.id), ['system-pro-player']);

  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'system-pro-drop').get();
  const rows = ledger.docs.map(doc => doc.data());
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 300);
  assert.equal(rows.some(row => row.type === 'SPECIAL_AUCTION_SETTLEMENT_CREDIT'), false);
  assert.equal(rows.some(row => row.type === 'SPECIAL_AUCTION_SETTLEMENT_DEBIT'), false);
  const transfer = (await db.collection('transfer_history').get()).docs[0];
  assert.equal(transfer.get('sellerType'), 'system');
  assert.equal(transfer.get('commission'), 0);
  assert.equal(transfer.get('buyerClubCreatedAtMs'), Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(transfer.get('sellerClubCreatedAtMs'), null);
});


test('Firestore Emulator aborts a new bid when the previous bidder account is missing or escrow is corrupt', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('seller-1').set({ crystals: 0 });
  await db.collection('players_v14').doc('new-bidder').set({ crystals: 1000 });
  await db.collection('market_v7').doc('missing-previous-bidder').set({
    sellerId: 'seller-1', isPro: true, currency: 'crystals',
    currentBid: 300, startingPrice: 200, highestBidderId: 'deleted-bidder',
    escrowCurrency: 'crystals', escrowedAmount: 300,
    heroData: { id: 'missing-previous-bidder-player', name: 'Missing Previous Bidder Player' },
    bidders: [], expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
  });
  await db.collection('market_v7').doc('corrupt-previous-escrow').set({
    sellerId: 'seller-1', isPro: true, currency: 'crystals',
    currentBid: 300, startingPrice: 200, highestBidderId: 'old-bidder',
    escrowCurrency: 'credits', escrowedAmount: 300,
    heroData: { id: 'corrupt-previous-escrow-player', name: 'Corrupt Previous Escrow Player' },
    bidders: [], expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
  });
  await db.collection('players_v14').doc('old-bidder').set({ crystals: 1000 });

  await assert.rejects(
    placeSpecialMarketBidWithDb(db, 'new-bidder', 'missing-previous-bidder', 400, 'pro', now),
    /PREVIOUS_BIDDER_NOT_FOUND/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, 'new-bidder', 'corrupt-previous-escrow', 400, 'pro', now),
    /AUCTION_ESCROW_CURRENCY_MISMATCH/,
  );
  assert.equal((await db.collection('players_v14').doc('new-bidder').get()).get('crystals'), 1000);
  assert.equal((await db.collection('players_v14').doc('old-bidder').get()).get('crystals'), 1000);
  assert.equal((await db.collection('market_v7').doc('missing-previous-bidder').get()).get('highestBidderId'), 'deleted-bidder');
  assert.equal((await db.collection('market_v7').doc('corrupt-previous-escrow').get()).get('highestBidderId'), 'old-bidder');
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator keeps Youth bids in credits and applies the same escrow rules', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('seller-1').set({
    credits: 0,
    youthAcademyPlayers: [{ id: 'youth-player', name: 'Youth Player', onTransferUntil: expiresAt, transferMarketId: 'youth-lot' }],
  });
  await db.collection('players_v14').doc('youth-bidder').set({ credits: 800, crystals: 500 });
  await db.collection('market_v7').doc('youth-lot').set({
    sellerId: 'seller-1', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isYouth: true, currency: 'credits',
    currentBid: 100, startingPrice: 100, highestBidderId: null,
    bidders: [], expiresAt, heroData: { id: 'youth-player', name: 'Youth Player' },
  });

  await placeSpecialMarketBidWithDb(db, 'youth-bidder', 'youth-lot', 250, 'youth', now);
  const bidder = await db.collection('players_v14').doc('youth-bidder').get();
  assert.equal(bidder.get('credits'), 550);
  assert.equal(bidder.get('crystals'), 500);
  const lot = await db.collection('market_v7').doc('youth-lot').get();
  assert.equal(lot.get('currency'), 'credits');
  assert.equal(lot.get('escrowCurrency'), 'credits');
  assert.equal(lot.get('escrowedAmount'), 250);
});

test('Firestore Emulator completes a Youth bid and expiry settlement in credits without touching crystals', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('youth-seller').set({
    credits: 100,
    crystals: 900,
    youthAcademyPlayers: [{ id: 'youth-player', name: 'Youth Player', onTransferUntil: expiresAt, transferMarketId: 'youth-flow' }],
  });
  await db.collection('players_v14').doc('youth-buyer').set({
    credits: 800,
    crystals: 500,
    youthAcademyPlayers: [],
  });
  const lotRef = db.collection('market_v7').doc('youth-flow');
  await lotRef.set({
    sellerId: 'youth-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    isYouth: true,
    currency: 'credits',
    currentBid: 100,
    startingPrice: 100,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'youth-player', name: 'Youth Player' },
  });

  await placeSpecialMarketBidWithDb(db, 'youth-buyer', 'youth-flow', 250, 'youth', now);
  const afterBid = await db.collection('players_v14').doc('youth-buyer').get();
  assert.equal(afterBid.get('credits'), 550);
  assert.equal(afterBid.get('crystals'), 500);
  await lotRef.update({ expiresAt: new Date(now - 1).toISOString() });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.equal(result.expiredWithoutSale, 0);
  assert.equal((await lotRef.get()).exists, false);

  const seller = await db.collection('players_v14').doc('youth-seller').get();
  const buyer = await db.collection('players_v14').doc('youth-buyer').get();
  assert.equal(seller.get('credits'), 338, 'seller receives 250 less the 5% commission');
  assert.equal(seller.get('crystals'), 900);
  assert.deepEqual(seller.get('youthAcademyPlayers'), []);
  assert.equal(buyer.get('credits'), 550, 'winner is not charged a second time');
  assert.equal(buyer.get('crystals'), 500);
  assert.deepEqual(buyer.get('youthAcademyPlayers').map(player => player.id), ['youth-player']);

  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'youth-flow').get();
  const rows = ledger.docs.map(doc => doc.data());
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 250);
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_SETTLEMENT_CREDIT').reduce((sum, row) => sum + row.amount, 0), 238);
  assert.equal(rows.some(row => row.currency !== 'credits'), false);
  assert.equal((await db.collection('transfer_history').get()).size, 1);
});


test('Firestore Emulator serializes concurrent bids and rejects a stale lower bid without overcharging', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('seller-1').set({ crystals: 0 });
  await db.collection('players_v14').doc('bidder-1').set({ crystals: 1000, displayName: 'Bidder' });
  await db.collection('market_v7').doc('race-lot').set({
    sellerId: 'seller-1', isPro: true, currency: 'crystals',
    currentBid: 200, startingPrice: 200, highestBidderId: null,
    bidders: [], expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'race-player', name: 'Race Player' },
  });

  const outcomes = await Promise.allSettled([
    placeSpecialMarketBidWithDb(db, 'bidder-1', 'race-lot', 400, 'pro', now),
    placeSpecialMarketBidWithDb(db, 'bidder-1', 'race-lot', 500, 'pro', now),
  ]);
  assert.ok(outcomes.some(item => item.status === 'fulfilled'));
  const rejected = outcomes.find(item => item.status === 'rejected');
  if (rejected) assert.match(String(rejected.reason?.message || ''), /BID_TOO_LOW/);
  assert.equal((await db.collection('players_v14').doc('bidder-1').get()).get('crystals'), 500);
  const lot = await db.collection('market_v7').doc('race-lot').get();
  assert.equal(lot.get('currentBid'), 500);
  assert.equal(lot.get('escrowedAmount'), 500);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'race-lot').get();
  assert.equal(ledger.docs.reduce((sum, doc) => sum + Math.abs(doc.get('amount')), 0), 500);
});

test('Firestore Emulator settles a lot only once under concurrent expiry sweeps', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('seller-1').set({
    credits: 1000,
    ownedPlayers: [{ id: 'hero-1', name: 'Test Hero', onTransferUntil: 'expired', transferMarketId: 'lot-1' }],
  });
  // The bid escrow was already deducted when the bid was placed.
  await db.collection('players_v14').doc('buyer-1').set({
    credits: 1000,
    ownedPlayers: [],
  });
  await db.collection('market_v7').doc('lot-1').set(expiredLot());

  const results = await Promise.all([
    runTransferMarketExpirySweepWithDb(db),
    runTransferMarketExpirySweepWithDb(db),
  ]);
  assert.equal(results.reduce((sum, result) => sum + result.settled, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.sold, 0), 1);

  const buyer = await db.collection('players_v14').doc('buyer-1').get();
  const seller = await db.collection('players_v14').doc('seller-1').get();
  assert.equal(buyer.get('credits'), 1000, 'valid escrow must not be charged a second time');
  assert.deepEqual(buyer.get('ownedPlayers').map(player => player.id), ['hero-1']);
  assert.equal(seller.get('credits'), 1950, 'seller receives price less 5% commission');
  assert.deepEqual(seller.get('ownedPlayers'), []);

  assert.equal((await db.collection('market_v7').doc('lot-1').get()).exists, false);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'lot-1').get();
  assert.equal(ledger.size, 1);
  assert.equal(ledger.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_CREDIT');
  const transfers = await db.collection('transfer_history').get();
  assert.equal(transfers.size, 1);
});

test('Firestore Emulator refunds recorded escrow when the seller no longer owns the player', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('seller-1').set({ credits: 200, ownedPlayers: [] });
  await db.collection('players_v14').doc('buyer-1').set({ credits: 700, ownedPlayers: [] });
  await db.collection('market_v7').doc('lot-refund').set(expiredLot({
    currentBid: 300,
    startingPrice: 200,
    escrowedAmount: 300,
    heroData: { id: 'missing-player', name: 'Missing Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await db.collection('players_v14').doc('buyer-1').get()).get('credits'), 1000);
  assert.equal((await db.collection('players_v14').doc('seller-1').get()).get('credits'), 200);
  assert.equal((await db.collection('market_v7').doc('lot-refund').get()).exists, false);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'lot-refund').get();
  assert.equal(ledger.size, 1);
  assert.equal(ledger.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_REFUND');
  assert.equal(ledger.docs[0].get('balanceAfter'), 1000);
});

test('Firestore Emulator quarantines malformed auction price, currency and escrow without moving money', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('seller-1').set({
    credits: 200,
    ownedPlayers: [{ id: 'hero-1', name: 'Test Hero' }],
  });
  await db.collection('players_v14').doc('buyer-1').set({ credits: 700, ownedPlayers: [] });
  const corruptEscrowRef = db.collection('market_v7').doc('lot-corrupt-escrow');
  const corruptPriceRef = db.collection('market_v7').doc('lot-corrupt-price');
  const unsupportedCurrencyRef = db.collection('market_v7').doc('lot-unsupported-currency');
  await corruptEscrowRef.set(expiredLot({ escrowedAmount: 'corrupt' }));
  await corruptPriceRef.set(expiredLot({ currentBid: 'corrupt' }));
  await unsupportedCurrencyRef.set(expiredLot({
    currency: 'tokens',
    escrowCurrency: 'tokens',
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.equal(result.recoveryRequired, 3);
  assert.equal(result.errors.length, 3);
  assert.ok(result.errors.every(error => error.error === 'MARKET_ESCROW_RECOVERY_REQUIRED'));

  const corruptEscrow = await corruptEscrowRef.get();
  const corruptPrice = await corruptPriceRef.get();
  const unsupportedCurrency = await unsupportedCurrencyRef.get();
  assert.equal(corruptEscrow.get('status'), 'recovery_required');
  assert.equal(corruptEscrow.get('recoveryReason'), 'AUCTION_ESCROW_AMOUNT_INVALID');
  assert.equal(corruptEscrow.get('recoveryEscrowAmount'), null);
  assert.equal(corruptEscrow.get('escrowedAmount'), 'corrupt', 'the original malformed value is preserved');
  assert.equal(corruptPrice.get('status'), 'recovery_required');
  assert.equal(corruptPrice.get('recoveryReason'), 'AUCTION_PRICE_INVALID');
  assert.equal(corruptPrice.get('recoveryEscrowAmount'), 1000);
  assert.equal(corruptPrice.get('recoveryCurrency'), 'credits');
  assert.equal(unsupportedCurrency.get('status'), 'recovery_required');
  assert.equal(unsupportedCurrency.get('recoveryReason'), 'UNSUPPORTED_AUCTION_CURRENCY');
  assert.equal(unsupportedCurrency.get('recoveryCurrency'), null);

  assert.equal((await db.collection('players_v14').doc('buyer-1').get()).get('credits'), 700);
  assert.equal((await db.collection('players_v14').doc('seller-1').get()).get('credits'), 200);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);

  const retry = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(retry.success, true, 'quarantined malformed lots are not retried as active auctions');
  assert.equal(retry.recoveryRequired, 0);
  assert.deepEqual(retry.errors, []);
  assert.equal((await corruptEscrowRef.get()).get('status'), 'recovery_required');
  assert.equal((await corruptPriceRef.get()).get('status'), 'recovery_required');
  assert.equal((await unsupportedCurrencyRef.get()).get('status'), 'recovery_required');
});


test('Firestore Emulator standard transfer-market bids reserve, refund and settle credits exactly once', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('standard-seller').set({
    credits: 100,
    ownedPlayers: [{ id: 'standard-player', name: 'Standard Player', onTransferUntil: new Date(now + 60 * 60 * 1000).toISOString(), transferMarketId: 'standard-flow' }],
  });
  await db.collection('players_v14').doc('standard-bidder-1').set({ credits: 1000, displayName: 'First', ownedPlayers: [] });
  await db.collection('players_v14').doc('standard-bidder-2').set({ credits: 1000, displayName: 'Second', ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('standard-flow');
  await lotRef.set({
    sellerId: 'standard-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'standard-player', name: 'Standard Player' },
    isPro: false,
    isYouth: false,
  });

  await placeStandardMarketBidWithDb(db, 'standard-bidder-1', 'standard-flow', 300);
  await placeStandardMarketBidWithDb(db, 'standard-bidder-2', 'standard-flow', 400);
  await placeStandardMarketBidWithDb(db, 'standard-bidder-2', 'standard-flow', 500);

  assert.equal((await db.collection('players_v14').doc('standard-bidder-1').get()).get('credits'), 1000);
  assert.equal((await db.collection('players_v14').doc('standard-bidder-2').get()).get('credits'), 500);
  const activeLot = await lotRef.get();
  assert.equal(activeLot.get('highestBidderId'), 'standard-bidder-2');
  assert.equal(activeLot.get('currentBid'), 500);
  assert.equal(activeLot.get('escrowedAmount'), 500);
  assert.equal(activeLot.get('escrowCurrency'), 'credits');
  assert.ok(activeLot.get('bidders').includes('standard-bidder-2'));

  const bidLedger = await db.collection('economy_transactions').where('referenceId', '==', 'standard-flow').get();
  const bidRows = bidLedger.docs.map(doc => doc.data());
  assert.equal(bidRows.filter(row => row.type === 'STANDARD_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 800);
  assert.equal(bidRows.filter(row => row.type === 'STANDARD_AUCTION_OUTBID_REFUND').reduce((sum, row) => sum + row.amount, 0), 300);

  await lotRef.update({ expiresAt: new Date(now - 1).toISOString() });
  const settlementRuns = await Promise.all([
    runTransferMarketExpirySweepWithDb(db),
    runTransferMarketExpirySweepWithDb(db),
  ]);
  // A concurrent worker may legitimately observe the active sweep lease and
  // return a retryable busy no-op. Only the winning worker must settle the lot.
  assert.ok(settlementRuns.every(result => result.success || result.busy === true), JSON.stringify(settlementRuns));
  assert.ok(settlementRuns.every(result => !result.busy ||
    result.errors?.some(error => error.error === 'MARKET_EXPIRY_SWEEP_BUSY')), JSON.stringify(settlementRuns));
  assert.equal(settlementRuns.reduce((sum, result) => sum + result.sold, 0), 1);
  assert.equal(settlementRuns.reduce((sum, result) => sum + result.settled, 0), 1);
  assert.equal((await lotRef.get()).exists, false);

  const seller = await db.collection('players_v14').doc('standard-seller').get();
  const firstBidder = await db.collection('players_v14').doc('standard-bidder-1').get();
  const winner = await db.collection('players_v14').doc('standard-bidder-2').get();
  assert.equal(seller.get('credits'), 575, 'seller receives 500 less the 5% commission');
  assert.equal(firstBidder.get('credits'), 1000, 'outbid manager receives the full refund');
  assert.equal(winner.get('credits'), 500, 'settlement must not charge the escrowed winner twice');
  assert.deepEqual(seller.get('ownedPlayers'), []);
  assert.deepEqual(winner.get('ownedPlayers').map(player => player.id), ['standard-player']);

  const finalLedger = await db.collection('economy_transactions').where('referenceId', '==', 'standard-flow').get();
  const rows = finalLedger.docs.map(doc => doc.data());
  assert.equal(rows.filter(row => row.type === 'STANDARD_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 800);
  assert.equal(rows.filter(row => row.type === 'STANDARD_AUCTION_OUTBID_REFUND').reduce((sum, row) => sum + row.amount, 0), 300);
  assert.equal(rows.filter(row => row.type === 'STANDARD_AUCTION_SETTLEMENT_CREDIT').reduce((sum, row) => sum + row.amount, 0), 475);
  const expectedGeneration = Date.parse('2026-01-01T00:00:00.000Z');
  assert.ok(rows.every(row => row.clubCreatedAtMs === expectedGeneration), 'standard-market receipts retain bidder and seller generations');
  const transfer = (await db.collection('transfer_history').get()).docs[0];
  assert.equal(transfer.get('buyerClubCreatedAtMs'), expectedGeneration);
  assert.equal(transfer.get('sellerClubCreatedAtMs'), expectedGeneration);
});


test('Firestore Emulator standard transfer-market concurrent bids serialize without double-charging', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('standard-race-seller').set({
    credits: 0,
    ownedPlayers: [{ id: 'standard-race-player', name: 'Race Player', onTransferUntil: new Date(now + 60 * 60 * 1000).toISOString(), transferMarketId: 'standard-race' }],
  });
  await db.collection('players_v14').doc('standard-race-bidder').set({ credits: 1000, displayName: 'Race Bidder' });
  const lotRef = db.collection('market_v7').doc('standard-race');
  await lotRef.set({
    sellerId: 'standard-race-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'standard-race-player', name: 'Race Player' },
    isPro: false,
    isYouth: false,
  });

  const outcomes = await Promise.allSettled([
    placeStandardMarketBidWithDb(db, 'standard-race-bidder', 'standard-race', 300),
    placeStandardMarketBidWithDb(db, 'standard-race-bidder', 'standard-race', 400),
  ]);
  assert.ok(outcomes.some(result => result.status === 'fulfilled'));
  const rejected = outcomes.find(result => result.status === 'rejected');
  if (rejected) assert.match(String(rejected.reason?.message || ''), /BID_TOO_LOW/);

  const bidder = await db.collection('players_v14').doc('standard-race-bidder').get();
  const lot = await lotRef.get();
  assert.equal(bidder.get('credits'), 600);
  assert.equal(lot.get('highestBidderId'), 'standard-race-bidder');
  assert.equal(lot.get('currentBid'), 400);
  assert.equal(lot.get('escrowedAmount'), 400);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'standard-race').get();
  const rows = ledger.docs.map(doc => doc.data());
  assert.equal(rows.filter(row => row.type === 'STANDARD_AUCTION_BID_ESCROW').reduce((sum, row) => sum - row.amount, 0), 400);
  assert.equal(rows.filter(row => row.type === 'SPECIAL_AUCTION_OUTBID_REFUND').length, 0);
});

test('Firestore Emulator standard transfer-market insufficient funds leave no partial writes', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('standard-poor-seller').set({
    credits: 0,
    ownedPlayers: [{ id: 'standard-poor-player', name: 'Poor Bidder Player', onTransferUntil: new Date(now + 60 * 60 * 1000).toISOString(), transferMarketId: 'standard-poor-lot' }],
  });
  await db.collection('players_v14').doc('standard-poor-bidder').set({ credits: 250 });
  const lotRef = db.collection('market_v7').doc('standard-poor-lot');
  await lotRef.set({
    sellerId: 'standard-poor-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'standard-poor-player', name: 'Poor Bidder Player' },
    isPro: false,
    isYouth: false,
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'standard-poor-bidder', 'standard-poor-lot', 300),
    /INSUFFICIENT_FUNDS/,
  );
  assert.equal((await db.collection('players_v14').doc('standard-poor-bidder').get()).get('credits'), 250);
  const lot = await lotRef.get();
  assert.equal(lot.get('highestBidderId'), null);
  assert.equal(lot.get('currentBid'), 200);
  assert.equal(lot.get('escrowedAmount'), undefined);
  assert.deepEqual(lot.get('bidders'), []);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});


test('Firestore Emulator settles legacy listings without escrow by charging the winner exactly once', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('legacy-seller').set({
    credits: 50,
    ownedPlayers: [{ id: 'legacy-player', name: 'Legacy Player', onTransferUntil: 'reserved', transferMarketId: 'legacy-no-escrow' }],
  });
  await db.collection('players_v14').doc('legacy-buyer').set({ credits: 1000, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('legacy-no-escrow');
  await lotRef.set({
    sellerId: 'legacy-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    highestBidderUid: 'legacy-buyer',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    currentBid: 400,
    startingPrice: 200,
    currency: 'credits',
    expiresAt: new Date(Date.now() - 1000).toISOString(),
    heroData: { id: 'legacy-player', name: 'Legacy Player' },
    isYouth: false,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.equal((await lotRef.get()).exists, false);
  assert.equal((await db.collection('players_v14').doc('legacy-buyer').get()).get('credits'), 600);
  assert.equal((await db.collection('players_v14').doc('legacy-seller').get()).get('credits'), 430);
  assert.deepEqual((await db.collection('players_v14').doc('legacy-seller').get()).get('ownedPlayers'), []);
  assert.deepEqual(
    (await db.collection('players_v14').doc('legacy-buyer').get()).get('ownedPlayers').map(player => player.id),
    ['legacy-player'],
  );
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'legacy-no-escrow').get();
  assert.equal(ledger.docs.filter(doc => doc.get('type') === 'STANDARD_AUCTION_SETTLEMENT_DEBIT').length, 1);
  assert.equal(ledger.docs.filter(doc => doc.get('type') === 'STANDARD_AUCTION_SETTLEMENT_CREDIT').length, 1);
  assert.equal((await db.collection('transfer_history').get()).size, 1);
});

test('Firestore Emulator refunds escrow when the seller account has disappeared', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('legacy-buyer').set({ credits: 600, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('missing-seller');
  await lotRef.set(expiredLot({
    sellerId: 'deleted-seller',
    highestBidderId: null,
    highestBidderUid: 'legacy-buyer',
    currentBid: 400,
    escrowedAmount: 400,
    heroData: { id: 'unavailable-player', name: 'Unavailable Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await db.collection('players_v14').doc('legacy-buyer').get()).get('credits'), 1000);
  assert.equal((await lotRef.get()).exists, false);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'missing-seller').get();
  assert.equal(ledger.size, 1);
  assert.equal(ledger.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_REFUND');
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});


test('Firestore Emulator expires a legacy no-escrow lot without charging a winner who cannot afford it', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('legacy-poor-seller').set({
    credits: 20,
    ownedPlayers: [{ id: 'legacy-poor-player', name: 'Legacy Poor Player', onTransferUntil: 'reserved', transferMarketId: 'legacy-poor-lot' }],
  });
  await db.collection('players_v14').doc('legacy-poor-buyer').set({ credits: 100, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('legacy-poor-lot');
  await lotRef.set({
    sellerId: 'legacy-poor-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    highestBidderUid: 'legacy-poor-buyer',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    currentBid: 400,
    startingPrice: 200,
    currency: 'credits',
    expiresAt: new Date(Date.now() - 1000).toISOString(),
    heroData: { id: 'legacy-poor-player', name: 'Legacy Poor Player' },
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await db.collection('players_v14').doc('legacy-poor-buyer').get()).get('credits'), 100);
  const seller = await db.collection('players_v14').doc('legacy-poor-seller').get();
  assert.equal(seller.get('credits'), 20);
  assert.equal(seller.get('ownedPlayers')[0].onTransferUntil, null);
  assert.equal((await lotRef.get()).exists, false);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});

test('Firestore Emulator refunds a valid escrow when the buyer already owns the listed player', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('duplicate-owner-seller').set({
    credits: 10,
    ownedPlayers: [{ id: 'duplicate-player', name: 'Duplicate Player', onTransferUntil: 'reserved', transferMarketId: 'duplicate-owner-lot' }],
  });
  await db.collection('players_v14').doc('duplicate-owner-buyer').set({
    credits: 500,
    ownedPlayers: [{ id: 'duplicate-player', name: 'Duplicate Player' }],
  });
  const lotRef = db.collection('market_v7').doc('duplicate-owner-lot');
  await lotRef.set(expiredLot({
    sellerId: 'duplicate-owner-seller',
    highestBidderId: 'duplicate-owner-buyer',
    currentBid: 400,
    startingPrice: 200,
    escrowedAmount: 400,
    heroData: { id: 'duplicate-player', name: 'Duplicate Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await db.collection('players_v14').doc('duplicate-owner-buyer').get()).get('credits'), 900);
  const seller = await db.collection('players_v14').doc('duplicate-owner-seller').get();
  assert.equal(seller.get('credits'), 10);
  assert.equal(seller.get('ownedPlayers')[0].onTransferUntil, null);
  assert.equal((await lotRef.get()).exists, false);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', 'duplicate-owner-lot').get();
  assert.equal(ledger.size, 1);
  assert.equal(ledger.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_REFUND');
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});


test('Firestore Emulator refunds a malformed self-bid and unlocks the seller player without transferring it', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerId = 'self-bidding-seller';
  const lotId = 'legacy-self-bid-lot';
  await db.collection('players_v14').doc(sellerId).set({
    credits: 100,
    ownedPlayers: [{
      id: 'self-bid-player',
      name: 'Locked Player',
      onTransferUntil: 'reserved',
      transferMarketId: lotId,
    }],
  });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set(expiredLot({
    sellerId,
    highestBidderId: sellerId,
    currentBid: 300,
    startingPrice: 200,
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    heroData: { id: 'self-bid-player', name: 'Locked Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);

  const seller = await db.collection('players_v14').doc(sellerId).get();
  assert.equal(seller.get('credits'), 400, 'the malformed self-bid escrow is returned exactly once');
  assert.deepEqual(seller.get('ownedPlayers'), [{
    id: 'self-bid-player',
    name: 'Locked Player',
    onTransferUntil: null,
    transferMarketId: null,
  }]);
  const refund = await db.collection('economy_transactions').where('referenceId', '==', lotId).get();
  assert.equal(refund.size, 1);
  assert.equal(refund.docs[0].get('amount'), 300);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});


test('Firestore Emulator rejects malformed fractional auction balances without partial bid or refund writes', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('fractional-bidder').set({ credits: 1000.5, ownedPlayers: [] });
  await db.collection('players_v14').doc('fractional-seller').set({
    credits: 20,
    ownedPlayers: [{ id: 'fractional-player', name: 'Fractional Player', onTransferUntil: new Date(now + 60 * 60 * 1000).toISOString(), transferMarketId: 'fractional-bid' }],
  });
  const bidLot = db.collection('market_v7').doc('fractional-bid');
  await bidLot.set({
    sellerId: 'fractional-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'fractional-player', name: 'Fractional Player' },
    isPro: false,
    isYouth: false,
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'fractional-bidder', 'fractional-bid', 300),
    /AUCTION_BALANCE_INVALID/,
  );
  assert.equal((await db.collection('players_v14').doc('fractional-bidder').get()).get('credits'), 1000.5);
  assert.equal((await bidLot.get()).get('highestBidderId'), null);

  const refundLot = db.collection('market_v7').doc('fractional-refund');
  await refundLot.set(expiredLot({
    sellerId: 'fractional-seller',
    highestBidderId: 'fractional-bidder',
    currentBid: 300,
    startingPrice: 200,
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    heroData: { id: 'missing-player', name: 'Missing Player' },
  }));
  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.ok(result.errors.some(error => error.id === 'fractional-refund' && /AUCTION_BALANCE_INVALID/.test(error.error)));
  assert.equal((await refundLot.get()).exists, true);
  assert.equal((await db.collection('players_v14').doc('fractional-bidder').get()).get('credits'), 1000.5);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator preserves escrow and lots when seller or buyer rosters are malformed', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  await db.collection('players_v14').doc('duplicate-roster-seller').set({
    credits: 25,
    ownedPlayers: [
      { id: 'duplicate-roster-player', name: 'Duplicate Player', onTransferUntil: 'reserved', transferMarketId: 'duplicate-roster-lot' },
      { id: 'duplicate-roster-player', name: 'Duplicate Player Copy', onTransferUntil: 'reserved', transferMarketId: 'duplicate-roster-lot' },
    ],
  });
  await db.collection('players_v14').doc('duplicate-roster-buyer').set({
    credits: 600,
    ownedPlayers: [],
  });
  await db.collection('market_v7').doc('duplicate-roster-lot').set(expiredLot({
    sellerId: 'duplicate-roster-seller',
    highestBidderId: 'duplicate-roster-buyer',
    currentBid: 400,
    escrowedAmount: 400,
    heroData: { id: 'duplicate-roster-player', name: 'Duplicate Player' },
  }));

  await db.collection('players_v14').doc('malformed-roster-seller').set({
    credits: 25,
    ownedPlayers: [{ id: 'malformed-roster-player', name: 'Malformed Roster Player' }],
  });
  await db.collection('players_v14').doc('malformed-roster-buyer').set({
    credits: 600,
    ownedPlayers: { corrupted: true },
  });
  await db.collection('market_v7').doc('malformed-roster-lot').set(expiredLot({
    sellerId: 'malformed-roster-seller',
    highestBidderId: 'malformed-roster-buyer',
    currentBid: 400,
    escrowedAmount: 400,
    heroData: { id: 'malformed-roster-player', name: 'Malformed Roster Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.equal(result.recoveryRequired, 2);
  assert.equal(
    (await db.collection('market_v7').doc('duplicate-roster-lot').get()).get('recoveryReason'),
    'AUCTION_SELLER_PLAYER_DUPLICATE',
  );
  assert.equal(
    (await db.collection('market_v7').doc('malformed-roster-lot').get()).get('recoveryReason'),
    'AUCTION_BUYER_ROSTER_INVALID',
  );

  for (const lotId of ['duplicate-roster-lot', 'malformed-roster-lot']) {
    assert.equal((await db.collection('market_v7').doc(lotId).get()).exists, true);
  }
  assert.equal((await db.collection('players_v14').doc('duplicate-roster-buyer').get()).get('credits'), 600);
  assert.equal((await db.collection('players_v14').doc('malformed-roster-buyer').get()).get('credits'), 600);
  assert.equal((await db.collection('players_v14').doc('duplicate-roster-seller').get()).get('credits'), 25);
  assert.equal((await db.collection('players_v14').doc('malformed-roster-seller').get()).get('credits'), 25);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});

test('Firestore Emulator rejects bids on explicitly settled or expired lots without changing escrow or balances', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

  for (const status of ['settled', 'expired']) {
    const standardLotId = `terminal-standard-${status}`;
    const specialLotId = `terminal-pro-${status}`;
    await db.collection('players_v14').doc(`standard-buyer-${status}`).set({ credits: 1000 });
    await db.collection('players_v14').doc(`pro-buyer-${status}`).set({ crystals: 1000 });
    await db.collection('market_v7').doc(standardLotId).set({
      status, sellerId: 'seller', currency: 'credits', currentBid: 100, startingPrice: 100,
      highestBidderId: null, expiresAt,
    });
    await db.collection('market_v7').doc(specialLotId).set({
      status, sellerId: 'seller', isPro: true, currency: 'crystals', currentBid: 100,
      startingPrice: 100, highestBidderId: null, expiresAt,
    });

    await assert.rejects(
      placeStandardMarketBidWithDb(db, `standard-buyer-${status}`, standardLotId, 103),
      /MARKET_LOT_NOT_ACTIVE/,
    );
    await assert.rejects(
      placeSpecialMarketBidWithDb(db, `pro-buyer-${status}`, specialLotId, 103, 'pro'),
      /MARKET_LOT_NOT_ACTIVE/,
    );

    assert.equal((await db.collection('players_v14').doc(`standard-buyer-${status}`).get()).get('credits'), 1000);
    assert.equal((await db.collection('players_v14').doc(`pro-buyer-${status}`).get()).get('crystals'), 1000);
    assert.equal((await db.collection('market_v7').doc(standardLotId).get()).get('status'), status);
    assert.equal((await db.collection('market_v7').doc(specialLotId).get()).get('status'), status);
    assert.equal((await db.collection('economy_transactions').where('referenceId', 'in', [standardLotId, specialLotId]).get()).size, 0);
  }
});

test('Firestore Emulator processes expired auction lots page-by-page beyond the 200-document scan boundary', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const firestore = db.collection('market_v7').firestore;
  const batch = firestore.batch();
  const now = new Date(Date.now() - 60_000).toISOString();
  const lotIds = Array.from({ length: 205 }, (_, index) => `page-lot-${String(index).padStart(3, '0')}`);

  for (const id of lotIds) {
    batch.set(db.collection('market_v7').doc(id), {
      sellerId: '',
      highestBidderId: null,
      currentBid: 0,
      startingPrice: 0,
      currency: 'credits',
      escrowedAmount: 0,
      expiresAt: now,
      heroData: { id: `player-${id}`, name: 'Expired Player' },
      isYouth: false,
    });
  }
  await batch.commit();

  const firstRun = await runTransferMarketExpirySweepWithDb(db, { maxPages: 1 });
  assert.equal(firstRun.success, true);
  assert.equal(firstRun.complete, false);
  assert.equal(firstRun.continuation, true);
  assert.equal(firstRun.scanned, 200);
  assert.equal(firstRun.settled, 200);
  assert.equal((await db.collection('market_v7').get()).size, 5);
  const checkpoint = await db.collection('system_jobs_v1').doc('market_expiry_sweep').get();
  assert.equal(checkpoint.get('cursorId'), 'page-lot-199');
  assert.equal(checkpoint.get('leaseOwner'), null);

  const secondRun = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(secondRun.success, true);
  assert.equal(secondRun.complete, true);
  assert.equal(secondRun.continuation, false);
  assert.equal(secondRun.scanned, 5);
  assert.equal(secondRun.due, 5);
  assert.equal(secondRun.settled, 5);
  assert.equal(secondRun.expiredWithoutSale, 5);
  assert.equal((await db.collection('market_v7').get()).size, 0);
  assert.equal((await checkpoint.ref.get()).get('cursorId'), null);
});

test('Firestore Emulator prevents overlapping market expiry sweeps with an active lease', {
  skip: !process.env.FIRESTORE_EMULATOR_HOST,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const lotRef = db.collection('market_v7').doc('lease-protected-lot');
  await lotRef.set(expiredLot({ sellerId: '', highestBidderId: null }));
  await db.collection('system_jobs_v1').doc('market_expiry_sweep').set({
    leaseOwner: 'another-worker',
    leaseUntilMs: Date.now() + 60_000,
    cursorId: null,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.equal(result.busy, true);
  assert.ok(result.errors.some(error => error.error === 'MARKET_EXPIRY_SWEEP_BUSY'));
  assert.equal((await lotRef.get()).exists, true);
});


test('Firestore Emulator keeps a player reserved by a newer listing when an older expired lot settles', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerRef = db.collection('players_v14').doc('seller-1');
  const buyerRef = db.collection('players_v14').doc('buyer-1');
  const newerExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  await sellerRef.set({
    credits: 25,
    ownedPlayers: [{
      id: 'hero-1',
      name: 'Relisted Hero',
      onTransferUntil: newerExpiry,
      transferMarketId: 'newer-active-lot',
    }],
  });
  await buyerRef.set({ credits: 0, ownedPlayers: [] });
  const staleLotRef = db.collection('market_v7').doc('older-expired-lot');
  await staleLotRef.set(expiredLot({
    sellerId: 'seller-1',
    highestBidderId: 'buyer-1',
    currentBid: 1000,
    startingPrice: 500,
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    heroData: { id: 'hero-1', name: 'Relisted Hero' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await staleLotRef.get()).exists, false);

  const seller = await sellerRef.get();
  const sellerPlayers = seller.get('ownedPlayers');
  assert.equal(seller.get('credits'), 25, 'the stale lot must not credit the seller');
  assert.equal(sellerPlayers.length, 1);
  assert.equal(sellerPlayers[0].transferMarketId, 'newer-active-lot');
  assert.equal(sellerPlayers[0].onTransferUntil, newerExpiry);
  assert.equal((await buyerRef.get()).get('credits'), 1000, 'the stale lot escrow is refunded exactly once');
  assert.equal((await db.collection('transfer_history').get()).size, 0);
  const refunds = await db.collection('economy_transactions').where('referenceId', '==', 'older-expired-lot').get();
  assert.equal(refunds.size, 1);
  assert.equal(refunds.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_REFUND');
});


test('Firestore Emulator rejects bids against a stale lot after the seller relists the player', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const lockUntil = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('relisted-seller').set({
    credits: 0,
    ownedPlayers: [{
      id: 'relisted-player',
      name: 'Relisted Player',
      onTransferUntil: lockUntil,
      transferMarketId: 'newer-active-listing',
    }],
  });
  await db.collection('players_v14').doc('stale-bidder').set({ credits: 1000, ownedPlayers: [] });
  const staleLot = db.collection('market_v7').doc('older-listing');
  await staleLot.set({
    sellerId: 'relisted-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: lockUntil,
    heroData: { id: 'relisted-player', name: 'Relisted Player' },
    isPro: false,
    isYouth: false,
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'stale-bidder', 'older-listing', 300),
    /MARKET_LOT_STALE/,
  );
  assert.equal((await db.collection('players_v14').doc('stale-bidder').get()).get('credits'), 1000);
  assert.equal((await staleLot.get()).get('highestBidderId'), null);
  assert.equal((await staleLot.get()).get('currentBid'), 200);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});


test('Firestore Emulator extends the seller reservation together with an anti-sniping lot extension', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const initialExpiry = new Date(now + 5 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('anti-snipe-seller').set({
    credits: 0,
    ownedPlayers: [{
      id: 'anti-snipe-player',
      name: 'Anti Snipe Player',
      onTransferUntil: initialExpiry,
      transferMarketId: 'anti-snipe-lot',
    }],
  });
  await db.collection('players_v14').doc('anti-snipe-bidder').set({ credits: 1000, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('anti-snipe-lot');
  await lotRef.set({
    sellerId: 'anti-snipe-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: initialExpiry,
    heroData: { id: 'anti-snipe-player', name: 'Anti Snipe Player' },
    isPro: false,
    isYouth: false,
  });

  await placeStandardMarketBidWithDb(db, 'anti-snipe-bidder', 'anti-snipe-lot', 300);
  const [lot, seller] = await Promise.all([
    lotRef.get(),
    db.collection('players_v14').doc('anti-snipe-seller').get(),
  ]);
  const sellerPlayer = seller.get('ownedPlayers')[0];
  assert.ok(Date.parse(lot.get('expiresAt')) > Date.parse(initialExpiry));
  assert.equal(sellerPlayer.onTransferUntil, lot.get('expiresAt'));
  assert.equal(sellerPlayer.transferMarketId, 'anti-snipe-lot');
});

test('Firestore Emulator extends the Youth seller reservation with an anti-sniping lot extension', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const initialExpiry = new Date(now + 5 * 60 * 1000).toISOString();
  const extendedExpiry = new Date(now + 10 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('youth-seller').set({
    credits: 0,
    youthAcademyPlayers: [{
      id: 'youth-player',
      name: 'Youth Player',
      onTransferUntil: initialExpiry,
      transferMarketId: 'youth-anti-snipe',
    }],
  });
  await db.collection('players_v14').doc('youth-buyer').set({ credits: 500, activeLicenseTier: 1, youthAcademyPlayers: [] });
  const lotRef = db.collection('market_v7').doc('youth-anti-snipe');
  await lotRef.set({
    sellerId: 'youth-seller', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isYouth: true, currency: 'credits',
    currentBid: 100, startingPrice: 100, highestBidderId: null, bidders: [],
    expiresAt: initialExpiry, heroData: { id: 'youth-player', name: 'Youth Player' },
  });

  await placeSpecialMarketBidWithDb(db, 'youth-buyer', 'youth-anti-snipe', 250, 'youth', now);
  assert.equal((await lotRef.get()).get('expiresAt'), extendedExpiry);
  const sellerAfterBid = await db.collection('players_v14').doc('youth-seller').get();
  assert.equal(sellerAfterBid.get('youthAcademyPlayers')[0].onTransferUntil, extendedExpiry);

  await lotRef.update({ expiresAt: new Date(now - 1).toISOString() });
  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.deepEqual((await db.collection('players_v14').doc('youth-buyer').get()).get('youthAcademyPlayers').map(player => player.id), ['youth-player']);
  assert.deepEqual((await db.collection('players_v14').doc('youth-seller').get()).get('youthAcademyPlayers'), []);
});

test('Firestore Emulator rejects a Youth bid against a stale seller reservation before charging escrow', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('youth-seller').set({
    credits: 0,
    youthAcademyPlayers: [{
      id: 'youth-player',
      onTransferUntil: expiresAt,
      transferMarketId: 'different-lot',
    }],
  });
  await db.collection('players_v14').doc('youth-buyer').set({ credits: 500 });
  await db.collection('market_v7').doc('stale-youth-lot').set({
    sellerId: 'youth-seller', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isYouth: true, currency: 'credits',
    currentBid: 100, startingPrice: 100, highestBidderId: null,
    expiresAt, heroData: { id: 'youth-player' },
  });

  await assert.rejects(
    placeSpecialMarketBidWithDb(db, 'youth-buyer', 'stale-youth-lot', 250, 'youth', now),
    /MARKET_LOT_STALE/,
  );
  assert.equal((await db.collection('players_v14').doc('youth-buyer').get()).get('credits'), 500);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('market_v7').doc('stale-youth-lot').get()).get('highestBidderId'), null);
});

test('Firestore Emulator refunds escrow and unlocks a Youth player when its reservation expires before the lot', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const lotExpiry = new Date(now - 60 * 1000).toISOString();
  const shorterLock = new Date(now - 120 * 1000).toISOString();
  await db.collection('players_v14').doc('youth-seller').set({
    credits: 0,
    youthAcademyPlayers: [{
      id: 'youth-player',
      onTransferUntil: shorterLock,
      transferMarketId: 'short-youth-lock',
    }],
  });
  await db.collection('players_v14').doc('youth-buyer').set({
    credits: 250,
    youthAcademyPlayers: [],
  });
  const lotRef = db.collection('market_v7').doc('short-youth-lock');
  await lotRef.set({
    sellerId: 'youth-seller', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isYouth: true, currency: 'credits',
    currentBid: 250, startingPrice: 100, highestBidderId: 'youth-buyer',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    escrowCurrency: 'credits', escrowedAmount: 250,
    expiresAt: lotExpiry, heroData: { id: 'youth-player', name: 'Youth Player' },
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);
  const seller = await db.collection('players_v14').doc('youth-seller').get();
  assert.equal(seller.get('youthAcademyPlayers')[0].transferMarketId, null);
  assert.equal(seller.get('youthAcademyPlayers')[0].onTransferUntil, null);
  const buyer = await db.collection('players_v14').doc('youth-buyer').get();
  assert.equal(buyer.get('credits'), 500);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
  assert.equal((await db.collection('economy_transactions').where('referenceId', '==', 'short-youth-lock').get()).size, 1);
});


test('Firestore Emulator creates distinct standard listing IDs for same-millisecond concurrent listings and atomically reserves both players', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = 1_800_000_000_000;
  await db.collection('players_v14').doc('listing-seller').set({
    createdAt: '2026-01-01T00:00:00.000Z',
    displayName: 'Listing Seller',
    ownedPlayers: [
      { id: 'standard-player-a', name: 'Standard A', overallRating: 60, proStats: {} },
      { id: 'standard-player-b', name: 'Standard B', overallRating: 70, proStats: {} },
    ],
  });

  const [first, second] = await Promise.all([
    createStandardMarketListingWithDb(db, 'listing-seller', 'standard-player-a', now),
    createStandardMarketListingWithDb(db, 'listing-seller', 'standard-player-b', now),
  ]);
  assert.notEqual(first.agentId, second.agentId);
  const [firstLot, secondLot, seller] = await Promise.all([
    db.collection('market_v7').doc(first.agentId).get(),
    db.collection('market_v7').doc(second.agentId).get(),
    db.collection('players_v14').doc('listing-seller').get(),
  ]);
  assert.equal(firstLot.exists, true);
  assert.equal(secondLot.exists, true);
  assert.equal(firstLot.get('sellerId'), 'listing-seller');
  assert.equal(secondLot.get('sellerId'), 'listing-seller');
  assert.equal(firstLot.get('sellerClubCreatedAtMs'), Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(secondLot.get('sellerClubCreatedAtMs'), Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(firstLot.get('currency'), 'credits');
  assert.equal(secondLot.get('currency'), 'credits');
  assert.ok(Number.isSafeInteger(firstLot.get('currentBid')) && firstLot.get('currentBid') > 0);
  assert.ok(Number.isSafeInteger(secondLot.get('currentBid')) && secondLot.get('currentBid') > 0);

  const players = seller.get('ownedPlayers');
  const firstPlayer = players.find(player => player.id === 'standard-player-a');
  const secondPlayer = players.find(player => player.id === 'standard-player-b');
  assert.equal(firstPlayer.transferMarketId, first.agentId);
  assert.equal(secondPlayer.transferMarketId, second.agentId);
  assert.equal(firstPlayer.onTransferUntil, first.expiresAt);
  assert.equal(secondPlayer.onTransferUntil, second.expiresAt);
});

test('Firestore Emulator rejects duplicate standard ownership and malformed market prices before writes', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = 1_800_000_000_000;
  await db.collection('players_v14').doc('ambiguous-seller').set({
    createdAt: '2026-01-01T00:00:00.000Z',
    ownedPlayers: [
      { id: 'duplicate-player', overallRating: 50, proStats: {} },
      { id: 'duplicate-player', overallRating: 60, proStats: {} },
    ],
    youthAcademyPlayers: [],
  });
  await db.collection('players_v14').doc('malformed-price-seller').set({
    createdAt: '2026-01-01T00:00:00.000Z',
    ownedPlayers: [{ id: 'malformed-price-player', overallRating: 'corrupt', proStats: {} }],
    youthAcademyPlayers: [],
  });

  await assert.rejects(
    createStandardMarketListingWithDb(db, 'ambiguous-seller', 'duplicate-player', now),
    /PLAYER_OWNERSHIP_AMBIGUOUS/,
  );
  await assert.rejects(
    createStandardMarketListingWithDb(db, 'malformed-price-seller', 'malformed-price-player', now),
    /MARKET_PRICE_INVALID/,
  );
  assert.equal((await db.collection('market_v7').get()).size, 0);
  const [seller, malformedPriceSeller] = await Promise.all([
    db.collection('players_v14').doc('ambiguous-seller').get(),
    db.collection('players_v14').doc('malformed-price-seller').get(),
  ]);
  assert.equal(seller.get('ownedPlayers').every(player => !player.transferMarketId), true);
  assert.equal(malformedPriceSeller.get('ownedPlayers').every(player => !player.transferMarketId), true);
});

test('Firestore Emulator creates distinct Youth listing IDs for same-millisecond concurrent listings and validates rating before writes', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = 1_800_000_000_000;
  await db.collection('players_v14').doc('youth-listing-seller').set({
    createdAt: '2026-01-01T00:00:00.000Z',
    displayName: 'Youth Seller',
    youthAcademyPlayers: [
      { id: 'youth-player-a', name: 'Youth A', overallRating: 55 },
      { id: 'youth-player-b', name: 'Youth B', overallRating: 65 },
      { id: 'youth-player-invalid', name: 'Invalid Youth', overallRating: 101 },
    ],
  });

  const [first, second] = await Promise.all([
    createYouthMarketListingWithDb(db, 'youth-listing-seller', 'youth-player-a', now),
    createYouthMarketListingWithDb(db, 'youth-listing-seller', 'youth-player-b', now),
  ]);
  assert.notEqual(first.marketId, second.marketId);
  const [firstLot, secondLot, seller] = await Promise.all([
    db.collection('market_v7').doc(first.marketId).get(),
    db.collection('market_v7').doc(second.marketId).get(),
    db.collection('players_v14').doc('youth-listing-seller').get(),
  ]);
  assert.equal(firstLot.exists, true);
  assert.equal(secondLot.exists, true);
  assert.equal(firstLot.get('currentBid'), 300000);
  assert.equal(secondLot.get('currentBid'), 350000);
  assert.equal(firstLot.get('sellerClubCreatedAtMs'), Date.parse('2026-01-01T00:00:00.000Z'));
  assert.equal(secondLot.get('sellerClubCreatedAtMs'), Date.parse('2026-01-01T00:00:00.000Z'));
  const players = seller.get('youthAcademyPlayers');
  assert.equal(players.find(player => player.id === 'youth-player-a').transferMarketId, first.marketId);
  assert.equal(players.find(player => player.id === 'youth-player-b').transferMarketId, second.marketId);

  await assert.rejects(
    createYouthMarketListingWithDb(db, 'youth-listing-seller', 'youth-player-invalid', now),
    /MARKET_PRICE_INVALID/,
  );
  assert.equal((await db.collection('market_v7').get()).size, 2);
  const afterInvalid = await db.collection('players_v14').doc('youth-listing-seller').get();
  assert.equal(afterInvalid.get('youthAcademyPlayers').find(player => player.id === 'youth-player-invalid').transferMarketId, undefined);
});

test('Firestore Emulator rejects standard bids when a legacy lot records the seller as its highest bidder', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('self-bid-seller').set({
    credits: 700,
    ownedPlayers: [{
      id: 'self-bid-player',
      name: 'Self Bid Player',
      onTransferUntil: expiresAt,
      transferMarketId: 'self-bid-lot',
    }],
  });
  await db.collection('players_v14').doc('self-bid-buyer').set({
    credits: 1000,
    activeLicenseTier: 1,
    ownedPlayers: [],
  });
  const lotRef = db.collection('market_v7').doc('self-bid-lot');
  await lotRef.set({
    sellerId: 'self-bid-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 300,
    startingPrice: 200,
    highestBidderId: 'self-bid-seller',
    highestBidderName: 'Seller',
    bidders: ['self-bid-seller'],
    escrowedAmount: 300,
    escrowCurrency: 'credits',
    expiresAt,
    heroData: { id: 'self-bid-player', name: 'Self Bid Player' },
    isPro: false,
    isYouth: false,
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'self-bid-buyer', 'self-bid-lot', 400),
    /MARKET_PREVIOUS_BIDDER_INVALID/,
  );

  const seller = await db.collection('players_v14').doc('self-bid-seller').get();
  const buyer = await db.collection('players_v14').doc('self-bid-buyer').get();
  const lot = await lotRef.get();
  assert.equal(seller.get('credits'), 700, 'rejected bids must not refund the legacy seller escrow');
  assert.equal(buyer.get('credits'), 1000, 'rejected bids must not charge the new bidder');
  assert.equal(lot.get('highestBidderId'), 'self-bid-seller');
  assert.equal(lot.get('currentBid'), 300);
  assert.equal(lot.get('escrowedAmount'), 300);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});


test('auction identity resolution falls back from blank canonical bidder IDs to legacy UID aliases', () => {
  assert.equal(normalizeAuctionUserId(' seller-1 '), 'seller-1');
  assert.equal(normalizeAuctionUserId('   '), '');
  assert.equal(resolveAuctionBidderId({ highestBidderId: '   ', highestBidderUid: 'buyer-1' }), 'buyer-1');
  assert.equal(resolveAuctionBidderId({ highestBidderId: ' buyer-2 ', highestBidderUid: 'buyer-1' }), 'buyer-2');
  assert.equal(resolveAuctionBidderId({ highestBidderId: '  ', highestBidderUid: '  ' }), '');
});

test('system auction rotation never prunes a lot with a bidder hidden behind a blank canonical ID', () => {
  assert.equal(canPruneUnbidSystemAuctionLot({ highestBidderId: '  ', highestBidderUid: 'buyer-1', escrowedAmount: 0 }), false);
  assert.equal(canPruneUnbidSystemAuctionLot({ highestBidderId: '  ', highestBidderUid: '  ', escrowedAmount: 0 }), true);
});


test('Firestore Emulator resolves legacy bidder UID aliases when accepting standard, PRO and Youth outbids', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();

  await db.collection('players_v14').doc('standard-seller').set({
    credits: 0,
    ownedPlayers: [{ id: 'standard-legacy-player', name: 'Standard Legacy Player', onTransferUntil: expiresAt, transferMarketId: 'standard-legacy-alias' }],
  });
  await db.collection('players_v14').doc('standard-previous').set({ credits: 700, ownedPlayers: [] });
  await db.collection('players_v14').doc('standard-buyer').set({ credits: 1000, ownedPlayers: [] });
  await db.collection('market_v7').doc('standard-legacy-alias').set({
    sellerId: 'standard-seller', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), marketType: 'player', currency: 'credits',
    currentBid: 200, startingPrice: 100, highestBidderId: '   ', highestBidderUid: 'standard-previous',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    escrowCurrency: 'credits', escrowedAmount: 200, expiresAt,
    heroData: { id: 'standard-legacy-player', name: 'Standard Legacy Player' }, isPro: false, isYouth: false,
  });
  await placeStandardMarketBidWithDb(db, 'standard-buyer', 'standard-legacy-alias', 300);
  assert.equal((await db.collection('players_v14').doc('standard-previous').get()).get('credits'), 900);
  assert.equal((await db.collection('players_v14').doc('standard-buyer').get()).get('credits'), 700);
  assert.equal((await db.collection('market_v7').doc('standard-legacy-alias').get()).get('highestBidderId'), 'standard-buyer');

  await db.collection('players_v14').doc('pro-seller').set({ crystals: 0, ownedPlayers: [] });
  await db.collection('players_v14').doc('pro-previous').set({ crystals: 700, ownedPlayers: [] });
  await db.collection('players_v14').doc('pro-buyer').set({ crystals: 1000, ownedPlayers: [] });
  await db.collection('market_v7').doc('pro-legacy-alias').set({
    sellerId: 'pro-seller', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isPro: true, currency: 'crystals',
    currentBid: 200, startingPrice: 200, highestBidderId: ' ', highestBidderUid: 'pro-previous',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    escrowCurrency: 'crystals', escrowedAmount: 200, expiresAt,
    heroData: { id: 'pro-legacy-player', name: 'PRO Legacy Player' },
  });
  await placeSpecialMarketBidWithDb(db, 'pro-buyer', 'pro-legacy-alias', 300, 'pro', now);
  assert.equal((await db.collection('players_v14').doc('pro-previous').get()).get('crystals'), 900);
  assert.equal((await db.collection('players_v14').doc('pro-buyer').get()).get('crystals'), 700);
  assert.equal((await db.collection('market_v7').doc('pro-legacy-alias').get()).get('highestBidderId'), 'pro-buyer');

  await db.collection('players_v14').doc('youth-seller').set({
    credits: 0,
    youthAcademyPlayers: [{ id: 'youth-legacy-player', name: 'Youth Legacy Player', onTransferUntil: expiresAt, transferMarketId: 'youth-legacy-alias' }],
  });
  await db.collection('players_v14').doc('youth-previous').set({ credits: 700, youthAcademyPlayers: [] });
  await db.collection('players_v14').doc('youth-buyer').set({ credits: 1000, activeLicenseTier: 1, youthAcademyPlayers: [] });
  await db.collection('market_v7').doc('youth-legacy-alias').set({
    sellerId: 'youth-seller', sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'), isYouth: true, currency: 'credits',
    currentBid: 100, startingPrice: 100, highestBidderId: ' ', highestBidderUid: 'youth-previous',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    escrowCurrency: 'credits', escrowedAmount: 100, expiresAt,
    heroData: { id: 'youth-legacy-player', name: 'Youth Legacy Player' },
  });
  await placeSpecialMarketBidWithDb(db, 'youth-buyer', 'youth-legacy-alias', 150, 'youth', now);
  assert.equal((await db.collection('players_v14').doc('youth-previous').get()).get('credits'), 800);
  assert.equal((await db.collection('players_v14').doc('youth-buyer').get()).get('credits'), 850);
  assert.equal((await db.collection('market_v7').doc('youth-legacy-alias').get()).get('highestBidderId'), 'youth-buyer');

  const ledger = await db.collection('economy_transactions').get();
  assert.equal(ledger.size, 6, 'each accepted outbid writes one escrow debit and one previous-bidder refund');
});

test('Firestore Emulator rejects a whitespace-padded PRO seller self-bid before charging escrow', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('pro-seller').set({ crystals: 1000, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc('padded-pro-seller');
  await lotRef.set({
    sellerId: ' pro-seller ', isPro: true, currency: 'crystals',
    currentBid: 100, startingPrice: 100, highestBidderId: null, bidders: [],
    expiresAt, heroData: { id: 'pro-player', name: 'PRO Player' },
  });

  await assert.rejects(
    placeSpecialMarketBidWithDb(db, 'pro-seller', 'padded-pro-seller', 150, 'pro', now),
    /SELLER_CANNOT_BID/,
  );
  assert.equal((await db.collection('players_v14').doc('pro-seller').get()).get('crystals'), 1000);
  assert.equal((await lotRef.get()).get('highestBidderId'), null);
  assert.equal((await lotRef.get()).get('escrowedAmount'), undefined);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator settles a legacy lot through highestBidderUid when highestBidderId is blank', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const lotId = 'legacy-bidder-alias-settlement';
  const sellerId = 'legacy-alias-seller';
  const buyerId = 'legacy-alias-buyer';
  const playerId = 'legacy-alias-player';
  await db.collection('players_v14').doc(sellerId).set({
    credits: 10,
    ownedPlayers: [{ id: playerId, name: 'Legacy Alias Player', onTransferUntil: 'reserved', transferMarketId: lotId }],
  });
  await db.collection('players_v14').doc(buyerId).set({ credits: 700, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set(expiredLot({
    sellerId,
    highestBidderId: '   ',
    highestBidderUid: buyerId,
    currentBid: 300,
    startingPrice: 200,
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    heroData: { id: playerId, name: 'Legacy Alias Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.equal(result.expiredWithoutSale, 0);
  assert.equal((await lotRef.get()).exists, false);
  const [seller, buyer] = await Promise.all([
    db.collection('players_v14').doc(sellerId).get(),
    db.collection('players_v14').doc(buyerId).get(),
  ]);
  assert.equal(seller.get('credits'), 295, 'seller receives the 300-credit sale less the 5% commission');
  assert.deepEqual(seller.get('ownedPlayers'), []);
  assert.equal(buyer.get('credits'), 700, 'valid escrow prevents a second buyer debit');
  assert.deepEqual(buyer.get('ownedPlayers').map(player => player.id), [playerId]);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', lotId).get();
  assert.equal(ledger.size, 1);
  assert.equal(ledger.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_CREDIT');
  assert.equal((await db.collection('transfer_history').get()).size, 1);
});


test('Firestore Emulator refunds a Youth auction when the buyer academy is full and unlocks only the matching seller lot', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const lotId = 'youth-capacity-lot';
  const sellerId = 'youth-capacity-seller';
  const buyerId = 'youth-capacity-buyer';
  const playerId = 'youth-capacity-player';
  const lockUntil = new Date(now + 60 * 60 * 1000).toISOString();
  const youthPlayer = {
    id: playerId,
    name: 'Capacity Youth',
    proStats: {},
    proTalents: {},
    onTransferUntil: lockUntil,
    transferMarketId: lotId,
  };
  await db.collection('players_v14').doc(sellerId).set({
    credits: 0,
    youthAcademyPlayers: [youthPlayer],
  });
  await db.collection('players_v14').doc(buyerId).set({
    credits: 0,
    academy: { youthBootcampLevel: 0 },
    youthAcademyPlayers: Array.from({ length: 10 }, (_, index) => ({ id: 'buyer-youth-' + index, proStats: {}, proTalents: {} })),
  });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set(expiredLot({
    sellerId,
    highestBidderId: buyerId,
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: new Date(now - 60_000).toISOString(),
    heroData: { id: playerId, name: 'Capacity Youth' },
    isYouth: true,
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);

  const [seller, buyer] = await Promise.all([
    db.collection('players_v14').doc(sellerId).get(),
    db.collection('players_v14').doc(buyerId).get(),
  ]);
  assert.equal(seller.get('youthAcademyPlayers').length, 1);
  assert.equal(seller.get('youthAcademyPlayers')[0].transferMarketId, null);
  assert.equal(seller.get('youthAcademyPlayers')[0].onTransferUntil, null);
  assert.equal(buyer.get('credits'), 1000, 'the reserved bid amount is refunded in full');
  assert.equal(buyer.get('youthAcademyPlayers').length, 10);
  const refund = await db.collection('economy_transactions').where('referenceId', '==', lotId).get();
  assert.equal(refund.size, 1);
  assert.equal(refund.docs[0].get('type'), 'SPECIAL_AUCTION_SETTLEMENT_REFUND');
});

test('Firestore Emulator never sells or unlocks a youth player reserved by a different lot', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const oldLotId = 'youth-old-lot';
  const currentLotId = 'youth-current-lot';
  const sellerId = 'youth-lock-seller';
  const buyerId = 'youth-lock-buyer';
  const playerId = 'youth-lock-player';
  const currentLockUntil = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc(sellerId).set({
    credits: 0,
    youthAcademyPlayers: [{
      id: playerId,
      name: 'Locked Youth',
      proStats: {},
      proTalents: {},
      onTransferUntil: currentLockUntil,
      transferMarketId: currentLotId,
    }],
  });
  await db.collection('players_v14').doc(buyerId).set({ credits: 0, youthAcademyPlayers: [] });
  const oldLotRef = db.collection('market_v7').doc(oldLotId);
  await oldLotRef.set(expiredLot({
    sellerId,
    highestBidderId: buyerId,
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: new Date(now - 60_000).toISOString(),
    heroData: { id: playerId, name: 'Locked Youth' },
    isYouth: true,
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  const [seller, buyer] = await Promise.all([
    db.collection('players_v14').doc(sellerId).get(),
    db.collection('players_v14').doc(buyerId).get(),
  ]);
  assert.equal(seller.get('youthAcademyPlayers')[0].transferMarketId, currentLotId);
  assert.equal(seller.get('youthAcademyPlayers')[0].onTransferUntil, currentLockUntil);
  assert.equal(buyer.get('credits'), 1000);
});


test('Firestore Emulator refunds a Youth auction when the buyer already owns the player in the senior roster', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const lotId = 'youth-senior-duplicate-lot';
  const sellerId = 'youth-senior-duplicate-seller';
  const buyerId = 'youth-senior-duplicate-buyer';
  const playerId = 'youth-senior-duplicate-player';
  const lockUntil = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc(sellerId).set({
    credits: 0,
    youthAcademyPlayers: [{
      id: playerId,
      name: 'Duplicate Youth',
      proStats: {},
      proTalents: {},
      onTransferUntil: lockUntil,
      transferMarketId: lotId,
    }],
  });
  await db.collection('players_v14').doc(buyerId).set({
    credits: 0,
    ownedPlayers: [{ id: playerId, name: 'Already Senior', proStats: {}, proTalents: {}, isYouth: false }],
    youthAcademyPlayers: [],
    academy: {},
  });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set(expiredLot({
    sellerId,
    highestBidderId: buyerId,
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: new Date(now - 60_000).toISOString(),
    heroData: { id: playerId, name: 'Duplicate Youth' },
    isYouth: true,
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  const [seller, buyer] = await Promise.all([
    db.collection('players_v14').doc(sellerId).get(),
    db.collection('players_v14').doc(buyerId).get(),
  ]);
  assert.equal(seller.get('youthAcademyPlayers')[0].transferMarketId, null);
  assert.equal(buyer.get('credits'), 1000);
  assert.equal(buyer.get('ownedPlayers').length, 1);
  assert.equal(buyer.get('youthAcademyPlayers').length, 0);
});



test('Firestore Emulator quarantines a Youth auction when the seller also owns the player in the senior roster', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const lotId = 'youth-seller-cross-roster-duplicate-lot';
  const sellerId = 'youth-seller-cross-roster-duplicate-seller';
  const buyerId = 'youth-seller-cross-roster-duplicate-buyer';
  const playerId = 'youth-seller-cross-roster-duplicate-player';
  const lockUntil = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc(sellerId).set({
    credits: 0,
    youthAcademyPlayers: [{
      id: playerId,
      name: 'Duplicate Seller Youth',
      proStats: {},
      proTalents: {},
      isYouth: true,
      onTransferUntil: lockUntil,
      transferMarketId: lotId,
    }],
    ownedPlayers: [{
      id: playerId,
      name: 'Duplicate Senior Player',
      proStats: {},
      proTalents: {},
      isYouth: false,
    }],
  });
  await db.collection('players_v14').doc(buyerId).set({
    credits: 0,
    academy: {},
    youthAcademyPlayers: [],
  });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set(expiredLot({
    sellerId,
    highestBidderId: buyerId,
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: new Date(now - 60_000).toISOString(),
    heroData: { id: playerId, name: 'Duplicate Seller Youth' },
    isYouth: true,
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.equal(result.sold, 0);
  assert.equal(result.recoveryRequired, 1);
  assert.equal(result.expiredWithoutSale, 0);
  const lot = await lotRef.get();
  assert.equal(lot.exists, true);
  assert.equal(lot.get('status'), 'recovery_required');
  assert.equal(lot.get('recoveryReason'), 'AUCTION_SELLER_CROSS_ROSTER_DUPLICATE');

  const [seller, buyer] = await Promise.all([
    db.collection('players_v14').doc(sellerId).get(),
    db.collection('players_v14').doc(buyerId).get(),
  ]);
  assert.equal(seller.get('credits'), 0, 'an ambiguous seller roster must not pay the seller');
  assert.equal(seller.get('youthAcademyPlayers').length, 1);
  assert.equal(seller.get('youthAcademyPlayers')[0].transferMarketId, lotId);
  assert.equal(seller.get('youthAcademyPlayers')[0].onTransferUntil, lockUntil);
  assert.deepEqual(seller.get('ownedPlayers').map(player => player.id), [playerId]);
  assert.equal(buyer.get('credits'), 0, 'quarantined escrow is not credited to the buyer automatically');
  assert.deepEqual(buyer.get('youthAcademyPlayers'), []);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});

test('Firestore Emulator refuses a second standard listing when a market ID reservation has lost its expiry field', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const existingMarketId = 'existing-standard-reservation';
  await db.collection('players_v14').doc('partial-lock-seller').set({
    createdAt: '2026-01-01T00:00:00.000Z',
    displayName: 'Partial Lock Seller',
    ownedPlayers: [{
      id: 'partial-lock-player',
      name: 'Reserved Player',
      overallRating: 60,
      proStats: {},
      transferMarketId: existingMarketId,
      onTransferUntil: null,
    }],
  });
  await db.collection('market_v7').doc(existingMarketId).set({
    sellerId: 'partial-lock-seller',
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    heroData: { id: 'partial-lock-player', name: 'Reserved Player' },
  });

  await assert.rejects(
    createStandardMarketListingWithDb(db, 'partial-lock-seller', 'partial-lock-player', now),
    /ALREADY_ON_MARKET/,
  );
  assert.equal((await db.collection('market_v7').get()).size, 1);
  const seller = await db.collection('players_v14').doc('partial-lock-seller').get();
  assert.equal(seller.get('ownedPlayers')[0].transferMarketId, existingMarketId);
  assert.equal(seller.get('ownedPlayers')[0].onTransferUntil, null);
});

test('Firestore Emulator rejects standard bids when the seller market ID exists without its reservation expiry', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const marketId = 'partial-lock-bid';
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await db.collection('players_v14').doc('partial-lock-bid-seller').set({
    credits: 0,
    ownedPlayers: [{
      id: 'partial-lock-bid-player',
      name: 'Partial Lock Bid Player',
      transferMarketId: marketId,
      onTransferUntil: null,
    }],
  });
  await db.collection('players_v14').doc('partial-lock-bidder').set({
    credits: 1000,
    ownedPlayers: [],
  });
  const lotRef = db.collection('market_v7').doc(marketId);
  await lotRef.set({
    sellerId: 'partial-lock-bid-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'partial-lock-bid-player', name: 'Partial Lock Bid Player' },
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'partial-lock-bidder', marketId, 300),
    /MARKET_LOT_STALE/,
  );
  assert.equal((await db.collection('players_v14').doc('partial-lock-bidder').get()).get('credits'), 1000);
  assert.equal((await lotRef.get()).get('highestBidderId'), null);
  assert.equal((await lotRef.get()).get('currentBid'), 200);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});


test('Firestore Emulator rejects a standard bid when a legacy seller has no reservation at all', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('unreserved-legacy-seller');
  const bidderRef = db.collection('players_v14').doc('unreserved-legacy-bidder');
  const lotRef = db.collection('market_v7').doc('unreserved-legacy-lot');

  await sellerRef.set({
    credits: 0,
    ownedPlayers: [{ id: 'unreserved-legacy-player', name: 'Unreserved Legacy Player' }],
  });
  await bidderRef.set({ credits: 1000, ownedPlayers: [] });
  await lotRef.set({
    sellerId: 'unreserved-legacy-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'unreserved-legacy-player', name: 'Unreserved Legacy Player' },
    isPro: false,
    isYouth: false,
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'unreserved-legacy-bidder', 'unreserved-legacy-lot', 300),
    /MARKET_LOT_STALE/,
  );
  assert.equal((await bidderRef.get()).get('credits'), 1000);
  assert.equal((await lotRef.get()).get('highestBidderId'), null);
  assert.equal((await lotRef.get()).get('currentBid'), 200);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator refunds an expired standard lot whose seller no longer has its reservation', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerRef = db.collection('players_v14').doc('unreserved-expiry-seller');
  const buyerRef = db.collection('players_v14').doc('unreserved-expiry-buyer');
  const lotRef = db.collection('market_v7').doc('unreserved-expiry-lot');
  const expiresAt = new Date(Date.now() - 60_000).toISOString();
  const originalPlayer = { id: 'unreserved-expiry-player', name: 'Unreserved Expiry Player' };

  await sellerRef.set({ credits: 25, ownedPlayers: [originalPlayer] });
  await buyerRef.set({ credits: 0, ownedPlayers: [] });
  await lotRef.set({
    sellerId: 'unreserved-expiry-seller',
    highestBidderId: 'unreserved-expiry-buyer',
    highestBidderClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt,
    heroData: originalPlayer,
    isYouth: false,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.sold, 0);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);
  assert.deepEqual((await sellerRef.get()).get('ownedPlayers'), [originalPlayer]);
  assert.equal((await sellerRef.get()).get('credits'), 25);
  assert.equal((await buyerRef.get()).get('credits'), 1000);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
  const refunds = await db.collection('economy_transactions').where('referenceId', '==', 'unreserved-expiry-lot').get();
  assert.equal(refunds.size, 1);
  assert.equal(refunds.docs[0].get('type'), 'STANDARD_AUCTION_SETTLEMENT_REFUND');
});

test('Firestore Emulator preserves exact-expiry lockless legacy standard listings through bid and settlement', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('lockless-legacy-seller');
  const buyerRef = db.collection('players_v14').doc('lockless-legacy-buyer');
  const lotRef = db.collection('market_v7').doc('lockless-legacy-lot');
  const player = {
    id: 'lockless-legacy-player',
    name: 'Lockless Legacy Player',
    onTransferUntil: expiresAt,
  };

  await sellerRef.set({ credits: 0, ownedPlayers: [player] });
  await buyerRef.set({ credits: 1000, activeLicenseTier: 1, ownedPlayers: [] });
  await lotRef.set({
    sellerId: 'lockless-legacy-seller',
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    marketType: 'player',
    currency: 'credits',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: player,
    isPro: false,
    isYouth: false,
  });

  await placeStandardMarketBidWithDb(db, 'lockless-legacy-buyer', 'lockless-legacy-lot', 300);
  assert.equal((await buyerRef.get()).get('credits'), 700);
  assert.equal((await lotRef.get()).get('escrowedAmount'), 300);

  const result = await runTransferMarketExpirySweepWithDb(db, { now: () => now + 2 * 60 * 60 * 1000 });
  assert.equal(result.success, true);
  assert.equal(result.sold, 1);
  assert.equal(result.expiredWithoutSale, 0);
  assert.equal((await lotRef.get()).exists, false);
  assert.deepEqual((await sellerRef.get()).get('ownedPlayers'), []);
  assert.equal((await sellerRef.get()).get('credits'), 285);
  assert.equal((await buyerRef.get()).get('credits'), 700);
  assert.deepEqual((await buyerRef.get()).get('ownedPlayers').map(entry => entry.id), ['lockless-legacy-player']);
});


test('Firestore Emulator quarantines active lots with invalid expiry without refunding escrow or unlocking the seller', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerRef = db.collection('players_v14').doc('invalid-expiry-seller');
  const buyerRef = db.collection('players_v14').doc('invalid-expiry-buyer');
  const lotRef = db.collection('market_v7').doc('invalid-expiry-lot');
  const originalPlayer = {
    id: 'invalid-expiry-player',
    name: 'Invalid Expiry Player',
    onTransferUntil: 'legacy-lock-sentinel',
    transferMarketId: 'invalid-expiry-lot',
  };

  await sellerRef.set({ credits: 0, ownedPlayers: [originalPlayer] });
  await buyerRef.set({ credits: 0, ownedPlayers: [] });
  await lotRef.set({
    sellerId: 'invalid-expiry-seller',
    highestBidderId: 'invalid-expiry-buyer',
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: 'not-a-valid-date',
    heroData: { id: originalPlayer.id, name: originalPlayer.name },
    isYouth: false,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false, 'quarantined records remain visible as an operator-recovery requirement');
  assert.equal(result.complete, true);
  assert.ok(result.errors.some(error =>
    error.id === 'invalid-expiry-lot' && error.error === 'MARKET_ESCROW_RECOVERY_REQUIRED'
  ));
  assert.equal(result.settled, 0);
  assert.equal(result.due, 1);
  assert.equal(result.recoveryRequired, 1);

  const quarantinedLot = await lotRef.get();
  assert.equal(quarantinedLot.get('status'), 'recovery_required');
  assert.equal(quarantinedLot.get('recoveryReason'), 'AUCTION_EXPIRY_INVALID');
  assert.equal(quarantinedLot.get('recoveryEscrowAmount'), 1000);
  assert.equal(quarantinedLot.get('recoveryCurrency'), 'credits');
  assert.equal(quarantinedLot.get('recoveryBidderId'), buyerRef.id);
  assert.deepEqual((await sellerRef.get()).get('ownedPlayers'), [originalPlayer], 'seller reservation is preserved without a trustworthy expiry');
  assert.equal((await buyerRef.get()).get('credits'), 0, 'escrow remains untouched until recovery is reconciled');
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);

  const retry = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(retry.success, true);
  assert.equal(retry.recoveryRequired, 0);
  assert.equal((await lotRef.get()).get('status'), 'recovery_required', 'a repeated sweep cannot reprocess the quarantined lot');
});


test('Firestore Emulator quarantines recorded escrow when the winning bidder profile is missing', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const lotRef = db.collection('market_v7').doc('missing-bidder-escrow');
  await lotRef.set(expiredLot({
    sellerId: '',
    highestBidderId: 'missing-buyer',
    escrowedAmount: 1000,
    currentBid: 1000,
  }));

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.equal(result.complete, true);
  assert.equal(result.recoveryRequired, 1);
  assert.ok(result.errors.some(entry =>
    entry.id === 'missing-bidder-escrow' && entry.error === 'MARKET_ESCROW_RECOVERY_REQUIRED'
  ));
  const lot = await lotRef.get();
  assert.equal(lot.exists, true, 'the lot remains available for recovery');
  assert.equal(lot.get('status'), 'recovery_required');
  assert.equal(lot.get('recoveryReason'), 'BIDDER_PROFILE_MISSING');
  assert.equal(lot.get('recoveryEscrowAmount'), 1000);
  assert.equal(lot.get('recoveryCurrency'), 'credits');
  assert.equal((await db.collection('economy_transactions').get()).size, 0, 'no refund is invented without a recipient account');
  assert.equal((await db.collection('transfer_history').get()).size, 0, 'no player transfer is recorded');

  const retry = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(retry.success, true, 'quarantined lots are not retried as active auctions');
  assert.equal(retry.recoveryRequired, 0);
  assert.equal((await lotRef.get()).get('status'), 'recovery_required');
});


test('Firestore Emulator rejects an outbid refund when the previous bidder UID now belongs to another club generation', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const previousGeneration = '2026-01-02T00:00:00.000Z';
  const recreatedPreviousGeneration = '2026-02-02T00:00:00.000Z';
  const newBidderGeneration = '2026-01-03T00:00:00.000Z';
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const lotRef = db.collection('market_v7').doc('generation-outbid-lot');
  const sellerRef = db.collection('players_v14').doc('generation-outbid-seller');
  const previousRef = db.collection('players_v14').doc('generation-outbid-previous');
  const nextRef = db.collection('players_v14').doc('generation-outbid-next');

  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [{
      id: 'generation-outbid-player',
      transferMarketId: lotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await previousRef.set({ createdAt: recreatedPreviousGeneration, credits: 0, ownedPlayers: [] });
  await nextRef.set({ createdAt: newBidderGeneration, credits: 1000, ownedPlayers: [] });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: previousRef.id,
    highestBidderClubCreatedAtMs: Date.parse(previousGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'generation-outbid-player', name: 'Generation Player' },
    bidders: [previousRef.id],
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, nextRef.id, lotRef.id, 400),
    /MARKET_PREVIOUS_BIDDER_GENERATION_CHANGED/,
  );
  assert.equal((await previousRef.get()).get('credits'), 0);
  assert.equal((await nextRef.get()).get('credits'), 1000);
  assert.equal((await lotRef.get()).get('highestBidderId'), previousRef.id);
  assert.equal((await lotRef.get()).get('escrowedAmount'), 300);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator snapshots the new bidder club generation when placing a standard-market bid', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const bidderGeneration = '2026-01-02T00:00:00.000Z';
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('generation-snapshot-seller');
  const bidderRef = db.collection('players_v14').doc('generation-snapshot-bidder');
  const lotRef = db.collection('market_v7').doc('generation-snapshot-lot');
  await sellerRef.set({
    createdAt: sellerGeneration,
    ownedPlayers: [{
      id: 'generation-snapshot-player',
      transferMarketId: lotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await bidderRef.set({ createdAt: bidderGeneration, credits: 1000, ownedPlayers: [] });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    currentBid: 200,
    startingPrice: 200,
    currency: 'credits',
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'generation-snapshot-player', name: 'Generation Snapshot Player' },
  });

  await placeStandardMarketBidWithDb(db, bidderRef.id, lotRef.id, 300);
  const lot = await lotRef.get();
  assert.equal(lot.get('highestBidderId'), bidderRef.id);
  assert.equal(lot.get('highestBidderClubCreatedAtMs'), Date.parse(bidderGeneration));
  assert.equal((await bidderRef.get()).get('credits'), 700);
});


test('Firestore Emulator binds an outbid refund to the previous bidder generation and the new escrow to the new generation', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const previousGeneration = '2026-01-02T00:00:00.000Z';
  const nextGeneration = '2026-01-03T00:00:00.000Z';
  const sellerRef = db.collection('players_v14').doc('generation-ledger-seller');
  const previousRef = db.collection('players_v14').doc('generation-ledger-previous');
  const nextRef = db.collection('players_v14').doc('generation-ledger-next');
  const lotRef = db.collection('market_v7').doc('generation-ledger-lot');
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [{ id: 'generation-ledger-player', transferMarketId: lotRef.id, onTransferUntil: expiresAt }],
  });
  await previousRef.set({ createdAt: previousGeneration, credits: 700, ownedPlayers: [] });
  await nextRef.set({ createdAt: nextGeneration, credits: 1000, ownedPlayers: [] });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    currentBid: 300,
    startingPrice: 200,
    highestBidderId: previousRef.id,
    highestBidderClubCreatedAtMs: Date.parse(previousGeneration),
    escrowedAmount: 300,
    escrowCurrency: 'credits',
    currency: 'credits',
    bidders: [previousRef.id],
    expiresAt,
    heroData: { id: 'generation-ledger-player', name: 'Generation Ledger Player' },
  });

  await placeStandardMarketBidWithDb(db, nextRef.id, lotRef.id, 400);
  const ledger = await db.collection('economy_transactions').where('referenceId', '==', lotRef.id).get();
  const rows = ledger.docs.map(doc => doc.data());
  const escrow = rows.find(row => row.type === 'STANDARD_AUCTION_BID_ESCROW');
  const refund = rows.find(row => row.type === 'STANDARD_AUCTION_OUTBID_REFUND');
  assert.equal(escrow.userId, nextRef.id);
  assert.equal(escrow.clubCreatedAtMs, Date.parse(nextGeneration));
  assert.equal(refund.userId, previousRef.id);
  assert.equal(refund.clubCreatedAtMs, Date.parse(previousGeneration));
  assert.equal((await previousRef.get()).get('credits'), 1000);
  assert.equal((await nextRef.get()).get('credits'), 600);
  assert.equal((await lotRef.get()).get('highestBidderClubCreatedAtMs'), Date.parse(nextGeneration));
});

test('Firestore Emulator refunds the original bidder and clears only an exact stale seller-generation lock', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const recreatedSellerGeneration = '2026-02-01T00:00:00.000Z';
  const bidderGeneration = '2026-01-02T00:00:00.000Z';
  const now = Date.now();
  const lotId = 'recreated-seller-generation-lot';
  const expiresAt = new Date(now - 60_000).toISOString();
  const sellerRef = db.collection('players_v14').doc('recreated-seller-generation');
  const bidderRef = db.collection('players_v14').doc('original-bidder-generation');

  const recreatedPlayer = {
    id: 'same-player-id-after-reset',
    name: 'Recreated Club Player',
    transferMarketId: lotId,
    onTransferUntil: expiresAt,
  };
  await sellerRef.set({
    createdAt: recreatedSellerGeneration,
    credits: 10,
    ownedPlayers: [recreatedPlayer],
  });
  await bidderRef.set({ createdAt: bidderGeneration, credits: 0, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: bidderRef.id,
    highestBidderClubCreatedAtMs: Date.parse(bidderGeneration),
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt,
    heroData: { id: recreatedPlayer.id, name: recreatedPlayer.name },
    isYouth: false,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);
  assert.equal((await bidderRef.get()).get('credits'), 1000);
  assert.deepEqual((await sellerRef.get()).get('ownedPlayers'), [{
    ...recreatedPlayer,
    onTransferUntil: null,
    transferMarketId: null,
  }], 'only the exact expired lot reservation is cleared from the recreated profile');
  assert.equal((await sellerRef.get()).get('credits'), 10);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});

test('Firestore Emulator quarantines escrow from a recreated bidder and unlocks the original seller lot', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const bidderGeneration = '2026-01-02T00:00:00.000Z';
  const recreatedBidderGeneration = '2026-02-02T00:00:00.000Z';
  const now = Date.now();
  const lotId = 'recreated-bidder-generation-lot';
  const expiresAt = new Date(now - 60_000).toISOString();
  const sellerRef = db.collection('players_v14').doc('original-seller-generation');
  const bidderRef = db.collection('players_v14').doc('recreated-bidder-generation');
  const originalPlayer = {
    id: 'original-generation-player',
    transferMarketId: lotId,
    onTransferUntil: expiresAt,
  };
  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [originalPlayer],
  });
  await bidderRef.set({ createdAt: recreatedBidderGeneration, credits: 0, ownedPlayers: { corrupted: true } });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: bidderRef.id,
    highestBidderClubCreatedAtMs: Date.parse(bidderGeneration),
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt,
    heroData: { id: originalPlayer.id, name: 'Original Generation Player' },
    isYouth: false,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, false);
  assert.equal(result.recoveryRequired, 1);
  assert.ok(result.errors.some(entry =>
    entry.id === lotId && entry.error === 'MARKET_ESCROW_RECOVERY_REQUIRED'
  ));
  const lot = await lotRef.get();
  assert.equal(lot.exists, true);
  assert.equal(lot.get('status'), 'recovery_required');
  assert.equal(lot.get('recoveryReason'), 'BIDDER_CLUB_GENERATION_CHANGED');
  assert.equal(lot.get('recoveryExpectedBidderGenerationMs'), Date.parse(bidderGeneration));
  assert.equal(lot.get('recoveryObservedBidderGenerationMs'), Date.parse(recreatedBidderGeneration));
  assert.deepEqual((await sellerRef.get()).get('ownedPlayers'), [{
    ...originalPlayer,
    onTransferUntil: null,
    transferMarketId: null,
  }], 'the valid seller generation is unlocked without transferring the player');
  assert.equal((await bidderRef.get()).get('credits'), 0, 'the recreated bidder is never credited');
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);

  const retry = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(retry.success, true, 'a quarantined lot is not retried as a failed settlement');
  assert.equal(retry.due, 0);
  assert.equal(retry.settled, 0);
  assert.equal(retry.recoveryRequired, 0);
  assert.deepEqual(retry.errors, []);
  assert.equal((await lotRef.get()).get('status'), 'recovery_required');
  assert.equal((await bidderRef.get()).get('credits'), 0, 'retry never credits the replacement club');
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});

test('Firestore Emulator does not clear a newer seller reservation while refunding an expired old-generation lot', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const recreatedSellerGeneration = '2026-02-01T00:00:00.000Z';
  const bidderGeneration = '2026-01-02T00:00:00.000Z';
  const now = Date.now();
  const lotId = 'stale-seller-do-not-clear-newer-lock';
  const expiresAt = new Date(now - 60_000).toISOString();
  const newerExpiry = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('stale-seller-newer-lock');
  const bidderRef = db.collection('players_v14').doc('stale-seller-refund-bidder');
  const newerPlayer = {
    id: 'reused-player-id',
    name: 'Player on a newer listing',
    transferMarketId: 'newer-market-lot',
    onTransferUntil: newerExpiry,
  };
  await sellerRef.set({
    createdAt: recreatedSellerGeneration,
    credits: 0,
    ownedPlayers: [newerPlayer],
  });
  await bidderRef.set({ createdAt: bidderGeneration, credits: 0, ownedPlayers: [] });
  const lotRef = db.collection('market_v7').doc(lotId);
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: bidderRef.id,
    highestBidderClubCreatedAtMs: Date.parse(bidderGeneration),
    currentBid: 500,
    startingPrice: 250,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 500,
    expiresAt,
    heroData: { id: newerPlayer.id, name: newerPlayer.name },
    isYouth: false,
  });

  const result = await runTransferMarketExpirySweepWithDb(db);
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);
  assert.deepEqual((await sellerRef.get()).get('ownedPlayers'), [newerPlayer]);
  assert.equal((await bidderRef.get()).get('credits'), 500);
  assert.equal((await db.collection('economy_transactions').get()).size, 1);
});

test('Firestore Emulator rejects bids on escrow lots quarantined for generation recovery', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  await db.collection('players_v14').doc('recovery-standard-bidder').set({
    credits: 1000, ownedPlayers: [],
  });
  await db.collection('players_v14').doc('recovery-pro-bidder').set({
    crystals: 1000, ownedPlayers: [],
  });
  await db.collection('market_v7').doc('recovery-standard-lot').set({
    status: 'recovery_required',
    sellerId: 'recovery-standard-seller',
    currentBid: 300, startingPrice: 200, currency: 'credits',
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    highestBidderId: 'old-bidder', bidders: ['old-bidder'],
    escrowCurrency: 'credits', escrowedAmount: 300,
    heroData: { id: 'recovery-standard-player', name: 'Recovery Player' },
  });
  await db.collection('market_v7').doc('recovery-pro-lot').set({
    status: 'recovery_required',
    sellerId: 'system', isSystem: true, isPro: true, currency: 'crystals',
    currentBid: 300, startingPrice: 200,
    expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    highestBidderId: 'old-bidder', bidders: ['old-bidder'],
    escrowCurrency: 'crystals', escrowedAmount: 300,
    heroData: { id: 'recovery-pro-player', name: 'Recovery PRO Player' },
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, 'recovery-standard-bidder', 'recovery-standard-lot', 400),
    /MARKET_ESCROW_RECOVERY_REQUIRED/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, 'recovery-pro-bidder', 'recovery-pro-lot', 400, 'pro', now),
    /MARKET_ESCROW_RECOVERY_REQUIRED/,
  );
  assert.equal((await db.collection('players_v14').doc('recovery-standard-bidder').get()).get('credits'), 1000);
  assert.equal((await db.collection('players_v14').doc('recovery-pro-bidder').get()).get('crystals'), 1000);
  assert.equal((await db.collection('market_v7').doc('recovery-standard-lot').get()).get('status'), 'recovery_required');
  assert.equal((await db.collection('market_v7').doc('recovery-pro-lot').get()).get('status'), 'recovery_required');
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});


test('Firestore Emulator blocks standard and PRO outbid refunds when the previous bidder generation is missing', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const previousGeneration = '2026-01-02T00:00:00.000Z';
  const nextGeneration = '2026-01-03T00:00:00.000Z';
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('legacy-generation-seller');
  const previousRef = db.collection('players_v14').doc('legacy-generation-previous');
  const nextRef = db.collection('players_v14').doc('legacy-generation-next');
  const standardLotRef = db.collection('market_v7').doc('legacy-generation-standard-lot');
  const proLotRef = db.collection('market_v7').doc('legacy-generation-pro-lot');

  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [{
      id: 'legacy-generation-standard-player',
      transferMarketId: standardLotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await previousRef.set({ createdAt: previousGeneration, credits: 0, crystals: 0, ownedPlayers: [] });
  await nextRef.set({ createdAt: nextGeneration, credits: 1000, crystals: 1000, ownedPlayers: [] });
  await standardLotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: previousRef.id,
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'legacy-generation-standard-player', name: 'Legacy Standard Player' },
    bidders: [previousRef.id],
  });
  await proLotRef.set({
    sellerId: 'system',
    isSystem: true,
    isPro: true,
    highestBidderId: previousRef.id,
    currentBid: 300,
    startingPrice: 200,
    currency: 'crystals',
    escrowCurrency: 'crystals',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'legacy-generation-pro-player', name: 'Legacy PRO Player' },
    bidders: [previousRef.id],
  });

  await assert.rejects(placeStandardMarketBidWithDb(db, nextRef.id, standardLotRef.id, 400), /MARKET_ESCROW_RECOVERY_REQUIRED/);
  await assert.rejects(placeStandardMarketBidWithDb(db, previousRef.id, standardLotRef.id, 400), /MARKET_ESCROW_RECOVERY_REQUIRED/);
  await assert.rejects(placeSpecialMarketBidWithDb(db, nextRef.id, proLotRef.id, 400, 'pro'), /MARKET_ESCROW_RECOVERY_REQUIRED/);

  assert.equal((await previousRef.get()).get('credits'), 0);
  assert.equal((await previousRef.get()).get('crystals'), 0);
  assert.equal((await nextRef.get()).get('credits'), 1000);
  assert.equal((await nextRef.get()).get('crystals'), 1000);
  assert.equal((await standardLotRef.get()).get('highestBidderId'), previousRef.id);
  assert.equal((await proLotRef.get()).get('highestBidderId'), previousRef.id);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator quarantines legacy bidders without a generation marker before refund or fallback debit', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now - 60_000).toISOString();
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const bidderGeneration = '2026-02-02T00:00:00.000Z';
  const sellerRef = db.collection('players_v14').doc('legacy-settlement-seller');
  const escrowBuyerRef = db.collection('players_v14').doc('legacy-settlement-escrow-buyer');
  const fallbackBuyerRef = db.collection('players_v14').doc('legacy-settlement-fallback-buyer');
  const escrowLotRef = db.collection('market_v7').doc('legacy-settlement-escrow-lot');
  const fallbackLotRef = db.collection('market_v7').doc('legacy-settlement-fallback-lot');

  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [
      { id: 'legacy-settlement-escrow-player', transferMarketId: escrowLotRef.id, onTransferUntil: expiresAt },
      { id: 'legacy-settlement-fallback-player', transferMarketId: fallbackLotRef.id, onTransferUntil: expiresAt },
    ],
  });
  await escrowBuyerRef.set({ createdAt: bidderGeneration, credits: 0, ownedPlayers: [] });
  await fallbackBuyerRef.set({ createdAt: bidderGeneration, credits: 1000, ownedPlayers: [] });

  await escrowLotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: escrowBuyerRef.id,
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'legacy-settlement-escrow-player', name: 'Legacy Escrow Player' },
  });
  await fallbackLotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: fallbackBuyerRef.id,
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    expiresAt,
    heroData: { id: 'legacy-settlement-fallback-player', name: 'Legacy Fallback Player' },
  });

  const result = await runTransferMarketExpirySweepWithDb(db, { now: () => now });
  assert.equal(result.success, false);
  assert.equal(result.recoveryRequired, 2);
  assert.equal((await escrowLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await fallbackLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await escrowLotRef.get()).get('recoveryReason'), 'BIDDER_GENERATION_UNVERIFIABLE');
  assert.equal((await fallbackLotRef.get()).get('recoveryReason'), 'BIDDER_GENERATION_UNVERIFIABLE');
  assert.equal((await escrowLotRef.get()).get('recoveryExpectedBidderGenerationMs'), null);
  assert.equal((await escrowLotRef.get()).get('recoveryObservedBidderGenerationMs'), Date.parse(bidderGeneration));
  assert.equal((await escrowBuyerRef.get()).get('credits'), 0);
  assert.equal((await fallbackBuyerRef.get()).get('credits'), 1000);
  assert.equal((await sellerRef.get()).get('credits'), 0);
  const sellerPlayers = (await sellerRef.get()).get('ownedPlayers');
  assert.equal(sellerPlayers.find(player => player.id === 'legacy-settlement-escrow-player').transferMarketId, null);
  assert.equal(sellerPlayers.find(player => player.id === 'legacy-settlement-fallback-player').transferMarketId, null);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});

test('Firestore Emulator refunds a verified bidder instead of crediting a seller with an unverifiable lot generation', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now - 60_000).toISOString();
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const buyerGeneration = '2026-01-02T00:00:00.000Z';
  const sellerRef = db.collection('players_v14').doc('legacy-seller-generation');
  const buyerRef = db.collection('players_v14').doc('verified-buyer-generation');
  const lotRef = db.collection('market_v7').doc('legacy-seller-generation-lot');
  const player = { id: 'legacy-seller-generation-player', transferMarketId: lotRef.id, onTransferUntil: expiresAt };

  await sellerRef.set({ createdAt: sellerGeneration, credits: 25, ownedPlayers: [player] });
  await buyerRef.set({ createdAt: buyerGeneration, credits: 0, ownedPlayers: [] });
  await lotRef.set({
    sellerId: sellerRef.id,
    highestBidderId: buyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: player.id, name: 'Legacy Seller Player' },
  });

  const result = await runTransferMarketExpirySweepWithDb(db, { now: () => now });
  assert.equal(result.success, true);
  assert.equal(result.expiredWithoutSale, 1);
  assert.equal((await lotRef.get()).exists, false);
  assert.equal((await buyerRef.get()).get('credits'), 300);
  assert.equal((await sellerRef.get()).get('credits'), 25);
  assert.equal((await sellerRef.get()).get('ownedPlayers')[0].transferMarketId, null);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
  assert.equal((await db.collection('economy_transactions').get()).size, 1);
});

test('Firestore Emulator quarantines replayed auction lots when settlement ledger or transfer history already exists', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now - 60_000).toISOString();
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const buyerGeneration = '2026-01-02T00:00:00.000Z';

  const sellerRef = db.collection('players_v14').doc('replay-ledger-seller');
  const sellerBuyerRef = db.collection('players_v14').doc('replay-ledger-buyer');
  const sellerLedgerLotRef = db.collection('market_v7').doc('replay-existing-seller-ledger');
  const refundBuyerRef = db.collection('players_v14').doc('replay-refund-buyer');
  const refundLotRef = db.collection('market_v7').doc('replay-existing-refund-ledger');
  const systemBuyerRef = db.collection('players_v14').doc('replay-system-buyer');
  const systemLotRef = db.collection('market_v7').doc('replay-existing-transfer-history');

  const sellerPlayer = {
    id: 'replay-seller-player',
    transferMarketId: sellerLedgerLotRef.id,
    onTransferUntil: expiresAt,
  };
  await sellerRef.set({
    createdAt: sellerGeneration,
    credits: 25,
    ownedPlayers: [sellerPlayer],
  });
  await sellerBuyerRef.set({ createdAt: buyerGeneration, credits: 0, ownedPlayers: [] });
  await sellerLedgerLotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: sellerBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: sellerPlayer.id, name: 'Replay Seller Player' },
  });
  const sellerLedgerRef = db.collection('economy_transactions').doc(
    `auction_settlement_${sellerLedgerLotRef.id}_seller`,
  );
  await sellerLedgerRef.set({
    userId: sellerRef.id,
    amount: 285,
    currency: 'credits',
    type: 'SPECIAL_AUCTION_SETTLEMENT_CREDIT',
    referenceId: sellerLedgerLotRef.id,
  });

  await refundBuyerRef.set({ createdAt: buyerGeneration, credits: 0, ownedPlayers: [] });
  await refundLotRef.set({
    sellerId: 'missing-replay-seller',
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: refundBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'replay-refund-player', name: 'Replay Refund Player' },
  });
  const refundLedgerRef = db.collection('economy_transactions').doc(
    `auction_settlement_${refundLotRef.id}_refund`,
  );
  await refundLedgerRef.set({
    userId: refundBuyerRef.id,
    amount: 300,
    currency: 'credits',
    type: 'SPECIAL_AUCTION_SETTLEMENT_REFUND',
    referenceId: refundLotRef.id,
  });

  await systemBuyerRef.set({ createdAt: buyerGeneration, crystals: 0, ownedPlayers: [] });
  await systemLotRef.set({
    sellerId: 'system',
    isSystem: true,
    isPro: true,
    highestBidderId: systemBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'crystals',
    escrowCurrency: 'crystals',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'replay-system-player', name: 'Replay System Player' },
  });
  // Legacy transfer rows used random IDs and are found by marketId.
  await db.collection('transfer_history').doc('legacy-random-transfer-history').set({
    marketId: systemLotRef.id,
    playerId: 'replay-system-player',
    buyerId: systemBuyerRef.id,
    settlement: 'expired-auction',
  });

  // New deterministic transfer IDs must also be detected even if a legacy
  // or partially restored row is missing its marketId field.
  const stableHistoryLotRef = db.collection('market_v7').doc('replay-stable-history-id');
  await stableHistoryLotRef.set({
    sellerId: 'system',
    isSystem: true,
    isPro: true,
    highestBidderId: systemBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'crystals',
    escrowCurrency: 'crystals',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'replay-stable-history-player', name: 'Stable History Player' },
  });
  await db.collection('transfer_history').doc(`auction_settlement_${stableHistoryLotRef.id}_transfer`).set({
    playerId: 'replay-stable-history-player',
    buyerId: systemBuyerRef.id,
    settlement: 'expired-auction',
  });

  // A prior seller payout must block a refund when the replayed seller profile
  // no longer contains the player and the sale would otherwise be rejected.
  const paidSellerRef = db.collection('players_v14').doc('replay-paid-seller');
  const paidBuyerRef = db.collection('players_v14').doc('replay-paid-buyer');
  const paidLotRef = db.collection('market_v7').doc('replay-paid-seller-lot');
  await paidSellerRef.set({ createdAt: sellerGeneration, credits: 285, ownedPlayers: [] });
  await paidBuyerRef.set({ createdAt: buyerGeneration, credits: 0, ownedPlayers: [] });
  await paidLotRef.set({
    sellerId: paidSellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: paidBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'already-sold-player', name: 'Already Sold Player' },
  });
  await db.collection('economy_transactions').doc(`auction_settlement_${paidLotRef.id}_seller`).set({
    userId: paidSellerRef.id,
    amount: 285,
    currency: 'credits',
    type: 'SPECIAL_AUCTION_SETTLEMENT_CREDIT',
    referenceId: paidLotRef.id,
  });

  // A prior refund must block a replayed sale even if the buyer now has the
  // refunded balance and the seller still has the matching reservation.
  const refundedSellerRef = db.collection('players_v14').doc('replay-refunded-seller');
  const refundedBuyerRef = db.collection('players_v14').doc('replay-refunded-buyer');
  const refundedLotRef = db.collection('market_v7').doc('replay-refunded-lot');
  await refundedSellerRef.set({
    createdAt: sellerGeneration,
    credits: 25,
    ownedPlayers: [{
      id: 'already-refunded-player',
      transferMarketId: refundedLotRef.id,
      onTransferUntil: expiresAt,
    }],
  });
  await refundedBuyerRef.set({ createdAt: buyerGeneration, credits: 300, ownedPlayers: [] });
  await refundedLotRef.set({
    sellerId: refundedSellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: refundedBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    expiresAt,
    heroData: { id: 'already-refunded-player', name: 'Already Refunded Player' },
  });
  await db.collection('economy_transactions').doc(`auction_settlement_${refundedLotRef.id}_refund`).set({
    userId: refundedBuyerRef.id,
    amount: 300,
    currency: 'credits',
    type: 'SPECIAL_AUCTION_SETTLEMENT_REFUND',
    referenceId: refundedLotRef.id,
  });

  // A legacy no-escrow debit must also prevent the lot from being discarded
  // as an ordinary expiry when its seller/player can no longer be reconciled.
  const debitedBuyerRef = db.collection('players_v14').doc('replay-debited-buyer');
  const debitedLotRef = db.collection('market_v7').doc('replay-debited-lot');
  await debitedBuyerRef.set({ createdAt: buyerGeneration, credits: 700, ownedPlayers: [] });
  await debitedLotRef.set({
    sellerId: 'missing-replay-debited-seller',
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: debitedBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    currentBid: 300,
    startingPrice: 200,
    currency: 'credits',
    expiresAt,
    heroData: { id: 'already-debited-player', name: 'Already Debited Player' },
  });
  await db.collection('economy_transactions').doc(`auction_settlement_${debitedLotRef.id}_buyer`).set({
    userId: debitedBuyerRef.id,
    amount: -300,
    currency: 'credits',
    type: 'SPECIAL_AUCTION_SETTLEMENT_DEBIT',
    referenceId: debitedLotRef.id,
  });

  const result = await runTransferMarketExpirySweepWithDb(db, { now: () => now });

  assert.equal(result.success, false);
  assert.equal(result.recoveryRequired, 7);
  assert.equal((await sellerLedgerLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await sellerLedgerLotRef.get()).get('recoveryReason'), 'AUCTION_SETTLEMENT_LEDGER_ALREADY_EXISTS');
  assert.equal((await refundLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await refundLotRef.get()).get('recoveryReason'), 'AUCTION_REFUND_LEDGER_ALREADY_EXISTS');
  assert.equal((await systemLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await systemLotRef.get()).get('recoveryReason'), 'AUCTION_TRANSFER_HISTORY_ALREADY_EXISTS');
  assert.equal((await stableHistoryLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await stableHistoryLotRef.get()).get('recoveryReason'), 'AUCTION_TRANSFER_HISTORY_ALREADY_EXISTS');
  assert.equal((await paidLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await paidLotRef.get()).get('recoveryReason'), 'AUCTION_SETTLEMENT_LEDGER_ALREADY_EXISTS');
  assert.equal((await refundedLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await refundedLotRef.get()).get('recoveryReason'), 'AUCTION_REFUND_LEDGER_ALREADY_EXISTS');
  assert.equal((await debitedLotRef.get()).get('status'), 'recovery_required');
  assert.equal((await debitedLotRef.get()).get('recoveryReason'), 'AUCTION_SETTLEMENT_LEDGER_ALREADY_EXISTS');

  assert.equal((await sellerRef.get()).get('credits'), 25);
  assert.equal((await sellerBuyerRef.get()).get('credits'), 0);
  assert.equal((await sellerRef.get()).get('ownedPlayers')[0].transferMarketId, sellerLedgerLotRef.id);
  assert.equal((await refundBuyerRef.get()).get('credits'), 0);
  assert.equal((await systemBuyerRef.get()).get('crystals'), 0);
  assert.equal((await systemBuyerRef.get()).get('ownedPlayers').length, 0);
  assert.equal((await sellerLedgerRef.get()).get('amount'), 285);
  assert.equal((await refundLedgerRef.get()).get('amount'), 300);
  assert.equal((await paidBuyerRef.get()).get('credits'), 0, 'a previous seller payout must not trigger a second buyer refund');
  assert.equal((await refundedBuyerRef.get()).get('credits'), 300, 'a previous refund must not be followed by a second sale');
  assert.deepEqual((await refundedBuyerRef.get()).get('ownedPlayers'), []);
  assert.equal((await refundedSellerRef.get()).get('credits'), 25);
  assert.equal((await refundedSellerRef.get()).get('ownedPlayers')[0].transferMarketId, refundedLotRef.id);
  assert.equal((await debitedBuyerRef.get()).get('credits'), 700, 'a prior legacy debit must not be silently discarded');
  assert.equal((await db.collection('economy_transactions').get()).size, 5);
  assert.equal((await db.collection('transfer_history').get()).size, 2);
});


test('Firestore Emulator rejects standard listings and bids when the seller has a cross-roster duplicate', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('cross-roster-standard-seller');
  const buyerRef = db.collection('players_v14').doc('cross-roster-standard-buyer');
  const playerId = 'cross-roster-standard-player';
  const player = { id: playerId, name: 'Cross Roster Player' };

  await sellerRef.set({
    createdAt: '2026-01-01T00:00:00.000Z',
    ownedPlayers: [player],
    youthAcademyPlayers: [{ ...player }],
  });
  await assert.rejects(
    createStandardMarketListingWithDb(db, sellerRef.id, playerId, now),
    /PLAYER_OWNERSHIP_AMBIGUOUS/,
  );
  assert.equal((await db.collection('market_v7').get()).size, 0);

  const lotRef = db.collection('market_v7').doc('cross-roster-standard-lot');
  await sellerRef.set({
    createdAt: '2026-01-01T00:00:00.000Z',
    ownedPlayers: [{ ...player, onTransferUntil: expiresAt, transferMarketId: lotRef.id }],
    youthAcademyPlayers: [{ ...player }],
  });
  await buyerRef.set({
    createdAt: '2026-01-02T00:00:00.000Z',
    credits: 1000,
    ownedPlayers: [],
    youthAcademyPlayers: [],
  });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    highestBidderId: null,
    currentBid: 200,
    startingPrice: 200,
    currency: 'credits',
    expiresAt,
    heroData: player,
    isPro: false,
    isYouth: false,
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, buyerRef.id, lotRef.id, 300),
    /MARKET_SELLER_CROSS_ROSTER_DUPLICATE/,
  );
  assert.equal((await buyerRef.get()).get('credits'), 1000);
  assert.equal((await lotRef.get()).get('highestBidderId'), null);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator rejects youth bids when the seller also stores the player in the senior roster', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('cross-roster-youth-seller');
  const buyerRef = db.collection('players_v14').doc('cross-roster-youth-buyer');
  const lotRef = db.collection('market_v7').doc('cross-roster-youth-lot');
  const player = {
    id: 'cross-roster-youth-player',
    name: 'Cross Roster Youth Player',
    isYouth: true,
    onTransferUntil: expiresAt,
    transferMarketId: lotRef.id,
  };

  await sellerRef.set({
    createdAt: '2026-01-01T00:00:00.000Z',
    credits: 0,
    ownedPlayers: [{ id: player.id, name: player.name }],
    youthAcademyPlayers: [player],
  });
  await buyerRef.set({
    createdAt: '2026-01-02T00:00:00.000Z',
    credits: 1000,
    ownedPlayers: [],
    youthAcademyPlayers: [],
  });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    highestBidderId: null,
    currentBid: 200,
    startingPrice: 200,
    currency: 'credits',
    isYouth: true,
    expiresAt,
    heroData: player,
  });

  await assert.rejects(
    placeSpecialMarketBidWithDb(db, buyerRef.id, lotRef.id, 300, 'youth', now),
    /MARKET_SELLER_CROSS_ROSTER_DUPLICATE/,
  );
  assert.equal((await buyerRef.get()).get('credits'), 1000);
  assert.equal((await lotRef.get()).get('highestBidderId'), null);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator rejects standard and PRO bids when the bidder already owns the target player in either roster', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();

  const standardSellerRef = db.collection('players_v14').doc('already-own-standard-seller');
  const standardBuyerRef = db.collection('players_v14').doc('already-own-standard-buyer');
  const standardLotRef = db.collection('market_v7').doc('already-own-standard-lot');
  await standardSellerRef.set({
    createdAt: '2026-01-01T00:00:00.000Z',
    ownedPlayers: [{
      id: 'already-owned-standard-player',
      name: 'Standard Player',
      onTransferUntil: expiresAt,
      transferMarketId: standardLotRef.id,
    }],
    youthAcademyPlayers: [],
  });
  await standardBuyerRef.set({
    createdAt: '2026-01-02T00:00:00.000Z',
    credits: 1000,
    ownedPlayers: [],
    youthAcademyPlayers: [{ id: 'already-owned-standard-player', name: 'Existing Youth Copy' }],
  });
  await standardLotRef.set({
    sellerId: standardSellerRef.id,
    sellerClubCreatedAtMs: Date.parse('2026-01-01T00:00:00.000Z'),
    highestBidderId: null,
    currentBid: 200,
    startingPrice: 200,
    currency: 'credits',
    expiresAt,
    heroData: { id: 'already-owned-standard-player', name: 'Standard Player' },
    isPro: false,
    isYouth: false,
  });

  const proBuyerRef = db.collection('players_v14').doc('already-own-pro-buyer');
  const proLotRef = db.collection('market_v7').doc('already-own-pro-lot');
  await proBuyerRef.set({
    createdAt: '2026-01-02T00:00:00.000Z',
    crystals: 1000,
    ownedPlayers: [{ id: 'already-owned-pro-player', name: 'Existing Senior Copy' }],
    youthAcademyPlayers: [],
  });
  await proLotRef.set({
    sellerId: 'system',
    isSystem: true,
    isPro: true,
    currency: 'crystals',
    currentBid: 200,
    startingPrice: 200,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'already-owned-pro-player', name: 'PRO Player' },
  });

  await assert.rejects(
    placeStandardMarketBidWithDb(db, standardBuyerRef.id, standardLotRef.id, 300),
    /MARKET_BIDDER_ALREADY_OWNS_PLAYER/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, proBuyerRef.id, proLotRef.id, 300, 'pro', now),
    /MARKET_BIDDER_ALREADY_OWNS_PLAYER/,
  );
  assert.equal((await standardBuyerRef.get()).get('credits'), 1000);
  assert.equal((await proBuyerRef.get()).get('crystals'), 1000);
  assert.equal((await standardLotRef.get()).get('highestBidderId'), null);
  assert.equal((await proLotRef.get()).get('highestBidderId'), null);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator quarantines a seller cross-roster duplicate and safely refunds a buyer who already owns the player', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const expiredAt = new Date(now - 60_000).toISOString();
  const sellerGeneration = '2026-01-01T00:00:00.000Z';
  const buyerGeneration = '2026-01-02T00:00:00.000Z';

  const quarantinedSellerRef = db.collection('players_v14').doc('settlement-cross-roster-seller');
  const quarantinedBuyerRef = db.collection('players_v14').doc('settlement-cross-roster-buyer');
  const quarantinedLotRef = db.collection('market_v7').doc('settlement-cross-roster-lot');
  const quarantinedPlayer = {
    id: 'settlement-cross-roster-player',
    name: 'Ambiguous Seller Player',
    onTransferUntil: expiredAt,
    transferMarketId: quarantinedLotRef.id,
  };
  await quarantinedSellerRef.set({
    createdAt: sellerGeneration,
    credits: 0,
    ownedPlayers: [quarantinedPlayer],
    youthAcademyPlayers: [{ id: quarantinedPlayer.id, name: quarantinedPlayer.name }],
  });
  await quarantinedBuyerRef.set({
    createdAt: buyerGeneration,
    credits: 700,
    ownedPlayers: [],
    youthAcademyPlayers: [],
  });
  await quarantinedLotRef.set(expiredLot({
    sellerId: quarantinedSellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: quarantinedBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    expiresAt: expiredAt,
    heroData: { id: quarantinedPlayer.id, name: quarantinedPlayer.name },
  }));

  const refundSellerRef = db.collection('players_v14').doc('settlement-duplicate-buyer-seller');
  const refundBuyerRef = db.collection('players_v14').doc('settlement-duplicate-buyer');
  const refundLotRef = db.collection('market_v7').doc('settlement-duplicate-buyer-lot');
  const refundPlayer = {
    id: 'settlement-duplicate-buyer-player',
    name: 'Already Owned Player',
    onTransferUntil: expiredAt,
    transferMarketId: refundLotRef.id,
  };
  await refundSellerRef.set({
    createdAt: sellerGeneration,
    credits: 25,
    ownedPlayers: [refundPlayer],
    youthAcademyPlayers: [],
  });
  await refundBuyerRef.set({
    createdAt: buyerGeneration,
    credits: 700,
    ownedPlayers: [],
    youthAcademyPlayers: [{ id: refundPlayer.id, name: 'Existing Youth Copy' }],
  });
  await refundLotRef.set(expiredLot({
    sellerId: refundSellerRef.id,
    sellerClubCreatedAtMs: Date.parse(sellerGeneration),
    highestBidderId: refundBuyerRef.id,
    highestBidderClubCreatedAtMs: Date.parse(buyerGeneration),
    expiresAt: expiredAt,
    currentBid: 300,
    startingPrice: 200,
    escrowCurrency: 'credits',
    escrowedAmount: 300,
    heroData: { id: refundPlayer.id, name: refundPlayer.name },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db, { now: () => now });
  assert.equal(result.success, false);
  assert.equal(result.recoveryRequired, 1);
  assert.equal(result.expiredWithoutSale, 1);

  const quarantinedLot = await quarantinedLotRef.get();
  assert.equal(quarantinedLot.get('status'), 'recovery_required');
  assert.equal(quarantinedLot.get('recoveryReason'), 'AUCTION_SELLER_CROSS_ROSTER_DUPLICATE');
  assert.equal((await quarantinedSellerRef.get()).get('ownedPlayers')[0].transferMarketId, quarantinedLotRef.id);
  assert.equal((await quarantinedBuyerRef.get()).get('credits'), 700);

  assert.equal((await refundLotRef.get()).exists, false);
  assert.equal((await refundBuyerRef.get()).get('credits'), 1000);
  assert.deepEqual((await refundBuyerRef.get()).get('youthAcademyPlayers').map(player => player.id), [refundPlayer.id]);
  assert.equal((await refundSellerRef.get()).get('credits'), 25);
  assert.equal((await refundSellerRef.get()).get('ownedPlayers')[0].transferMarketId, null);
  assert.equal((await db.collection('economy_transactions').get()).size, 1);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});


test('Firestore Emulator rejects standard and youth listings plus standard bids when a seller roster is malformed', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const generation = '2026-01-01T00:00:00.000Z';
  const generationMs = Date.parse(generation);
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const malformedPlayer = { id: 'malformed-roster-entry', proStats: 'not-a-skill-map' };
  const standardListingSeller = db.collection('players_v14').doc('strict-standard-listing-seller');
  const youthListingSeller = db.collection('players_v14').doc('strict-youth-listing-seller');
  const bidSeller = db.collection('players_v14').doc('strict-bid-seller');
  const bidder = db.collection('players_v14').doc('strict-bid-buyer');
  const bidLot = db.collection('market_v7').doc('strict-bid-lot');
  const youthBidSeller = db.collection('players_v14').doc('strict-youth-bid-seller');
  const youthBidder = db.collection('players_v14').doc('strict-youth-bid-buyer');
  const youthBidLot = db.collection('market_v7').doc('strict-youth-bid-lot');

  await standardListingSeller.set({
    createdAt: generation,
    ownedPlayers: [{ id: 'standard-listing-player' }, malformedPlayer],
    youthAcademyPlayers: [],
  });
  await youthListingSeller.set({
    createdAt: generation,
    ownedPlayers: [malformedPlayer],
    youthAcademyPlayers: [{ id: 'youth-listing-player', isYouth: true, overallRating: 50 }],
  });
  await bidSeller.set({
    createdAt: generation,
    ownedPlayers: [{
      id: 'bid-player',
      transferMarketId: bidLot.id,
      onTransferUntil: expiresAt,
    }, malformedPlayer],
    youthAcademyPlayers: [],
  });
  await bidder.set({ createdAt: generation, credits: 1000, ownedPlayers: [], youthAcademyPlayers: [] });
  await bidLot.set({
    sellerId: bidSeller.id,
    sellerClubCreatedAtMs: generationMs,
    marketType: 'player',
    currency: 'credits',
    currentBid: 100,
    startingPrice: 100,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'bid-player', name: 'Bid Player' },
    isPro: false,
    isYouth: false,
  });
  await youthBidSeller.set({
    createdAt: generation,
    ownedPlayers: [],
    youthAcademyPlayers: [{
      id: 'youth-bid-player',
      isYouth: true,
      overallRating: 50,
      transferMarketId: youthBidLot.id,
      onTransferUntil: expiresAt,
    }, malformedPlayer],
  });
  await youthBidder.set({ createdAt: generation, credits: 1000, ownedPlayers: [], youthAcademyPlayers: [] });
  await youthBidLot.set({
    sellerId: youthBidSeller.id,
    sellerClubCreatedAtMs: generationMs,
    isYouth: true,
    currency: 'credits',
    currentBid: 100,
    startingPrice: 100,
    highestBidderId: null,
    bidders: [],
    expiresAt,
    heroData: { id: 'youth-bid-player', name: 'Youth Bid Player' },
  });

  await assert.rejects(
    createStandardMarketListingWithDb(db, standardListingSeller.id, 'standard-listing-player'),
    /PLAYER_ROSTER_INVALID/,
  );
  await assert.rejects(
    createYouthMarketListingWithDb(db, youthListingSeller.id, 'youth-listing-player'),
    /PLAYER_ROSTER_INVALID/,
  );
  await assert.rejects(
    placeStandardMarketBidWithDb(db, bidder.id, bidLot.id, 103),
    /MARKET_SELLER_ROSTER_INVALID/,
  );
  await assert.rejects(
    placeSpecialMarketBidWithDb(db, youthBidder.id, youthBidLot.id, 103, 'youth'),
    /MARKET_SELLER_ROSTER_INVALID/,
  );

  const [market, buyerAfter, lotAfter, youthBuyerAfter, youthLotAfter, ledger] = await Promise.all([
    db.collection('market_v7').get(),
    bidder.get(),
    bidLot.get(),
    youthBidder.get(),
    youthBidLot.get(),
    db.collection('economy_transactions').get(),
  ]);
  assert.equal(market.size, 2, 'failed listings must not create additional market lots');
  assert.equal(buyerAfter.get('credits'), 1000, 'a rejected standard bid must not charge the buyer');
  assert.equal(lotAfter.get('highestBidderId'), null);
  assert.equal(lotAfter.get('escrowedAmount'), undefined);
  assert.equal(youthBuyerAfter.get('credits'), 1000, 'a rejected youth bid must not charge the buyer');
  assert.equal(youthLotAfter.get('highestBidderId'), null);
  assert.equal(youthLotAfter.get('escrowedAmount'), undefined);
  assert.equal(ledger.size, 0, 'rejected listing and bid paths must not write financial receipts');
});

test('Firestore Emulator quarantines malformed seller and buyer rosters without moving auction funds', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const generation = '2026-01-01T00:00:00.000Z';
  const generationMs = Date.parse(generation);
  const expiry = new Date(Date.now() - 60_000).toISOString();
  const malformedPlayer = { id: 'malformed-roster-entry', proStats: 'not-a-skill-map' };
  const sellerInvalidRef = db.collection('players_v14').doc('expiry-invalid-seller');
  const buyerForInvalidSellerRef = db.collection('players_v14').doc('buyer-for-invalid-seller');
  const sellerForInvalidBuyerRef = db.collection('players_v14').doc('seller-for-invalid-buyer');
  const buyerInvalidRef = db.collection('players_v14').doc('expiry-invalid-buyer');
  const sellerInvalidLotRef = db.collection('market_v7').doc('expiry-invalid-seller-lot');
  const buyerInvalidLotRef = db.collection('market_v7').doc('expiry-invalid-buyer-lot');

  await sellerInvalidRef.set({
    createdAt: generation,
    credits: 100,
    ownedPlayers: [
      { id: 'seller-invalid-player', transferMarketId: sellerInvalidLotRef.id, onTransferUntil: expiry },
      malformedPlayer,
    ],
    youthAcademyPlayers: [],
  });
  await buyerForInvalidSellerRef.set({ createdAt: generation, credits: 700, ownedPlayers: [], youthAcademyPlayers: [] });
  await sellerForInvalidBuyerRef.set({
    createdAt: generation,
    credits: 100,
    ownedPlayers: [{ id: 'buyer-invalid-player', transferMarketId: buyerInvalidLotRef.id, onTransferUntil: expiry }],
    youthAcademyPlayers: [],
  });
  await buyerInvalidRef.set({
    createdAt: generation,
    credits: 700,
    ownedPlayers: [malformedPlayer],
    youthAcademyPlayers: [],
  });

  await sellerInvalidLotRef.set(expiredLot({
    sellerId: sellerInvalidRef.id,
    sellerClubCreatedAtMs: generationMs,
    highestBidderId: buyerForInvalidSellerRef.id,
    highestBidderClubCreatedAtMs: generationMs,
    currentBid: 300,
    startingPrice: 300,
    escrowedAmount: 300,
    expiresAt: expiry,
    heroData: { id: 'seller-invalid-player', name: 'Seller Invalid Player' },
  }));
  await buyerInvalidLotRef.set(expiredLot({
    sellerId: sellerForInvalidBuyerRef.id,
    sellerClubCreatedAtMs: generationMs,
    highestBidderId: buyerInvalidRef.id,
    highestBidderClubCreatedAtMs: generationMs,
    currentBid: 300,
    startingPrice: 300,
    escrowedAmount: 300,
    expiresAt: expiry,
    heroData: { id: 'buyer-invalid-player', name: 'Buyer Invalid Player' },
  }));

  const result = await runTransferMarketExpirySweepWithDb(db, { concurrency: 1 });
  assert.equal(result.recoveryRequired, 2);

  const [sellerInvalidLot, buyerInvalidLot, sellerInvalid, buyerForSellerInvalid, sellerForBuyerInvalid, buyerInvalid] = await Promise.all([
    sellerInvalidLotRef.get(),
    buyerInvalidLotRef.get(),
    sellerInvalidRef.get(),
    buyerForInvalidSellerRef.get(),
    sellerForInvalidBuyerRef.get(),
    buyerInvalidRef.get(),
  ]);
  assert.equal(sellerInvalidLot.get('status'), 'recovery_required');
  assert.equal(sellerInvalidLot.get('recoveryReason'), 'AUCTION_SELLER_ROSTER_INVALID');
  assert.equal(buyerInvalidLot.get('status'), 'recovery_required');
  assert.equal(buyerInvalidLot.get('recoveryReason'), 'AUCTION_BUYER_ROSTER_INVALID');
  assert.equal(sellerInvalid.get('credits'), 100);
  assert.equal(buyerForSellerInvalid.get('credits'), 700);
  assert.equal(sellerForBuyerInvalid.get('credits'), 100);
  assert.equal(buyerInvalid.get('credits'), 700);
  assert.equal(
    sellerInvalid.get('ownedPlayers')[0].transferMarketId,
    sellerInvalidLotRef.id,
    'an invalid seller roster must remain untouched because its reservation cannot be safely identified',
  );
  assert.equal(
    sellerForBuyerInvalid.get('ownedPlayers')[0].transferMarketId,
    null,
    'a valid seller reservation can be released when only the verified buyer roster is malformed',
  );
  assert.equal(sellerForBuyerInvalid.get('ownedPlayers')[0].onTransferUntil, null);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);
});


test('Firestore Emulator settles only an unbid standard buy-now lot with generation, roster and ledger fences', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const generation = '2026-01-01T00:00:00.000Z';
  const generationMs = Date.parse(generation);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('direct-buy-seller');
  const buyerRef = db.collection('players_v14').doc('direct-buy-buyer');
  const lotRef = db.collection('market_v7').doc('direct-buy-lot');
  const player = {
    id: 'direct-buy-player',
    name: 'Direct Buy Player',
    overallRating: 50,
    proStats: {},
    transferMarketId: lotRef.id,
    onTransferUntil: expiresAt,
  };

  await sellerRef.set({
    createdAt: generation,
    credits: 500,
    ownedPlayers: [player],
    youthAcademyPlayers: [],
  });
  await buyerRef.set({
    createdAt: generation,
    credits: 5000,
    ownedPlayers: [],
    youthAcademyPlayers: [],
  });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: generationMs,
    currentBid: 1000,
    startingPrice: 1000,
    currency: 'credits',
    expiresAt,
    highestBidderId: null,
    bidders: [],
    heroData: { id: player.id, name: player.name },
  });

  const result = await buyMarketPlayerWithDb(db, buyerRef.id, lotRef.id, now);
  assert.equal(result.success, true);
  assert.equal(result.price, 1000);
  assert.equal(result.commission, 50);
  assert.equal(result.sellerIncome, 950);
  assert.equal((await buyerRef.get()).get('credits'), 4000);
  assert.equal((await sellerRef.get()).get('credits'), 1450);
  assert.equal((await buyerRef.get()).get('ownedPlayers').length, 1);
  assert.equal((await buyerRef.get()).get('ownedPlayers')[0].transferMarketId, null);
  assert.equal((await sellerRef.get()).get('ownedPlayers').length, 0);
  assert.equal((await lotRef.get()).exists, false);
  const settlementLedger = await db.collection('economy_transactions').get();
  assert.equal(settlementLedger.size, 2, 'buy-now records the buyer debit and seller proceeds');
  const buyerDebit = await db.collection('economy_transactions').doc(`market_${lotRef.id}_buyer`).get();
  assert.equal(buyerDebit.exists, true);
  assert.equal(buyerDebit.get('amount'), -1000, 'buyer debit is recorded as a negative ledger amount');
  assert.equal(buyerDebit.get('balanceBefore'), 5000);
  assert.equal(buyerDebit.get('balanceAfter'), 4000);
  const sellerCredit = await db.collection('economy_transactions').doc(`market_${lotRef.id}_seller`).get();
  assert.equal(sellerCredit.exists, true);
  assert.equal(sellerCredit.get('amount'), 950);
  assert.equal(sellerCredit.get('balanceBefore'), 500);
  assert.equal(sellerCredit.get('balanceAfter'), 1450);
  assert.equal((await db.collection('transfer_history').get()).size, 1);
});

test('Firestore Emulator prevents legacy buy-now from bypassing a bidder escrow or cross-roster ownership', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const generation = '2026-01-01T00:00:00.000Z';
  const generationMs = Date.parse(generation);
  const now = Date.now();
  const expiresAt = new Date(now + 60 * 60 * 1000).toISOString();
  const sellerRef = db.collection('players_v14').doc('guarded-buy-seller');
  const buyerRef = db.collection('players_v14').doc('guarded-buy-buyer');
  const lotRef = db.collection('market_v7').doc('guarded-buy-lot');
  const player = {
    id: 'guarded-buy-player',
    name: 'Guarded Player',
    overallRating: 50,
    proStats: {},
    transferMarketId: lotRef.id,
    onTransferUntil: expiresAt,
  };

  await sellerRef.set({
    createdAt: generation,
    credits: 500,
    ownedPlayers: [player],
    youthAcademyPlayers: [],
  });
  await buyerRef.set({
    createdAt: generation,
    credits: 5000,
    ownedPlayers: [],
    youthAcademyPlayers: [],
  });
  await lotRef.set({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: generationMs,
    currentBid: 1000,
    startingPrice: 1000,
    currency: 'credits',
    expiresAt,
    highestBidderId: 'previous-bidder',
    highestBidderClubCreatedAtMs: generationMs,
    escrowedAmount: 1000,
    escrowCurrency: 'credits',
    bidders: ['previous-bidder'],
    heroData: { id: player.id, name: player.name },
  });

  await assert.rejects(
    buyMarketPlayerWithDb(db, buyerRef.id, lotRef.id, now),
    /MARKET_AUCTION_ALREADY_HAS_BID/,
  );
  assert.equal((await buyerRef.get()).get('credits'), 5000);
  assert.equal((await sellerRef.get()).get('credits'), 500);
  assert.equal((await lotRef.get()).get('highestBidderId'), 'previous-bidder');
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
  assert.equal((await db.collection('transfer_history').get()).size, 0);

  await lotRef.update({ highestBidderId: null, highestBidderClubCreatedAtMs: null, escrowedAmount: 0, escrowCurrency: null, bidders: [] });
  await buyerRef.update({
    youthAcademyPlayers: [{ id: player.id, name: 'Already owned youth', overallRating: 40, proStats: {} }],
  });
  await assert.rejects(
    buyMarketPlayerWithDb(db, buyerRef.id, lotRef.id, now),
    /PLAYER_ALREADY_OWNED/,
  );
  assert.equal((await buyerRef.get()).get('credits'), 5000);
  assert.equal((await sellerRef.get()).get('credits'), 500);
  assert.equal((await lotRef.get()).exists, true);
  assert.equal((await db.collection('economy_transactions').get()).size, 0);
});

test('Firestore Emulator promotes youth atomically and refuses duplicate, market-locked or training youth players', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const now = Date.now();
  const generation = '2026-01-01T00:00:00.000Z';
  const eligibleRef = db.collection('players_v14').doc('eligible-youth-manager');
  const eligiblePlayer = { id: 'eligible-youth', name: 'Eligible Youth', age: 18, overallRating: 50, proStats: {} };
  await eligibleRef.set({
    createdAt: generation,
    ownedPlayers: [],
    youthAcademyPlayers: [eligiblePlayer],
  });

  const promoted = await promoteYouthPlayerWithDb(db, eligibleRef.id, eligiblePlayer.id, now);
  assert.equal(promoted.success, true);
  assert.equal((await eligibleRef.get()).get('youthAcademyPlayers').length, 0);
  assert.equal((await eligibleRef.get()).get('ownedPlayers').length, 1);
  assert.equal((await eligibleRef.get()).get('ownedPlayers')[0].isYouth, false);

  const duplicateRef = db.collection('players_v14').doc('duplicate-youth-manager');
  const duplicate = { id: 'duplicate-youth', name: 'Duplicate Youth', age: 18, overallRating: 50, proStats: {} };
  await duplicateRef.set({
    createdAt: generation,
    ownedPlayers: [duplicate],
    youthAcademyPlayers: [duplicate],
  });
  await assert.rejects(
    promoteYouthPlayerWithDb(db, duplicateRef.id, duplicate.id, now),
    /PLAYER_OWNERSHIP_AMBIGUOUS/,
  );
  assert.equal((await duplicateRef.get()).get('ownedPlayers').length, 1);
  assert.equal((await duplicateRef.get()).get('youthAcademyPlayers').length, 1);

  const lockedRef = db.collection('players_v14').doc('locked-youth-manager');
  const locked = {
    id: 'locked-youth',
    name: 'Locked Youth',
    age: 18,
    overallRating: 50,
    proStats: {},
    transferMarketId: 'locked-youth-lot',
    onTransferUntil: new Date(now + 60 * 60 * 1000).toISOString(),
  };
  await lockedRef.set({
    createdAt: generation,
    ownedPlayers: [],
    youthAcademyPlayers: [locked],
  });
  await assert.rejects(
    promoteYouthPlayerWithDb(db, lockedRef.id, locked.id, now),
    /YOUTH_PLAYER_ON_MARKET/,
  );
  await assert.rejects(
    releaseYouthPlayerWithDb(db, lockedRef.id, locked.id, now),
    /YOUTH_PLAYER_ON_MARKET/,
  );
  assert.equal((await lockedRef.get()).get('youthAcademyPlayers').length, 1);

  const trainingRef = db.collection('players_v14').doc('training-youth-manager');
  await trainingRef.set({
    createdAt: generation,
    ownedPlayers: [],
    youthAcademyPlayers: [{
      id: 'training-youth',
      name: 'Training Youth',
      age: 18,
      overallRating: 50,
      proStats: {},
      dailyTrainingFinishTime: new Date(now + 60 * 60 * 1000).toISOString(),
    }],
  });
  await assert.rejects(
    releaseYouthPlayerWithDb(db, trainingRef.id, 'training-youth', now),
    /YOUTH_TRAINING_IN_PROGRESS/,
  );
  assert.equal((await trainingRef.get()).get('youthAcademyPlayers').length, 1);
});

test('Firestore Emulator refuses to release a first-team player with a market lock or duplicate youth ownership', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const generation = '2026-01-01T00:00:00.000Z';
  const lockedRef = db.collection('players_v14').doc('locked-owned-manager');
  await lockedRef.set({
    createdAt: generation,
    ownedPlayers: [{
      id: 'locked-owned-player',
      name: 'Locked Owned Player',
      overallRating: 50,
      proStats: {},
      transferMarketId: 'owned-player-lot',
      onTransferUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    }],
    youthAcademyPlayers: [],
  });
  await assert.rejects(
    releaseOwnedPlayerWithDb(db, lockedRef.id, 'locked-owned-player'),
    /PLAYER_ON_MARKET/,
  );
  assert.equal((await lockedRef.get()).get('ownedPlayers').length, 1);

  const duplicateRef = db.collection('players_v14').doc('duplicate-owned-manager');
  const duplicate = { id: 'duplicate-owned-player', name: 'Duplicate Owned', overallRating: 50, proStats: {} };
  await duplicateRef.set({
    createdAt: generation,
    ownedPlayers: [duplicate],
    youthAcademyPlayers: [duplicate],
  });
  await assert.rejects(
    releaseOwnedPlayerWithDb(db, duplicateRef.id, duplicate.id),
    /PLAYER_OWNERSHIP_AMBIGUOUS/,
  );
  assert.equal((await duplicateRef.get()).get('ownedPlayers').length, 1);
  assert.equal((await duplicateRef.get()).get('youthAcademyPlayers').length, 1);
});


test('Firestore Emulator keeps a page cursor before a transiently failed settlement and retries it', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const generation = '2026-01-01T00:00:00.000Z';
  const generationMs = Date.parse(generation);
  const sellerRef = db.collection('players_v14').doc('retry-page-seller');
  const buyerRef = db.collection('players_v14').doc('retry-page-buyer');
  const lotRef = db.collection('market_v7').doc('retry-page-lot');
  const expiry = new Date(Date.now() - 60_000).toISOString();
  const player = {
    id: 'retry-page-player',
    name: 'Retry Page Player',
    overallRating: 50,
    proStats: {},
    transferMarketId: lotRef.id,
    onTransferUntil: expiry,
  };

  await sellerRef.set({ createdAt: generation, credits: 100, ownedPlayers: [player], youthAcademyPlayers: [] });
  await buyerRef.set({ createdAt: generation, credits: 700, ownedPlayers: [], youthAcademyPlayers: [] });
  await lotRef.set(expiredLot({
    sellerId: sellerRef.id,
    sellerClubCreatedAtMs: generationMs,
    highestBidderId: buyerRef.id,
    highestBidderClubCreatedAtMs: generationMs,
    currentBid: 300,
    startingPrice: 300,
    escrowedAmount: 300,
    expiresAt: expiry,
    heroData: { id: player.id, name: player.name },
  }));

  const originalRunTransaction = db.runTransaction;
  let failOnce = true;
  db.runTransaction = callback => originalRunTransaction(tx => callback(new Proxy(tx, {
    get(target, property) {
      if (property === 'get') {
        return async ref => {
          if (failOnce && ref?.id === lotRef.id) {
            failOnce = false;
            throw new Error('TRANSIENT_SETTLEMENT_READ_FAILURE');
          }
          return target.get(ref);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  })));

  const first = await runTransferMarketExpirySweepWithDb(db, { pageSize: 10, concurrency: 1 });
  assert.equal(first.success, false);
  assert.equal(first.complete, false);
  assert.equal(first.continuation, true);
  assert.equal(first.errors[0]?.error, 'TRANSIENT_SETTLEMENT_READ_FAILURE');
  assert.equal((await lotRef.get()).exists, true);

  const stateAfterFailure = await db.collection('system_jobs_v1').doc('market_expiry_sweep').get();
  assert.equal(stateAfterFailure.get('cursorId') ?? null, null, 'failed page must not advance the persisted cursor');

  db.runTransaction = originalRunTransaction;
  const second = await runTransferMarketExpirySweepWithDb(db, { pageSize: 10, concurrency: 1 });
  assert.equal(second.success, true);
  assert.equal(second.complete, true);
  assert.equal(second.sold, 1);
  assert.equal((await lotRef.get()).exists, false);
  assert.equal((await buyerRef.get()).get('credits'), 700);
  assert.equal((await sellerRef.get()).get('credits'), 385, 'seller receives the 95% proceeds after the 5% market commission');
  assert.equal(
    (await db.collection('economy_transactions').get()).size,
    1,
    'pre-funded escrow settlement records seller proceeds without a second buyer debit',
  );
  assert.equal((await db.collection('economy_transactions').doc(`auction_settlement_${lotRef.id}_buyer`).get()).exists, false);
  assert.equal((await db.collection('economy_transactions').doc(`auction_settlement_${lotRef.id}_seller`).get()).exists, true);
  assert.equal((await db.collection('transfer_history').get()).size, 1);
});
