/**
 * Server-safe, deterministic effects granted by completed club infrastructure.
 * Construction levels are read from the persisted club profile; callers must
 * never accept these values from client input.
 */
import { staffBonuses } from '../../game/foundation/staff';

export function readInfrastructureLevel(section: unknown, key: string): number {
  if (section === undefined || section === null) return 0;
  if (typeof section !== 'object' || Array.isArray(section)) {
    throw new Error('INFRASTRUCTURE_LEVEL_INVALID');
  }
  const raw = (section as Record<string, unknown>)[key];
  if (raw === undefined || raw === null) return 0;
  if ((typeof raw !== 'number' && typeof raw !== 'string') ||
      (typeof raw === 'string' && raw.trim().length === 0)) {
    throw new Error('INFRASTRUCTURE_LEVEL_INVALID');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('INFRASTRUCTURE_LEVEL_INVALID');
  return Math.min(1000, value);
}

function capped(levelValue: number, perLevel: number, maximum: number) {
  return Math.min(maximum, levelValue * perLevel);
}

function resolveYouthCareerDepartureMultiplier(levelValue: number): number {
  return Math.max(0.25, 1 - capped(levelValue, 0.075, 0.75));
}

/**
 * Resolve only the Youth Club effect for the daily academy retention cycle.
 * Unrelated malformed facilities or staff records must not block payroll.
 * Invalid Youth Club state fails safe by disabling departures for that day.
 */
export function getYouthCareerDepartureMultiplier(profile: unknown): number {
  const data = profile && typeof profile === 'object' && !Array.isArray(profile)
    ? profile as Record<string, any>
    : {};
  try {
    return resolveYouthCareerDepartureMultiplier(
      readInfrastructureLevel(data.academy ?? {}, 'discoLevel'),
    );
  } catch {
    return 0;
  }
}

export type InfrastructureEffects = {
  constructionCostMultiplier: number;
  managerXpMultiplier: number;
  fanGrowthMultiplier: number;
  seniorTrainingMultiplier: number;
  youthTrainingMultiplier: number;
  unofficialTrainingMultiplier: number;
  tacticalStrengthMultiplier: number;
  postMatchFatigueRecovery: number;
  injuryRiskMultiplier: number;
  healingSpeedMultiplier: number;
  youthCapacity: number;
  youthCareerDepartureMultiplier: number;
  scoutTalentBonus: number;
};

/** Resolve every currently supported facility bonus from a manager profile. */
export function getInfrastructureEffects(profile: unknown): InfrastructureEffects {
  const data = profile && typeof profile === 'object' && !Array.isArray(profile)
    ? profile as Record<string, any>
    : {};
  const hq = data.hq ?? {};
  const bootcamp = data.bootcamp ?? {};
  const academy = data.academy ?? {};
  const medical = data.medical ?? {};
  const staff = staffBonuses(data.staff);

  const finance = readInfrastructureLevel(hq, 'financeLevel');
  const admin = readInfrastructureLevel(hq, 'adminLevel');
  const pressOffice = readInfrastructureLevel(hq, 'pressOfficeLevel');
  const streaming = readInfrastructureLevel(academy, 'streamingLevel');
  const mainBootcamp = readInfrastructureLevel(bootcamp, 'bootcampLevel');
  const tacticsHall = readInfrastructureLevel(bootcamp, 'tacticsHallLevel');
  const pool = readInfrastructureLevel(bootcamp, 'poolLevel');
  const research = readInfrastructureLevel(bootcamp, 'researchLevel');
  const youthBootcamp = readInfrastructureLevel(academy, 'youthBootcampLevel');
  const scouts = readInfrastructureLevel(academy, 'scoutsLevel');
  const youthClub = readInfrastructureLevel(academy, 'discoLevel');
  const physiotherapy = readInfrastructureLevel(medical, 'physiotherapyLevel');
  const massage = readInfrastructureLevel(medical, 'massageLevel');
  const psychiatrist = readInfrastructureLevel(medical, 'psychiatristLevel');
  const lab = readInfrastructureLevel(medical, 'labLevel');
  const psychologist = readInfrastructureLevel(medical, 'psychologistLevel');

  // Every bonus is deliberately bounded so high legacy levels cannot dominate the simulation.
  return {
    constructionCostMultiplier: Math.max(0.75, (1 - capped(finance, 0.01, 0.20)) * (1 - staff.economy)),
    managerXpMultiplier: 1 + capped(admin, 0.01, 0.20),
    fanGrowthMultiplier: 1 + capped(pressOffice, 0.01, 0.25) + capped(streaming, 0.005, 0.15),
    seniorTrainingMultiplier: Math.min(1.35, 1 + capped(mainBootcamp, 0.02, 0.25) + staff.training),
    youthTrainingMultiplier: Math.min(1.35, 1 + capped(youthBootcamp, 0.03, 0.25) + staff.youth),
    unofficialTrainingMultiplier: Math.min(1.55, 1 + capped(research, 0.025, 0.25) + capped(psychologist, 0.02, 0.20) + staff.training),
    tacticalStrengthMultiplier: Math.min(1.15, 1 + capped(tacticsHall, 0.005, 0.10) + staff.match),
    postMatchFatigueRecovery: capped(pool, 0.5, 10) + capped(massage, 1, 15) + capped(psychiatrist, 0.5, 10),
    injuryRiskMultiplier: Math.max(0.35, (1 - capped(physiotherapy, 0.04, 0.50)) * (1 - staff.injury)),
    healingSpeedMultiplier: Math.min(1.60, 1 + capped(lab, 0.05, 0.50) + staff.recovery),
    youthCapacity: 10 + readInfrastructureLevel(academy, 'youthBootcampLevel'),
    // Each Youth Club level reduces daily career-departure risk by 7.5%, capped at 75%.
    youthCareerDepartureMultiplier: resolveYouthCareerDepartureMultiplier(youthClub),
    scoutTalentBonus: Math.min(22, Number((capped(scouts, 1.25, 20) + staff.scouting * 10).toFixed(2))),
  };
}

export function applyInfrastructureCostDiscount(baseCost: number, profile: unknown): number {
  if (!Number.isSafeInteger(baseCost) || baseCost < 0) throw new Error('INFRASTRUCTURE_COST_INVALID');
  return Math.max(0, Math.round(baseCost * getInfrastructureEffects(profile).constructionCostMultiplier));
}
