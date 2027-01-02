import { getMatchReportCopyKey, getMatchReportScopedId, MATCH_COLLECTIONS } from './match-storage';
import { getReportTimestamp } from './report-unread-cutoff';
import { hasValidClubCreatedAt, isMatchParticipantGenerationCurrent, isMatchReportFinished, isMatchReportWithinClubLifetimeForManager } from './match-report-utils';

export type UnreadMatchReportRecord = {
  id: string;
  collectionName: string;
  match: any;
};

export type UnreadMatchReportLeagueContext = {
  leagueId: string;
  level: number;
  groupId: string;
  rank: number;
};

/** Count unique, completed, unread reports that belong to the current club. */
export function countUnreadMatchReportRecords(
  records: UnreadMatchReportRecord[],
  uid: string,
  profileCreatedAt: any,
  league: UnreadMatchReportLeagueContext,
  locallyViewedIds: readonly string[] = [],
  unreadCutoffMs: number = 0,
): number {
  const managerId = String(uid || '').trim();
  if (!managerId || !Array.isArray(records)) return 0;

  // Keep legacy league coordinates byte-for-byte aligned with the report
  // authorization path; only manager identity values are whitespace-normalized.
  const leagueId = String(league.leagueId || '');
  const groupId = String(league.groupId || '');
  const leagueLevel = Number(league.level);
  const leagueRank = Number(league.rank);
  const locallyViewed = new Set(locallyViewedIds);
  const cutoff = Number.isSafeInteger(unreadCutoffMs) && unreadCutoffMs > 0 ? unreadCutoffMs : 0;
  // Legacy clients stored bare document IDs before collection-scoped keys existed.
  // A bare ID is safe only when every canonical record with that ID resolves to
  // the same logical report; otherwise it could hide an unrelated Cup/league match.
  const copyKeysById = new Map<string, Set<string>>();
  const copyKeysByScopedId = new Map<string, string | null>();
  for (const record of records) {
    const match = record?.match || {};
    const id = String(record?.id || match.id || '');
    if (!id) continue;
    const scopedId = getMatchReportScopedId(record.collectionName, id);
    const copyKey = getMatchReportCopyKey(record.collectionName, id, match);
    copyKeysByScopedId.set(scopedId, copyKey);
    if (!copyKey) continue;
    const keys = copyKeysById.get(id) || new Set<string>();
    keys.add(copyKey);
    copyKeysById.set(id, keys);
  }

  // Convert unambiguous legacy bare IDs to logical copy keys. This suppresses
  // every explicit mirror of the same report, even when mirror document IDs differ.
  const legacyViewedCopyKeys = new Set<string>();
  for (const viewedId of locallyViewed) {
    if (viewedId.includes('/')) continue;
    const matchingKeys = copyKeysById.get(viewedId);
    if (matchingKeys?.size === 1) {
      const onlyKey = matchingKeys.values().next().value;
      if (onlyKey) legacyViewedCopyKeys.add(onlyKey);
    }
  }

  const unreadIds = new Set<string>();
  for (const record of records) {
    const match = record?.match || {};
    const id = String(record?.id || match.id || '');
    if (!id) continue;
    const scopedId = getMatchReportScopedId(record.collectionName, id);
    const copyKey = copyKeysByScopedId.get(scopedId);
    if (!copyKey) continue;
    const finished = isMatchReportFinished(match);
    if (
      !finished ||
      match.seen === true ||
      match.reportStatus === 'viewed' ||
      locallyViewed.has(scopedId) ||
      legacyViewedCopyKeys.has(copyKey)
    ) continue;
    // Historical reports that predate the one-time per-manager baseline stay in Match Center history.
    if (cutoff > 0 && getReportTimestamp(match) <= cutoff) continue;
    if (!isMatchReportWithinClubLifetimeForManager(match, managerId, profileCreatedAt)) continue;

    const participant = [
      match.homeId, match.awayId, match.homeUid, match.awayUid,
      match.hostId, match.challengerId,
    ].some(value => String(value ?? '').trim() === managerId);
    if (participant && !isMatchParticipantGenerationCurrent(match, managerId, profileCreatedAt, hasValidClubCreatedAt(profileCreatedAt))) continue;
    const rankBasedLeagueParticipant = hasValidClubCreatedAt(profileCreatedAt) &&
      record.collectionName === MATCH_COLLECTIONS.league &&
      String(match.leagueId || '') === leagueId &&
      Number(match.level) === leagueLevel &&
      String(match.groupId || '') === groupId &&
      [Number(match.homeRank), Number(match.awayRank)].includes(leagueRank);
    if (!participant && !rankBasedLeagueParticipant) continue;
    // Different collections may contain different matches with the same Firestore ID.
    // Collapse only explicit shared identities or copies whose mode points elsewhere.
    unreadIds.add(copyKey);
  }
  return unreadIds.size;
}
