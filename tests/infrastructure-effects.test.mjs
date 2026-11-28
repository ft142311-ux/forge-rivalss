import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInfrastructureCostDiscount,
  getInfrastructureEffects,
} from '../src/app/lib/infrastructure-effects.ts';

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

test('press office and streaming center increase new fan group growth', () => {
  const effects = getInfrastructureEffects({ hq: { pressOfficeLevel: 2 }, academy: { streamingLevel: 4 } });
  assert.ok(Math.abs(effects.fanGrowthMultiplier - 1.04) < 1e-9);
});

test('academy scouting and youth capacity bonuses are derived from persisted levels', () => {
  const effects = getInfrastructureEffects({ academy: { scoutsLevel: 4, youthBootcampLevel: 7 } });
  assert.equal(effects.scoutTalentBonus, 5);
  assert.equal(effects.youthCapacity, 17);
});

test('infrastructure effect multipliers remain bounded for legacy high levels', () => {
  const effects = getInfrastructureEffects({
    hq: { financeLevel: 9999, adminLevel: 9999, pressOfficeLevel: 9999 },
    bootcamp: { bootcampLevel: 9999, tacticsHallLevel: 9999, researchLevel: 9999 },
    academy: { youthBootcampLevel: 9999 },
    medical: { physiotherapyLevel: 9999, labLevel: 9999 },
  });
  assert.equal(effects.constructionCostMultiplier, 0.8);
  assert.equal(effects.managerXpMultiplier, 1.2);
  assert.equal(effects.seniorTrainingMultiplier, 1.25);
  assert.equal(effects.youthTrainingMultiplier, 1.25);
  assert.equal(effects.tacticalStrengthMultiplier, 1.1);
  assert.equal(effects.injuryRiskMultiplier, 0.5);
  assert.equal(effects.healingSpeedMultiplier, 1.5);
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
  const [construction, training, match, simulation, trial, universal, fans, staff] = await Promise.all([
    readFile(new URL('../src/app/actions/infrastructure.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/gameplay.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/lib/youth-academy.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/lib/match-simulation.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/trial-match-resolver.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/foundation-advanced.ts', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/actions/foundation-staff.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(construction, /applyInfrastructureCostDiscount\(grossCost, p\)/);
  assert.match(training, /getInfrastructureEffects\(data\)/);
  assert.match(match, /getInfrastructureEffects\(profile\)/);
  assert.match(simulation, /tacticsBonus: getInfrastructureEffects\(data\)\.tacticalStrengthMultiplier/);
  assert.match(trial, /getInfrastructureEffects\(currentProfile\)\.managerXpMultiplier/);
  assert.match(universal, /getInfrastructureEffects\(homeData\)\.managerXpMultiplier/);
  assert.match(fans, /getInfrastructureEffects\(profileSnap\.exists/);
  assert.match(staff, /clubInfrastructureData\(data, profileSnap\.exists/);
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
