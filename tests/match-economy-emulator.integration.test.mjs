import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

test('match economy action is generation-bound, transactionally idempotent and reset-fenced in Firestore Emulator', {
  skip: !emulatorAvailable,
}, async () => {
  process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true';
  process.env.GCLOUD_PROJECT = 'demo-forge-rivals-match-economy-test';

  const [{ getApps, deleteApp }, { Timestamp }, { getAdminDb }, { recordMatchEconomy }] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/firestore'),
    import('../src/lib/firebase-admin.ts'),
    import('../src/app/actions/match-economy.ts'),
  ]);

  const db = getAdminDb();
  const app = getApps()[0];
  assert.ok(app, 'Firebase Admin must initialize against the Firestore Emulator');
  assert.equal(app.options.projectId, 'demo-forge-rivals-match-economy-test');

  const uid = 'match-economy-' + randomUUID();
  const missingGenerationUid = 'match-economy-missing-generation-' + randomUUID();
  const matchId = 'league_' + randomUUID().replaceAll('-', '');
  const legacyMatchId = 'legacy_' + randomUUID().replaceAll('-', '');
  const resetMatchId = 'reset_' + randomUUID().replaceAll('-', '');
  const playerRef = db.collection('players_v14').doc(uid);
  const missingGenerationPlayerRef = db.collection('players_v14').doc(missingGenerationUid);
  const configRef = db.collection('system_v1').doc('season_config');
  const receiptRef = db.collection('economy_transactions').doc('match_' + matchId + '_' + uid);
  const legacyReceiptRef = db.collection('economy_transactions').doc('match_' + legacyMatchId + '_' + uid);
  const resetReceiptRef = db.collection('economy_transactions').doc('match_' + resetMatchId + '_' + uid);
  const createdAtMs = Date.now() - 60 * 60 * 1000;
  const economy = { totalRevenue: 450, source: 'emulator-regression' };
  const legacyEconomy = { totalRevenue: 200, source: 'legacy-receipt-conflict' };

  try {
    await playerRef.set({
      createdAt: Timestamp.fromMillis(createdAtMs),
      credits: 1000,
      isBot: false,
    });
    await configRef.set({
      stagingSeasonOneResetInProgress: false,
      stagingFreshSeasonOneReset: false,
    });

    // Concurrent duplicate calls must commit one balance delta and one immutable receipt.
    await Promise.all([
      recordMatchEconomy(uid, matchId, economy),
      recordMatchEconomy(uid, matchId, economy),
    ]);
    const [creditedPlayer, creditedReceipt] = await Promise.all([playerRef.get(), receiptRef.get()]);
    assert.equal(creditedPlayer.data().credits, 1450);
    assert.equal(creditedReceipt.exists, true);
    assert.equal(creditedReceipt.data().clubCreatedAtMs, createdAtMs);
    assert.equal(creditedReceipt.data().balanceBefore, 1000);
    assert.equal(creditedReceipt.data().balanceAfter, 1450);

    // A normal replay for the same generation is accepted without a second credit.
    await recordMatchEconomy(uid, matchId, economy);
    assert.equal((await playerRef.get()).data().credits, 1450);

    // Reusing the UID for a new club cannot reuse the old generation's receipt.
    await playerRef.update({ createdAt: Timestamp.fromMillis(createdAtMs + 1000) });
    await assert.rejects(
      () => recordMatchEconomy(uid, matchId, economy),
      /IDEMPOTENCY_KEY_REUSED/,
    );
    assert.equal((await playerRef.get()).data().credits, 1450);

    // A legacy receipt without a generation cannot suppress a generation-aware credit.
    await legacyReceiptRef.create({
      userId: uid,
      amount: 200,
      currency: 'credits',
      type: 'MATCH_REVENUE',
      referenceId: legacyMatchId,
      description: 'Legacy fixture',
    });
    await assert.rejects(
      () => recordMatchEconomy(uid, legacyMatchId, legacyEconomy),
      /IDEMPOTENCY_KEY_REUSED/,
    );
    assert.equal((await playerRef.get()).data().credits, 1450);

    // Missing profile generation fails before either balance or receipt is written.
    await missingGenerationPlayerRef.set({ credits: 300, isBot: false });
    await assert.rejects(
      () => recordMatchEconomy(missingGenerationUid, 'missing_' + randomUUID().replaceAll('-', ''), { totalRevenue: 100 }),
      /MATCH_ECONOMY_CLUB_GENERATION_INVALID/,
    );
    assert.equal((await missingGenerationPlayerRef.get()).data().credits, 300);

    // A live-reset marker fences the helper before any financial write.
    await configRef.set({ stagingSeasonOneResetInProgress: true }, { merge: true });
    await assert.rejects(
      () => recordMatchEconomy(uid, resetMatchId, { totalRevenue: 125 }),
      /STAGING_SEASON_ONE_RESET_IN_PROGRESS/,
    );
    assert.equal((await playerRef.get()).data().credits, 1450);
    assert.equal((await resetReceiptRef.get()).exists, false);
  } finally {
    await Promise.all([
      playerRef.delete(),
      missingGenerationPlayerRef.delete(),
      receiptRef.delete(),
      legacyReceiptRef.delete(),
      resetReceiptRef.delete(),
      configRef.delete(),
    ]);
    await deleteApp(app);
  }
});
