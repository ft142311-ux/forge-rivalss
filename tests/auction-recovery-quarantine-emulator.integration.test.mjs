import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { runTransferMarketExpirySweepWithDb } from '../src/app/lib/auction-expiry-sweep.ts';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT || 'demo-forge-rivals';

async function withIsolatedFirestore(t) {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  assert.equal(projectId, 'demo-forge-rivals');
  const app = initializeApp({ projectId }, `auction-recovery-quarantine-${randomUUID()}`);
  const firestore = getFirestore(app);
  const prefix = `auctionRecoveryQuarantine_${randomUUID().replaceAll('-', '')}_`;
  const names = ['market_v7', 'players_v14', 'economy_transactions', 'transfer_history', 'notifications_v7', 'system_v1', 'system_jobs_v1'];
  const db = {
    collection: name => {
      const collection = firestore.collection(prefix + name);
      if (name !== 'players_v14') return collection;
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
  return { db };
}

function expiredLot(overrides = {}) {
  return {
    sellerId: 'seller-1',
    highestBidderId: 'buyer-1',
    currentBid: 1000,
    startingPrice: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 1000,
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    heroData: { id: 'hero-1', name: 'Test Hero' },
    ...overrides,
  };
}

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
