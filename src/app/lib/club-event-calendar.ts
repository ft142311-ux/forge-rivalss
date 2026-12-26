export type ClubEventScope = {
  uid?: string | null;
  selectedLeagueId: string | null;
  leagueLevel: unknown;
  groupId: unknown;
  season: unknown;
  rank: unknown;
};

export function toMillis(value: any): number {
  if (value == null) return Number.NaN;
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') {
    try {
      const millis = Number(value.toMillis());
      return Number.isFinite(millis) ? millis : Number.NaN;
    } catch {
      return Number.NaN;
    }
  }
  if (typeof value === 'string') return new Date(value).getTime();
  const seconds = value?.seconds ?? value?._seconds;
  if (typeof seconds === 'number' && Number.isFinite(seconds)) {
    const nanos = Number(value?.nanoseconds ?? value?._nanoseconds ?? 0);
    return seconds * 1000 + (Number.isFinite(nanos) ? nanos / 1_000_000 : 0);
  }
  return Number.NaN;
}

export function isFinishedFixture(match: any): boolean {
  const status = String(match?.status || '').trim().toLowerCase();
  return match?.isFinished === true ||
    ['finished', 'completed', 'resolved', 'cancelled', 'canceled'].includes(status);
}

export function isLiveFixture(match: any): boolean {
  const status = String(match?.status || '').trim().toLowerCase();
  return match?.isLive === true || ['live', 'in_progress', 'processing'].includes(status);
}

/**
 * Select only upcoming fixtures from the authenticated manager's exact
 * league/season scope. Direct UID matches are useful for modern fixtures;
 * rank matching preserves compatibility with legacy rank-addressed schedules.
 */
export function selectUpcomingClubFixtures(
  fixtures: unknown,
  scope: ClubEventScope,
  limit = 20,
): any[] {
  if (!Array.isArray(fixtures)) return [];

  const uid = String(scope?.uid || '').trim();
  const leagueId = String(scope?.selectedLeagueId || '');
  const level = Number(scope?.leagueLevel);
  const group = Number(scope?.groupId);
  const season = Number(scope?.season);
  const rank = Number(scope?.rank);
  if (!leagueId || !Number.isSafeInteger(level) || level < 1 ||
      !Number.isSafeInteger(group) || group < 1 ||
      !Number.isSafeInteger(season) || season < 1) return [];

  const maxItems = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;

  return fixtures
    .filter((match: any) => {
      if (!match || typeof match !== 'object' || isFinishedFixture(match)) return false;
      const inScope = String(match.leagueId || '') === leagueId &&
        Number(match.level) === level &&
        Number(match.groupId) === group &&
        Number(match.season) === season;
      if (!inScope) return false;

      const directIdentity = Boolean(uid && [
        match.homeId, match.awayId, match.homeUid, match.awayUid,
        match.hostId, match.challengerId,
      ].some(value => String(value || '').trim() === uid));
      const rankIdentity = Number.isSafeInteger(rank) && rank > 0 &&
        (Number(match.homeRank) === rank || Number(match.awayRank) === rank);
      return directIdentity || rankIdentity;
    })
    .map((match: any) => ({
      ...match,
      _time: toMillis(match.startTime ?? match.scheduledStartAt ?? match.scheduledAt ?? match.date),
    }))
    .filter((match: any) => Number.isFinite(match._time))
    .sort((left: any, right: any) =>
      left._time - right._time ||
      String(left.id || left.matchId || '').localeCompare(String(right.id || right.matchId || '')),
    )
    .slice(0, maxItems);
}
