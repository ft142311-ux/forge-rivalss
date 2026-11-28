/**
 * Server-safe, deterministic effects granted by completed club infrastructure.
 * Construction levels are read from the persisted club profile; callers must
 * never accept these values from client input.
 */
function level(section: unknown, key: string): number {
  if (!section || typeof section !== 'object' || Array.isArray(section)) return 0;
  const raw = (section as Record<string, unknown>)[key];
  if (raw === undefined || raw === null) return 0;
  const value = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('INFRASTRUCTURE_LEVEL_INVALID');
  return Math.min(1000, value);
}

function capped(levelValue: number, perLevel: number, maximum: number) {
  return Math.min(maximum, levelValue * perLevel);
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
  scoutTalentBonus: number;
};

/** Resolve every currently supported facility bonus from a manager profile. */
export function getInfrastructureEffects(profile: unknown): InfrastructureEffects {
  const data = profile && typeof profile === 'object' && !Array.isArray(profile)
    ? profile as Record<string, any>
    : {};
  const arena = data.arena || {};
  const hq = data.hq || {};
  const bootcamp = data.bootcamp || {};
  const academy = data.academy || {};
  const medical = data.medical || {};

  const finance = level(hq, 'financeLevel');
  const admin = level(hq, 'adminLevel');
  const pressOffice = level(hq, 'pressOfficeLevel');
  const streaming = level(academy, 'streamingLevel');
  const mainBootcamp = level(bootcamp, 'bootcampLevel');
  const tacticsHall = level(bootcamp, 'tacticsHallLevel');
  const pool = level(bootcamp, 'poolLevel');
  const research = level(bootcamp, 'researchLevel');
  const youthBootcamp = level(academy, 'youthBootcampLevel');
  const scouts = level(academy, 'scoutsLevel');
  const physiotherapy = level(medical, 'physiotherapyLevel');
  const massage = level(medical, 'massageLevel');
  const psychiatrist = level(medical, 'psychiatristLevel');
  const lab = level(medical, 'labLevel');
  const psychologist = level(medical, 'psychologistLevel');

  // Every bonus is deliberately bounded so high legacy levels cannot dominate the simulation.
  return {
    constructionCostMultiplier: Math.max(0.80, 1 - capped(finance, 0.01, 0.20)),
    managerXpMultiplier: 1 + capped(admin, 0.01, 0.20),
    fanGrowthMultiplier: 1 + capped(pressOffice, 0.01, 0.25) + capped(streaming, 0.005, 0.15),
    seniorTrainingMultiplier: 1 + capped(mainBootcamp, 0.02, 0.25),
    youthTrainingMultiplier: 1 + capped(youthBootcamp, 0.03, 0.25),
    unofficialTrainingMultiplier: 1 + capped(research, 0.025, 0.25) + capped(psychologist, 0.02, 0.20),
    tacticalStrengthMultiplier: 1 + capped(tacticsHall, 0.005, 0.10),
    postMatchFatigueRecovery: capped(pool, 0.5, 10) + capped(massage, 1, 15) + capped(psychiatrist, 0.5, 10),
    injuryRiskMultiplier: Math.max(0.50, 1 - capped(physiotherapy, 0.04, 0.50)),
    healingSpeedMultiplier: 1 + capped(lab, 0.05, 0.50),
    youthCapacity: 10 + level(academy, 'youthBootcampLevel'),
    scoutTalentBonus: capped(scouts, 1.25, 20),
  };
}

export function applyInfrastructureCostDiscount(baseCost: number, profile: unknown): number {
  if (!Number.isSafeInteger(baseCost) || baseCost < 0) throw new Error('INFRASTRUCTURE_COST_INVALID');
  return Math.max(0, Math.round(baseCost * getInfrastructureEffects(profile).constructionCostMultiplier));
}
