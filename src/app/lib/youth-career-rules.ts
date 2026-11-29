import { getInfrastructureEffects } from './infrastructure-effects';
import { resolveMarketBidExpiryMs } from './market-bid-guards';
import { readFoundationRoster } from '@/game/foundation/guards';
import { readYouthAcademyRoster, resolveYouthPlayerAge } from './youth-academy-rules';

export const YOUTH_CAREER_BASE_DAILY_DEPARTURE_CHANCE = 0.005;
export const YOUTH_DEPARTURE_HISTORY_LIMIT = 20;

export interface YouthCareerDeparture {
  id: string;
  name: string;
  date: string;
  age: number;
}

function isRecord(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deterministicRoll(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

function readDepartureHistory(value: unknown): YouthCareerDeparture[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('YOUTH_DEPARTURE_HISTORY_INVALID');
  return value.map(entry => {
    const date = isRecord(entry) && typeof entry.date === 'string'
      ? new Date(entry.date + 'T00:00:00.000Z')
      : null;
    if (!isRecord(entry) ||
        typeof entry.id !== 'string' || !entry.id.trim() || entry.id.length > 128 ||
        typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 80 ||
        !date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== entry.date ||
        typeof entry.age !== 'number' || !Number.isFinite(entry.age) || entry.age < 0 || entry.age >= 18) {
      throw new Error('YOUTH_DEPARTURE_HISTORY_INVALID');
    }
    return { id: entry.id, name: entry.name, date: entry.date, age: entry.age };
  });
}

export function appendYouthDepartureHistory(
  existing: unknown,
  departures: YouthCareerDeparture[],
): YouthCareerDeparture[] {
  const history = readDepartureHistory(existing);
  const additions = readDepartureHistory(departures);
  return [...history, ...additions].slice(-YOUTH_DEPARTURE_HISTORY_LIMIT);
}

function isEligibleForCareerDeparture(
  player: Record<string, any>,
  ownedIds: Set<string>,
  nowMs: number,
): number | null {
  if (player.isYouth === false || ownedIds.has(player.id) ||
      player.dailyTrainingFinishTime ||
      (player.transferMarketId !== undefined && player.transferMarketId !== null && player.transferMarketId !== '')) {
    return null;
  }

  if (player.onTransferUntil !== undefined && player.onTransferUntil !== null && player.onTransferUntil !== '') {
    const expiry = resolveMarketBidExpiryMs(player.onTransferUntil);
    if (expiry === null || expiry > nowMs) return null;
  }

  try {
    const age = resolveYouthPlayerAge(player, nowMs);
    return age < 18 ? age : null;
  } catch {
    // Invalid legacy age data is preserved for manual review; it must never
    // make a player disappear during the automated daily settlement.
    return null;
  }
}

/**
 * Resolve daily, deterministic youth career decisions. The same manager,
 * date and player always produce the same outcome, so retries cannot reroll
 * a departure. Players training, listed on the market, already in the senior
 * roster, or old enough for promotion are preserved.
 */
export function resolveYouthCareerRetention(
  profileValue: unknown,
  managerId: string,
  dayKey: string,
  nowMs: number,
): {
  remaining: any[];
  departures: YouthCareerDeparture[];
  departureHistory: YouthCareerDeparture[];
  departureChance: number;
} {
  const dayDate = typeof dayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dayKey)
    ? new Date(dayKey + 'T00:00:00.000Z')
    : null;
  if (typeof managerId !== 'string' || !managerId.trim() || managerId.length > 128 ||
      !dayDate || !Number.isFinite(dayDate.getTime()) || dayDate.toISOString().slice(0, 10) !== dayKey ||
      !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    throw new Error('YOUTH_CAREER_RETENTION_INPUT_INVALID');
  }

  const profile = isRecord(profileValue) ? profileValue : {};
  const youth = readYouthAcademyRoster(profile.youthAcademyPlayers);
  const owned = readFoundationRoster(profile.ownedPlayers ?? []);
  const ownedIds = new Set(owned.map(player => player.id));
  const departureHistory = readDepartureHistory(profile.youthAcademyDepartureHistory);

  if (youth.length === 0) {
    return { remaining: youth, departures: [], departureHistory, departureChance: 0 };
  }

  const effects = getInfrastructureEffects(profile);
  const departureChance = YOUTH_CAREER_BASE_DAILY_DEPARTURE_CHANCE *
    effects.youthCareerDepartureMultiplier;
  const remaining: any[] = [];
  const departures: YouthCareerDeparture[] = [];

  for (const player of youth) {
    const age = isEligibleForCareerDeparture(player, ownedIds, nowMs);
    if (age === null) {
      remaining.push(player);
      continue;
    }

    const roll = deterministicRoll(managerId + ':' + dayKey + ':' + player.id);
    if (roll < departureChance) {
      departures.push({
        id: player.id,
        name: typeof player.name === 'string' && player.name.trim() ? player.name.trim().slice(0, 80) : player.id,
        date: dayKey,
        age: Number(age.toFixed(2)),
      });
    } else {
      remaining.push(player);
    }
  }

  return {
    remaining,
    departures,
    departureHistory: appendYouthDepartureHistory(departureHistory, departures),
    departureChance,
  };
}
