import { FieldValue } from 'firebase-admin/firestore';
import {
  countTournamentRetryExhaustedMatches,
  TOURNAMENT_MATCH_RETRY_EXHAUSTED,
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
      return { operationalStatus: 'missing', retryExhaustedMatchCount: 0, changed: false };
    }

    const current = tournamentSnap.data() || {};
    const retryExhaustedMatchCount = countTournamentRetryExhaustedMatches(
      matchesSnap.docs.map((matchDoc: any) => matchDoc.data() || {}),
    );

    if (retryExhaustedMatchCount > 0) {
      const changed = current.operationalStatus !== 'attention_required' ||
        current.operationalErrorCode !== TOURNAMENT_MATCH_RETRY_EXHAUSTED ||
        Number(current.retryExhaustedMatchCount || 0) !== retryExhaustedMatchCount;

      if (changed) {
        transaction.update(tournamentRef, {
          operationalStatus: 'attention_required',
          operationalErrorCode: TOURNAMENT_MATCH_RETRY_EXHAUSTED,
          retryExhaustedMatchCount,
          operationalUpdatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      return { operationalStatus: 'attention_required', retryExhaustedMatchCount, changed };
    }

    const shouldClear = current.operationalStatus === 'attention_required' ||
      current.operationalErrorCode === TOURNAMENT_MATCH_RETRY_EXHAUSTED ||
      Number(current.retryExhaustedMatchCount || 0) > 0;

    if (shouldClear) {
      transaction.update(tournamentRef, {
        operationalStatus: 'healthy',
        operationalErrorCode: FieldValue.delete(),
        retryExhaustedMatchCount: 0,
        operationalUpdatedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    return {
      operationalStatus: shouldClear ? 'healthy' : String(current.operationalStatus || 'healthy'),
      retryExhaustedMatchCount: 0,
      changed: shouldClear,
    };
  });
}
