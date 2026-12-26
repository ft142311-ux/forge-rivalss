import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMatchEconomyFromProfile } from '../src/app/lib/match-economy-rules.ts';

test('match economy preserves the 5,000-seat baseline and legacy 3,000-seat arenas', () => {
  const baseline = calculateMatchEconomyFromProfile({}, { homeRank: 8, awayRank: 8 }, 1, 1);
  assert.equal(baseline.attendance, 2940);
  assert.equal(baseline.totalRevenue, 121140);

  const legacy = calculateMatchEconomyFromProfile({ arena: { capacity: 3000 } }, {}, 1, 1);
  assert.equal(legacy.attendance, 1764);
  assert.ok(legacy.totalRevenue > 0);
});

test('each arena facility contributes to the established match attendance and revenue model', () => {
  const economy = calculateMatchEconomyFromProfile({
    arena: {
      capacity: 5000,
      pressCenterLevel: 1,
      cafeLevel: 1,
      shopLevel: 1,
      screensLevel: 1,
      parkingLevel: 1,
      lightingLevel: 1,
    },
  }, { homeRank: 8, awayRank: 8 }, 1, 1);

  assert.equal(economy.attendance, 3003);
  assert.ok(economy.ticketRevenue > 44100);
  assert.ok(economy.cafeRevenue > 14700);
  assert.ok(economy.shopRevenue > 23520);
  assert.ok(economy.parkingRevenue > 8820);
  assert.ok(economy.tvRevenue > 30000);
  assert.ok(economy.totalRevenue > 121140);
});

test('arena facility levels reject malformed, fractional, negative and unsafe values', () => {
  for (const value of ['', ' ', true, {}, [], -1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => calculateMatchEconomyFromProfile({ arena: { cafeLevel: value } }, {}, 1, 1),
      /INFRASTRUCTURE_LEVEL_INVALID/,
      String(value),
    );
  }
});

test('extreme legacy arena levels are capped by the shared infrastructure parser', () => {
  const maxLevels = {
    arena: {
      capacity: 5000,
      pressCenterLevel: 1000,
      cafeLevel: 1000,
      shopLevel: 1000,
      screensLevel: 1000,
      parkingLevel: 1000,
      lightingLevel: 1000,
    },
  };
  const legacyLevels = {
    arena: {
      ...maxLevels.arena,
      pressCenterLevel: 999999,
      cafeLevel: 999999,
      shopLevel: 999999,
      screensLevel: 999999,
      parkingLevel: 999999,
      lightingLevel: 999999,
    },
  };
  const capped = calculateMatchEconomyFromProfile(maxLevels, {}, 2, 1);
  const legacy = calculateMatchEconomyFromProfile(legacyLevels, {}, 2, 1);
  assert.deepEqual(legacy, capped);
  assert.ok(Number.isSafeInteger(legacy.totalRevenue));
  assert.ok(legacy.attendance <= 5000);
});

test('invalid arena capacities and match scores fail closed before revenue is calculated', () => {
  for (const capacity of ['', ' ', true, {}, [], 2999, -1, 1.5, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => calculateMatchEconomyFromProfile({ arena: { capacity } }, {}, 1, 1),
      /INVALID_ARENA_CAPACITY/,
      String(capacity),
    );
  }
  assert.throws(() => calculateMatchEconomyFromProfile({}, {}, -1, 1), /INVALID_MATCH_SCORE/);
  assert.throws(() => calculateMatchEconomyFromProfile({}, {}, 1, 1.5), /INVALID_MATCH_SCORE/);
  assert.throws(() => calculateMatchEconomyFromProfile({}, {}, Number.NaN, 1), /INVALID_MATCH_SCORE/);
});

test('unbounded capacity cannot create an unsafe match-revenue amount', () => {
  assert.throws(
    () => calculateMatchEconomyFromProfile({ arena: { capacity: Number.MAX_SAFE_INTEGER } }, {}, 1, 1),
    /MATCH_ECONOMY_AMOUNT_INVALID/,
  );
});
