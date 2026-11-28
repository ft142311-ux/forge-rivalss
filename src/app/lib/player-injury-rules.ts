import { hash32 } from './hash-utils';

const HOUR_MS = 60 * 60 * 1000;
const UINT32_RANGE = 0x1_0000_0000;

export type PlayerInjurySeverity = 'minor' | 'moderate' | 'major';

export type MatchInjuryContext = {
  matchId: string;
  matchType: string;
  minutesPlayed: number;
  injuryRiskMultiplier?: number;
  healingSpeedMultiplier?: number;
  tactics?: Record<string, unknown>;
  nowMs?: number;
};

function finiteNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, finiteNumber(value, fallback)));
}

/** Supports ISO strings, epoch milliseconds, Dates and Firestore Timestamp-like values. */
export function resolveInjuryTimestampMs(value: unknown): number | null {
  try {
    const resolved = value && typeof (value as any).toMillis === 'function'
      ? (value as any).toMillis()
      : value instanceof Date
        ? value.getTime()
        : typeof value === 'number'
          ? value
          : typeof value === 'string'
            ? Date.parse(value)
            : Number.NaN;
    return Number.isFinite(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

/** An invalid/missing deadline on a flagged legacy injury fails closed. */
export function isPlayerInjuredAt(player: any, nowMs = Date.now()): boolean {
  if (!player || typeof player !== 'object') return false;
  const untilMs = resolveInjuryTimestampMs(player.injuredUntil);
  if (untilMs !== null) return untilMs > nowMs;
  return player.isInjured === true;
}

/** Clears elapsed injuries and repairs the active flag when a future deadline exists. */
export function normalizePlayerInjuryState(player: any, nowMs = Date.now()): any {
  if (!player || typeof player !== 'object' || Array.isArray(player)) return player;
  const untilMs = resolveInjuryTimestampMs(player.injuredUntil);
  if (untilMs !== null && untilMs <= nowMs && player.isInjured === true) {
    return {
      ...player,
      isInjured: false,
      injuredUntil: null,
      injuredAt: null,
      injuryId: null,
      injurySeverity: null,
      injuryType: null,
      injuryTreatedAt: null,
      lastInjuryHealedAt: new Date(nowMs).toISOString(),
    };
  }
  if (untilMs !== null && untilMs > nowMs && player.isInjured !== true) {
    return { ...player, isInjured: true };
  }
  return player;
}

/** Remove injured players from every match type; elapsed injuries are available again. */
export function filterPlayersAvailableForMatch<T extends Record<string, any>>(
  players: T[],
  nowMs = Date.now(),
): T[] {
  if (!Array.isArray(players)) return [];
  return players.filter(player => !isPlayerInjuredAt(player, nowMs));
}

/** Deterministic risk: fatigue and aggressive match plans raise risk; medical facilities lower it. */
export function calculateMatchInjuryRisk(player: any, context: MatchInjuryContext): number {
  const nowMs = context.nowMs ?? Date.now();
  const matchId = typeof context.matchId === 'string' ? context.matchId.trim() : '';
  const playerId = typeof player?.id === 'string' ? player.id.trim() : '';
  const minutes = bounded(context.minutesPlayed, 0, 0, 120);
  if (!matchId || !playerId || minutes < 15 || isPlayerInjuredAt(player, nowMs)) return 0;

  // In this game fatigue is remaining energy: 100 is fresh, 0 is exhausted.
  const energy = bounded(player.fatigue ?? player.energy, 100, 0, 100);
  const physical = bounded(player.physical, 50, 0, 100);
  const resilience = bounded(player.resilience, 50, 0, 100);
  const fatigueDebt = (100 - energy) / 100;
  const tactics = context.tactics || {};
  const aggression = String(tactics.aggression ?? tactics.risk ?? '').toLowerCase();
  const pressing = String(tactics.pressing ?? '').toLowerCase();
  const aggressionRisk = aggression === 'high' || aggression === 'aggressive'
    ? 0.005
    : aggression === 'medium' || aggression === 'balanced'
      ? 0.0015
      : 0;
  const pressingRisk = pressing === 'high' ? 0.003 : pressing === 'medium' ? 0.001 : 0;
  const conditioningFactor = bounded(1 - ((physical + resilience) / 200) * 0.35, 0.55, 0.55, 1);
  const minutesFactor = 0.65 + (minutes / 120) * 0.55;
  const matchType = String(context.matchType || '').toLowerCase();
  const matchTypeFactor = ['friendly', 'trial', 'training'].includes(matchType) ? 0.65 : 1;
  const infrastructureFactor = bounded(context.injuryRiskMultiplier, 1, 0.5, 1);

  const rawRisk = (
    0.004
    + fatigueDebt * 0.028
    + (Math.max(0, minutes - 60) / 60) * 0.004
    + aggressionRisk
    + pressingRisk
  ) * minutesFactor * conditioningFactor * matchTypeFactor * infrastructureFactor;

  return bounded(rawRisk, 0, 0, 0.08);
}

/** Returns a stable injury patch or null. It never uses Math.random or client-provided state. */
export function resolveMatchInjury(player: any, context: MatchInjuryContext): Record<string, unknown> | null {
  const risk = calculateMatchInjuryRisk(player, context);
  if (risk <= 0) return null;

  const matchId = context.matchId.trim();
  const playerId = String(player.id);
  const injuryRoll = hash32(`${matchId}:${playerId}:injury`) / UINT32_RANGE;
  if (injuryRoll >= risk) return null;

  const severityRoll = hash32(`${matchId}:${playerId}:injury-severity`) / UINT32_RANGE;
  const severity: PlayerInjurySeverity = severityRoll < 0.78
    ? 'minor'
    : severityRoll < 0.96
      ? 'moderate'
      : 'major';
  const durationRange: Record<PlayerInjurySeverity, [number, number]> = {
    minor: [12, 24],
    moderate: [24, 48],
    major: [48, 96],
  };
  const durationRoll = hash32(`${matchId}:${playerId}:injury-duration`) / UINT32_RANGE;
  const [minimumHours, maximumHours] = durationRange[severity];
  const baseDurationHours = minimumHours + durationRoll * (maximumHours - minimumHours);
  const healingSpeed = bounded(context.healingSpeedMultiplier, 1, 1, 1.5);
  const nowMs = context.nowMs ?? Date.now();
  const durationMs = Math.max(6 * HOUR_MS, Math.round((baseDurationHours * HOUR_MS) / healingSpeed));
  const injuryTypes = ['muscle-strain', 'wrist-strain', 'back-strain', 'eye-strain'];
  const injuryType = injuryTypes[hash32(`${matchId}:${playerId}:injury-type`) % injuryTypes.length];

  return {
    isInjured: true,
    injuryId: `${matchId}:${playerId}`,
    injuryType,
    injurySeverity: severity,
    injuryTreatedAt: null,
    injuredAt: new Date(nowMs).toISOString(),
    injuredUntil: new Date(nowMs + durationMs).toISOString(),
  };
}

/** Apply one paid medical procedure to either the senior or youth roster. */
export function applyPlayerInjuryTreatmentToRosters(
  ownedPlayers: any[],
  youthAcademyPlayers: any[],
  playerId: string,
  nowMs = Date.now(),
  healingSpeedMultiplier = 1,
) {
  if (typeof playerId !== 'string' || !playerId.trim() || playerId.length > 128) {
    throw new Error('INVALID_PLAYER_ID');
  }
  if (!Number.isFinite(nowMs) || nowMs <= 0) throw new Error('INVALID_INJURY_TREATMENT_TIME');

  const owned = Array.isArray(ownedPlayers) ? ownedPlayers : [];
  const youth = Array.isArray(youthAcademyPlayers) ? youthAcademyPlayers : [];
  const ownedIndexes = owned.map((player, index) => player?.id === playerId ? index : -1).filter(index => index >= 0);
  const youthIndexes = youth.map((player, index) => player?.id === playerId ? index : -1).filter(index => index >= 0);
  if (ownedIndexes.length + youthIndexes.length !== 1) {
    throw new Error(ownedIndexes.length + youthIndexes.length > 1 ? 'PLAYER_OWNERSHIP_AMBIGUOUS' : 'PLAYER_NOT_OWNED');
  }

  const isYouth = youthIndexes.length === 1;
  const index = isYouth ? youthIndexes[0] : ownedIndexes[0];
  const source = isYouth ? youth : owned;
  const player = source[index];
  if (!isPlayerInjuredAt(player, nowMs)) throw new Error('PLAYER_NOT_INJURED');
  if (player.injuryTreatedAt) throw new Error('PLAYER_INJURY_ALREADY_TREATED');

  const untilMs = resolveInjuryTimestampMs(player.injuredUntil);
  const nowIso = new Date(nowMs).toISOString();
  const healingSpeed = bounded(healingSpeedMultiplier, 1, 1, 1.5);
  const remainingMs = untilMs === null ? 0 : Math.max(0, untilMs - nowMs);
  const reducedRemainingMs = Math.floor(remainingMs * (0.75 / healingSpeed));
  const healed = untilMs === null || reducedRemainingMs <= 30 * 60 * 1000;

  const updatedPlayer = healed
    ? {
        ...player,
        isInjured: false,
        injuredUntil: null,
        injuredAt: null,
        injuryId: null,
        injuryType: null,
        injurySeverity: null,
        injuryTreatedAt: null,
        lastInjuryTreatmentAt: nowIso,
        lastInjuryHealedAt: nowIso,
      }
    : {
        ...player,
        isInjured: true,
        injuredUntil: new Date(nowMs + reducedRemainingMs).toISOString(),
        injuryTreatedAt: nowIso,
        lastInjuryTreatmentAt: nowIso,
      };

  const updatedRoster = [...source];
  updatedRoster[index] = updatedPlayer;
  return {
    ownedPlayers: isYouth ? owned : updatedRoster,
    youthAcademyPlayers: isYouth ? updatedRoster : youth,
    healed,
    injuredUntil: healed ? null : updatedPlayer.injuredUntil,
    minutesSaved: Math.max(0, Math.floor((remainingMs - reducedRemainingMs) / 60_000)),
  };
}
