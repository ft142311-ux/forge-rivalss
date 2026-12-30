'use server';

import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { FieldValue } from 'firebase-admin/firestore';
import { getCanonicalMatchReportCollection, getMatchReportCopyKey, isMatchReportCollectionName, MATCH_COLLECTIONS, MATCH_REPORT_COLLECTIONS } from '@/app/lib/match-storage';
import { hasValidClubCreatedAt, isMatchParticipantGenerationCurrent, isMatchReportFinished, isMatchWithinClubLifetime } from '@/app/lib/match-report-utils';
import { countUnreadMatchReportRecords } from '@/app/lib/unread-match-report-count';

/** A match may carry both legacy club IDs and explicit manager UID fields. */
function isMatchReportParticipant(match: any, uid: string): boolean {
  const managerId = String(uid || '').trim();
  if (!managerId) return false;
  return [
    match?.homeId, match?.awayId, match?.homeUid, match?.awayUid,
    match?.hostId, match?.challengerId,
  ].some(value => String(value || '').trim() === managerId);
}

function isCanonicalMatchReportCopy(collectionName: string, match: any): boolean {
  const hasExplicitMode = Boolean(String(match?.matchType || match?.type || '').trim());
  const hasDeclaredCollection = Boolean(String(match?.reportCollection || '').trim());
  if (!hasExplicitMode && !hasDeclaredCollection) return true;
  return getCanonicalMatchReportCollection(match) === collectionName;
}

/**
 * Legacy league fixtures may identify participants by their league rank rather
 * than UID. Rank alone is not an identity: it repeats across every group.
 * Require the full canonical league coordinates to match the authenticated
 * profile before allowing this compatibility path.
 */
async function isRankBasedLeagueParticipant(db: any, uid: string, match: any, collectionName: string, profileOverride?: any) {
  if (collectionName !== MATCH_COLLECTIONS.league) return false;

  const leagueId = String(match.leagueId || '').trim();
  const groupId = String(match.groupId || '').trim();
  const level = Number(match.level);
  const homeRank = Number(match.homeRank);
  const awayRank = Number(match.awayRank);
  if (!leagueId || !groupId || !Number.isInteger(level) ||
      !Number.isInteger(homeRank) || !Number.isInteger(awayRank)) return false;

  const profile = profileOverride === undefined
    ? await db.collection('players_v14').doc(uid).get().then((snap: any) => snap.exists ? snap.data() || {} : null)
    : profileOverride;
  if (!profile) return false;
  return String(profile.selectedLeagueId || '') === leagueId &&
    String(profile.groupId || '') === groupId &&
    Number(profile.leagueLevel) === level &&
    [homeRank, awayRank].includes(Number(profile.rank));
}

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
    if (!profile || !isMatchWithinClubLifetime(match, profile.createdAt) ||
        (isMatchReportParticipant(match, uid) && !isMatchParticipantGenerationCurrent(match, uid, profile.createdAt, true))) continue;

    const participant = isMatchReportParticipant(match, uid);
    const rankParticipant = !participant && hasValidClubCreatedAt(profile.createdAt)
      ? await isRankBasedLeagueParticipant(db, uid, match, copy.collectionName, profile)
      : false;
    if (!participant && !rankParticipant) continue;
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
export async function markMatchViewedAction(idToken: string, matchId: string, requestedCollectionName?: string | null) {
  try {
    const { uid } = await requireServerActor(idToken);
    const id = String(matchId || '').trim();
    if (!id) return { success: false, error: 'INVALID_MATCH_ID' };

    const requestedCollection = requestedCollectionName == null || String(requestedCollectionName).trim() === '' ? null : String(requestedCollectionName).trim();
    if (requestedCollection && !isMatchReportCollectionName(requestedCollection)) return { success: false, error: 'INVALID_MATCH_COLLECTION' };
    const db = getAdminDb();
    const candidates = MATCH_REPORT_COLLECTIONS.map(collectionName => ({
      collectionName,
      ref: db.collection(collectionName).doc(id),
    }));
    const profileRef = db.collection('players_v14').doc(uid);
    const configRef = db.collection('system_v1').doc('season_config');

    return await db.runTransaction(async (tx: any) => {
      // Read every possible mode-specific copy before writing anything. A
      // shared route ID can exist in more than one collection after a legacy
      // mirror, so acknowledging only the first copy leaves the queue stuck.
      const [profileSnap, configSnap, ...matchSnaps] = await Promise.all([
        tx.get(profileRef),
        tx.get(configRef),
        ...candidates.map(candidate => tx.get(candidate.ref)),
      ]);

      // The report acknowledgement and reset claim now contend on the same
      // config document. A reset cannot archive a stale unread state while a
      // concurrent acknowledgement silently lands after its archive snapshot.
      const resetState = configSnap.exists ? configSnap.data() || {} : {};
      if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
        return { success: false, error: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS' };
      }

      const found = matchSnaps.some((snap: any) => snap.exists);
      if (!found) return { success: false, error: 'MATCH_NOT_FOUND' };

      const profile = profileSnap.exists ? profileSnap.data() || {} : null;
      if (!profile) return { success: false, error: 'MATCH_ACCESS_DENIED' };

      const acknowledged = [];
      let unfinishedParticipantFound = false;
      for (let index = 0; index < candidates.length; index += 1) {
        const snap = matchSnaps[index];
        if (!snap?.exists) continue;
        const match = snap.data() || {};
        if (getMatchReportCopyKey(candidates[index].collectionName, id, match) === null) continue;
        if (!isMatchWithinClubLifetime(match, profile.createdAt) ||
            (isMatchReportParticipant(match, uid) && !isMatchParticipantGenerationCurrent(match, uid, profile.createdAt, true))) continue;

        const participant = isMatchReportParticipant(match, uid);
        const rankParticipant = !participant && hasValidClubCreatedAt(profile.createdAt)
          ? await isRankBasedLeagueParticipant(db, uid, match, candidates[index].collectionName, profile)
          : false;
        if (!participant && !rankParticipant) continue;
        if (!isMatchReportFinished(match)) {
          unfinishedParticipantFound = true;
          continue;
        }
        acknowledged.push({ ...candidates[index], match });
      }

      if (!acknowledged.length) {
        return {
          success: false,
          error: unfinishedParticipantFound ? 'MATCH_NOT_FINISHED' : 'MATCH_ACCESS_DENIED',
        };
      }

      let copiesToAcknowledge = acknowledged;
      if (requestedCollection) {
        const selected = acknowledged.find(copy => copy.collectionName === requestedCollection);
        if (!selected) {
          const selectedExists = candidates.some((candidate, index) => candidate.collectionName === requestedCollection && matchSnaps[index]?.exists);
          return { success: false, error: selectedExists && unfinishedParticipantFound ? 'MATCH_NOT_FINISHED' : selectedExists ? 'MATCH_ACCESS_DENIED' : 'MATCH_NOT_FOUND' };
        }
        const selectedKey = getMatchReportCopyKey(selected.collectionName, id, selected.match);
        copiesToAcknowledge = selectedKey ? acknowledged.filter(copy => getMatchReportCopyKey(copy.collectionName, id, copy.match) === selectedKey) : [selected];
      } else if (acknowledged.length > 1) {
        const reportKeys = new Set(acknowledged.map(copy => getMatchReportCopyKey(copy.collectionName, id, copy.match)).filter((key): key is string => Boolean(key)));
        if (reportKeys.size > 1) return { success: false, error: 'MATCH_COLLECTION_REQUIRED' };
        const ordered = [...acknowledged].sort((left, right) =>
          Number(isMatchReportFinished(right.match)) - Number(isMatchReportFinished(left.match)) ||
          Number(isCanonicalMatchReportCopy(right.collectionName, right.match)) - Number(isCanonicalMatchReportCopy(left.collectionName, left.match)) ||
          MATCH_REPORT_COLLECTIONS.indexOf(left.collectionName as any) - MATCH_REPORT_COLLECTIONS.indexOf(right.collectionName as any)
        );
        const primary = ordered[0];
        const primaryKey = getMatchReportCopyKey(primary.collectionName, id, primary.match);
        copiesToAcknowledge = primaryKey ? acknowledged.filter(copy => getMatchReportCopyKey(copy.collectionName, id, copy.match) === primaryKey) : [primary];
      }

      // update is non-creating: the transaction never recreates a report that
      // was deleted between the collection lookup and this acknowledgement.
      const viewedAt = FieldValue.serverTimestamp();
      for (const candidate of copiesToAcknowledge) {
        tx.update(candidate.ref, {
          seen: true,
          reportStatus: 'viewed',
          viewedAt,
        });
      }
      return {
        success: true,
        persisted: true,
        collections: copiesToAcknowledge.map(candidate => candidate.collectionName),
        updatedCopies: copiesToAcknowledge.length,
      };
    });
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
  const participantFields = ['homeId', 'awayId', 'homeUid', 'awayUid', 'hostId', 'challengerId'];
  const [groupSnapshot, ...participantSnapshots] = await Promise.all([
    db.collection(MATCH_COLLECTIONS.league)
      .where('season', '==', season)
      .where('leagueId', '==', leagueId)
      .where('level', '==', level)
      .where('groupId', '==', groupId)
      .get(),
    ...participantFields.map(field =>
      db.collection(MATCH_COLLECTIONS.league).where(field, '==', uid).get()
    ),
  ]);
  const candidateDocs = new Map<string, any>();
  for (const doc of groupSnapshot.docs || []) candidateDocs.set(doc.id, doc);
  participantSnapshots.forEach(snapshot => {
    for (const doc of snapshot.docs || []) candidateDocs.set(doc.id, doc);
  });

  const matches = [...candidateDocs.values()].flatMap((doc: any) => {
    const raw = doc.data() || {};
    const inGroup = String(raw.leagueId || '') === leagueId &&
      Number(raw.level) === level && String(raw.groupId || '') === groupId;
    const participant = isMatchReportParticipant(raw, uid);
    const rankParticipant = !participant && hasValidClubCreatedAt(profile.createdAt) &&
      inGroup && [Number(raw.homeRank), Number(raw.awayRank)].includes(rank);
    const finished = isMatchReportFinished(raw);
    if ((!participant && !rankParticipant) || !finished ||
        !isMatchWithinClubLifetime(raw, profile.createdAt) ||
        (participant && !isMatchParticipantGenerationCurrent(raw, uid, profile.createdAt, true)) ||
        raw.seen === true || raw.reportStatus === 'viewed') return [];
    return [serializeMatchReport({ ...raw, id: doc.id, type: 'league' })];
  }).sort((left: any, right: any) => {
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
  const querySpecs: Array<{ collectionName: string; field: string }> = [
    { collectionName: MATCH_COLLECTIONS.league, field: 'homeId' },
    { collectionName: MATCH_COLLECTIONS.league, field: 'awayId' },
    { collectionName: MATCH_COLLECTIONS.league, field: 'homeUid' },
    { collectionName: MATCH_COLLECTIONS.league, field: 'awayUid' },
    { collectionName: MATCH_COLLECTIONS.league, field: 'hostId' },
    { collectionName: MATCH_COLLECTIONS.league, field: 'challengerId' },
    { collectionName: MATCH_COLLECTIONS.cup, field: 'homeId' },
    { collectionName: MATCH_COLLECTIONS.cup, field: 'awayId' },
    { collectionName: MATCH_COLLECTIONS.cup, field: 'homeUid' },
    { collectionName: MATCH_COLLECTIONS.cup, field: 'awayUid' },
    { collectionName: MATCH_COLLECTIONS.friendly, field: 'hostId' },
    { collectionName: MATCH_COLLECTIONS.friendly, field: 'challengerId' },
    { collectionName: MATCH_COLLECTIONS.friendly, field: 'homeId' },
    { collectionName: MATCH_COLLECTIONS.friendly, field: 'awayId' },
    { collectionName: MATCH_COLLECTIONS.friendly, field: 'homeUid' },
    { collectionName: MATCH_COLLECTIONS.friendly, field: 'awayUid' },
    { collectionName: MATCH_COLLECTIONS.association, field: 'hostId' },
    { collectionName: MATCH_COLLECTIONS.association, field: 'challengerId' },
    { collectionName: MATCH_COLLECTIONS.association, field: 'homeId' },
    { collectionName: MATCH_COLLECTIONS.association, field: 'awayId' },
    { collectionName: MATCH_COLLECTIONS.association, field: 'homeUid' },
    { collectionName: MATCH_COLLECTIONS.association, field: 'awayUid' },
    { collectionName: MATCH_COLLECTIONS.tournament, field: 'homeId' },
    { collectionName: MATCH_COLLECTIONS.tournament, field: 'awayId' },
    { collectionName: MATCH_COLLECTIONS.tournament, field: 'homeUid' },
    { collectionName: MATCH_COLLECTIONS.tournament, field: 'awayUid' },
    { collectionName: MATCH_COLLECTIONS.trial, field: 'homeId' },
    { collectionName: MATCH_COLLECTIONS.trial, field: 'awayId' },
    { collectionName: MATCH_COLLECTIONS.trial, field: 'homeUid' },
    { collectionName: MATCH_COLLECTIONS.trial, field: 'awayUid' },
  ];
  const [activeLeagueMatches, ...participantSnapshots] = await Promise.all([
    // Rank-based legacy ownership is valid only for the active season.
    // UID-addressed reports from prior seasons are loaded by participant queries.
    db.collection(MATCH_COLLECTIONS.league)
      .where('season', '==', season)
      .where('leagueId', '==', league.leagueId)
      .where('level', '==', league.level)
      .where('groupId', '==', league.groupId)
      .get(),
    ...querySpecs.map(spec =>
      db.collection(spec.collectionName).where(spec.field, '==', uid).get()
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
    addSnapshot(querySpecs[index].collectionName, snapshot)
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
