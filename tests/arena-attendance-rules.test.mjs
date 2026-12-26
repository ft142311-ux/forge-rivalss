import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyArenaAttendanceFacilities,
  readArenaAttendanceState,
} from '../src/app/lib/arena-attendance-rules.ts';

test('arena attendance uses the canonical 5,000-seat default and preserves legacy capacity', () => {
  assert.equal(readArenaAttendanceState({}).capacity, 5000);
  assert.equal(readArenaAttendanceState({ arena: { capacity: 3000 } }).capacity, 3000);
});

test('screens, parking and lighting apply the same attendance factors as match economy', () => {
  const state = readArenaAttendanceState({
    arena: { capacity: 5000, screensLevel: 10, parkingLevel: 20, lightingLevel: 1 },
  });
  assert.equal(state.multiplier, (1 + 10 * 0.0005) * (1 + 20 * 0.0005));
  assert.equal(applyArenaAttendanceFacilities(1000, state), 1015);
});

test('unlit arenas retain the established two-percent weather attendance penalty', () => {
  const state = readArenaAttendanceState({ arena: { capacity: 5000 } });
  assert.equal(state.multiplier, 0.98);
  assert.equal(applyArenaAttendanceFacilities(1000, state), 980);
});

test('facility bonuses never allow attendance to exceed the persisted stadium capacity', () => {
  const state = readArenaAttendanceState({
    arena: { capacity: 5000, screensLevel: 1000, parkingLevel: 1000, lightingLevel: 1 },
  });
  assert.equal(applyArenaAttendanceFacilities(4900, state), 5000);
  assert.equal(applyArenaAttendanceFacilities(5000, state), 5000);
});

test('malformed arena capacity and facility levels fail closed', () => {
  for (const capacity of ['', ' ', true, {}, [], 2999, -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => readArenaAttendanceState({ arena: { capacity } }), /INVALID_ARENA_CAPACITY/);
  }
  for (const value of ['', ' ', true, {}, [], -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => readArenaAttendanceState({ arena: { screensLevel: value } }),
      /INFRASTRUCTURE_LEVEL_INVALID/,
    );
  }
  assert.throws(
    () => applyArenaAttendanceFacilities(-1, readArenaAttendanceState({})),
    /INVALID_ARENA_ATTENDANCE/,
  );
});
