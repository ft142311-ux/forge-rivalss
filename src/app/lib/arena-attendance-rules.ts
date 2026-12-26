import { ARENA_BASE_CAPACITY, ARENA_MIN_SUPPORTED_CAPACITY } from './arena-expansion';
import { readInfrastructureLevel } from './infrastructure-effects';

export type ArenaAttendanceState = {
  capacity: number;
  screens: number;
  parking: number;
  lighting: number;
  multiplier: number;
};

function asRecord(value: unknown, errorCode: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(errorCode);
  return value as Record<string, unknown>;
}

/** Read the canonical arena capacity and the facilities that affect attendance. */
export function readArenaAttendanceState(profile: unknown): ArenaAttendanceState {
  const data = asRecord(profile, 'INVALID_ARENA_STATE');
  const arena = asRecord(data.arena, 'INVALID_ARENA_STATE');
  const rawCapacity = arena.capacity;
  let capacity = ARENA_BASE_CAPACITY;
  if (rawCapacity !== undefined && rawCapacity !== null) {
    if ((typeof rawCapacity !== 'number' && typeof rawCapacity !== 'string') ||
        (typeof rawCapacity === 'string' && rawCapacity.trim().length === 0)) {
      throw new Error('INVALID_ARENA_CAPACITY');
    }
    capacity = Number(rawCapacity);
    if (!Number.isSafeInteger(capacity) || capacity < ARENA_MIN_SUPPORTED_CAPACITY) {
      throw new Error('INVALID_ARENA_CAPACITY');
    }
  }

  const screens = readInfrastructureLevel(arena, 'screensLevel');
  const parking = readInfrastructureLevel(arena, 'parkingLevel');
  const lighting = readInfrastructureLevel(arena, 'lightingLevel');
  const multiplier = (1 + screens * 0.0005) *
    (1 + parking * 0.0005) *
    (lighting > 0 ? 1 : 0.98);
  if (!Number.isFinite(multiplier) || multiplier <= 0) {
    throw new Error('INVALID_ARENA_ATTENDANCE');
  }

  return { capacity, screens, parking, lighting, multiplier };
}

/** Apply the same screen, parking and lighting bonuses used by match economy. */
export function applyArenaAttendanceFacilities(
  baseAttendance: number,
  arena: ArenaAttendanceState,
): number {
  if (!Number.isSafeInteger(baseAttendance) || baseAttendance < 0 ||
      !arena || !Number.isSafeInteger(arena.capacity) || arena.capacity < ARENA_MIN_SUPPORTED_CAPACITY ||
      !Number.isFinite(arena.multiplier) || arena.multiplier <= 0) {
    throw new Error('INVALID_ARENA_ATTENDANCE');
  }
  const adjusted = Math.floor(baseAttendance * arena.multiplier);
  if (!Number.isSafeInteger(adjusted) || adjusted < 0) {
    throw new Error('INVALID_ARENA_ATTENDANCE');
  }
  return Math.min(arena.capacity, adjusted);
}
