import { timestampToMillis } from './timestamp-utils';
import { MATCH_COLLECTIONS } from './match-storage';

/**
 * Pure presentation helpers shared by Match Preview, live text broadcast and
 * post-match statistics. These helpers only normalize already-stored results;
 * they never simulate a match or modify its outcome.
 */

export type MatchReportScore = { home: number; away: number };

/**
 * A recycled league slot belongs to the current club only from the profile's
 * creation instant onward. Prefer scheduled kickoff so a stale fixture
 * resolved after registration cannot become a new unread report.
 */
function safeTimestampToMillis(value: any): number {
  try {
    return timestampToMillis(value);
  } catch {
    return Number.NaN;
  }
}

export function hasValidClubCreatedAt(profileCreatedAt: any): boolean {
  const createdAt = safeTimestampToMillis(profileCreatedAt);
  return Number.isFinite(createdAt) && createdAt > 0;
}

export function isMatchWithinClubLifetime(match: any, profileCreatedAt: any): boolean {
  if (!hasValidClubCreatedAt(profileCreatedAt)) return false;
  const createdAt = safeTimestampToMillis(profileCreatedAt);

  // A valid scheduled kickoff is authoritative: a stale fixture resolved after
  // registration must not become a report for a recycled club generation.
  // Missing, malformed, zero, or throwing timestamp values fall through safely.
  const candidates = [match?.startTime, match?.playedAt, match?.resolvedAt, match?.finishedAt];
  for (const value of candidates) {
    if (value == null) continue;
    const matchAt = safeTimestampToMillis(value);
    if (!Number.isFinite(matchAt) || matchAt <= 0) continue;
    return matchAt >= createdAt;
  }
  return false;
}

/**
 * A match participant is bound to the club generation recorded on that side.
 * Versioned fixtures must carry both side markers. Unmarked legacy fixtures are
 * compatible only when their kickoff belongs to the current club lifetime, so
 * a recycled UID cannot inherit a pre-registration result or settlement.
 */
export function isMatchParticipantGenerationCurrent(
  match: any,
  uid: string,
  profileCreatedAt: any,
  allowLegacyMissingMarker = true,
): boolean {
  const hasHomeMarker = Object.prototype.hasOwnProperty.call(match || {}, 'homeClubCreatedAtMs');
  const hasAwayMarker = Object.prototype.hasOwnProperty.call(match || {}, 'awayClubCreatedAtMs');
  const hasAnyGenerationMarker = hasHomeMarker || hasAwayMarker;
  const rawVersion = match?.participantGenerationVersion;
  const version = rawVersion == null ? 0 : Number(rawVersion);
  if (!Number.isSafeInteger(version) || version < 0 || version > 1) return false;

  // Legacy documents have no generation metadata. Their scheduled kickoff must
  // still be inside this profile's lifetime before they can be shown or settled.
  if (!hasAnyGenerationMarker) {
    return allowLegacyMissingMarker && version === 0 &&
      isMatchWithinClubLifetime(match, profileCreatedAt);
  }

  // A partially stamped document is corrupt, not a legacy document. Version 1
  // is valid only when both participants have immutable generation markers.
  if (version !== 1 || !hasHomeMarker || !hasAwayMarker ||
      match.homeClubCreatedAtMs == null || match.awayClubCreatedAtMs == null) {
    return false;
  }

  const managerId = String(uid || '').trim();
  if (!managerId) return false;
  const homeId = String(match?.homeId ?? match?.homeUid ?? match?.hostId ?? '').trim();
  const awayId = String(match?.awayId ?? match?.awayUid ?? match?.challengerId ?? '').trim();
  const side = managerId === homeId ? 'home' : managerId === awayId ? 'away' : null;
  if (!side) return false;

  const markerField = side === 'home' ? 'homeClubCreatedAtMs' : 'awayClubCreatedAtMs';
  const expectedCreatedAtMs = Number(match[markerField]);
  const actualCreatedAtMs = safeTimestampToMillis(profileCreatedAt);
  return Number.isSafeInteger(expectedCreatedAtMs) && expectedCreatedAtMs > 0 &&
    Number.isSafeInteger(actualCreatedAtMs) && actualCreatedAtMs === expectedCreatedAtMs;
}

export function resolveMatchSimulation(matchData: any): any | null {
  if (!matchData) return null;
  return matchData.simulation || {
    games: matchData.games || [matchData],
    seriesScore: matchData.seriesScore || `${matchData.scoreA ?? matchData.homeScore ?? 0}-${matchData.scoreB ?? matchData.awayScore ?? 0}`,
    winner: matchData.winner,
    isTbdWin: matchData.isTbdWin,
  };
}

export function parseMatchSeriesScore(rawScore: any, matchData: any): MatchReportScore {
  if (rawScore && typeof rawScore === 'object') {
    const home = Number(rawScore.home ?? rawScore.homeScore ?? rawScore.scoreA);
    const away = Number(rawScore.away ?? rawScore.awayScore ?? rawScore.scoreB);
    if (Number.isFinite(home) && Number.isFinite(away)) return { home, away };
  }

  const raw = String(rawScore ?? '').replace(/[–—]/g, '-');
  const match = raw.match(/(\d+)\s*[-:]\s*(\d+)/);
  if (match) return { home: Number(match[1]), away: Number(match[2]) };

  return {
    home: Number(matchData?.scoreA ?? matchData?.homeScore ?? 0),
    away: Number(matchData?.scoreB ?? matchData?.awayScore ?? 0),
  };
}

export function normalizeMatchTimeline(game: any): any[] {
  const rawTimeline = Array.isArray(game?.timeline) ? game.timeline : [];
  return rawTimeline
    .filter((event: any) => event != null)
    .map((event: any, index: number) => {
      const source = typeof event === 'object' ? event : { text: String(event) };
      return {
        ...source,
        minute: source?.minute ?? source?.time ?? source?.timestamp ?? `${index + 1}:00`,
        text: source?.text ?? source?.description ?? source?.message ?? String(event ?? ''),
      };
    })
    .filter((event: any) => event.text !== '');
}

export function getCompletedSeriesScore(games: any[], completedGameCount: number): MatchReportScore {
  const completedGames = Array.isArray(games) ? games.slice(0, Math.max(0, completedGameCount)) : [];
  return completedGames.reduce((score, game) => ({
    home: score.home + Number(game?.homeScore || 0),
    away: score.away + Number(game?.awayScore || 0),
  }), { home: 0, away: 0 });
}


/** Expired scheduled fixtures are terminal but are not player-facing results. */
export function isMatchReportExpired(match: any): boolean {
  const status = String(match?.status || '').trim().toLowerCase();
  const reportStatus = String(match?.reportStatus || '').trim().toLowerCase();
  return match?.isExpired === true || status === 'expired' || reportStatus === 'expired';
}

/** Shared finished-result predicate for every match-report surface. */
export function isMatchReportFinished(match: any): boolean {
  if (isMatchReportExpired(match)) return false;
  if (match?.isFinished === true) return true;
  return ['finished', 'completed', 'resolved'].includes(
    String(match?.status || '').trim().toLowerCase(),
  );
}

/**
 * Server lookup failures are authoritative and must not be replaced with a
 * stale browser copy. Network/transport failures remain eligible for the
 * account-scoped local history fallback.
 */
const LOCAL_REPORT_FALLBACK_BLOCKING_ERRORS = new Set([
  'INVALID_MATCH_ID',
  'INVALID_MATCH_COLLECTION',
  'MATCH_COLLECTION_REQUIRED',
  'MATCH_ACCESS_DENIED',
  'MATCH_NOT_FOUND',
  'UNAUTHENTICATED',
  'UNAUTHORIZED',
  'PERMISSION_DENIED',
  'AUTH/INVALID-ID-TOKEN',
  'AUTH/ID-TOKEN-EXPIRED',
  'AUTH/USER-TOKEN-EXPIRED',
  'AUTH/INVALID-USER-TOKEN',
]);

export function shouldRejectLocalMatchReportFallback(error: unknown): boolean {
  const candidate = typeof error === 'string'
    ? error
    : String((error as any)?.code || (error as any)?.message || '');
  return LOCAL_REPORT_FALLBACK_BLOCKING_ERRORS.has(candidate.trim().toUpperCase());
}


export type MatchReportSide = 'home' | 'away';
export type MatchReportLanguage = 'ru' | 'en';
export type MatchReportLeagueContext = {
  leagueId: string;
  level: number;
  groupId: string;
  rank: number;
};

/**
 * Legacy rank ownership is only meaningful inside the exact league group.
 * Explicit manager UID fields remain authoritative for every match mode.
 */
export function isLeagueReportForCurrentGroup(
  match: any,
  league: MatchReportLeagueContext,
  collectionName?: string,
): boolean {
  const mode = String(match?.matchType || match?.type || '').trim().toLowerCase();
  const collection = String(collectionName || match?.reportCollection || '').trim();
  if (mode && mode !== 'league') return false;
  if (collection && collection !== MATCH_COLLECTIONS.league) return false;
  if (!collection && mode !== 'league') return false;

  const leagueId = String(league?.leagueId || '').trim();
  const groupId = String(league?.groupId || '').trim();
  const level = Number(league?.level);
  const rank = Number(league?.rank);
  return Boolean(
    leagueId &&
    groupId &&
    Number.isInteger(level) &&
    level >= 1 &&
    level <= 4 &&
    Number.isInteger(rank) &&
    rank >= 1 &&
    rank <= 8 &&
    String(match?.leagueId || '') === leagueId &&
    String(match?.groupId || '') === groupId &&
    Number(match?.level) === level
  );
}

export function isMatchSideForManager(
  match: any,
  side: MatchReportSide,
  uid: string,
  league: MatchReportLeagueContext,
  collectionName?: string,
): boolean {
  const managerId = String(uid || '').trim();
  if (!managerId) return false;

  const identityFields = side === 'home'
    ? ['homeId', 'homeUid', 'hostId']
    : ['awayId', 'awayUid', 'challengerId'];
  if (identityFields.some(field => String(match?.[field] ?? '').trim() === managerId)) {
    return true;
  }

  if (!isLeagueReportForCurrentGroup(match, league, collectionName)) return false;
  const expectedRank = Number(league.rank);
  const sideRank = Number(side === 'home' ? match?.homeRank : match?.awayRank);
  return Number.isInteger(sideRank) && sideRank === expectedRank;
}

/** True only when the current manager is one of the two report participants. */
export function isMatchReportForManager(
  match: any,
  uid: string,
  league: MatchReportLeagueContext,
  collectionName?: string,
): boolean {
  return isMatchSideForManager(match, 'home', uid, league, collectionName) ||
    isMatchSideForManager(match, 'away', uid, league, collectionName);
}

function resolveMatchReportMode(match: any, collectionName?: string): string {
  const explicitMode = String(match?.matchType || match?.type || '').trim().toLowerCase();
  if (explicitMode) {
    const aliases: Record<string, string> = {
      'cw-basket': 'association',
      'pyramid-cup': 'cup',
      'friendly-match': 'friendly',
      'trial-match': 'trial',
    };
    return aliases[explicitMode] || explicitMode;
  }
  const collection = String(collectionName || match?.reportCollection || '').trim();
  if (collection === MATCH_COLLECTIONS.league) return 'league';
  if (collection === MATCH_COLLECTIONS.cup) return 'cup';
  if (collection === MATCH_COLLECTIONS.tournament) return 'tournament';
  if (collection === MATCH_COLLECTIONS.friendly) return 'friendly';
  if (collection === MATCH_COLLECTIONS.association) return 'association';
  if (collection === MATCH_COLLECTIONS.trial) return match?.isTrial === true ? 'trial' : 'training';
  return match?.isTrial === true ? 'trial' : '';
}

export function getMatchCompetitionLabel(
  match: any,
  language: string,
  collectionName?: string,
): string {
  const mode = resolveMatchReportMode(match, collectionName);
  const labels = language === 'ru'
    ? {
        league: 'ЛИГА',
        cup: 'КУБОК ПИРАМИДЫ',
        tournament: 'ТУРНИР',
        friendly: 'ТОВАРИЩЕСКИЙ МАТЧ',
        trial: 'ПРОБНЫЙ МАТЧ',
        training: 'ТРЕНИРОВКА',
        association: 'КЛУБНАЯ ВОЙНА',
        scrim: 'СКРИМ',
        unknown: 'МАТЧ',
      }
    : {
        league: 'LEAGUE',
        cup: 'PYRAMID CUP',
        tournament: 'TOURNAMENT',
        friendly: 'FRIENDLY MATCH',
        trial: 'TRIAL MATCH',
        training: 'TRAINING',
        association: 'CLUB WAR',
        scrim: 'SCRIM',
        unknown: 'MATCH',
      };
  const base = (labels as Record<string, string>)[mode] || labels.unknown;
  const rawFormat = String(match?.matchFormat || '').trim().toUpperCase();
  const bestOf = Number(match?.bestOf);
  const format = /^BO[1-9]$/.test(rawFormat)
    ? rawFormat
    : Number.isInteger(bestOf) && bestOf >= 1 && bestOf <= 9
      ? `BO${bestOf}`
      : '';
  return format ? `${base} · ${format}` : base;
}

export function getTechnicalDecisionReason(
  match: any,
  language: string,
): string | null {
  if (match?.technicalDecision !== true) return null;
  const locale: MatchReportLanguage = language === 'ru' ? 'ru' : 'en';
  const reason = String(match?.technicalDecisionReason || '').trim();
  const knownReasons: Record<string, Record<MatchReportLanguage, string>> = {
    'Completed cup knockout draw resolved by deterministic seed tie-break': {
      ru: 'Ничья в серии Кубка разрешена по посеву команд.',
      en: 'The completed cup series was tied and resolved by the deterministic seed tiebreak.',
    },
    'Cup round deadline reached before match core completed': {
      ru: 'Срок раунда Кубка истёк до завершения симуляции матча.',
      en: 'The cup round deadline expired before Match Core completed the simulation.',
    },
  };
  if (knownReasons[reason]) return knownReasons[reason][locale];
  return reason || (locale === 'ru'
    ? 'Результат матча определён технически.'
    : 'The match result was decided administratively.');
}
