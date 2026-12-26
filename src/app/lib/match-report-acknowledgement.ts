import { FieldValue } from 'firebase-admin/firestore';
import {
  getMatchReportCopyKey,
  isMatchReportCollectionName,
  MATCH_REPORT_COLLECTIONS,
} from './match-storage';
import {
  hasValidClubCreatedAt,
  isMatchParticipantGenerationCurrent,
  isMatchReportFinished,
  isMatchWithinClubLifetime,
} from './match-report-utils';
import {
  isCanonicalMatchReportCopy,
  isMatchReportParticipant,
  isRankBasedLeagueParticipant,
} from './match-report-authorization';

const MAX_MATCH_REPORT_MIRRORS_PER_COLLECTION = 50;

type MatchReportCandidate = {
  collectionName: string;
  id: string;
  ref: any;
  match: any;
  copyKey: string;
  finished: boolean;
};

/**
 * Persist a report acknowledgement for every authorized copy of the same
 * logical match. The route ID remains the anchor; matchInstanceId discovers
 * mirrors whose Firestore document IDs differ.
 */
export type MatchReportAcknowledgementResult =
  | { success: false; error: string }
  | { success: true; persisted: true; collections: string[]; updatedCopies: number; documents: Array<{ id: string; collectionName: string }> };

export async function markMatchViewedWithDb(
  db: any,
  uid: string,
  matchId: string,
  requestedCollectionName?: string | null,
): Promise<MatchReportAcknowledgementResult> {
  const id = String(matchId || '').trim();
  if (!id) return { success: false, error: 'INVALID_MATCH_ID' };

  const requestedCollection = requestedCollectionName == null || String(requestedCollectionName).trim() === ''
    ? null
    : String(requestedCollectionName).trim();
  if (requestedCollection && !isMatchReportCollectionName(requestedCollection)) {
    return { success: false, error: 'INVALID_MATCH_COLLECTION' };
  }

  const candidates = MATCH_REPORT_COLLECTIONS.map(collectionName => ({
    collectionName,
    ref: db.collection(collectionName).doc(id),
  }));
  const profileRef = db.collection('players_v14').doc(uid);
  const configRef = db.collection('system_v1').doc('season_config');

  return db.runTransaction(async (tx: any) => {
    // Read every possible route-ID copy and the reset fence before writing.
    const [profileSnap, configSnap, ...matchSnaps] = await Promise.all([
      tx.get(profileRef),
      tx.get(configRef),
      ...candidates.map(candidate => tx.get(candidate.ref)),
    ]);

    const resetState = configSnap.exists ? configSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true ||
        resetState.stagingFreshSeasonOneReset === true) {
      return { success: false, error: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS' };
    }

    const initialRecords = candidates.flatMap((candidate, index) => {
      const snap = matchSnaps[index];
      return snap?.exists ? [{
        collectionName: candidate.collectionName,
        id: snap.id,
        ref: candidate.ref,
        match: snap.data() || {},
      }] : [];
    });
    if (!initialRecords.length) return { success: false, error: 'MATCH_NOT_FOUND' };

    const profile = profileSnap.exists ? profileSnap.data() || {} : null;
    if (!profile) return { success: false, error: 'MATCH_ACCESS_DENIED' };

    const authorizeCandidate = async (candidate: { collectionName: string; id: string; ref: any; match: any }): Promise<MatchReportCandidate | null> => {
      const copyKey = getMatchReportCopyKey(candidate.collectionName, candidate.id, candidate.match);
      if (copyKey === null || !isMatchWithinClubLifetime(candidate.match, profile.createdAt)) return null;

      const participant = isMatchReportParticipant(candidate.match, uid);
      const rankParticipant = !participant && hasValidClubCreatedAt(profile.createdAt)
        ? await isRankBasedLeagueParticipant(db, uid, candidate.match, candidate.collectionName, profile)
        : false;
      if ((!participant && !rankParticipant) ||
          !isMatchParticipantGenerationCurrent(candidate.match, uid, profile.createdAt)) return null;

      return {
        ...candidate,
        copyKey,
        finished: isMatchReportFinished(candidate.match),
      };
    };

    const initiallyAuthorized: MatchReportCandidate[] = [];
    for (const candidate of initialRecords) {
      const authorized = await authorizeCandidate(candidate);
      if (authorized) initiallyAuthorized.push(authorized);
    }
    const unfinishedParticipantFound = initiallyAuthorized.some(candidate => !candidate.finished);

    let selected: MatchReportCandidate;
    if (requestedCollection) {
      const selectedCandidate = initiallyAuthorized.find(candidate => candidate.collectionName === requestedCollection);
      if (!selectedCandidate) {
        const selectedExists = initialRecords.some(candidate => candidate.collectionName === requestedCollection);
        return {
          success: false,
          error: selectedExists && unfinishedParticipantFound
            ? 'MATCH_NOT_FINISHED'
            : selectedExists ? 'MATCH_ACCESS_DENIED' : 'MATCH_NOT_FOUND',
        };
      }
      if (!selectedCandidate.finished) return { success: false, error: 'MATCH_NOT_FINISHED' };
      selected = selectedCandidate;
    } else {
      const finishedCandidates = initiallyAuthorized.filter(candidate => candidate.finished);
      if (!finishedCandidates.length) {
        return {
          success: false,
          error: unfinishedParticipantFound ? 'MATCH_NOT_FINISHED' : 'MATCH_ACCESS_DENIED',
        };
      }
      const reportKeys = new Set(finishedCandidates.map(candidate => candidate.copyKey));
      if (reportKeys.size > 1) return { success: false, error: 'MATCH_COLLECTION_REQUIRED' };

      finishedCandidates.sort((left, right) =>
        Number(isCanonicalMatchReportCopy(right.collectionName, right.match)) -
          Number(isCanonicalMatchReportCopy(left.collectionName, left.match)) ||
        MATCH_REPORT_COLLECTIONS.indexOf(left.collectionName as any) -
          MATCH_REPORT_COLLECTIONS.indexOf(right.collectionName as any)
      );
      selected = finishedCandidates[0];
    }

    const selectedInstanceId = String(selected.match.matchInstanceId || '').trim();
    const mirrorSnapshots = selectedInstanceId
      ? await Promise.all(MATCH_REPORT_COLLECTIONS.map(collectionName => {
          const query = db.collection(collectionName)
            .where('matchInstanceId', '==', selectedInstanceId)
            .limit(MAX_MATCH_REPORT_MIRRORS_PER_COLLECTION + 1);
          return tx.get(query);
        }))
      : [];

    if (mirrorSnapshots.some(snapshot => snapshot.size > MAX_MATCH_REPORT_MIRRORS_PER_COLLECTION)) {
      return { success: false, error: 'MATCH_REPORT_MIRROR_SET_TOO_LARGE' };
    }

    // Merge route-ID copies with every discovered mirror. A malformed or
    // unrelated document sharing matchInstanceId is still rejected below.
    const allRecords = new Map<string, { collectionName: string; id: string; ref: any; match: any }>();
    for (const candidate of initialRecords) {
      allRecords.set(candidate.collectionName + '/' + candidate.id, candidate);
    }
    mirrorSnapshots.forEach((snapshot, index) => {
      const collectionName = MATCH_REPORT_COLLECTIONS[index];
      for (const doc of snapshot.docs || []) {
        allRecords.set(collectionName + '/' + doc.id, {
          collectionName,
          id: doc.id,
          ref: doc.ref,
          match: doc.data() || {},
        });
      }
    });

    const copiesToAcknowledge: MatchReportCandidate[] = [];
    for (const candidate of allRecords.values()) {
      const authorized = await authorizeCandidate(candidate);
      if (authorized && authorized.copyKey === selected.copyKey && authorized.finished) {
        copiesToAcknowledge.push(authorized);
      }
    }
    if (!copiesToAcknowledge.length) return { success: false, error: 'MATCH_ACCESS_DENIED' };

    const viewedAt = FieldValue.serverTimestamp();
    for (const candidate of copiesToAcknowledge) {
      // update is non-creating: a concurrently deleted mirror is never recreated.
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
      documents: copiesToAcknowledge.map(candidate => ({
        id: candidate.id,
        collectionName: candidate.collectionName,
      })),
    };
  });
}
