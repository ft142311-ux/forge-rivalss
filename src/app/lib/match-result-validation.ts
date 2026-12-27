export type MatchWinnerSide = 'home' | 'away' | 'draw';

export interface Bo2SeriesResult {
  homeScore: number;
  awayScore: number;
  winnerSide: MatchWinnerSide;
}

/**
 * A BO2 series always contains exactly two games. A 1-1 score is a valid draw;
 * 0-0, partial series, impossible scores and contradictory winner metadata are not.
 */
export function isValidBo2SeriesResult(result: Bo2SeriesResult): boolean {
  const { homeScore, awayScore, winnerSide } = result;
  if (!Number.isInteger(homeScore) || !Number.isInteger(awayScore)) return false;
  if (homeScore < 0 || homeScore > 2 || awayScore < 0 || awayScore > 2) return false;
  if (homeScore + awayScore !== 2) return false;
  if (homeScore === awayScore) return winnerSide === 'draw';
  return homeScore > awayScore ? winnerSide === 'home' : winnerSide === 'away';
}
