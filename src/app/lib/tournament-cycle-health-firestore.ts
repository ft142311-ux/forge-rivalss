import { FieldValue } from 'firebase-admin/firestore';
import {
  countTournamentRetryExhaustedMatches,
  TOURNAMENT_MATCH_RETRY_EXHAUSTED,
  countTournamentUndatedUnfinishedMatches,
  TOURNAMENT_MATCH_SCHEDULE_MISSING,
} from './tournament-match-health';

export async function reconcileTournamentOperationalHealth(
  db: any,
  tournamentRef: any,
  resetConfigRef: any = db.collection('system_v1').doc('season_config'),
) {
  return db.runTransaction(async (transaction: any) => {
    const [resetConfigSnap, tournamentSnap, matchesSnap] = await Promise.all([
      transaction.get(resetConfigRef),
      transaction.get(tournamentRef),
      transaction.get(tournamentRef.collection('matches')),
    ]);

    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }

    if (!tournamentSnap.exists) {
      return { operationalStatus: 'missing', retryExhaustedMatchCount: 0, undatedUnfinishedMatchCount: 0, changed: false };
    }

    const current = tournamentSnap.data() || {};
    const matchRows = matchesSnap.docs.map((matchDoc: any) => matchDoc.data() || {});
    const retryExhaustedMatchCount = countTournamentRetryExhaustedMatches(matchRows);
    const undatedUnfinishedMatchCount = countTournamentUndatedUnfinishedMatches(matchRows);

    if (retryExhaustedMatchCount > 0 || undatedUnfinishedMatchCount > 0) {
      const changed = current.operationalStatus !== 'attention_required' ||
        current.operationalErrorCode !== TOURNAMENT_MATCH_RETRY_EXHAUSTED ||
        Number(current.retryExhaustedMatchCount || 0) !== retryExhaustedMatchCount ||
        Number(current.undatedUnfinishedMatchCount || 0) !== undatedUnfinishedMatchCount ||
        current.operationalErrorCode !== (undatedUnfinishedMatchCount > 0 ? TOURNAMENT_MATCH_SCHEDULE_MISSING : TOURNAMENT_MATCH_RETRY_EXHAUSTED);

      if (changed) {
        transaction.update(tournamentRef, {
          operationalStatus: 'attention_required',
          operationalErrorCode: undatedUnfinishedMatchCount > 0 ? TOURNAMENT_MATCH_SCHEDULE_MISSING : TOURNAMENT_MATCH_RETRY_EXHAUSTED,
          retryExhaustedMatchCount,
          undatedUnfinishedMatchCount,
          operationalUpdatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return { operationalStatus: 'attention_required', retryExhaustedMatchCount, undatedUnfinishedMatchCount, changed };
    }

    const shouldClear = current.operationalStatus === 'attention_required' ||
      current.operationalErrorCode === TOURNAMENT_MATCH_RETRY_EXHAUSTED ||
      Number(current.retryExhaustedMatchCount || 0) > 0 ||
      Number(current.undatedUnfinishedMatchCount || 0) > 0 ||
      current.operationalErrorCode === TOURNAMENT_MATCH_SCHEDULE_MISSING;

    if (shouldClear) {
      transaction.update(tournamentRef, {
        operationalStatus: 'healthy',
        operationalErrorCode: FieldValue.delete(),
        retryExhaustedMatchCount: 0,
        undatedUnfinishedMatchCount: 0,
        operationalUpdatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      operationalStatus: shouldClear ? 'healthy' : String(current.operationalStatus || 'healthy'),
      retryExhaustedMatchCount: 0,
      undatedUnfinishedMatchCount: 0,
      changed: shouldClear,
    };
  });
}
