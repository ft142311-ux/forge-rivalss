export const TOURNAMENT_MATCH_MAX_ATTEMPTS = 3;
export const TOURNAMENT_MATCH_RETRY_EXHAUSTED = 'TOURNAMENT_MATCH_RETRY_EXHAUSTED';

export function isTournamentMatchRetryExhausted(match: unknown): boolean {
  if (!match || typeof match !== 'object') return false;
  const candidate = match as Record<string, unknown>;
  const attemptCount = typeof candidate.attemptCount === 'number'
    ? candidate.attemptCount
    : Number(candidate.attemptCount);

  return candidate.status === 'error' &&
    Number.isSafeInteger(attemptCount) &&
    attemptCount >= TOURNAMENT_MATCH_MAX_ATTEMPTS;
}

export function countTournamentRetryExhaustedMatches(matches: unknown): number {
  if (!Array.isArray(matches)) return 0;
  return matches.reduce(
    (count, match) => count + (isTournamentMatchRetryExhausted(match) ? 1 : 0),
    0,
  );
}


export const TOURNAMENT_MATCH_SCHEDULE_MISSING = 'TOURNAMENT_MATCH_SCHEDULE_MISSING';

export function isTournamentMatchUndatedUnfinished(match: unknown): boolean {
  if (!match || typeof match !== 'object') return false;
  const candidate = match as Record<string, unknown>;
  if (!['scheduled', 'error', 'processing'].includes(String(candidate.status || ''))) return false;
  const scheduledAt = typeof candidate.scheduledAt === 'number'
    ? candidate.scheduledAt
    : Number(candidate.scheduledAt);
  return !Number.isFinite(scheduledAt) || scheduledAt <= 0;
}

export function countTournamentUndatedUnfinishedMatches(matches: unknown): number {
  if (!Array.isArray(matches)) return 0;
  return matches.reduce(
    (count, match) => count + (isTournamentMatchUndatedUnfinished(match) ? 1 : 0),
    0,
  );
}
