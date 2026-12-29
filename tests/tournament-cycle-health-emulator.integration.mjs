import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { reconcileTournamentOperationalHealth } from '../src/app/lib/tournament-cycle-health-firestore.ts';

test('Firestore Emulator publishes and clears retry-exhausted tournament attention transactionally', async () => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `tournament-cycle-health-${process.pid}`,
  );
  const db = getFirestore(app);
  const tournamentRef = db.collection('tournaments_v1').doc(`cycle-health-${randomUUID()}`);
  const resetConfigRef = db.collection('tournament_cycle_health_test_config').doc('season_config');

  try {
    await resetConfigRef.set({ stagingSeasonOneResetInProgress: false, stagingFreshSeasonOneReset: false });
    await tournamentRef.set({
      status: 'active',
      stage: 'groups',
      operationalStatus: 'healthy',
      retryExhaustedMatchCount: 0,
    });
    await Promise.all([
      tournamentRef.collection('matches').doc('exhausted').set({
        status: 'error',
        scheduledAt: new Date(Date.now() + 60_000),
        attemptCount: 3,
        lastError: 'TOURNAMENT_MATCH_RETRY_EXHAUSTED',
      }),
      tournamentRef.collection('matches').doc('retryable').set({
        status: 'error',
        scheduledAt: new Date(Date.now() + 60_000),
        attemptCount: 2,
      }),
      tournamentRef.collection('matches').doc('active-lease').set({
        status: 'processing',
        scheduledAt: new Date(Date.now() + 60_000),
        attemptCount: 3,
        processingAt: new Date(),
      }),
    ]);

    const attention = await reconcileTournamentOperationalHealth(db, tournamentRef, resetConfigRef);
    assert.equal(attention.operationalStatus, 'attention_required');
    assert.equal(attention.retryExhaustedMatchCount, 1);

    const attentionSnap = await tournamentRef.get();
    assert.equal(attentionSnap.data()?.operationalStatus, 'attention_required');
    assert.equal(attentionSnap.data()?.operationalErrorCode, 'TOURNAMENT_MATCH_RETRY_EXHAUSTED');
    assert.equal(attentionSnap.data()?.retryExhaustedMatchCount, 1);

    await resetConfigRef.update({ stagingSeasonOneResetInProgress: true });
    await assert.rejects(
      reconcileTournamentOperationalHealth(db, tournamentRef, resetConfigRef),
      /STAGING_SEASON_ONE_RESET_IN_PROGRESS/,
    );
    const fencedSnap = await tournamentRef.get();
    assert.equal(fencedSnap.data()?.operationalStatus, 'attention_required');
    await resetConfigRef.update({ stagingSeasonOneResetInProgress: false });

    await tournamentRef.collection('matches').doc('exhausted').update({ status: 'finished' });
    const recovered = await reconcileTournamentOperationalHealth(db, tournamentRef, resetConfigRef);
    assert.equal(recovered.operationalStatus, 'healthy');
    assert.equal(recovered.retryExhaustedMatchCount, 0);

    const recoveredSnap = await tournamentRef.get();
    assert.equal(recoveredSnap.data()?.operationalStatus, 'healthy');
    assert.equal(recoveredSnap.data()?.operationalErrorCode, undefined);
    assert.equal(recoveredSnap.data()?.retryExhaustedMatchCount, 0);
  } finally {
    const matches = await tournamentRef.collection('matches').get();
    await Promise.all(matches.docs.map(matchDoc => matchDoc.ref.delete()));
    await tournamentRef.delete();
    await resetConfigRef.delete();
    await deleteApp(app);
  }
});
