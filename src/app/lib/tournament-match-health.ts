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
