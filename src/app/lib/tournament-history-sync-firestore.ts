import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getTournamentClubGeneration, isTournamentClubGenerationCurrent } from './tournament-club-generation';
import { resolveTournamentRegistrationContract } from './tournament-registration-contract';
import {
  getTournamentHistorySyncErrorCode,
  getTournamentHistorySyncOperationalStatus,
  isTournamentHistorySyncLeaseActive,
  TOURNAMENT_HISTORY_SYNC_LEASE_MS,
} from './tournament-history-sync';

async function syncTournamentHistoryForParticipant(
  db: any,
  participantId: string,
  clubCreatedAtMs: unknown,
  historyEntry: Record<string, any>,
  registrationContract: 'legacy' | 'generation_v1',
  resetConfigRef: any,
) {
  const expectedGeneration = getTournamentClubGeneration(clubCreatedAtMs);
  if (registrationContract === 'generation_v1' && expectedGeneration === null) {
    throw new Error('TOURNAMENT_HISTORY_CLUB_GENERATION_MISSING');
  }
  const playerRef = db.collection('players_v14').doc(participantId);
  const archiveRef = db.collection('inactive_clubs_v1').doc(participantId);
  return db.runTransaction(async (transaction: any) => {
    const [resetConfigSnap, playerSnap, archiveSnap] = await Promise.all([
      transaction.get(resetConfigRef), transaction.get(playerRef), transaction.get(archiveRef),
    ]);
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    const activeGeneration = playerSnap.exists
      ? getTournamentClubGeneration((playerSnap.data() || {}).createdAt)
      : null;
    const activeMatches = registrationContract === 'legacy' && expectedGeneration === null
      ? true
      : isTournamentClubGenerationCurrent(expectedGeneration, activeGeneration);
    if (playerSnap.exists && activeMatches) {
      transaction.update(playerRef, {
        tournamentHistory: FieldValue.arrayUnion(historyEntry),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return 'active';
    }
    const archivedGeneration = archiveSnap.exists
      ? getTournamentClubGeneration((archiveSnap.data() || {}).clubSnapshot?.createdAt)
      : null;
    const archiveMatches = registrationContract === 'legacy' && expectedGeneration === null
      ? true
      : isTournamentClubGenerationCurrent(expectedGeneration, archivedGeneration);
    if (archiveSnap.exists && archiveMatches) {
      transaction.update(archiveRef, {
        'clubSnapshot.tournamentHistory': FieldValue.arrayUnion(historyEntry),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return 'archived';
    }
    if (playerSnap.exists || archiveSnap.exists) throw new Error('TOURNAMENT_HISTORY_PROFILE_GENERATION_CHANGED');
    throw new Error('TOURNAMENT_HISTORY_PROFILE_MISSING');
  });
}

/** Leased, idempotent and generation-fenced synchronization for completed tournaments. */
export async function syncCompletedTournamentHistory(
  db: any,
  tournament: any,
  resetConfigRef: any = db.collection('system_v1').doc('season_config'),
) {
  const tournamentId = String(tournament?.id || '').trim();
  if (!tournamentId) throw new Error('TOURNAMENT_ID_MISSING');
  const tournamentRef = db.collection('tournaments_v1').doc(tournamentId);
  const token = randomUUID();
  const now = Date.now();
  const lease = await db.runTransaction(async (transaction: any) => {
    const [resetConfigSnap, tournamentSnap] = await Promise.all([
      transaction.get(resetConfigRef), transaction.get(tournamentRef),
    ]);
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    if (!tournamentSnap.exists) return { kind: 'missing' as const };
    const current = tournamentSnap.data() || {};
    if (current.status !== 'completed') return { kind: 'not_completed' as const };
    if (current.historySyncStatus === 'completed') return { kind: 'completed' as const };
    if (current.historySyncStatus !== 'pending') return { kind: 'not_pending' as const };
    if (isTournamentHistorySyncLeaseActive(current.historySyncToken, current.historySyncLeaseUntil, now)) {
      return { kind: 'busy' as const };
    }
    const attemptCount = Math.max(0, Math.floor(Number(current.historySyncAttemptCount) || 0)) + 1;
    transaction.update(tournamentRef, {
      historySyncToken: token,
      historySyncLeaseUntil: new Date(now + TOURNAMENT_HISTORY_SYNC_LEASE_MS),
      historySyncAttemptCount: attemptCount,
      historySyncOperationalStatus: getTournamentHistorySyncOperationalStatus(attemptCount),
      historySyncLastAttemptAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { kind: 'acquired' as const, attemptCount, tournament: current };
  });
  if (lease.kind === 'completed') return true;
  if (lease.kind !== 'acquired') return false;

  let failureCode: string | null = null;
  try {
    const contract = resolveTournamentRegistrationContract(lease.tournament);
    if (contract === 'unsupported') throw new Error('TOURNAMENT_REGISTRATION_VERSION_UNSUPPORTED');
    const participants = await tournamentRef.collection('participants').get();
    const finishedAtMs = getTournamentClubGeneration(lease.tournament.finishedAt) || Date.now();
    const startAtMs = getTournamentClubGeneration(lease.tournament.startAt) || 0;
    const endDate = new Date(finishedAtMs).toISOString();
    const startDate = new Date(startAtMs).toISOString();
    const updates = participants.docs.map(async (participantDoc: any) => {
      const participant = participantDoc.data() || {};
      if (participant.isBot) return null;
      const participantId = String(participant.id || participantDoc.id || '').trim();
      if (!participantId) throw new Error('TOURNAMENT_HISTORY_PARTICIPANT_ID_MISSING');
      const historyEntry = {
        tournamentId,
        tournamentName: String(lease.tournament.name || tournamentId),
        result: participantId === String(lease.tournament.winnerId) ? 'Победитель' : 'Участник',
        status: 'finished',
        startDate,
        endDate,
      };
      return syncTournamentHistoryForParticipant(
        db, participantId, participant.clubCreatedAtMs, historyEntry, contract, resetConfigRef,
      );
    });
    const settled = await Promise.allSettled(updates);
    const failed = settled.find((result: any) => result.status === 'rejected') as PromiseRejectedResult | undefined;
    if (failed) failureCode = getTournamentHistorySyncErrorCode(failed.reason);
  } catch (error) {
    failureCode = getTournamentHistorySyncErrorCode(error);
  }

  return db.runTransaction(async (transaction: any) => {
    const [resetConfigSnap, tournamentSnap] = await Promise.all([
      transaction.get(resetConfigRef), transaction.get(tournamentRef),
    ]);
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    if (!tournamentSnap.exists) return false;
    const current = tournamentSnap.data() || {};
    if (current.historySyncToken !== token) return false;
    if (failureCode) {
      transaction.update(tournamentRef, {
        historySyncStatus: 'pending',
        historySyncOperationalStatus: getTournamentHistorySyncOperationalStatus(lease.attemptCount),
        historySyncLastErrorCode: failureCode,
        historySyncLastErrorAt: FieldValue.serverTimestamp(),
        historySyncToken: FieldValue.delete(),
        historySyncLeaseUntil: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return false;
    }
    transaction.update(tournamentRef, {
      historySyncStatus: 'completed',
      historySyncOperationalStatus: 'completed',
      historySyncLastErrorCode: FieldValue.delete(),
      historySyncLastErrorAt: FieldValue.delete(),
      historySyncToken: FieldValue.delete(),
      historySyncLeaseUntil: FieldValue.delete(),
      historySyncedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}
