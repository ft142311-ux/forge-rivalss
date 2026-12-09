import 'server-only';

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { SEASON_ROLLOVER_LOCK_ID, SEASON_ROLLOVER_LOCK_TTL_MS } from './season-rollover-lock';
import { buildMatchTeamSnapshot } from '@/app/lib/match-simulation';
import { runMatchEngine } from '@/app/lib/match-engine';
import { timestampToMillis } from '@/app/lib/timestamp-utils';
import { isMatchParticipantGenerationCurrent, isMatchReportFinished } from '@/app/lib/match-report-utils';
import { normalizeName } from '@/app/lib/normalize-name';
import { assertMatchDocumentId } from '@/app/lib/match-id';
import { getMatchWinnerId } from '@/app/lib/match-winner';
import { isCanonicalPyramidCupMatchContract, isValidCupParticipantMatchSnapshot } from '@/app/lib/cup-participant-integrity';
import { getGlobalSeasonInfo } from '@/app/lib/time-utils';
import { tryCreateManagerXpAward, getManagerMatchXp, isEligibleManagerProfile } from '@/app/lib/manager-progression';
import { getInfrastructureEffects } from '@/app/lib/infrastructure-effects';
import { resolveClubEntitlements } from '@/app/lib/club-entitlements';
import { resolveSeasonLifecycleWindow } from './season-boundary';

export type UniversalMatchResult = {
  success: boolean;
  finished: boolean;
  alreadyResolved?: boolean;
  matchId: string;
  status?: string;
};

/**
 * Universal Match Core finalizer.
 *
 * Every match type uses the same simulation/report contract. `type` only changes
 * metadata and post-match accounting; it must never create a second simulator.
 * League/tournament/cup resolvers may still perform their own economy/standings
 * work, but the sporting result and Match Overview report are written here.
 */
export async function resolveUniversalMatchDocument(
  matchId: string,
  options?: { requireDue?: boolean; collectionName?: 'matches_v2' | 'cup_matches'; expectedCompetition?: 'pyramid-cup'; rolloverLock?: { ownerId: string; token: string } }
): Promise<UniversalMatchResult> {
  assertMatchDocumentId(matchId, { rejectBackslash: true });

  const db = getAdminDb();
  const collectionName = options?.collectionName || 'matches_v2';
  const ref = db.collection(collectionName).doc(matchId);
  const now = Timestamp.now();

  return db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetConfig = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetConfig.stagingSeasonOneResetInProgress === true || resetConfig.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    const snap = await t.get(ref);
    if (!snap.exists) throw new Error('MATCH_NOT_FOUND');
    const match: any = snap.data() || {};
    const isPyramidCupMatch = options?.expectedCompetition === 'pyramid-cup' ||
      collectionName === 'cup_matches' ||
      match.source === 'pyramid-cup' ||
      (match.type === 'cup' && match.matchType === 'cup');
    if (isPyramidCupMatch) {
      const cupHomeId = String(match.homeId ?? '');
      const cupAwayId = String(match.awayId ?? '');
      if (!isCanonicalPyramidCupMatchContract(match, matchId) ||
          !isValidCupParticipantMatchSnapshot(match.homeTeamSnapshot, cupHomeId) ||
          !isValidCupParticipantMatchSnapshot(match.awayTeamSnapshot, cupAwayId)) {
        throw new Error('CUP_MATCH_CONTRACT_INVALID');
      }
    }
    const rolloverLockRef = options?.rolloverLock
      ? db.collection('system_v1').doc(SEASON_ROLLOVER_LOCK_ID)
      : null;
    const rolloverLockSnap = rolloverLockRef ? await t.get(rolloverLockRef) : null;
    const rolloverLockData = rolloverLockSnap?.exists ? rolloverLockSnap.data() || {} : null;
    const rolloverNowMs = Date.now();
    if (options?.rolloverLock && (
      !rolloverLockData ||
      rolloverLockData.ownerId !== options.rolloverLock.ownerId ||
      rolloverLockData.token !== options.rolloverLock.token ||
      Number(rolloverLockData.expiresAtMs || 0) <= rolloverNowMs
    )) {
      throw new Error('SEASON_ROLLOVER_LOCK_LOST');
    }
    const renewRolloverLock = () => {
      if (rolloverLockRef && options?.rolloverLock) {
        t.set(rolloverLockRef, { expiresAtMs: rolloverNowMs + SEASON_ROLLOVER_LOCK_TTL_MS, renewedAtMs: rolloverNowMs }, { merge: true });
      }
    };

    if (isMatchReportFinished(match)) {
      renewRolloverLock();
      // Repair the notification/report flags without re-simulating an already
      // finished match. This is intentionally idempotent.
      t.set(ref, {
        isFinished: true,
        status: 'finished',
        isProcessing: false,
        processingStartedAt: FieldValue.delete(),
        reportStatus: match.reportStatus || 'new',
        seen: match.seen === true ? true : false,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
      return { success: true, finished: true, alreadyResolved: true, matchId };
    }

    // The universal resolver is also callable directly, so the daily worker's
    // offseason guard alone is insufficient. Re-check the authoritative season
    // boundary inside this transaction before any league simulation or writes.
    const matchType = String(match.matchType || match.type || 'league').toLowerCase();
    if (collectionName === 'matches_v2' && matchType === 'league') {
      const config = resetConfig;
      const info = getGlobalSeasonInfo(new Date());
      let lifecycle: ReturnType<typeof resolveSeasonLifecycleWindow>;
      try {
        lifecycle = resolveSeasonLifecycleWindow({
          seasonStart: config.seasonStart || info.currentSeasonStart,
          nextSeasonStart: config.nextSeasonStart || info.nextSeasonStart,
          now: new Date(),
        });
      } catch {
        throw new Error('SEASON_LIFECYCLE_WINDOW_INVALID');
      }
      if (lifecycle.leagueMatchesPaused) {
        return { success: true, finished: false, status: 'offseason', matchId };
      }
      const configuredActiveSeason = Number(config.activeSeasonNumber || info.activeSeasonNumber || 1);
      if (Number.isFinite(Number(match.season)) && Number(match.season) !== configuredActiveSeason) {
        return { success: true, finished: false, status: 'season_not_active', matchId };
      }
    }

    if (options?.requireDue) {
      const startMs = timestampToMillis(match.startTime || match.scheduledStartAt);
      if (!Number.isFinite(startMs) || startMs > now.toMillis()) {
        return { success: true, finished: false, status: 'scheduled', matchId };
      }
    }

    const homeId = match.homeId ?? match.hostId ?? match.teamAId;
    const awayId = match.awayId ?? match.challengerId ?? match.teamBId;
    if (!homeId || !awayId) throw new Error('MATCH_PARTICIPANTS_MISSING');
    if (String(homeId) === String(awayId)) throw new Error('MATCH_SELF_PLAY_INVALID');

    const [homeSnap, awaySnap] = await Promise.all([
      t.get(db.collection('players_v14').doc(String(homeId))),
      t.get(db.collection('players_v14').doc(String(awayId))),
    ]);
    const homeData: any = homeSnap.exists ? homeSnap.data() || {} : {};
    const awayData: any = awaySnap.exists ? awaySnap.data() || {} : {};
    // Cup XP is tied to the immutable participant generation, not merely a
    // recycled UID. Missing markers fail closed here; the Cup cycle backfills
    // legacy fixtures from its immutable participant-snapshot registry.
    const homeParticipantGenerationCurrent = isMatchParticipantGenerationCurrent(
      match, String(homeId), homeData.createdAt, !isPyramidCupMatch,
    );
    const awayParticipantGenerationCurrent = isMatchParticipantGenerationCurrent(
      match, String(awayId), awayData.createdAt, !isPyramidCupMatch,
    );
    // The Cup contract was validated before the terminal fast path; never fall back
    // to mutable live rosters for a Cup fixture.
    const frozenCupHome = isPyramidCupMatch ? match.homeTeamSnapshot : null;
    const frozenCupAway = isPyramidCupMatch ? match.awayTeamSnapshot : null;
    if ((!homeSnap.exists && !frozenCupHome) || (!awaySnap.exists && !frozenCupAway)) {
      throw new Error('PLAYER_NOT_FOUND');
    }

    // Pyramid Cup may still play from its immutable team snapshots after a
    // participant generation changes. Generation-bound live-profile fixtures
    // (notably newly registered league matches) must stop before simulation.
    if (!isPyramidCupMatch && (!homeParticipantGenerationCurrent || !awayParticipantGenerationCurrent)) {
      throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED');
    }

    // Cup fixtures use the roster/tactics frozen when the bracket was generated.
    // This keeps published entries playable even if registration later retires
    // the replaced bot's live player profile. Other match modes stay live-profile based.
    const homeName = normalizeName(frozenCupHome?.name || homeData.clubName || homeData.displayName || match.homeName || match.hostName, 'Home');
    const awayName = normalizeName(frozenCupAway?.name || awayData.clubName || awayData.displayName || match.awayName || match.challengerName, 'Away');
    const homeTeamSnapshot = frozenCupHome || buildMatchTeamSnapshot(homeData, homeName, String(homeId), matchType);
    const awayTeamSnapshot = frozenCupAway || buildMatchTeamSnapshot(awayData, awayName, String(awayId), matchType);

    const simulation = runMatchEngine({
      mode: matchType,
      matchId,
      teamA: homeTeamSnapshot,
      teamB: awayTeamSnapshot,
      bestOf: Number(match.bestOf) === 1 ? 1 : Number(match.bestOf) === 3 ? 3 : 2,
    });

    const [scoreA, scoreB] = String(simulation.seriesScore || '0-0').split('-').map(Number);
    const winnerId = getMatchWinnerId(simulation.winnerSide, String(homeId), String(awayId));

    const report: Record<string, any> = {
      id: matchId,
      type: matchType,
      matchType,
      status: 'finished',
      isFinished: true,
      isProcessing: false,
      processingStartedAt: null,
      bestOf: simulation.bestOf,
      matchFormat: `BO${simulation.bestOf}`,
      homeId: String(homeId),
      awayId: String(awayId),
      homeName,
      awayName,
      homeLogo: frozenCupHome?.logo || homeData.clubLogo || match.homeLogo || null,
      awayLogo: frozenCupAway?.logo || awayData.clubLogo || match.awayLogo || null,
      scoreA,
      scoreB,
      homeScore: scoreA,
      awayScore: scoreB,
      seriesScore: simulation.seriesScore,
      score: simulation.seriesScore,
      winner: simulation.winner,
      winnerId,
      playedAt: now.toDate().toISOString(),
      resolvedAt: now.toDate().toISOString(),
      startTime: match.startTime || match.scheduledStartAt || now,
      scheduledStartAt: match.scheduledStartAt || match.startTime || now,
      startedAt: match.startedAt || now,
      homeStrength: simulation.homeStrength,
      awayStrength: simulation.awayStrength,
      homeOverall: simulation.homeOverall,
      awayOverall: simulation.awayOverall,
      simulation,
      games: simulation.games,
      reportStatus: 'new',
      seen: false,
      engineVersion: simulation.engineVersion,
      source: match.source || matchType,
      sourceLobbyId: match.sourceLobbyId || null,
      createdAt: match.createdAt || now,
      updatedAt: now,
    };

    const xpCompetition = isPyramidCupMatch || matchType === 'cup'
      ? 'pyramid_cup'
      : matchType === 'league' ? 'league' : null;
    const homeManagerEligible = xpCompetition && homeSnap.exists && isEligibleManagerProfile(String(homeId), homeData);
    const awayManagerEligible = xpCompetition && awaySnap.exists && isEligibleManagerProfile(String(awayId), awayData);
    const homeManagerGenerationSkipped = Boolean(isPyramidCupMatch && homeManagerEligible && !homeParticipantGenerationCurrent);
    const awayManagerGenerationSkipped = Boolean(isPyramidCupMatch && awayManagerEligible && !awayParticipantGenerationCurrent);
    const homeManagerXpAttempt = homeManagerEligible && homeParticipantGenerationCurrent
      ? tryCreateManagerXpAward(homeData, Math.round(getManagerMatchXp(xpCompetition!, winnerId === String(homeId)) * getInfrastructureEffects(homeData).managerXpMultiplier * resolveClubEntitlements(homeData).managerXpMultiplier), xpCompetition === 'league' ? 'league_match' : 'pyramid_cup_match')
      : null;
    const awayManagerXpAttempt = awayManagerEligible && awayParticipantGenerationCurrent
      ? tryCreateManagerXpAward(awayData, Math.round(getManagerMatchXp(xpCompetition!, winnerId === String(awayId)) * getInfrastructureEffects(awayData).managerXpMultiplier * resolveClubEntitlements(awayData).managerXpMultiplier), xpCompetition === 'league' ? 'league_match' : 'pyramid_cup_match')
      : null;
    const homeManagerXp = homeManagerXpAttempt?.award ?? null;
    const awayManagerXp = awayManagerXpAttempt?.award ?? null;
    const managerXpAwards = [
      homeManagerXp ? { userId: String(homeId), ...homeManagerXp.receipt } : null,
      awayManagerXp ? { userId: String(awayId), ...awayManagerXp.receipt } : null,
    ].filter(Boolean);
    const managerXpSkipped = [
      homeManagerGenerationSkipped ? { userId: String(homeId), reason: 'CUP_PARTICIPANT_GENERATION_UNVERIFIABLE_OR_CHANGED' } : null,
      awayManagerGenerationSkipped ? { userId: String(awayId), reason: 'CUP_PARTICIPANT_GENERATION_UNVERIFIABLE_OR_CHANGED' } : null,
      homeManagerXpAttempt?.skippedReason ? { userId: String(homeId), reason: homeManagerXpAttempt.skippedReason } : null,
      awayManagerXpAttempt?.skippedReason ? { userId: String(awayId), reason: awayManagerXpAttempt.skippedReason } : null,
    ].filter(Boolean);
    report.managerXpAwards = managerXpAwards;
    report.managerXpSkipped = managerXpSkipped;
    if (homeManagerXp) t.update(db.collection('players_v14').doc(String(homeId)), homeManagerXp.profilePatch);
    if (awayManagerXp) t.update(db.collection('players_v14').doc(String(awayId)), awayManagerXp.profilePatch);

    // This document is the canonical Match Overview / Match Center report.
    // Never create a second report collection per match type. The optional rollover
    // lease is renewed in the same transaction, fencing an expired rollover owner.
    renewRolloverLock();
    t.set(ref, report, { merge: true });

    return { success: true, finished: true, matchId };
  });
}

/**
 * Canonical entry point for scheduled documents in their mode-specific collection.
 * Safe to call repeatedly; finished matches are only repaired, never simulated twice.
 */
export async function resolveDueUniversalMatch(matchId: string) {
  return resolveUniversalMatchDocument(matchId, { requireDue: true });
}
