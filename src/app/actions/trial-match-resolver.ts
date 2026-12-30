'use server';

import { randomUUID } from 'node:crypto';
import { FieldPath, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { buildMatchTeamSnapshot, createDeterministicBotSquad } from '@/app/lib/match-simulation';
import { runMatchEngine } from '@/app/lib/match-engine';
import { MATCH_COLLECTIONS } from '@/app/lib/match-storage';
import { hash32 } from '@/app/lib/hash-utils';
import { timestampToMillis } from '@/app/lib/timestamp-utils';
import { isMatchReportExpired, isMatchReportFinished } from '@/app/lib/match-report-utils';
import { getMatchWinnerId } from '@/app/lib/match-winner';
import { isProcessingLeaseStale } from '@/app/lib/match-processing-lease';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { tryCreateManagerXpAward, getManagerMatchXp, isEligibleManagerProfile } from '@/app/lib/manager-progression';
import { getInfrastructureEffects } from '@/app/lib/infrastructure-effects';
import { resolveClubEntitlements } from '@/app/lib/club-entitlements';
import { buildTrialMatchId, getTrialMatchClubGeneration, isTrialMatchFromCurrentClub } from '@/app/lib/trial-match-request';
import { allocateNumericMatchIds } from '@/app/lib/match-id-allocator';
import { assertCronSecret } from '@/lib/server-cron-auth';

function startTimeMs(match: any): number {
  const raw = match?.startTime || match?.scheduledStartAt || match?.scheduledAt;
  return timestampToMillis(raw);
}

function isTrialMatchTerminal(match: any): boolean {
  return isMatchReportExpired(match) || isMatchReportFinished(match);
}

function expireTrialMatch(transaction: any, matchRef: any, reason: string) {
  transaction.update(matchRef, {
    status: 'expired',
    isExpired: true,
    isFinished: true,
    reportStatus: 'expired',
    expirationReason: reason,
    expiredAt: FieldValue.serverTimestamp(),
    isProcessing: false,
    processingToken: FieldValue.delete(),
    processingStartedAt: FieldValue.delete(),
  });
}

const TRIAL_MATCH_PROCESSING_LEASE_MS = 5 * 60 * 1000;

function isTrialMatchProcessingLeaseStale(match: any, nowMs: number): boolean {
  return isProcessingLeaseStale({
    isProcessing: match?.isProcessing,
    startedAtMs: timestampToMillis(match?.processingStartedAt),
    nowMs,
    leaseMs: TRIAL_MATCH_PROCESSING_LEASE_MS,
  });
}


/** Creates and persists an immediate BO2 trial match using the authoritative profile. */
export async function createTrialMatchAction(idToken: string, requestId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const fixtureKey = `trial:${buildTrialMatchId(uid, requestId)}`;
    const db = getAdminDb();
    const profileRef = db.collection('players_v14').doc(uid);
    const profileSnap = await profileRef.get();
    if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
    const profile: any = profileSnap.data() || {};
    const clubCreatedAtMs = getTrialMatchClubGeneration(profile);
    const ownedPlayers: any[] = Array.isArray(profile.ownedPlayers) ? profile.ownedPlayers : [];
    const lineup = profile.lineup || {};
    const starterSlots = ['carry', 'mid', 'offlane', 'support', 'full_support'];
    const starterIds = starterSlots.map((slot) => lineup[slot]).filter((id) => typeof id === 'string' && id.length > 0);
    if (starterIds.length !== 5 || new Set(starterIds).size !== 5) throw new Error('FIVE_STARTERS_REQUIRED');
    const starters = starterIds.map((id) => ownedPlayers.find((player) => String(player?.id) === id)).filter(Boolean);
    if (starters.length !== 5) throw new Error('STARTER_NOT_OWNED');

    // Reserve only after validating the profile and complete starting lineup.
    // The durable fixture key makes retries reuse this same public ID.
    const [{ matchId }] = await allocateNumericMatchIds(db, [{ fixtureKey }]);
    const matchRef = db.collection(MATCH_COLLECTIONS.trial).doc(matchId);
    const homeName = String(profile.clubName || profile.displayName || 'My Club');
    const botOverall = 23 + (hash32(`${matchId}:bot-ovr`) % 5);
    const botId = `trial_bot_${hash32(`${matchId}:bot-id`)}`;
    const botName = `Bot${String(hash32(`${botId}:name`) % 1_000_000).padStart(6, '0')}`;
    const botPlayers = createDeterministicBotSquad(`${uid}:${matchId}`, botOverall);

    const teamA = buildMatchTeamSnapshot({ ...profile, ownedPlayers: starters }, homeName, uid, 'trial');
    const teamB = buildMatchTeamSnapshot({ clubName: botName, ownedPlayers: botPlayers, strategy: 'Balanced Play' }, botName, botId, 'trial');
    if ((teamA.players?.length ?? 0) !== 5 || (teamB.players?.length ?? 0) !== 5) throw new Error('TRIAL_TEAM_INVALID');

    const simulation = runMatchEngine({ mode: 'trial', matchId, teamA, teamB, bestOf: 2 });
    const [scoreA, scoreB] = simulation.seriesScore.split('-').map(Number);
    if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB)) throw new Error('INVALID_TRIAL_MATCH_SCORE');
    const playedAt = new Date().toISOString();
    const report: Record<string, any> = {
      id: matchId,
      matchId,
      fixtureKey,
      type: 'trial',
      matchType: 'trial',
      isTrial: true,
      clubCreatedAtMs,
      homeClubCreatedAtMs: clubCreatedAtMs,
      status: 'finished',
      isFinished: true,
      bestOf: 2,
      matchFormat: 'BO2',
      homeId: uid,
      awayId: botId,
      homeName,
      awayName: botName,
      homeLogo: profile.clubLogo || null,
      awayLogo: null,
      homeScore: scoreA,
      awayScore: scoreB,
      scoreA,
      scoreB,
      seriesScore: `${scoreA}-${scoreB}`,
      score: `${scoreA}-${scoreB}`,
      winner: simulation.winner,
      winnerId: getMatchWinnerId(simulation.winnerSide, uid, botId),
      playedAt,
      resolvedAt: playedAt,
      homeStrength: simulation.homeStrength,
      awayStrength: simulation.awayStrength,
      homeOverall: simulation.homeOverall,
      awayOverall: simulation.awayOverall,
      opponentOverall: botOverall,
      viewers: 120 + (hash32(`${matchId}:viewers`) % 881),
      simulation,
      games: simulation.games,
      reportStatus: 'new',
      seen: false,
      engineVersion: simulation.engineVersion,
      source: 'trial-server',
    };

    const persistedReport = await db.runTransaction(async (tx) => {
      await assertStagingSeasonOneResetNotInProgress(tx, db);
      const [existing, currentProfileSnap] = await Promise.all([
        tx.get(matchRef),
        tx.get(profileRef),
      ]);
      if (!currentProfileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
      const currentProfile: any = currentProfileSnap.data() || {};
      if (existing.exists) {
        const existingReport = existing.data() || {};
        if (existingReport.homeId !== uid || existingReport.isTrial !== true) {
          throw new Error('TRIAL_MATCH_ID_COLLISION');
        }
        if (!isTrialMatchFromCurrentClub(existingReport, currentProfile)) {
          throw new Error('TRIAL_MATCH_REQUEST_EXPIRED');
        }
        // A retry after a lost response returns the original committed match,
        // but only while the same club lifetime still owns that request.
        // XP and match creation are not applied a second time.
        return existingReport;
      }
      if (getTrialMatchClubGeneration(currentProfile) !== clubCreatedAtMs) {
        throw new Error('TRIAL_PROFILE_CHANGED_RETRY');
      }
      if (JSON.stringify(currentProfile.lineup || {}) !== JSON.stringify(profile.lineup || {}) ||
          JSON.stringify(currentProfile.ownedPlayers || []) !== JSON.stringify(profile.ownedPlayers || [])) {
        throw new Error('TRIAL_PROFILE_CHANGED_RETRY');
      }
      const managerXpAttempt = isEligibleManagerProfile(uid, currentProfile)
        ? tryCreateManagerXpAward(currentProfile, Math.round(getManagerMatchXp('trial', report.winnerId === uid) * getInfrastructureEffects(currentProfile).managerXpMultiplier * resolveClubEntitlements(currentProfile).managerXpMultiplier), 'trial_match')
        : null;
      const managerXpAward = managerXpAttempt?.award ?? null;
      report.managerXpAwards = managerXpAward ? [{ userId: uid, ...managerXpAward.receipt }] : [];
      report.managerXpSkipped = managerXpAttempt?.skippedReason
        ? [{ userId: uid, reason: managerXpAttempt.skippedReason }]
        : [];
      if (managerXpAward) tx.update(profileRef, managerXpAward.profilePatch);
      tx.create(matchRef, { ...report, createdAt: FieldValue.serverTimestamp() });
      return report;
    });

    const safeReport = { ...persistedReport };
    delete safeReport.createdAt;
    return { success: true, matchId, report: safeReport };
  } catch (error: any) {
    return { success: false, error: error?.message || 'TRIAL_MATCH_CREATE_FAILED' };
  }
}

/**
 * Resolves due trial matches for the authenticated home club only.
 * The client never simulates or writes a result; transaction claims and final
 * writes prevent concurrent browser tabs from resolving the same match twice.
 */
async function resolveDueTrialMatchesForUid(uid: string, candidateMatchIds?: string[]) {
  const db = getAdminDb();
  const profileRef = db.collection('players_v14').doc(uid);
  const snapshotDocs = candidateMatchIds
    ? await Promise.all(candidateMatchIds.map(id => db.collection(MATCH_COLLECTIONS.trial).doc(id).get()))
    : (await db.collection(MATCH_COLLECTIONS.trial)
      .where('homeId', '==', uid)
      .where('isTrial', '==', true)
      .orderBy(FieldPath.documentId())
      .limit(500)
      .get()).docs;

  let resolved = 0;
  let skipped = 0;
  let expired = 0;
  let failed = 0;
  const errors: Array<{ matchId: string; error: string }> = [];

  for (const matchDoc of snapshotDocs) {
    const matchId = matchDoc.id;
    const match = matchDoc.data() as any;
    const dueAt = startTimeMs(match);
    if (isTrialMatchTerminal(match) || !Number.isFinite(dueAt) || dueAt > Date.now() || !match.teamA || !match.teamB || (match.isProcessing && !isTrialMatchProcessingLeaseStale(match, Date.now()))) {
      skipped++;
      continue;
    }

    const matchRef = db.collection(MATCH_COLLECTIONS.trial).doc(matchId);
    let claimed = false;
    const processingToken = randomUUID();
    try {
      const claimOutcome = await db.runTransaction(async transaction => {
        await assertStagingSeasonOneResetNotInProgress(transaction, db);
        const [fresh, profileSnap] = await Promise.all([
          transaction.get(matchRef),
          transaction.get(profileRef),
        ]);
        const data = fresh.data() as any;
        if (!fresh.exists || data?.homeId !== uid || data?.isTrial !== true || isTrialMatchTerminal(data)) return 'skipped';
        if (!profileSnap.exists || !isTrialMatchFromCurrentClub(data, profileSnap.data() || {})) {
          expireTrialMatch(transaction, matchRef, profileSnap.exists ? 'CLUB_LIFETIME_CHANGED' : 'PROFILE_MISSING');
          return 'expired';
        }
        if (data?.isProcessing === true && !isTrialMatchProcessingLeaseStale(data, Date.now())) return 'skipped';
        const freshDueAt = startTimeMs(data);
        if (!Number.isFinite(freshDueAt) || freshDueAt > Date.now() || !data.teamA || !data.teamB) return 'skipped';
        transaction.update(matchRef, {
          isProcessing: true,
          status: 'processing',
          processingToken,
          processingStartedAt: FieldValue.serverTimestamp(),
        });
        return 'claimed';
      });
      if (claimOutcome === 'expired') { expired++; continue; }
      claimed = claimOutcome === 'claimed';
      if (!claimed) { skipped++; continue; }

      const simulation = runMatchEngine({ mode: 'trial', matchId, teamA: match.teamA, teamB: match.teamB, bestOf: 2 });
      const [scoreA, scoreB] = simulation.seriesScore.split('-').map(Number);
      if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB)) throw new Error('INVALID_TRIAL_MATCH_SCORE');
      const finishedAt = new Date().toISOString();

      const finalized = await db.runTransaction(async transaction => {
        await assertStagingSeasonOneResetNotInProgress(transaction, db);
        const fresh = await transaction.get(matchRef);
        const data = fresh.data() as any;
        if (!fresh.exists || data?.homeId !== uid || data?.isTrial !== true) throw new Error('TRIAL_MATCH_OWNERSHIP_CHANGED');
        if (isTrialMatchTerminal(data)) return false;
        if (data?.isProcessing !== true || data?.processingToken !== processingToken) throw new Error('TRIAL_MATCH_LOCK_LOST');
        const profileSnap = await transaction.get(profileRef);
        if (!profileSnap.exists || !isTrialMatchFromCurrentClub(data, profileSnap.data() || {})) {
          expireTrialMatch(transaction, matchRef, profileSnap.exists ? 'CLUB_LIFETIME_CHANGED' : 'PROFILE_MISSING');
          return 'expired';
        }
        const profileData = profileSnap.data() || {};
        const winnerId = getMatchWinnerId(simulation.winnerSide, data.homeId, data.awayId);
        const managerXpAttempt = profileData && isEligibleManagerProfile(uid, profileData)
          ? tryCreateManagerXpAward(profileData, Math.round(getManagerMatchXp('trial', winnerId === uid) * getInfrastructureEffects(profileData).managerXpMultiplier * resolveClubEntitlements(profileData).managerXpMultiplier), 'trial_match')
          : null;
        const managerXpAward = managerXpAttempt?.award ?? null;
        if (managerXpAward) transaction.update(profileRef, managerXpAward.profilePatch);
        transaction.update(matchRef, {
          scoreA, scoreB, homeScore: scoreA, awayScore: scoreB,
          seriesScore: `${scoreA}-${scoreB}`, score: `${scoreA}-${scoreB}`,
          winner: simulation.winner,
          winnerId,
          managerXpAwards: managerXpAward ? [{ userId: uid, ...managerXpAward.receipt }] : [],
          managerXpSkipped: managerXpAttempt?.skippedReason ? [{ userId: uid, reason: managerXpAttempt.skippedReason }] : [],
          status: 'finished', isFinished: true, isProcessing: false,
          processingToken: FieldValue.delete(), processingStartedAt: FieldValue.delete(),
          simulation, games: simulation.games, homeStrength: simulation.homeStrength,
          awayStrength: simulation.awayStrength, homeOverall: simulation.homeOverall,
          awayOverall: simulation.awayOverall, playedAt: finishedAt,
          resolvedAt: finishedAt, finishedAt: FieldValue.serverTimestamp(),
          reportStatus: 'new', seen: false, engineVersion: simulation.engineVersion,
          source: 'trial-scheduler', processingFinishedAt: Timestamp.now(),
        });
        return true;
      });
      if (finalized === 'expired') expired++;
      else if (finalized) resolved++;
      else skipped++;
    } catch (error: any) {
      failed++;
      errors.push({ matchId, error: String(error?.message || 'TRIAL_MATCH_RESOLUTION_FAILED').slice(0, 120) });
      console.error('[TRIAL MATCH SERVER] Resolution failed:', matchId, error);
      if (claimed) {
        await db.runTransaction(async transaction => {
          await assertStagingSeasonOneResetNotInProgress(transaction, db);
          const fresh = await transaction.get(matchRef);
          const data = fresh.data() as any;
          if (fresh.exists && data?.homeId === uid && data?.isTrial === true && !isTrialMatchTerminal(data) && data?.isProcessing === true && data?.processingToken === processingToken) {
            transaction.update(matchRef, { isProcessing: false, status: 'scheduled', processingErrorAt: FieldValue.serverTimestamp() });
          }
        }).catch(resetError => console.error('[TRIAL MATCH SERVER] Could not release claim:', matchId, resetError));
      }
    }
  }

  return { success: failed === 0, resolved, skipped, expired, failed, errors };
}

/** Authenticated compatibility wrapper for the player's own trial queue. */
export async function resolveDueTrialMatchesForUserAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    return await resolveDueTrialMatchesForUid(uid);
  } catch (error: any) {
    if (error?.message === 'AUTH_TOKEN_REVOKED' || error?.message === 'AUTH_TOKEN_INVALID') {
      return {
        success: false,
        resolved: 0,
        skipped: 0,
        expired: 0,
        failed: 0,
        errors: [],
        error: 'AUTH_SESSION_EXPIRED',
      };
    }
    throw error;
  }
}

/**
 * Global CRON worker. It scans the shared trial collection without impersonating
 * users, then delegates each home club to the same transaction-fenced resolver.
 * The bounded scan prevents a large legacy collection from exhausting a route.
 */
export async function resolveDueTrialMatches(cronSecret: string) {
  assertCronSecret(cronSecret);

  const db = getAdminDb();
  const nowMs = Date.now();
  const scanLimit = 2000;
  const pageSize = 200;
  const cursorRef = db.collection('system_v1').doc('match_supervision_trial_cursor');
  const cursorSnap = await cursorRef.get();
  let cursorId = typeof cursorSnap.data()?.lastDocumentId === 'string'
    ? cursorSnap.data()!.lastDocumentId as string
    : null;
  let scanned = 0;
  let undated = 0;
  let endReached = false;
  const dueMatchesByUid = new Map<string, string[]>();
  const undatedMatchIds: string[] = [];
  const retryMatchIds: string[] = Array.isArray(cursorSnap.data()?.pendingRetryMatchIds)
    ? cursorSnap.data()!.pendingRetryMatchIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, 500)
    : [];

  while (scanned < scanLimit && !endReached) {
    const batchSize = Math.min(pageSize, scanLimit - scanned);
    let query = db.collection(MATCH_COLLECTIONS.trial)
      .where('isTrial', '==', true)
      .orderBy(FieldPath.documentId())
      .limit(batchSize);
    if (cursorId) query = query.startAfter(cursorId) as typeof query;
    const page = await query.get();
    if (page.empty) {
      endReached = true;
      cursorId = null;
      break;
    }
    for (const doc of page.docs) {
      const match = doc.data() as any;
      scanned++;
      if (isTrialMatchTerminal(match)) continue;
      const dueAt = startTimeMs(match);
      if (!Number.isFinite(dueAt)) { undated++; undatedMatchIds.push(doc.id); continue; }
      if (dueAt > nowMs) continue;
      if (match?.isTrial !== true || typeof match?.homeId !== 'string' || !match.homeId) continue;
      const matchIds = dueMatchesByUid.get(match.homeId) || [];
      matchIds.push(doc.id);
      dueMatchesByUid.set(match.homeId, matchIds);
    }
    cursorId = page.docs[page.docs.length - 1].id;
    endReached = page.size < batchSize;
  }

  // Requeue previously failed/undated records before the next page can move on.
  if (retryMatchIds.length) {
    const retryDocs = await Promise.all(retryMatchIds.map((id: string) => db.collection(MATCH_COLLECTIONS.trial).doc(id).get()));
    for (const doc of retryDocs) {
      if (!doc.exists) continue;
      const match = doc.data() as any;
      if (match?.isTrial !== true || match?.isFinished === true || typeof match?.homeId !== 'string' || !match.homeId) continue;
      const dueAt = startTimeMs(match);
      if (!Number.isFinite(dueAt)) { undated++; undatedMatchIds.push(doc.id); continue; }
      if (dueAt > nowMs) continue;
      const ids = dueMatchesByUid.get(match.homeId) || [];
      if (!ids.includes(doc.id)) ids.push(doc.id);
      dueMatchesByUid.set(match.homeId, ids);
    }
  }

  let resolved = 0, skipped = 0, expired = 0, failed = 0;
  const errors: Array<{ uid: string; matchId?: string; error: string }> = [];
  const failedMatchIds = new Set<string>();
  for (const [uid, matchIds] of dueMatchesByUid) {
    try {
      const result = await resolveDueTrialMatchesForUid(uid, matchIds);
      resolved += result.resolved;
      skipped += result.skipped;
      expired += result.expired;
      failed += result.failed;
      for (const entry of result.errors) {
        errors.push({ uid, matchId: entry.matchId, error: entry.error });
        failedMatchIds.add(entry.matchId);
      }
      // A lock contention or stale in-flight claim is not a terminal result.
      // Keep every still-unfinished candidate on the immediate retry queue.
      const postResolveDocs = await Promise.all(matchIds.map((id: string) => db.collection(MATCH_COLLECTIONS.trial).doc(id).get()));
      for (const doc of postResolveDocs) {
        if (doc.exists && !isTrialMatchTerminal(doc.data())) failedMatchIds.add(doc.id);
      }
    } catch (error: any) {
      failed++;
      matchIds.forEach(id => failedMatchIds.add(id));
      errors.push({ uid, error: String(error?.message || 'TRIAL_MATCH_SWEEP_FAILED').slice(0, 120) });
    }
  }

  const pendingRetryMatchIds = [...new Set([...failedMatchIds, ...undatedMatchIds])].slice(0, 500);
  await cursorRef.set({
    lastDocumentId: endReached ? null : cursorId,
    pendingRetryMatchIds,
    updatedAt: FieldValue.serverTimestamp(),
    lastScanCount: scanned,
  }, { merge: true });

  return {
    success: failed === 0 && undated === 0,
    scanned, clubsVisited: dueMatchesByUid.size, candidateMatches: [...dueMatchesByUid.values()].reduce((total, ids) => total + ids.length, 0), resolved, skipped, expired,
    failed: failed + undated,
    undated,
    errors: errors.slice(0, 50),
    scanLimitReached: scanned >= scanLimit && !endReached,
    cursorAdvanced: scanned > 0,
  };
}
