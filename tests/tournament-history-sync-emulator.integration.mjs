import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { syncCompletedTournamentHistory } from '../src/app/lib/tournament-history-sync-firestore.ts';
import { reconcileTournamentOperationalHealth } from '../src/app/lib/tournament-cycle-health-firestore.ts';

test('Firestore Emulator syncs tournament history by club generation, retries partial failures and preserves independent health', async () => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `tournament-history-sync-${process.pid}-${randomUUID()}`,
  );
  const db = getFirestore(app);
  const resetConfigRef = db.collection('tournament_history_sync_test_config').doc('season_config');
  const tournamentRef = db.collection('tournaments_v1').doc(`history-sync-${randomUUID()}`);
  const activeUid = `history-active-${randomUUID()}`;
  const archivedUid = `history-archived-${randomUUID()}`;
  const missingUid = `history-missing-${randomUUID()}`;

  try {
    await resetConfigRef.set({ stagingSeasonOneResetInProgress: false, stagingFreshSeasonOneReset: false });
    await tournamentRef.set({
      status: 'completed', stage: 'completed', name: 'History Sync Acceptance',
      startAt: 1_798_000_000_000, finishedAt: 1_798_000_360_000, winnerId: activeUid,
      historySyncStatus: 'pending', registrationGenerationVersion: 1,
    });
    await Promise.all([
      tournamentRef.collection('participants').doc(activeUid).set({ id: activeUid, isBot: false, clubCreatedAtMs: 1_700_000_000_001 }),
      tournamentRef.collection('participants').doc(archivedUid).set({ id: archivedUid, isBot: false, clubCreatedAtMs: 1_700_000_000_002 }),
      tournamentRef.collection('participants').doc(missingUid).set({ id: missingUid, isBot: false, clubCreatedAtMs: 1_700_000_000_003 }),
      db.collection('players_v14').doc(activeUid).set({ createdAt: new Date(1_700_000_000_001), clubName: 'Active generation' }),
      db.collection('players_v14').doc(archivedUid).set({ createdAt: new Date(1_700_000_000_099), clubName: 'Replacement generation' }),
      db.collection('inactive_clubs_v1').doc(archivedUid).set({
        clubSnapshot: { createdAt: new Date(1_700_000_000_002), clubName: 'Archived generation' },
      }),
    ]);

    assert.equal(await syncCompletedTournamentHistory(db, { id: tournamentRef.id }, resetConfigRef), false);
    let tournament = (await tournamentRef.get()).data() || {};
    assert.equal(tournament.historySyncStatus, 'pending');
    assert.equal(tournament.historySyncAttemptCount, 1);
    assert.equal(tournament.historySyncOperationalStatus, 'retrying');
    assert.equal(tournament.historySyncLastErrorCode, 'TOURNAMENT_HISTORY_PROFILE_MISSING');

    let active = (await db.collection('players_v14').doc(activeUid).get()).data() || {};
    let replacement = (await db.collection('players_v14').doc(archivedUid).get()).data() || {};
    let archived = (await db.collection('inactive_clubs_v1').doc(archivedUid).get()).data() || {};
    assert.equal(active.tournamentHistory?.length, 1);
    assert.equal(replacement.tournamentHistory, undefined);
    assert.equal(archived.clubSnapshot.tournamentHistory?.length, 1);

    await tournamentRef.update({
      historySyncToken: 'another-worker',
      historySyncLeaseUntil: new Date(Date.now() + 60_000),
    });
    assert.equal(await syncCompletedTournamentHistory(db, { id: tournamentRef.id }, resetConfigRef), false);
    tournament = (await tournamentRef.get()).data() || {};
    assert.equal(tournament.historySyncAttemptCount, 1);

    await tournamentRef.update({ historySyncLeaseUntil: new Date(Date.now() - 1) });
    await syncCompletedTournamentHistory(db, { id: tournamentRef.id }, resetConfigRef);
    await syncCompletedTournamentHistory(db, { id: tournamentRef.id }, resetConfigRef);
    tournament = (await tournamentRef.get()).data() || {};
    assert.equal(tournament.historySyncAttemptCount, 3);
    assert.equal(tournament.historySyncOperationalStatus, 'attention_required');

    const healthAtAttention = await reconcileTournamentOperationalHealth(db, tournamentRef, resetConfigRef);
    assert.equal(healthAtAttention.operationalStatus, 'attention_required');
    assert.equal((await tournamentRef.get()).data()?.operationalErrorCode, 'TOURNAMENT_HISTORY_PROFILE_MISSING');

    await db.collection('players_v14').doc(missingUid).set({
      createdAt: new Date(1_700_000_000_003), clubName: 'Recovered generation',
    });
    assert.equal(await syncCompletedTournamentHistory(db, { id: tournamentRef.id }, resetConfigRef), true);
    tournament = (await tournamentRef.get()).data() || {};
    assert.equal(tournament.historySyncStatus, 'completed');
    assert.equal(tournament.historySyncOperationalStatus, 'completed');
    assert.equal(tournament.historySyncLastErrorCode, undefined);
    assert.equal(tournament.historySyncToken, undefined);
    assert.equal(tournament.historySyncLeaseUntil, undefined);

    const healthRecovered = await reconcileTournamentOperationalHealth(db, tournamentRef, resetConfigRef);
    assert.equal(healthRecovered.operationalStatus, 'healthy');
    active = (await db.collection('players_v14').doc(activeUid).get()).data() || {};
    replacement = (await db.collection('players_v14').doc(archivedUid).get()).data() || {};
    archived = (await db.collection('inactive_clubs_v1').doc(archivedUid).get()).data() || {};
    const recoveredProfile = (await db.collection('players_v14').doc(missingUid).get()).data() || {};
    assert.equal(active.tournamentHistory?.length, 1);
    assert.equal(replacement.tournamentHistory, undefined);
    assert.equal(archived.clubSnapshot.tournamentHistory?.length, 1);
    assert.equal(recoveredProfile.tournamentHistory?.length, 1);
    assert.equal(await syncCompletedTournamentHistory(db, { id: tournamentRef.id }, resetConfigRef), true);
    assert.equal(((await db.collection('players_v14').doc(activeUid).get()).data() || {}).tournamentHistory?.length, 1);
  } finally {
    const participants = await tournamentRef.collection('participants').get();
    await Promise.all(participants.docs.map(doc => doc.ref.delete()));
    await Promise.all([
      db.collection('players_v14').doc(activeUid).delete(),
      db.collection('players_v14').doc(archivedUid).delete(),
      db.collection('players_v14').doc(missingUid).delete(),
      db.collection('inactive_clubs_v1').doc(archivedUid).delete(),
      tournamentRef.delete(),
      resetConfigRef.delete(),
    ]);
    await deleteApp(app);
  }
});
