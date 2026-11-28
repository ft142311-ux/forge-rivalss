import { ARENA_BASE_CAPACITY, ARENA_MIN_SUPPORTED_CAPACITY } from './arena-expansion';
import { readInfrastructureLevel } from './infrastructure-effects';

export type MatchEconomy = {
  attendance: number;
  ticketRevenue: number;
  cafeRevenue: number;
  shopRevenue: number;
  parkingRevenue: number;
  tvRevenue: number;
  totalRevenue: number;
  attendanceRate: number;
  infrastructureMultiplier: number;
};

function asRecord(value: unknown, errorCode: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(errorCode);
  return value as Record<string, unknown>;
}

function numberOrFallback(value: unknown, fallback: number) {
  if (value === undefined || value === null ||
      (typeof value === 'string' && value.trim().length === 0) ||
      (typeof value !== 'number' && typeof value !== 'string')) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readArenaCapacity(arena: Record<string, unknown>) {
  const raw = arena.capacity;
  if (raw === undefined || raw === null) return ARENA_BASE_CAPACITY;
  if ((typeof raw !== 'number' && typeof raw !== 'string') ||
      (typeof raw === 'string' && raw.trim().length === 0)) {
    throw new Error('INVALID_ARENA_CAPACITY');
  }
  const capacity = Number(raw);
  if (!Number.isSafeInteger(capacity) || capacity < ARENA_MIN_SUPPORTED_CAPACITY) {
    throw new Error('INVALID_ARENA_CAPACITY');
  }
  return capacity;
}

function safeRevenue(value: number) {
  const rounded = Math.round(value);
  if (!Number.isSafeInteger(rounded) || rounded < 0) {
    throw new Error('MATCH_ECONOMY_AMOUNT_INVALID');
  }
  return rounded;
}

/**
 * Pure, server-authoritative match-economy calculation.
 * All arena facility levels use the same strict parser and 1,000-level ceiling
 * as the other club infrastructure systems.
 */
export function calculateMatchEconomyFromProfile(
  homeValue: unknown,
  matchValue: unknown,
  scoreA: number,
  scoreB: number,
): MatchEconomy {
  if (!Number.isSafeInteger(scoreA) || scoreA < 0 ||
      !Number.isSafeInteger(scoreB) || scoreB < 0) {
    throw new Error('INVALID_MATCH_SCORE');
  }

  const home = asRecord(homeValue, 'INVALID_ARENA_STATE');
  const match = asRecord(matchValue, 'INVALID_MATCH_ECONOMY_INPUT');
  const arena = asRecord(home.arena, 'INVALID_ARENA_STATE');
  const capacity = readArenaCapacity(arena);

  const press = readInfrastructureLevel(arena, 'pressCenterLevel');
  const cafe = readInfrastructureLevel(arena, 'cafeLevel');
  const shop = readInfrastructureLevel(arena, 'shopLevel');
  const screens = readInfrastructureLevel(arena, 'screensLevel');
  const parking = readInfrastructureLevel(arena, 'parkingLevel');
  const lighting = readInfrastructureLevel(arena, 'lightingLevel');

  const infrastructureMultiplier = 1 + (
    press + cafe + shop + screens + parking + lighting
  ) * 0.0005;

  const rankHome = numberOrFallback(match.homeRank, 8);
  const rankAway = numberOrFallback(match.awayRank, 8);
  const rankInterest = Math.max(0.90, Math.min(1.15, 1 + (16 - rankHome - rankAway) * 0.01));
  const resultInterest = scoreA === scoreB ? 1.00 : 1.02;
  const screenAttendanceBonus = 1 + screens * 0.0005;
  const parkingAttendanceBonus = 1 + parking * 0.0005;
  const lightingWeatherBonus = lighting > 0 ? 1 : 0.98;

  const rawAttendance = capacity * 0.60 * rankInterest * resultInterest *
    screenAttendanceBonus * parkingAttendanceBonus * lightingWeatherBonus;
  if (!Number.isFinite(rawAttendance) || rawAttendance < 0) {
    throw new Error('MATCH_ECONOMY_AMOUNT_INVALID');
  }
  const attendance = Math.max(0, Math.min(capacity, Math.floor(rawAttendance)));

  const ticketRevenue = safeRevenue(attendance * 15 * infrastructureMultiplier);
  const cafeRevenue = safeRevenue(attendance * (5 + cafe * 0.05) * infrastructureMultiplier);
  const shopRevenue = safeRevenue(attendance * (8 + shop * 0.08) * infrastructureMultiplier);
  const parkingRevenue = safeRevenue(attendance * (3 + parking * 0.03) * infrastructureMultiplier);
  const tvRevenue = safeRevenue(30000 * (1 + press * 0.0005) * (1 + screens * 0.0005));
  const totalRevenue = ticketRevenue + cafeRevenue + shopRevenue + parkingRevenue + tvRevenue;
  if (!Number.isSafeInteger(totalRevenue)) throw new Error('MATCH_ECONOMY_AMOUNT_INVALID');

  return {
    attendance,
    ticketRevenue,
    cafeRevenue,
    shopRevenue,
    parkingRevenue,
    tvRevenue,
    totalRevenue,
    attendanceRate: capacity > 0 ? attendance / capacity : 0,
    infrastructureMultiplier,
  };
}
