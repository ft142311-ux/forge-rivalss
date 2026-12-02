import { getCanonicalMatchReportCollection, MATCH_COLLECTIONS, MATCH_REPORT_COLLECTIONS } from './match-storage';

/** A match may carry both legacy club IDs and explicit manager UID fields. */
export function isMatchReportParticipant(match: any, uid: string): boolean {
  const managerId = String(uid || '').trim();
  if (!managerId) return false;
  return [
    match?.homeId, match?.awayId, match?.homeUid, match?.awayUid,
    match?.hostId, match?.challengerId,
  ].some(value => String(value || '').trim() === managerId);
}

export function isCanonicalMatchReportCopy(collectionName: string, match: any): boolean {
  const explicitMode = String(match?.matchType ?? '').trim() || String(match?.type ?? '').trim();
  const hasExplicitMode = Boolean(explicitMode);
  const hasDeclaredCollection = Boolean(String(match?.reportCollection ?? '').trim());
  if (!hasExplicitMode && !hasDeclaredCollection) return true;
  return getCanonicalMatchReportCollection(match) === collectionName;
}

/**
 * Legacy league fixtures may identify participants by their league rank rather
 * than UID. Rank alone is not an identity: it repeats across every group.
 * Require the full canonical league coordinates to match the authenticated
 * profile before allowing this compatibility path.
 */
export async function isRankBasedLeagueParticipant(db: any, uid: string, match: any, collectionName: string, profileOverride?: any) {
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
