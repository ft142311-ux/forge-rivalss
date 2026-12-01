import { evaluateCanonicalDocuments } from './season-canonical.ts';
import { expectedRolloverGroups, validateRolloverPlan } from './season-rollover-plan.ts';
import { getTableId, generateSeasonCalendar, TOTAL_GROUPS, TEAMS_PER_GROUP } from '../lib/leagues-data.ts';

const LEAGUE_ID = 'ALPHA';
const CALENDAR_REVISION = 4;

export type SeasonRecoveryDocument = { id: string; data: Record<string, any> };
export type SeasonTwoRecoveryDocument = SeasonRecoveryDocument;

function recoveryTimestampToMillis(value: any): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (value && typeof value.toMillis === 'function') {
    try { return Number(value.toMillis()); } catch { return NaN; }
  }
  if (value && typeof value === 'object' && Number.isFinite(Number(value.seconds))) {
    return Number(value.seconds) * 1000 + Math.floor(Number(value.nanoseconds || 0) / 1_000_000);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function isHumanRecoveryParticipant(id: string): boolean {
  return Boolean(id) && !id.startsWith('BOT_');
}

/** Preserve the immutable club generation when an incomplete season is carried forward. */
export function buildRecoveryStartingParticipants(sourceGroups: Record<string, any[]>): {
  ready: true;
  groups: Record<string, any[]>;
} | {
  ready: false;
  reason: string;
  group?: string;
  participantId?: string;
} {
  const groups: Record<string, any[]> = {};
  const seen = new Set<string>();
  for (const key of expectedRolloverGroups()) {
    const rows = sourceGroups?.[key];
    if (!Array.isArray(rows) || rows.length !== TEAMS_PER_GROUP) {
      return { ready: false, reason: 'SEASON_RECOVERY_PARTICIPANTS_INCOMPLETE', group: key };
    }
    const ordered = [...rows].sort((a: any, b: any) => Number(a?.rank) - Number(b?.rank));
    groups[key] = [];
    for (let index = 0; index < ordered.length; index++) {
      const row = ordered[index];
      const id = String(row?.id || '');
      if (!id || Number(row?.rank) !== index + 1 || seen.has(id)) {
        return { ready: false, reason: 'SEASON_RECOVERY_PARTICIPANT_IDENTITY_INVALID', group: key, participantId: id || undefined };
      }
      seen.add(id);
      const isBot = id.startsWith('BOT_');
      if (row?.isBot === true && !isBot) {
        return { ready: false, reason: 'SEASON_RECOVERY_BOT_IDENTITY_INVALID', group: key, participantId: id };
      }
      if (isHumanRecoveryParticipant(id)) {
        const clubCreatedAtMs = Number(row?.clubCreatedAtMs);
        if (!Number.isSafeInteger(clubCreatedAtMs) || clubCreatedAtMs <= 0) {
          return { ready: false, reason: 'SEASON_RECOVERY_PARTICIPANT_GENERATION_UNVERIFIABLE', group: key, participantId: id };
        }
        groups[key].push({
          id,
          name: String(row?.name || id),
          rank: index + 1,
          isBot: false,
          clubCreatedAtMs,
        });
      } else {
        groups[key].push({ id, name: String(row?.name || id), rank: index + 1, isBot: true });
      }
    }
  }
  if (Object.keys(sourceGroups || {}).some(key => !expectedRolloverGroups().includes(key))) {
    return { ready: false, reason: 'SEASON_RECOVERY_UNEXPECTED_GROUP' };
  }
  return { ready: true, groups };
}

/** A recovery simulation may use a live roster only when its profile is the saved club generation. */
export function validateRecoveryParticipantProfileGenerations(
  groups: Record<string, any[]>,
  profileById: Map<string, any>,
): { ready: true } | { ready: false; reason: string; participantId: string; expectedCreatedAtMs?: number; actualCreatedAtMs?: number } {
  for (const key of expectedRolloverGroups()) {
    for (const row of groups?.[key] || []) {
      const id = String(row?.id || '');
      if (!isHumanRecoveryParticipant(id)) continue;
      const expectedCreatedAtMs = Number(row?.clubCreatedAtMs);
      if (!Number.isSafeInteger(expectedCreatedAtMs) || expectedCreatedAtMs <= 0) {
        return { ready: false, reason: 'SEASON_RECOVERY_PARTICIPANT_GENERATION_UNVERIFIABLE', participantId: id };
      }
      const profile = profileById.get(id);
      if (!profile) return { ready: false, reason: 'SEASON_RECOVERY_PARTICIPANT_PROFILE_MISSING', participantId: id };
      const actualCreatedAtMs = recoveryTimestampToMillis(profile.createdAt);
      if (!Number.isFinite(actualCreatedAtMs) || actualCreatedAtMs <= 0) {
        return { ready: false, reason: 'SEASON_RECOVERY_PROFILE_GENERATION_UNVERIFIABLE', participantId: id, expectedCreatedAtMs };
      }
      if (actualCreatedAtMs !== expectedCreatedAtMs) {
        return { ready: false, reason: 'SEASON_RECOVERY_PARTICIPANT_GENERATION_CHANGED', participantId: id, expectedCreatedAtMs, actualCreatedAtMs };
      }
    }
  }
  return { ready: true };
}

/** Validate an existing recovery slot and return only safe, missing generation fields to repair. */
export function reconcileSeasonRecoverySlotSnapshot(
  existing: any,
  expected: Record<string, any>,
): { ready: true; repair: Record<string, any> | null } | { ready: false; reason: string } {
  if (!existing) return { ready: true, repair: null };
  if (Number(existing.season) !== Number(expected.season) ||
      Number(existing.division ?? existing.level) !== Number(expected.division ?? expected.level) ||
      Number(existing.group) !== Number(expected.group) ||
      Number(existing.rank) !== Number(expected.rank) ||
      String(existing.status || '') !== String(expected.status || '') ||
      String(existing.occupantId || '') !== String(expected.occupantId || '')) {
    return { ready: false, reason: 'SEASON_RECOVERY_SLOT_IDENTITY_CONFLICT' };
  }

  const occupantId = String(expected.occupantId || '');
  const isHuman = expected.status === 'OCCUPIED' && isHumanRecoveryParticipant(occupantId);
  if (!isHuman) {
    if (existing.occupantCreatedAtMs !== undefined && existing.occupantCreatedAtMs !== null) {
      return { ready: false, reason: 'SEASON_RECOVERY_FREE_SLOT_GENERATION_CONFLICT' };
    }
    return { ready: true, repair: null };
  }

  const expectedCreatedAtMs = Number(expected.occupantCreatedAtMs);
  if (!Number.isSafeInteger(expectedCreatedAtMs) || expectedCreatedAtMs <= 0) {
    return { ready: false, reason: 'SEASON_RECOVERY_EXPECTED_GENERATION_UNVERIFIABLE' };
  }
  const repair: Record<string, any> = {};
  if (existing.occupantCreatedAtMs === undefined || existing.occupantCreatedAtMs === null) {
    repair.occupantCreatedAtMs = expectedCreatedAtMs;
  } else {
    const actualCreatedAtMs = recoveryTimestampToMillis(existing.occupantCreatedAtMs);
    if (!Number.isFinite(actualCreatedAtMs) || actualCreatedAtMs <= 0) {
      return { ready: false, reason: 'SEASON_RECOVERY_SLOT_GENERATION_UNVERIFIABLE' };
    }
    if (actualCreatedAtMs !== expectedCreatedAtMs) {
      return { ready: false, reason: 'SEASON_RECOVERY_SLOT_GENERATION_CHANGED' };
    }
  }

  if (existing.occupancyGeneration === undefined || existing.occupancyGeneration === null) {
    repair.occupancyGeneration = 1;
  } else {
    const generation = Number(existing.occupancyGeneration);
    if (!Number.isSafeInteger(generation) || generation < 1) {
      return { ready: false, reason: 'SEASON_RECOVERY_SLOT_OCCUPANCY_GENERATION_INVALID' };
    }
  }
  return { ready: true, repair: Object.keys(repair).length ? repair : null };
}

/** Run async tasks with a fixed worker count while preserving fail-fast Promise.all behavior. */
export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await task(items[index]);
    }
  });
  await Promise.all(workers);
}


/** Build a canonical season from the immediately prior validated placement plan. */
export function buildSeasonRecoveryDocuments(plan: any, sourceSeason: number, targetSeason: number, seasonStart: Date) {
  const planValidation = validateRolloverPlan(plan, sourceSeason, targetSeason);
  if (!planValidation.valid) throw new Error(planValidation.reason || 'SEASON_2_ROLLOVER_PLAN_INVALID');
  if (targetSeason !== sourceSeason + 1 || !(seasonStart instanceof Date) || !Number.isFinite(seasonStart.getTime())) {
    throw new Error('SEASON_RECOVERY_TARGET_OR_START_INVALID');
  }

  const tables: SeasonRecoveryDocument[] = [];
  const slots: SeasonRecoveryDocument[] = [];
  const matches: SeasonRecoveryDocument[] = [];
  const allIds = new Set<string>();

  for (const key of expectedRolloverGroups()) {
    const match = /^D([1-4])-G(\d+)$/.exec(key);
    if (!match) throw new Error('SEASON_RECOVERY_GROUP_KEY_INVALID');
    const level = Number(match[1]);
    const group = Number(match[2]);
    const teams = [...plan.groups[key]].sort((a: any, b: any) => Number(a.rank) - Number(b.rank));
    if (teams.length !== TEAMS_PER_GROUP || teams.some((team: any, index: number) =>
      !team?.id || Number(team.rank) !== index + 1 || allIds.has(String(team.id)))) {
      throw new Error(`SEASON_RECOVERY_PARTICIPANTS_INVALID:${targetSeason}:${key}`);
    }
    for (const team of teams) allIds.add(String(team.id));

    const stats = Object.fromEntries(teams.map((team: any, index: number) => [String(team.id), {
      ...team,
      id: String(team.id),
      name: String(team.name || team.id),
      rank: index + 1,
      matchesPlayed: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      diff: 0,
    }]));
    const tableId = getTableId(targetSeason, LEAGUE_ID, level, group);
    tables.push({ id: tableId, data: {
      id: tableId,
      leagueId: LEAGUE_ID,
      level,
      group,
      season: targetSeason,
      stats,
      version: 140,
      scheduleRevision: CALENDAR_REVISION,
    } });

    teams.forEach((team: any, index: number) => {
      const rank = index + 1;
      const id = String(team.id);
      const isHuman = isHumanRecoveryParticipant(id);
      const clubCreatedAtMs = isHuman ? Number(team.clubCreatedAtMs) : null;
      if (isHuman && (!Number.isSafeInteger(clubCreatedAtMs) || clubCreatedAtMs <= 0)) {
        throw new Error(\`SEASON_RECOVERY_PARTICIPANT_GENERATION_UNVERIFIABLE:\${id}\`);
      }
      slots.push({ id: \`S\${targetSeason}_L\${LEAGUE_ID}_D\${level}_G\${group}_R\${rank}\`, data: {
        season: targetSeason,
        leagueId: LEAGUE_ID,
        division: level,
        group,
        rank,
        status: isHuman ? 'OCCUPIED' : 'FREE',
        occupantId: isHuman ? id : null,
        occupancyGeneration: isHuman ? 1 : 0,
        occupantCreatedAtMs: isHuman ? clubCreatedAtMs : null,
      } });
    });

    const calendar = generateSeasonCalendar(teams, targetSeason, LEAGUE_ID, seasonStart);
    for (const fixture of calendar) {
      const id = `match_v140_S${targetSeason}_L${LEAGUE_ID}_V${level}_G${group}_T${fixture.tour}_R${fixture.homeRank}_vs_R${fixture.awayRank}`;
      matches.push({ id, data: {
        ...fixture,
        id,
        level,
        groupId: group,
        leagueId: LEAGUE_ID,
        season: targetSeason,
        version: 140,
        calendarRevision: CALENDAR_REVISION,
        status: 'scheduled',
        matchType: 'league',
      } });
    }
  }

  if (tables.length !== TOTAL_GROUPS || slots.length !== TOTAL_GROUPS * TEAMS_PER_GROUP || matches.length !== TOTAL_GROUPS * TEAMS_PER_GROUP * (TEAMS_PER_GROUP - 1)) {
    throw new Error(`SEASON_RECOVERY_CALENDAR_SIZE_INVALID:${targetSeason}`);
  }
  const readiness = evaluateCanonicalDocuments({ tables: tables.map(x => x.data), slots: slots.map(x => x.data), matches: matches.map(x => x.data) });
  if (!readiness.ready) throw new Error(`SEASON_RECOVERY_CALENDAR_INVALID:${targetSeason}:${readiness.reasons.join(',')}`);
  return { tables, slots, matches, readiness };
}

/** Compatibility wrapper for the original S1→S2 recovery tests/callers. */
export function buildSeasonTwoRecoveryDocuments(plan: any, seasonStart: Date) {
  return buildSeasonRecoveryDocuments(plan, 1, 2, seasonStart);
}

export function isValidSeasonTwoRecoveryResult(match: any) {
  const home = Number(match?.seriesScore?.home ?? match?.score?.home ?? match?.scoreA);
  const away = Number(match?.seriesScore?.away ?? match?.score?.away ?? match?.scoreB);
  return match?.isFinished === true && String(match?.status || '').toLowerCase() === 'finished' &&
    Number.isInteger(home) && Number.isInteger(away) && home >= 0 && home <= 2 && away >= 0 && away <= 2 && home + away > 0;
}
