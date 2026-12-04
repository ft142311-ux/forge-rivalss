import {
  getMatchReportCopyKey,
  MATCH_REPORT_COLLECTIONS,
} from './match-storage';
import { isCanonicalMatchReportCopy } from './match-report-authorization';
import { getReportTimestamp } from './report-unread-cutoff';
import { timestampToMillis } from './timestamp-utils';

export type MatchReportQueueCandidate = {
  id: string;
  collectionName: string;
  match: any;
};

function hasValidReportTimestamp(value: any): boolean {
  if (value == null) return false;
  try {
    const millis = timestampToMillis(value);
    return Number.isFinite(millis) && millis > 0;
  } catch {
    return false;
  }
}

function hasAnyValidReportTimestamp(match: any): boolean {
  return [
    match?.playedAt,
    match?.resolvedAt,
    match?.finishedAt,
  ].some(hasValidReportTimestamp);
}

function reportCompletenessScore(match: any): number {
  return [
    match?.simulation != null,
    Array.isArray(match?.games) && match.games.length > 0,
    match?.seriesScore != null,
    match?.scoreA != null || match?.homeScore != null,
    match?.scoreB != null || match?.awayScore != null,
    match?.winner != null,
    Array.isArray(match?.timeline) && match.timeline.length > 0,
    match?.homeTeam != null,
    match?.awayTeam != null,
    // These are alternative timestamps for one report event, not independent
    // completeness signals. Counting each field separately can make an older
    // mirror outrank a newer copy that only has a valid fallback timestamp.
    hasAnyValidReportTimestamp(match),
    match?.report != null,
  ].filter(Boolean).length;
}

/** Prefer the canonical collection, most complete payload and stable ID. */
function isPreferredQueueCopy(
  candidate: MatchReportQueueCandidate,
  current: MatchReportQueueCandidate,
): boolean {
  const candidateCanonical = isCanonicalMatchReportCopy(candidate.collectionName, candidate.match);
  const currentCanonical = isCanonicalMatchReportCopy(current.collectionName, current.match);
  if (candidateCanonical !== currentCanonical) return candidateCanonical;

  const candidateCollectionOrder = MATCH_REPORT_COLLECTIONS.indexOf(candidate.collectionName as any);
  const currentCollectionOrder = MATCH_REPORT_COLLECTIONS.indexOf(current.collectionName as any);
  if (candidateCollectionOrder !== currentCollectionOrder) {
    return candidateCollectionOrder < currentCollectionOrder;
  }

  const completenessDelta = reportCompletenessScore(candidate.match) - reportCompletenessScore(current.match);
  if (completenessDelta !== 0) return completenessDelta > 0;

  const timestampDelta = getReportTimestamp(candidate.match) - getReportTimestamp(current.match);
  if (timestampDelta !== 0) return timestampDelta > 0;

  return candidate.id.localeCompare(current.id) < 0;
}

/**
 * Collapse already-authorized, already-unread report candidates by their
 * logical copy key. Legacy records without matchInstanceId remain scoped to
 * their collection/document ID and cannot hide unrelated reports.
 */
export function dedupeMatchReportQueueRecords<T extends MatchReportQueueCandidate>(
  records: readonly T[],
): T[] {
  const unique = new Map<string, T>();
  for (const candidate of records) {
    const copyKey = getMatchReportCopyKey(
      candidate.collectionName,
      candidate.id,
      candidate.match,
    );
    if (!copyKey) continue;

    const current = unique.get(copyKey);
    if (!current || isPreferredQueueCopy(candidate, current)) {
      unique.set(copyKey, candidate);
    }
  }
  return [...unique.values()];
}
