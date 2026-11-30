import { FieldValue } from 'firebase-admin/firestore';
import { countTournamentRetryExhaustedMatches, TOURNAMENT_MATCH_RETRY_EXHAUSTED } from './tournament-match-health';
import { resolveTournamentOperationalHealthState } from './tournament-history-sync';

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
    if (!tournamentSnap.exists) return { operationalStatus: 'missing', retryExhaustedMatchCount: 0, changed: false };

    const current = tournamentSnap.data() || {};
    const retryExhaustedMatchCount = countTournamentRetryExhaustedMatches(
      matchesSnap.docs.map((matchDoc: any) => matchDoc.data() || {}),
    );
    const matchOperationalStatus = retryExhaustedMatchCount > 0 ? 'attention_required' : 'healthy';
    const aggregate = resolveTournamentOperationalHealthState({
      retryExhaustedMatchCount,
      historySyncOperationalStatus: current.historySyncOperationalStatus,
      historySyncLastErrorCode: current.historySyncLastErrorCode,
      registrationOperationalStatus: current.registrationOperationalStatus,
      registrationOperationalErrorCode: current.registrationOperationalErrorCode,
    });
    const nextMatchError = retryExhaustedMatchCount > 0 ? TOURNAMENT_MATCH_RETRY_EXHAUSTED : undefined;
    const patch: Record<string, any> = {
      matchOperationalStatus,
      matchOperationalErrorCode: nextMatchError || FieldValue.delete(),
      retryExhaustedMatchCount,
      operationalStatus: aggregate.operationalStatus,
      operationalErrorCode: aggregate.operationalErrorCode || FieldValue.delete(),
      operationalUpdatedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const changed = current.matchOperationalStatus !== matchOperationalStatus ||
      current.matchOperationalErrorCode !== nextMatchError ||
      Number(current.retryExhaustedMatchCount || 0) !== retryExhaustedMatchCount ||
      current.operationalStatus !== aggregate.operationalStatus ||
      current.operationalErrorCode !== aggregate.operationalErrorCode;
    if (changed) transaction.update(tournamentRef, patch);
    return {
      operationalStatus: aggregate.operationalStatus,
      operationalErrorCode: aggregate.operationalErrorCode,
      matchOperationalStatus,
      historySyncOperationalStatus: String(current.historySyncOperationalStatus || 'healthy'),
      registrationOperationalStatus: String(current.registrationOperationalStatus || 'healthy'),
      retryExhaustedMatchCount,
      changed,
    };
  });
}
