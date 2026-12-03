import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCarryForwardGroups,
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

test('carry-forward groups preserve a complete canonical 120-team pyramid', () => {
  const result = buildCarryForwardGroups(groups());
  assert.equal(result.ready, true);
  if (result.ready) {
    assert.equal(Object.keys(result.groups).length, 15);
    assert.equal(Object.values(result.groups).reduce((sum, rows) => sum + rows.length, 0), 120);
  }
});
