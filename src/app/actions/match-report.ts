'use server';

import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { getMatchReportCopyKey, isMatchReportCollectionName, MATCH_COLLECTIONS, MATCH_REPORT_COLLECTIONS } from '@/app/lib/match-storage';
import { isCanonicalMatchReportCopy, isMatchReportParticipant, isRankBasedLeagueParticipant } from '@/app/lib/match-report-authorization';
import { markMatchViewedWithDb, type MatchReportAcknowledgementResult } from '@/app/lib/match-report-acknowledgement';
import { hasValidClubCreatedAt, isMatchParticipantGenerationCurrent, isMatchReportFinished, isMatchWithinClubLifetime } from '@/app/lib/match-report-utils';
import { countUnreadMatchReportRecords } from '@/app/lib/unread-match-report-count';
import { dedupeMatchReportQueueRecords } from '@/app/lib/match-report-queue';
import { createMatchReportParticipantFilter, MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS, MATCH_REPORT_PARTICIPANT_QUERY_GROUPS } from '@/app/lib/match-report-query';

function serializeMatchReport(value: any): any {
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(serializeMatchReport);
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  if (typeof value === 'object') {
    const output: Record<string, any> = {};
    for (const [key, child] of Object.entries(value)) output[key] = serializeMatchReport(child);
    return output;
  }
  return value;
}

/** Securely loads a match report from its mode-specific collection. */
export async function getMatchReportAction(idToken: string, matchId: string, requestedCollectionName?: string | null) {
  const { uid } = await requireServerActor(idToken);
  const id = String(matchId || '').trim();
  if (!id) return { success: false, error: 'INVALID_MATCH_ID' };
  const requestedCollection = requestedCollectionName == null || String(requestedCollectionName).trim() === '' ? null : String(requestedCollectionName).trim();
  if (requestedCollection && !isMatchReportCollectionName(requestedCollection)) return { success: false, error: 'INVALID_MATCH_COLLECTION' };
  const collections = requestedCollection ? [requestedCollection] : MATCH_REPORT_COLLECTIONS;
  const db = getAdminDb();
  const profileSnap = await db.collection('players_v14').doc(uid).get();
  const profile = profileSnap.exists ? profileSnap.data() || {} : null;
  const copies = await Promise.all(collections.map(async (collectionName, index) => ({
    collectionName,
    index,
    snap: await db.collection(collectionName).doc(id).get(),
  })));
  let found = false;
  const authorized: Array<{ collectionName: string; index: number; match: any }> = [];

  for (const copy of copies) {
    if (!copy.snap.exists) continue;
    found = true;
    const match: any = copy.snap.data() || {};
    if (getMatchReportCopyKey(copy.collectionName, id, match) === null) continue;
    if (!profile || !isMatchWithinClubLifetime(match, profile.createdAt)) continue;

    const participant = isMatchReportParticipant(match, uid);
    const rankParticipant = !participant && hasValidClubCreatedAt(profile.createdAt)
      ? await isRankBasedLeagueParticipant(db, uid, match, copy.collectionName, profile)
      : false;
    if (!participant && !rankParticipant) continue;
    if (!isMatchParticipantGenerationCurrent(match, uid, profile.createdAt)) continue;
    authorized.push({
      collectionName: copy.collectionName,
      index: copy.index,
      match: { ...match, id: copy.snap.id },
    });
  }

  if (!authorized.length) return { success: false, error: found ? 'MATCH_ACCESS_DENIED' : 'MATCH_NOT_FOUND' };
  if (!requestedCollection) {
    const reportKeys = new Set(authorized.map(copy => getMatchReportCopyKey(copy.collectionName, id, copy.match)).filter((key): key is string => Boolean(key)));
    if (reportKeys.size > 1) return { success: false, error: 'MATCH_COLLECTION_REQUIRED' };
  }
  authorized.sort((left, right) =>
    Number(isMatchReportFinished(right.match)) - Number(isMatchReportFinished(left.match)) ||
    Number(isCanonicalMatchReportCopy(right.collectionName, right.match)) -
      Number(isCanonicalMatchReportCopy(left.collectionName, left.match)) ||
    left.index - right.index
  );
  const selected = authorized[0];
  return {
    success: true,
    match: serializeMatchReport(selected.match),
    collection: selected.collectionName,
  };
}

/**
 * Server-authoritative match report acknowledgement.
 * Client writes to all match-mode collections are forbidden by firestore.rules,
 * so viewed state must be persisted through Admin SDK.
 */
export async function markMatchViewedAction(idToken: string, matchId: string, requestedCollectionName?: string | null): Promise<MatchReportAcknowledgementResult> {
  try {
    const { uid } = await requireServerActor(idToken);
    return await markMatchViewedWithDb(getAdminDb(), uid, matchId, requestedCollectionName);
  } catch (error: any) {
    console.warn('[MATCH REPORT] mark viewed failed:', error);
    return { success: false, error: error?.message || 'MATCH_VIEW_MARK_FAILED' };
  }
}

/** Authenticated, profile-scoped queue for completed league match reports. */
export async function getMyLeagueMatchReportsAction(idToken: string) {
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const [profileSnap, configSnap] = await Promise.all([
    db.collection('players_v14').doc(uid).get(),
    db.collection('system_v1').doc('season_config').get(),
  ]);
  if (!profileSnap.exists) return { success: false, error: 'PLAYER_NOT_FOUND', matches: [] };
  const profile = profileSnap.data() || {};
  const leagueId = String(profile.selectedLeagueId || 'ALPHA');
  const level = Number(profile.leagueLevel);
  const groupId = String(profile.groupId || '');
  const rank = Number(profile.rank);
  const season = Math.max(1, Number(configSnap.data()?.activeSeasonNumber || 1));
  if (!Number.isInteger(level) || level < 1 || level > 4 || !groupId || !Number.isInteger(rank) || rank < 1 || rank > 8) {
    return { success: false, error: 'INVALID_MANAGER_LEAGUE_PROFILE', matches: [] };
  }
  // Keep the queue aligned with the unread badge: legacy rank-addressed
  // fixtures are limited to the current season/group, while canonical
  // UID-addressed fixtures follow the manager across season boundaries.
  const [groupSnapshot, participantSnapshot] = await Promise.all([
    db.collection(MATCH_COLLECTIONS.league)
      .where('season', '==', season)
      .where('leagueId', '==', leagueId)
      .where('level', '==', level)
      .where('groupId', '==', groupId)
      .get(),
    db.collection(MATCH_COLLECTIONS.league)
      .where(createMatchReportParticipantFilter(uid, MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS))
      .get(),
  ]);
  const candidateDocs = new Map<string, any>();
  for (const doc of groupSnapshot.docs || []) candidateDocs.set(doc.id, doc);
  for (const doc of participantSnapshot.docs || []) candidateDocs.set(doc.id, doc);

  const queueCandidates = [...candidateDocs.values()].flatMap((doc: any) => {
    const raw = doc.data() || {};
    const inGroup = String(raw.leagueId || '') === leagueId &&
      Number(raw.level) === level && String(raw.groupId || '') === groupId;
    // Do not relabel an explicitly unknown or mismatched match mode as a
    // league report merely because it was stored in matches_v2.
    if (!getMatchReportCopyKey(MATCH_COLLECTIONS.league, doc.id, raw)) return [];
    const participant = isMatchReportParticipant(raw, uid);
    const rankParticipant = !participant && hasValidClubCreatedAt(profile.createdAt) &&
      inGroup && [Number(raw.homeRank), Number(raw.awayRank)].includes(rank);
    const finished = isMatchReportFinished(raw);
    if ((!participant && !rankParticipant) || !finished ||
        !isMatchWithinClubLifetime(raw, profile.createdAt) ||
        !isMatchParticipantGenerationCurrent(raw, uid, profile.createdAt) ||
        raw.seen === true || raw.reportStatus === 'viewed') return [];
    return [{
      id: doc.id,
      collectionName: MATCH_COLLECTIONS.league,
      match: raw,
    }];
  });
  // The badge counts logical copy keys, not Firestore documents. Keep the
  // player-facing queue on the same identity boundary so mirrored documents
  // never create duplicate cards for one official league match.
  const matches = dedupeMatchReportQueueRecords(queueCandidates)
    .map(({ id, match }) => serializeMatchReport({
      ...match,
      id,
      type: 'league',
      reportCollection: MATCH_COLLECTIONS.league,
    }))
    .sort((left: any, right: any) => {
      const leftTime = new Date(left.playedAt || left.resolvedAt || left.finishedAt || left.startTime || 0).getTime();
      const rightTime = new Date(right.playedAt || right.resolvedAt || right.finishedAt || right.startTime || 0).getTime();
      return rightTime - leftTime;
    });
  return { success: true, season, leagueId, level, groupId, rank, count: matches.length, matches };
}


/** Authenticated unread-report badge count across every match mode. */
export async function getMyUnreadMatchReportsCountAction(
  idToken: string,
  rawLocalViewedIds: unknown = [],
  rawUnreadCutoff: unknown = 0,
) {
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const [profileSnap, configSnap] = await Promise.all([
    db.collection('players_v14').doc(uid).get(),
    db.collection('system_v1').doc('season_config').get(),
  ]);
  if (!profileSnap.exists) return { success: false, error: 'PLAYER_NOT_FOUND', count: 0 };
  const profile = profileSnap.data() || {};
  const league = {
    leagueId: String(profile.selectedLeagueId || 'ALPHA'),
    level: Number(profile.leagueLevel),
    groupId: String(profile.groupId || ''),
    rank: Number(profile.rank),
  };
  if (!Number.isInteger(league.level) || league.level < 1 || league.level > 4 ||
      !league.groupId || !Number.isInteger(league.rank) || league.rank < 1 || league.rank > 8) {
    return { success: false, error: 'INVALID_MANAGER_LEAGUE_PROFILE', count: 0 };
  }

  const season = Math.max(1, Number(configSnap.data()?.activeSeasonNumber || 1));
  const [activeLeagueMatches, ...participantSnapshots] = await Promise.all([
    // Rank-based legacy ownership is valid only for the active season.
    // UID-addressed reports from prior seasons are loaded by one OR query per collection.
    db.collection(MATCH_COLLECTIONS.league)
      .where('season', '==', season)
      .where('leagueId', '==', league.leagueId)
      .where('level', '==', league.level)
      .where('groupId', '==', league.groupId)
      .get(),
    ...MATCH_REPORT_PARTICIPANT_QUERY_GROUPS.map(({ collectionName, fields }) =>
      db.collection(collectionName)
        .where(createMatchReportParticipantFilter(uid, fields))
        .get()
    ),
  ]);

  const records = new Map<string, { id: string; collectionName: string; match: any }>();
  const addSnapshot = (collectionName: string, snapshot: any) => {
    for (const doc of snapshot.docs || []) {
      records.set(`${collectionName}/${doc.id}`, {
        id: doc.id,
        collectionName,
        match: doc.data() || {},
      });
    }
  };
  addSnapshot(MATCH_COLLECTIONS.league, activeLeagueMatches);
  participantSnapshots.forEach((snapshot, index) =>
    addSnapshot(MATCH_REPORT_PARTICIPANT_QUERY_GROUPS[index].collectionName, snapshot)
  );

  const locallyViewedIds = Array.isArray(rawLocalViewedIds)
    ? rawLocalViewedIds
        .filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= 1800)
        .slice(-2000)
    : [];
  const requestedCutoff = Number(rawUnreadCutoff);
  const unreadCutoffMs = Number.isSafeInteger(requestedCutoff) && requestedCutoff > 0
    ? Math.min(requestedCutoff, Date.now())
    : 0;
  const count = countUnreadMatchReportRecords(
    [...records.values()],
    uid,
    profile.createdAt,
    league,
    locallyViewedIds,
    unreadCutoffMs,
  );
  return { success: true, season, count };
}
