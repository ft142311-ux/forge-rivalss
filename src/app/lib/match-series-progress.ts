/**
 * Resolves the series format at the simulation boundary.
 * Only an omitted value receives the legacy BO2 default; malformed persisted
 * values must not silently turn a BO1/BO3 fixture into another format.
 */
export function resolveBestOfFormat(value: unknown): 1 | 2 | 3 {
  if (value === undefined) return 2;
  if (value === 1 || value === 2 || value === 3) return value;
  throw new Error('MATCH_SERIES_FORMAT_INVALID');
}

export interface ExistingSeriesScore {
  a: number;
  b: number;
}

/**
 * Returns the number of games still required to finish a BO1/BO2/BO3 series.
 * BO2 is a fixed two-game format (1-1 is a draw); BO1 and BO3 stop once
 * a team reaches the required wins.
 */
export function getRemainingSeriesGames(bestOf: 1 | 2 | 3, score: ExistingSeriesScore): number {
  if (bestOf !== 1 && bestOf !== 2 && bestOf !== 3) throw new Error('MATCH_SERIES_FORMAT_INVALID');
  const { a, b } = score;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) {
    throw new Error('MATCH_SERIES_SCORE_INVALID');
  }

  if (bestOf === 1) {
    if (a > 1 || b > 1 || (a === 1 && b === 1)) throw new Error('MATCH_SERIES_SCORE_INVALID');
    return a === 1 || b === 1 ? 0 : 1;
  }

  if (bestOf === 2) {
    if (a > 2 || b > 2 || a + b > 2) throw new Error('MATCH_SERIES_SCORE_INVALID');
    return 2 - a - b;
  }

  if (a > 2 || b > 2 || (a === 2 && b === 2) || a + b > 3) {
    throw new Error('MATCH_SERIES_SCORE_INVALID');
  }
  return a === 2 || b === 2 ? 0 : 3 - a - b;
}
