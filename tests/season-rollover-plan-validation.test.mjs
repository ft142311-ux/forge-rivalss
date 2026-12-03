import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCarryForwardGroups,
  buildPromotionRelegationGroups,
  expectedRolloverGroups,
  validateRolloverPlan,
} from '../src/app/actions/season-rollover-plan.ts';

function groups() {
  return Object.fromEntries(expectedRolloverGroups().map((key, groupIndex) => [
    key,
    Array.from({ length: 8 }, (_, index) => ({
      id: `club-${groupIndex * 8 + index + 1}`,
      rank: index + 1,
    })),
  ]));
}

function plan(overrides = {}) {
  return {
    ready: true,
    sourceSeason: 1,
    targetSeason: 2,
    groups: groups(),
    ...overrides,
  };
}

test('rollover plan accepts canonical numeric season metadata and integer ranks', () => {
  assert.deepEqual(validateRolloverPlan(plan(), 1, 2), { valid: true });
});

test('rollover plan rejects string-coercible source and target seasons', () => {
  assert.equal(validateRolloverPlan(plan({ sourceSeason: '1' }), 1, 2).valid, false);
  assert.equal(validateRolloverPlan(plan({ targetSeason: '2' }), 1, 2).valid, false);
});

test('rollover plan rejects string-coercible team ranks', () => {
  const snapshot = groups();
  snapshot['D1-G1'][0].rank = '1';
  assert.equal(validateRolloverPlan(plan({ groups: snapshot }), 1, 2).valid, false);
});

test('rollover plan rejects rows whose ranks are unique but not in canonical order', () => {
  const snapshot = groups();
  [snapshot['D1-G1'][0].rank, snapshot['D1-G1'][1].rank] = [
    snapshot['D1-G1'][1].rank,
    snapshot['D1-G1'][0].rank,
  ];
  assert.equal(validateRolloverPlan(plan({ groups: snapshot }), 1, 2).valid, false);
});

test('rollover plan rejects non-string, blank, and padded team identifiers', () => {
  for (const id of [1, '', '   ', null, ' club-1 ']) {
    const snapshot = groups();
    snapshot['D1-G1'][0].id = id;
    assert.equal(validateRolloverPlan(plan({ groups: snapshot }), 1, 2).valid, false);
  }
});

test('carry-forward groups reject coercible ranks and identifiers', () => {
  const stringRank = groups();
  stringRank['D1-G1'][0].rank = '1';
  assert.equal(buildCarryForwardGroups(stringRank).ready, false);

  const numericId = groups();
  numericId['D1-G1'][0].id = 1;
  assert.equal(buildCarryForwardGroups(numericId).ready, false);

  const paddedId = groups();
  paddedId['D1-G1'][0].id = ' club-1 ';
  assert.equal(buildCarryForwardGroups(paddedId).ready, false);
});

test('carry-forward groups reject extra source groups before accepting the canonical pyramid', () => {
  const snapshot = groups();
  snapshot['D5-G1'] = [{ id: 'outsider', rank: 1 }];
  const result = buildCarryForwardGroups(snapshot);
  assert.equal(result.ready, false);
  if (!result.ready) {
    assert.equal(result.reason, 'CARRY_FORWARD_UNEXPECTED_GROUP');
    assert.equal(result.group, 'D5-G1');
  }
});

test('carry-forward groups preserve a complete canonical 120-team pyramid', () => {
  const result = buildCarryForwardGroups(groups());
  assert.equal(result.ready, true);
  if (result.ready) {
    assert.equal(Object.keys(result.groups).length, 15);
    assert.equal(Object.values(result.groups).reduce((sum, rows) => sum + rows.length, 0), 120);
  }
});

function standings() {
  return Object.fromEntries(expectedRolloverGroups().map((key, groupIndex) => [
    key,
    Array.from({ length: 8 }, (_, index) => ({
      id: `club-${groupIndex * 8 + index + 1}`,
      rank: index + 1,
      points: 24 - index,
    })),
  ]));
}

test('promotion and relegation rejects malformed or duplicate source team identifiers', () => {
  const numericId = standings();
  numericId['D1-G1'][0].id = 1;
  assert.equal(buildPromotionRelegationGroups(numericId).ready, false);

  const duplicateId = standings();
  duplicateId['D4-G8'][7].id = duplicateId['D1-G1'][0].id;
  assert.equal(buildPromotionRelegationGroups(duplicateId).ready, false);
});

test('promotion and relegation preserves a complete 120-team pyramid with canonical IDs', () => {
  const result = buildPromotionRelegationGroups(standings());
  assert.equal(result.ready, true);
  if (result.ready) {
    assert.equal(Object.keys(result.groups).length, 15);
    const teams = Object.values(result.groups).flat();
    assert.equal(teams.length, 120);
    assert.equal(new Set(teams.map(team => team.id)).size, 120);
    assert.ok(teams.every(team => typeof team.id === 'string' && team.id.trim() === team.id));
  }
});
