'use strict';

const DEFAULT_ARENA_CAPACITY = 5000;

const { isEligibleRegistrationSlot } = require('./league-integrity');

/**
 * Shared registration primitives. This module lives inside the Firebase
 * Functions source directory so the local emulator can use it and a future
 * Blaze deployment packages every required file with functions/index.js.
 */

function generateStartingSquad() {
  const roles = ['Carry', 'Midlaner', 'Tank', 'Jungler', 'Support', 'Carry', 'Midlaner', 'Tank', 'Jungler', 'Support'];
  const countries = [
    { code: 'RU', name: 'Россия', flag: '🇷🇺', url: 'https://i.postimg.cc/mg3yfqj5/rus-2.jpg' },
    { code: 'CN', name: 'Китай', flag: '🇨🇳', url: 'https://i.postimg.cc/wvzKxSYS/1755011442109.jpg' },
    { code: 'KR', name: 'Южная Корея', flag: '🇰🇷', url: 'https://i.postimg.cc/43mv7dsH/kr-1.jpg' },
    { code: 'UA', name: 'Украина', flag: '🇺🇦', url: 'https://i.postimg.cc/X7fs4pYn/ua-1.jpg' },
    { code: 'BR', name: 'Бразилия', flag: '🇧🇷', url: 'https://i.postimg.cc/Z5906yvS/br-1.jpg' }
  ];

  return roles.map((role, i) => {
    const country = countries[i % countries.length];
    const ovr = 28 + Math.floor(Math.random() * 10);
    const skillBase = Math.floor(ovr * 0.25);
    const ageYears = 18 + Math.floor(Math.random() * 13);
    const ageMonth = Math.floor(Math.random() * 13);
    const ageMs = (ageYears * 7 * 24 * 60 * 60 * 1000) +
      (ageMonth * (7 * 24 * 60 * 60 * 1000 / 12));
    const birthDate = new Date(Date.now() - ageMs).toISOString();

    return {
      id: `p_init_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      name: `Cadet_${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      role,
      overallRating: ovr,
      image: country.url,
      country: { code: country.code, name: country.name, flag: country.flag },
      age: ageYears,
      ageDisplay: `${ageYears}.${ageMonth}`,
      birthDate,
      hiredAt: new Date().toISOString(),
      salary: 2500,
      form: 80,
      fatigue: 100,
      isInjured: false,
      isPro: false,
      isYouth: false,
      proStats: {
        lastHitting: skillBase, mapAwareness: skillBase, positioning: skillBase,
        reflexes: skillBase, manaManagement: skillBase, objectiveControl: skillBase,
        communication: skillBase, tiltResistance: skillBase, versatility: skillBase, ganking: skillBase
      },
      proTalents: {
        lastHitting: 40, mapAwareness: 40, positioning: 40, reflexes: 40,
        manaManagement: 40, objectiveControl: 40, communication: 40,
        tiltResistance: 40, versatility: 40, ganking: 40
      }
    };
  });
}

/**
 * Verify the immutable opening field before allowing a new manager to claim
 * a league slot. The season scheduler performs deeper fixture/snapshot checks;
 * this guard blocks missing, stale, or malformed active-season Cup roots.
 */
function isPyramidCupReadyForRegistration(cup, season) {
  const expectedSeason = Number(season);
  if (!cup || !Number.isSafeInteger(expectedSeason) || expectedSeason < 1) return false;
  const status = String(cup.status || '').toLowerCase();
  if (Number(cup.season) !== expectedSeason ||
      String(cup.leagueId || '') !== 'ALPHA' ||
      !['active', 'completed'].includes(status) ||
      Number(cup.formatVersion) !== 4 ||
      cup.format !== 'D1_REST_OPENING_ROUND' ||
      Number(cup.totalParticipants) !== 120 ||
      Number(cup.totalMatches) !== 119 ||
      Number(cup.preliminaryMatches) !== 56 ||
      Number(cup.totalRounds) !== 7 ||
      Number(cup.openingRoundRestCount) !== 8 ||
      Number(cup.byeCount) !== 0) return false;

  const currentRound = Number(cup.currentRound);
  if (!Number.isInteger(currentRound) || currentRound < 1 || currentRound > 7) return false;
  const participants = Array.isArray(cup.participants) ? cup.participants : [];
  if (participants.length !== 120) return false;
  const participantById = new Map();
  const participantSeeds = new Set();
  const participantSlots = new Set();
  const levelCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };

  for (const team of participants) {
    const id = String(team && team.id || '');
    const level = Number(team && team.level);
    const group = Number(team && team.group);
    const rank = Number(team && team.rank);
    const seed = Number(team && team.seed);
    if (!id || participantById.has(id) ||
        !Number.isInteger(level) || level < 1 || level > 4 ||
        !Number.isInteger(group) || group < 1 || group > Math.pow(2, level - 1) ||
        !Number.isInteger(rank) || rank < 1 || rank > 8 ||
        !Number.isInteger(seed) || seed < 1 || seed > 120 ||
        participantSeeds.has(seed) || participantSlots.has(`${level}:${group}:${rank}`)) return false;
    participantById.set(id, { level, group, rank, seed });
    participantSeeds.add(seed);
    participantSlots.add(`${level}:${group}:${rank}`);
    levelCounts[level] += 1;
  }

  if (participantSeeds.size !== 120 || participantSlots.size !== 120 ||
      levelCounts[1] !== 8 || levelCounts[2] !== 16 ||
      levelCounts[3] !== 32 || levelCounts[4] !== 64) return false;
  if (status === 'completed' &&
      (currentRound !== 7 || !participantById.has(String(cup.winnerId || '')))) return false;

  const restTeams = Array.isArray(cup.openingRoundRestTeams) ? cup.openingRoundRestTeams : [];
  if (restTeams.length !== 8) return false;
  const d1Ids = new Set(
    participants.filter(team => Number(team.level) === 1).map(team => String(team.id))
  );
  const restIds = new Set();
  for (const team of restTeams) {
    const id = String(team && team.id || '');
    const canonical = participantById.get(id);
    if (!id || restIds.has(id) || !canonical || canonical.level !== 1 || !d1Ids.has(id) ||
        Number(team.level) !== canonical.level || Number(team.group) !== canonical.group ||
        Number(team.rank) !== canonical.rank) return false;
    restIds.add(id);
  }
  if (restIds.size !== 8 || [...d1Ids].some(id => !restIds.has(id))) return false;

  const rounds = cup.rounds && typeof cup.rounds === 'object' ? cup.rounds : {};
  const openingRound = Array.isArray(rounds.r1) ? rounds.r1 : [];
  if (openingRound.length !== 56) return false;
  const openingIds = new Set();

  for (let index = 0; index < openingRound.length; index += 1) {
    const pairing = openingRound[index];
    if (!pairing || typeof pairing !== 'object') return false;
    const expectedIndex = index + 1;
    const expectedMatchId = 'cup_S' + expectedSeason + '_R1_M' + String(expectedIndex).padStart(2, '0');
    const homeId = String(pairing.home && pairing.home.id || '');
    const awayId = String(pairing.away && pairing.away.id || '');
    const home = participantById.get(homeId);
    const away = participantById.get(awayId);
    if (Number(pairing.index) !== expectedIndex ||
        pairing.id !== 'r1_m' + expectedIndex ||
        pairing.matchId !== expectedMatchId ||
        !['scheduled', 'finished'].includes(String(pairing.status || '').toLowerCase()) ||
        !homeId || !awayId || homeId === awayId ||
        !home || !away ||
        home.level === 1 || away.level === 1 ||
        Number(pairing.home.level) !== home.level || Number(pairing.home.group) !== home.group ||
        Number(pairing.home.rank) !== home.rank || Number(pairing.away.level) !== away.level ||
        Number(pairing.away.group) !== away.group || Number(pairing.away.rank) !== away.rank ||
        openingIds.has(homeId) || openingIds.has(awayId)) return false;
    if (String(pairing.status).toLowerCase() === 'finished' &&
        ![homeId, awayId].includes(String(pairing.winnerId || ''))) return false;
    openingIds.add(homeId);
    openingIds.add(awayId);
  }

  return openingIds.size === 112 &&
    [...participantById.keys()].every(id => openingIds.has(id) || restIds.has(id)) &&
    [...openingIds].every(id => !restIds.has(id));
}

function isCompletedMatch(match) {
  const status = String(match && match.status || '').toLowerCase();
  return Boolean(match && match.isFinished === true) ||
    status === 'finished' ||
    status === 'completed' ||
    status === 'resolved';
}

function timestampToMillis(value) {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') return Date.parse(value);
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value && typeof value.toDate === 'function') {
    const date = value.toDate();
    return date instanceof Date ? date.getTime() : NaN;
  }
  if (value && Number.isFinite(Number(value.seconds))) {
    return Number(value.seconds) * 1000 + Number(value.nanoseconds || 0) / 1e6;
  }
  return NaN;
}

/**
 * Validate the full rank-based round robin while allowing completed fixtures
 * to retain the identity that actually played them. Only unfinished fixtures
 * must agree on the current participant for each rank.
 */
function validateRegistrationSchedule(matches, rank, currentBotId, teamsPerGroup = 8) {
  if (!Array.isArray(matches) || matches.length !== teamsPerGroup * (teamsPerGroup - 1) ||
      !Number.isInteger(Number(rank)) || Number(rank) < 1 || Number(rank) > teamsPerGroup ||
      typeof currentBotId !== 'string' || !currentBotId) return false;

  const coordinates = new Set();
  const appearancesByRank = new Map();
  const currentParticipantByRank = new Map();

  for (const match of matches) {
    const homeId = String(match && match.homeId || '');
    const awayId = String(match && match.awayId || '');
    const homeRank = Number(match && match.homeRank);
    const awayRank = Number(match && match.awayRank);

    if (!homeId || !awayId || homeId === awayId ||
        !Number.isInteger(homeRank) || !Number.isInteger(awayRank) ||
        homeRank < 1 || homeRank > teamsPerGroup ||
        awayRank < 1 || awayRank > teamsPerGroup ||
        homeRank === awayRank) return false;

    const coordinate = `${homeRank}>${awayRank}`;
    if (coordinates.has(coordinate)) return false;
    coordinates.add(coordinate);

    for (const teamRank of [homeRank, awayRank]) {
      appearancesByRank.set(teamRank, (appearancesByRank.get(teamRank) || 0) + 1);
    }

    if (isCompletedMatch(match)) continue;

    for (const [id, teamRank] of [[homeId, homeRank], [awayId, awayRank]]) {
      if (currentParticipantByRank.has(teamRank) && currentParticipantByRank.get(teamRank) !== id) {
        return false;
      }
      currentParticipantByRank.set(teamRank, id);
    }
  }

  const currentIds = [...currentParticipantByRank.values()];
  return coordinates.size === teamsPerGroup * (teamsPerGroup - 1) &&
    appearancesByRank.size === teamsPerGroup &&
    [...appearancesByRank.values()].every(count => count === 2 * (teamsPerGroup - 1)) &&
    currentParticipantByRank.get(Number(rank)) === currentBotId &&
    new Set(currentIds).size === currentIds.length;
}

/**
 * Move the existing standings row from the temporary bot identity to the new
 * user identity without resetting any season-to-date sporting statistics.
 */
function transferBotStandingToUser(stats, botId, userId, clubName, rank) {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats) ||
      !botId || !userId || botId === userId || Object.prototype.hasOwnProperty.call(stats, userId)) {
    return { ok: false, reason: 'LEAGUE_TABLE_SLOT_CONFLICT' };
  }

  const botRow = stats[botId];
  const rowsAtRank = Object.entries(stats).filter(([, row]) => Number(row && row.rank) === Number(rank));
  if (!botRow || botRow.isBot !== true || Number(botRow.rank) !== Number(rank) ||
      rowsAtRank.length !== 1 || rowsAtRank[0][0] !== botId) {
    return { ok: false, reason: 'LEAGUE_TABLE_SLOT_CONFLICT' };
  }

  const nextStats = { ...stats };
  delete nextStats[botId];
  nextStats[userId] = {
    ...botRow,
    id: userId,
    name: clubName,
    rank: Number(rank),
    isBot: false,
  };
  return { ok: true, stats: nextStats, transferredRow: { ...botRow } };
}

/**
 * Prepare only future fixture rewrites. A completed match is historical evidence
 * and is never changed. A due or processing fixture blocks registration until
 * the canonical match resolver has settled it.
 */
function buildRegistrationMatchPlan(matches, botId, userId, clubName, nowMs = Date.now()) {
  if (!Array.isArray(matches) || !Number.isFinite(nowMs)) {
    return { ok: false, reason: 'LEAGUE_SCHEDULE_SLOT_CONFLICT', updates: [], retainBotProfile: true };
  }

  const updates = [];
  let retainBotProfile = false;
  const retainedMatchIds = [];
  for (const match of matches) {
    if (isCompletedMatch(match)) continue;

    const involvesBot = match && (match.homeId === botId || match.awayId === botId);
    if (!involvesBot) continue;

    const status = String(match.status || '').toLowerCase();
    const inProgress = match.isProcessing === true || Boolean(match.startedAt) ||
      Boolean(match.processingStartedAt) ||
      ['in_progress', 'in-progress', 'processing', 'resolving', 'running', 'live'].includes(status);
    const startValue = match.startTime ?? match.scheduledStartAt ?? match.scheduledAt;
    const startMs = startValue == null ? NaN : timestampToMillis(startValue);
    const dueOrUnknown = !Number.isFinite(startMs) || startMs <= nowMs;

    // Registration must not be held hostage by a delayed fixture. Keep the bot
    // profile alive for any active/due/undated match so the resolver can still
    // load its participant. Rebind only fixtures that are safely in the future.
    if (inProgress || dueOrUnknown) {
      retainBotProfile = true;
      retainedMatchIds.push(match.id || null);
      continue;
    }

    const patch = {};
    if (match.homeId === botId) {
      patch.homeId = userId;
      patch.homeName = clubName;
      patch.homeLogo = null;
    }
    if (match.awayId === botId) {
      patch.awayId = userId;
      patch.awayName = clubName;
      patch.awayLogo = null;
    }
    if (Object.keys(patch).length) updates.push({ matchId: match.id || null, patch });
  }

  return { ok: true, updates, retainBotProfile, retainedMatchIds };
}

/**
 * Transfer a prebuilt Cup entrant when a manager claims the corresponding
 * league slot after the Cup bracket has already been published.
 *
 * The slot coordinates, seed, and bracket position stay frozen. Only the
 * owner identity, display name, and frozen match snapshot change from the
 * temporary bot to the newly registered club.
 */
function buildRegistrationCupPlan(cup, cupMatches, botId, userId, clubName, matchSnapshot, clubCreatedAtMs = Date.now()) {
  if (!cup || typeof cup !== 'object' || !Array.isArray(cup.participants) ||
      !Array.isArray(cupMatches) || !botId || !userId || botId === userId ||
      !matchSnapshot || typeof matchSnapshot !== 'object') {
    return { ok: false, reason: 'CUP_REGISTRATION_SYNC_INVALID' };
  }

  const matches = cupMatches.map((match) => ({ ...match }));
  const matchingParticipants = cup.participants.filter((team) => String(team?.id || '') === botId);
  if (matchingParticipants.length !== 1) return { ok: false, reason: 'CUP_PARTICIPANT_NOT_FOUND' };
  if (cup.participants.some((team) => String(team?.id || '') === userId)) {
    return { ok: false, reason: 'CUP_PARTICIPANT_ID_CONFLICT' };
  }

  const botTeam = matchingParticipants[0];
  const userTeam = {
    ...botTeam,
    id: userId,
    name: clubName,
    isBot: false,
    clubCreatedAtMs: Number.isSafeInteger(Number(clubCreatedAtMs)) ? Number(clubCreatedAtMs) : Date.now(),
  };
  const replaceTeam = (team) => String(team?.id || '') === botId ? { ...userTeam } : team;
  const nextCup = {
    ...cup,
    participants: cup.participants.map(replaceTeam),
    openingRoundRestTeams: Array.isArray(cup.openingRoundRestTeams)
      ? cup.openingRoundRestTeams.map(replaceTeam)
      : cup.openingRoundRestTeams,
    rounds: Object.fromEntries(Object.entries(cup.rounds || {}).map(([key, pairings]) => [
      key,
      Array.isArray(pairings)
        ? pairings.map((pairing) => ({
            ...pairing,
            home: replaceTeam(pairing?.home),
            away: replaceTeam(pairing?.away),
          }))
        : pairings,
    ])),
  };

  const matchUpdates = [];
  for (const match of matches) {
    const patch = {};
    if (String(match.homeId || '') === botId) {
      patch.homeId = userId;
      patch.homeName = clubName;
      patch.homeTeamSnapshot = matchSnapshot;
    }
    if (String(match.awayId || '') === botId) {
      patch.awayId = userId;
      patch.awayName = clubName;
      patch.awayTeamSnapshot = matchSnapshot;
    }
    if (Object.keys(patch).length) matchUpdates.push({ matchId: match.id, patch });
  }

  return {
    ok: true,
    cup: nextCup,
    participant: userTeam,
    participantSnapshot: matchSnapshot,
    matchUpdates,
  };
}


/**
 * Convert registration failures into stable, safe HTTP responses. Infrastructure
 * failures are retryable service-unavailable responses rather than opaque 500s;
 * unexpected errors remain deliberately generic and never leak internal text.
 */
function mapRegistrationError(error) {
  const message = error instanceof Error ? error.message : '';
  const known = {
    SERVER_DATABASE_UNAVAILABLE: { status: 503, code: 'SERVER_DATABASE_UNAVAILABLE' },
    SEASON_CONFIG_MISSING: { status: 503, code: 'SEASON_CONFIG_MISSING' },
    WORLD_INITIALIZING: { status: 503, code: 'WORLD_INITIALIZING' },
    SEASON_TRANSITION_IN_PROGRESS: { status: 409, code: 'SEASON_TRANSITION_IN_PROGRESS' },
    WORLD_NOT_READY: { status: 503, code: 'WORLD_NOT_READY' },
    LEAGUE_TABLE_MISSING: { status: 503, code: 'LEAGUE_TABLE_MISSING' },
    LEAGUE_TABLE_MISMATCH: { status: 503, code: 'LEAGUE_TABLE_MISMATCH' },
    BOT_NOT_FOUND_IN_SLOT: { status: 503, code: 'BOT_NOT_FOUND_IN_SLOT' },
    BOT_PLAYER_INVALID: { status: 503, code: 'BOT_PLAYER_INVALID' },
    INVALID_LEAGUE_SLOT: { status: 409, code: 'INVALID_LEAGUE_SLOT' },
    NO_FREE_SLOTS_IN_LEAGUE: { status: 409, code: 'NO_FREE_SLOTS_IN_LEAGUE' },
    REGISTRATION_MATCH_CATCH_UP_FAILED: { status: 503, code: 'REGISTRATION_MATCH_CATCH_UP_FAILED' },
    SLOT_MATCH_IN_PROGRESS: { status: 409, code: 'SLOT_MATCH_IN_PROGRESS' },
    SLOT_MATCH_DUE: { status: 409, code: 'SLOT_MATCH_DUE' },
    SLOT_MATCH_TIME_UNKNOWN: { status: 409, code: 'SLOT_MATCH_TIME_UNKNOWN' },
    SLOT_HISTORY_EVENT_EXISTS: { status: 409, code: 'SLOT_HISTORY_EVENT_EXISTS' },
    ACCOUNT_RETIRING: { status: 403, code: 'ACCOUNT_RETIRING' },
    ACCOUNT_RETIRED: { status: 403, code: 'ACCOUNT_RETIRED' },
    ACCOUNT_DISABLED: { status: 401, code: 'ACCOUNT_DISABLED' },
    AUTH_TOKEN_REVOKED: { status: 401, code: 'AUTH_TOKEN_REVOKED' },
    AUTH_TOKEN_INVALID: { status: 401, code: 'AUTH_TOKEN_INVALID' },
    NO_UPCOMING_FIXTURES_FOR_SLOT: { status: 409, code: 'NO_UPCOMING_FIXTURES_FOR_SLOT' },
    LEAGUE_TABLE_SLOT_CONFLICT: { status: 503, code: 'LEAGUE_TABLE_SLOT_CONFLICT' },
    LEAGUE_SCHEDULE_SLOT_CONFLICT: { status: 503, code: 'LEAGUE_SCHEDULE_SLOT_CONFLICT' },
  };
  return known[message] || { status: 500, code: 'CLUB_INITIALIZATION_FAILED' };
}

module.exports = {
  DEFAULT_ARENA_CAPACITY,
  isEligibleRegistrationSlot,
  isPyramidCupReadyForRegistration,
  validateRegistrationSchedule,
  generateStartingSquad,
  isCompletedMatch,
  timestampToMillis,
  transferBotStandingToUser,
  buildRegistrationMatchPlan,
  buildRegistrationCupPlan,
  mapRegistrationError,
};
