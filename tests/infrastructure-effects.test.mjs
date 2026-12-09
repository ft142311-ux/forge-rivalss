import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInfrastructureCostDiscount,
  getInfrastructureEffects,
  getYouthCareerDepartureMultiplier,
} from '../src/app/lib/infrastructure-effects.ts';
import { calculateTeamStrength, createDeterministicBotSquad } from '../src/app/lib/match-simulation.ts';

test('headquarters finance department discounts construction costs with a hard cap', () => {
  assert.equal(applyInfrastructureCostDiscount(100_000, { hq: { financeLevel: 1 } }), 99_000);
  assert.equal(applyInfrastructureCostDiscount(100_000, { hq: { financeLevel: 1000 } }), 80_000);
  assert.equal(applyInfrastructureCostDiscount(100_000, {}), 100_000);
});

test('bootcamp and youth academy levels improve their own training systems', () => {
  const effects = getInfrastructureEffects({
    bootcamp: { bootcampLevel: 5, researchLevel: 4 },
    academy: { youthBootcampLevel: 5 },
    medical: { psychologistLevel: 2 },
  });
  assert.equal(effects.seniorTrainingMultiplier, 1.1);
  assert.equal(effects.youthTrainingMultiplier, 1.15);
  assert.ok(Math.abs(effects.unofficialTrainingMultiplier - 1.14) < 1e-9);
});

test('tactics hall and medical facilities produce match and recovery bonuses', () => {
  const effects = getInfrastructureEffects({
    bootcamp: { tacticsHallLevel: 10, poolLevel: 2 },
    medical: { massageLevel: 3, psychiatristLevel: 2, physiotherapyLevel: 5, labLevel: 4 },
  });
  assert.equal(effects.tacticalStrengthMultiplier, 1.05);
  assert.equal(effects.postMatchFatigueRecovery, 5);
  assert.equal(effects.injuryRiskMultiplier, 0.8);
  assert.equal(effects.healingSpeedMultiplier, 1.2);
});

test('hired staff bonuses feed training, match, scouting, medical and construction effects', () => {
  const staff = {
    coach: { id: 'coach-1', role: 'coach', salary: 1200 },
    analyst: { id: 'analyst-1', role: 'analyst', salary: 1300 },
    scout: { id: 'scout-1', role: 'scout', salary: 1100 },
    doctor: { id: 'doctor-1', role: 'doctor', salary: 1400 },
    financier: { id: 'financier-1', role: 'financier', salary: 1500 },
  };
  const effects = getInfrastructureEffects({ staff });
  assert.equal(effects.constructionCostMultiplier, 0.95);
  assert.equal(applyInfrastructureCostDiscount(100_000, { hq: { financeLevel: 1000 }, staff: { financier: staff.financier } }), 76_000);
  assert.equal(effects.seniorTrainingMultiplier, 1.08);
  assert.equal(effects.youthTrainingMultiplier, 1.08);
  assert.equal(effects.unofficialTrainingMultiplier, 1.08);
  assert.equal(effects.tacticalStrengthMultiplier, 1.025);
  assert.equal(effects.injuryRiskMultiplier, 0.88);
  assert.equal(effects.healingSpeedMultiplier, 1.1);
  assert.equal(effects.scoutTalentBonus, 1.5);
});

test('malformed staff payroll cannot silently grant infrastructure bonuses', () => {
  assert.throws(
    () => getInfrastructureEffects({ staff: { doctor: { id: 'doctor-1', role: 'doctor', salary: 0 } } }),
    /FOUNDATION_STAFF_INVALID/,
  );
});

test('staff management discloses the concrete bonus for every hired role', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../src/app/staff/page.tsx', import.meta.url), 'utf8');
  for (const effect of ['+8% training', '+1.5% match strength', '+10% scouting', '−12% injury risk', '−5% construction costs']) {
    assert.ok(page.includes(effect), `missing staff effect: ${effect}`);
  }
});

test('combined tactics hall and staff match bonuses reach the match model', () => {
  const staff = {
    coach: { id: 'coach-match', role: 'coach', salary: 1200 },
    analyst: { id: 'analyst-match', role: 'analyst', salary: 1300 },
  };
  const effects = getInfrastructureEffects({ bootcamp: { tacticsHallLevel: 1000 }, staff });
  assert.equal(effects.tacticalStrengthMultiplier, 1.125);
  const players = createDeterministicBotSquad('staff-match-bonus', 50);
  const baseline = calculateTeamStrength({ name: 'Beta', players, tacticsBonus: 0.10 }).strength;
  const combined = calculateTeamStrength({ name: 'Beta', players, tacticsBonus: effects.tacticalStrengthMultiplier - 1 }).strength;
  assert.ok(combined > baseline);
});

test('press office and streaming center increase new fan group growth', () => {
  const effects = getInfrastructureEffects({ hq: { pressOfficeLevel: 2 }, academy: { streamingLevel: 4 } });
  assert.ok(Math.abs(effects.fanGrowthMultiplier - 1.04) < 1e-9);
});

test('academy scouting, capacity and Youth Club retention bonuses are derived from persisted levels', () => {
  const effects = getInfrastructureEffects({ academy: { scoutsLevel: 4, youthBootcampLevel: 7, discoLevel: 1 } });
  assert.equal(effects.scoutTalentBonus, 5);
  assert.equal(effects.youthCapacity, 17);
  assert.equal(effects.youthCareerDepartureMultiplier, 0.925);
  assert.equal(getInfrastructureEffects({ academy: { discoLevel: 10 } }).youthCareerDepartureMultiplier, 0.25);
});

test('infrastructure effect multipliers remain bounded for legacy high levels', () => {
  const effects = getInfrastructureEffects({
    hq: { financeLevel: 9999, adminLevel: 9999, pressOfficeLevel: 9999 },
    bootcamp: { bootcampLevel: 9999, tacticsHallLevel: 9999, researchLevel: 9999 },
    academy: { youthBootcampLevel: 9999, discoLevel: 9999 },
    medical: { physiotherapyLevel: 9999, labLevel: 9999 },
  });
  assert.equal(effects.constructionCostMultiplier, 0.8);
  assert.equal(effects.managerXpMultiplier, 1.2);
  assert.equal(effects.seniorTrainingMultiplier, 1.25);
  assert.equal(effects.youthTrainingMultiplier, 1.25);
  assert.equal(effects.tacticalStrengthMultiplier, 1.1);
  assert.equal(effects.injuryRiskMultiplier, 0.5);
  assert.equal(effects.healingSpeedMultiplier, 1.5);
  assert.equal(effects.youthCareerDepartureMultiplier, 0.25);
});

test('invalid infrastructure levels fail closed rather than granting bonuses', () => {
  assert.throws(
    () => getInfrastructureEffects({ medical: { massageLevel: -1 } }),
    /INFRASTRUCTURE_LEVEL_INVALID/,
  );
  assert.throws(
    () => applyInfrastructureCostDiscount(10.5, {}),
    /INFRASTRUCTURE_COST_INVALID/,
  );
});

test('server gameplay paths consume the canonical infrastructure effects', async () => {
  const { readFile } = await import('node:fs/promises');
  const [construction, training, match, simulation, trial, universal, fans, staff, autonomous] = await Promise.all([
    readFile(new URL('../src/app/actions/infrastructure.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/gameplay.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/lib/youth-academy.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/lib/match-simulation.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/trial-match-resolver.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/foundation-advanced.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/foundation-staff.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(construction, /getInfrastructureConstructionQuote\(section, id, sectionState\[id\], p\)/);
  assert.match(construction, /applyInfrastructureCostDiscount\(quote\.cost, p\)/);
  assert.match(training, /getInfrastructureEffects\(data\)/);
  assert.match(match, /getInfrastructureEffects\(profile\)/);
  assert.match(simulation, /tacticsBonus: getInfrastructureEffects\(data\)\.tacticalStrengthMultiplier/);
  assert.match(trial, /getInfrastructureEffects\(currentProfile\)\.managerXpMultiplier/);
  assert.match(universal, /getInfrastructureEffects\(homeData\)\.managerXpMultiplier/);
  assert.match(fans, /getInfrastructureEffects\(data\)/);
  assert.match(fans, /readArenaAttendanceState\(data\)/);
  assert.match(fans, /applyArenaAttendanceFacilities\(baseAttendance, arenaAttendance\)/);
  assert.match(staff, /clubInfrastructureData\(data, profileSnap\.exists/);
  assert.match(autonomous, /getInfrastructureEffects\(clubData\)/);
  assert.match(autonomous, /minutes \* trainingMultiplier/);
  assert.match(autonomous, /postMatchFatigueRecovery/);
  assert.match(autonomous, /resolveMatchInjury\(nextPlayer/);
  assert.match(autonomous, /injuryRiskMultiplier: infrastructure\.injuryRiskMultiplier/);
  assert.match(autonomous, /healingSpeedMultiplier: infrastructure\.healingSpeedMultiplier/);
});


test('infrastructure level parsing rejects blank strings, malformed values and invalid sections', () => {
  for (const value of ['', ' ', true, {}, [], -1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => getInfrastructureEffects({ hq: { financeLevel: value } }),
      /INFRASTRUCTURE_LEVEL_INVALID/,
      String(value),
    );
  }
  for (const hq of ['not-an-object', [], true, 0]) {
    assert.throws(
      () => getInfrastructureEffects({ hq }),
      /INFRASTRUCTURE_LEVEL_INVALID/,
    );
  }
});

test('infrastructure level parsing keeps the shared legacy ceiling', () => {
  const effects = getInfrastructureEffects({ hq: { financeLevel: 9999 } });
  assert.equal(effects.constructionCostMultiplier, 0.8);
});

test('physiotherapy and the doctor staff bonus stack within injury and healing caps', () => {
  const doctor = { id: 'doctor-stack', role: 'doctor', salary: 1400 };
  const effects = getInfrastructureEffects({
    medical: { physiotherapyLevel: 1000, labLevel: 1000 },
    staff: { doctor },
  });
  assert.equal(effects.injuryRiskMultiplier, 0.44);
  assert.equal(effects.healingSpeedMultiplier, 1.6);
});

test('Youth Club retention reads only its own persisted level and fails safe on corrupt academy state', () => {
  assert.equal(
    getYouthCareerDepartureMultiplier({
      academy: { discoLevel: 2 },
      hq: { financeLevel: -1 },
      staff: { doctor: { id: 'legacy-doctor', role: 'doctor', salary: 0 } },
    }),
    0.85,
  );
  assert.equal(getYouthCareerDepartureMultiplier({ academy: { discoLevel: -1 } }), 0);
  assert.equal(getYouthCareerDepartureMultiplier({}), 1);
});


test('all infrastructure pages disclose the implemented facility bonus values in both languages', async () => {
  const { readFile } = await import('node:fs/promises');
  const pages = Object.fromEntries(await Promise.all([
    ['hq', 'src/app/training/hq/page.tsx'],
    ['arena', 'src/app/training/arena/page.tsx'],
    ['bootcamp', 'src/app/training/bootcamp/page.tsx'],
    ['academy', 'src/app/training/academy/page.tsx'],
    ['medical', 'src/app/training/medical/page.tsx'],
  ].map(async ([key, path]) => [key, await readFile(new URL('../' + path, import.meta.url), 'utf8')])));
  const expected = {
    hq: ['1% per level', '20%', '1% manager XP', 'минимум 2 сотрудника', 'до 25%'],
    arena: ['0.05%', '0.08 credits', '0.03 credits', '2% attendance reduction', '0,05%'],
    bootcamp: ['2% per level', '0.5% per level', '0.5 post-match fatigue recovery', '2.5% per level', '0,5 к восстановлению усталости'],
    academy: ['3% youth training', '0.5% per level', '1.25 talent bonus', 'up to +20', '7.5%'],
    medical: ['4% per level', '1 post-match fatigue recovery', '0.5 post-match fatigue recovery', '5% per level', '2% per level'],
  };
  for (const [section, snippets] of Object.entries(expected)) {
    for (const snippet of snippets) {
      assert.ok(pages[section].includes(snippet), section + ' is missing displayed effect: ' + snippet);
    }
  }
});

test('all infrastructure upgrade descriptions disclose their implemented gameplay values', async () => {
  const { readFile } = await import('node:fs/promises');
  const pages = await Promise.all([
    readFile(new URL('../src/app/training/hq/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/training/arena/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/training/bootcamp/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/training/academy/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/training/medical/page.tsx', import.meta.url), 'utf8'),
  ]);
  const [hq, arena, bootcamp, academy, medical] = pages;
  for (const phrase of [
    '1% per level', 'capped at 20%', 'max 25%', '1% manager XP',
  ]) assert.ok(hq.includes(phrase), `headquarters description missing: ${phrase}`);
  for (const phrase of [
    '0.05 credits per attendee', '0.08 credits per attendee', '0.05% per level',
    '0.03 credits per visitor', 'Removes the flat 2% attendance reduction from level 1',
  ]) assert.ok(arena.includes(phrase), `arena description missing: ${phrase}`);
  for (const phrase of [
    '2% per level', '0.5% per level', '0.5 post-match fatigue recovery',
    '2.5% per level',
  ]) assert.ok(bootcamp.includes(phrase), `bootcamp description missing: ${phrase}`);
  for (const phrase of [
    'one academy slot', '3% youth training', '0.5% per level',
    '1.25 talent bonus per level',
  ]) assert.ok(academy.includes(phrase), `academy description missing: ${phrase}`);
  for (const phrase of [
    '4% per level', '1 post-match fatigue recovery', '0.5 post-match fatigue recovery',
    '5% per level', '2% per level',
  ]) assert.ok(medical.includes(phrase), `medical description missing: ${phrase}`);
});

test('infrastructure currency balances fail closed for malformed or unsafe values', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/app/actions/infrastructure.ts', import.meta.url), 'utf8');
  assert.match(source, /function readCurrencyBalance\(value: unknown\): number/);
  assert.match(source, /typeof value !== 'number' && typeof value !== 'string'/);
  assert.match(source, /typeof value === 'string' && value\.trim\(\)\.length === 0/);
  assert.match(source, /!Number\.isSafeInteger\(balance\) \|\| balance < 0/);
  assert.match(source, /const credits = readCurrencyBalance\(p\.credits\);/);
  assert.match(source, /const crystals = readCurrencyBalance\(p\.crystals\);/);
  assert.equal((source.match(/readCurrencyBalance\(p\.credits\)/g) || []).length, 2);
  assert.equal((source.match(/readCurrencyBalance\(p\.crystals\)/g) || []).length, 1);
  for (const action of ['startConstructionAction', 'startCapacityExpansionAction', 'accelerateConstructionAction']) {
    const start = source.indexOf(`export async function ${action}`);
    const next = source.indexOf('export async function ', start + 1);
    const body = source.slice(start, next < 0 ? source.length : next);
    assert.match(body, /readCurrencyBalance\(p\.(?:credits|crystals)\)/, `${action} must validate its balance`);
  }
});
