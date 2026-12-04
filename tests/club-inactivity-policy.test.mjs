import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { INACTIVITY_WINDOW_MS, resolveClubInactivity, resolveCupRetirementFence } = require('../functions/club-inactivity-policy.js');

const NOW = Date.parse('2026-11-13T12:00:00.000Z');

test('keeps a club when the last successful sign-in was less than 90 days ago', () => {
  const result = resolveClubInactivity(NOW - INACTIVITY_WINDOW_MS + 1, NOW);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'USER_RECENTLY_ACTIVE');
});

test('keeps a club at the exact 90-day boundary because retirement requires more than 90 days', () => {
  const result = resolveClubInactivity(NOW - INACTIVITY_WINDOW_MS, NOW);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'USER_RECENTLY_ACTIVE');
  assert.equal(result.inactiveForMs, INACTIVITY_WINDOW_MS);
});

test('marks a club eligible only after more than 90 days', () => {
  const result = resolveClubInactivity(NOW - INACTIVITY_WINDOW_MS - 1, NOW);
  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'INACTIVE_OVER_THRESHOLD');
  assert.equal(result.inactiveSince, new Date(NOW - INACTIVITY_WINDOW_MS - 1).toISOString());
});

test('fails closed when last sign-in metadata is missing or malformed', () => {
  for (const value of [undefined, null, '', 'not-a-date', NaN]) {
    const result = resolveClubInactivity(value, NOW);
    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'LAST_SIGN_IN_UNKNOWN');
  }
});

test('fails closed when Auth sign-in is missing even if an old activity timestamp exists', () => {
  const oldActivity = NOW - INACTIVITY_WINDOW_MS * 2;
  const result = resolveClubInactivity(undefined, NOW, undefined, oldActivity);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'LAST_SIGN_IN_UNKNOWN');
});

test('fails closed for a future last sign-in timestamp', () => {
  const result = resolveClubInactivity(NOW + 1, NOW);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'LAST_SIGN_IN_IN_FUTURE');
});

test('accepts Firebase Auth lastSignInTime ISO strings and Date values', () => {
  const expected = NOW - INACTIVITY_WINDOW_MS - 1;
  assert.equal(resolveClubInactivity(new Date(expected), NOW).eligible, true);
  assert.equal(resolveClubInactivity(new Date(expected).toISOString(), NOW).eligible, true);
});

test('recent verified app activity prevents retirement even when Auth sign-in is old', () => {
  const oldSignIn = NOW - INACTIVITY_WINDOW_MS - 10 * 24 * 60 * 60 * 1000;
  const recentAppEntry = NOW - 2 * 24 * 60 * 60 * 1000;
  const result = resolveClubInactivity(oldSignIn, NOW, undefined, recentAppEntry);
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'USER_RECENTLY_ACTIVE');
});

test('Firestore Timestamp-style activity values are accepted', () => {
  const recent = NOW - 1000;
  const timestamp = { toDate: () => new Date(recent) };
  const result = resolveClubInactivity(NOW - INACTIVITY_WINDOW_MS * 2, NOW, undefined, timestamp);
  assert.equal(result.eligible, false);
});

test('fails closed when a present verified app-activity timestamp is malformed', () => {
  const oldSignIn = NOW - INACTIVITY_WINDOW_MS * 2;
  for (const value of ['', 'not-a-date', NaN, {}, { toDate: () => 'not-a-date' }]) {
    const result = resolveClubInactivity(oldSignIn, NOW, undefined, value);
    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'LAST_ACTIVITY_UNKNOWN');
  }
});

test('allows retirement evaluation when app-activity record is absent', () => {
  const oldSignIn = NOW - INACTIVITY_WINDOW_MS - 1;
  assert.equal(resolveClubInactivity(oldSignIn, NOW, undefined, null).eligible, true);
  assert.equal(resolveClubInactivity(oldSignIn, NOW, undefined, undefined).eligible, true);
});
test('active Pyramid Cup participants are protected from inactivity retirement until Cup completion', () => {
  const uid = 'human-cup-participant';
  assert.deepEqual(resolveCupRetirementFence({
    id: 'cup_s1_lALPHA', status: 'active', participants: [{ id: uid, isBot: false }],
  }, uid), { defer: true, reason: 'ACTIVE_CUP_PARTICIPANT', cupId: 'cup_s1_lALPHA' });
  assert.deepEqual(resolveCupRetirementFence({
    id: 'cup_s1_lALPHA', status: 'completed', participants: [{ id: uid, isBot: false }],
  }, uid), { defer: false });
  assert.deepEqual(resolveCupRetirementFence({
    id: 'cup_s1_lALPHA', status: 'active', participants: [{ id: 'another-club', isBot: false }],
  }, uid), { defer: false });
  assert.deepEqual(resolveCupRetirementFence({
    id: 'cup_s1_lALPHA', status: 'active', participants: [{ id: uid, isBot: true }],
  }, uid), { defer: false });
});

test('unknown active Cup state fails closed for inactivity retirement', () => {
  assert.deepEqual(resolveCupRetirementFence({
    id: 'cup_s1_lALPHA', status: 'active',
  }, 'human-cup-participant'), { defer: true, reason: 'CUP_PARTICIPANTS_UNKNOWN' });
  assert.deepEqual(resolveCupRetirementFence({
    id: 'cup_s1_lALPHA', status: 'unexpected', participants: [],
  }, 'human-cup-participant'), { defer: true, reason: 'CUP_STATE_UNKNOWN' });
});

test('a prepared next-season Cup protects its human participants after the active Cup completes', () => {
  const uid = 'human-prepared-cup-participant';
  const result = resolveCupRetirementFence([
    { id: 'cup_s7_lALPHA', status: 'completed', participants: [{ id: uid, isBot: false }] },
    { id: 'cup_s8_lALPHA', status: 'active', participants: [{ id: uid, isBot: false }] },
  ], uid);
  assert.deepEqual(result, { defer: true, reason: 'ACTIVE_CUP_PARTICIPANT', cupId: 'cup_s8_lALPHA' });
});

test('active Cup participant identity corruption fails closed', () => {
  const uid = 'human-prepared-cup-participant';
  for (const participants of [
    [{ id: uid, isBot: false }, { id: uid, isBot: true }],
    [{ id: uid }],
    [],
  ]) {
    const result = resolveCupRetirementFence({
      id: 'cup_s8_lALPHA', status: 'active', participants,
    }, uid);
    assert.equal(result.defer, true);
    assert.equal(result.reason, 'CUP_PARTICIPANTS_UNKNOWN');
  }
});

