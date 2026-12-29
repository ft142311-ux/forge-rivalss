import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrialMatchId, getTrialMatchClubGeneration, isTrialMatchFromCurrentClub } from '../src/app/lib/trial-match-request.ts';
import { readFileSync } from 'node:fs';

const action = readFileSync(new URL('../src/app/actions/trial-match-resolver.ts', import.meta.url), 'utf8');
const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

test('trial match request identity is stable and scoped to the authenticated manager', () => {
  assert.equal(buildTrialMatchId('manager_123', '123e4567-e89b-12d3-a456-426614174000'), 'trial_manager_123_123e4567-e89b-12d3-a456-426614174000');
  assert.throws(() => buildTrialMatchId('../other', '123e4567-e89b-12d3-a456-426614174000'), { message: 'INVALID_TRIAL_MATCH_REQUEST' });
  assert.throws(() => buildTrialMatchId('manager_123', 'bad'), { message: 'INVALID_TRIAL_MATCH_REQUEST' });
});

test('server replays a trial request only inside the same club lifetime and never awards XP twice', () => {
  assert.match(action, /createTrialMatchAction\(idToken: string, requestId: string\)/);
  assert.match(action, /buildTrialMatchId\(uid, requestId\)/);
  assert.match(action, /allocateNumericMatchIds\(db, \[\{ fixtureKey \}\]\)/);
  assert.doesNotMatch(action, /const priorMatchSnap = await matchRef\.get\(\)/);
  assert.match(action, /await assertStagingSeasonOneResetNotInProgress\(tx, db\)/);
  assert.match(action, /isTrialMatchFromCurrentClub\(existingReport, currentProfile\)/);
  assert.match(action, /TRIAL_MATCH_REQUEST_EXPIRED/);
  assert.match(action, /clubCreatedAtMs/);
  assert.match(action, /getTrialMatchClubGeneration\(currentProfile\) !== clubCreatedAtMs/);
  assert.match(action, /delete safeReport\.createdAt/);
  assert.match(action, /if \(existing\.exists\)[\s\S]*?return existingReport/);
  assert.match(action, /tx\.create\(matchRef, \{ \.\.\.report, createdAt: FieldValue\.serverTimestamp\(\) \}\)/);
});

test('trial request replay is rejected after a club reset but legacy reports remain timestamp-compatible', () => {
  const oldProfile = { createdAt: '2026-11-09T15:00:00.000Z' };
  const newProfile = { createdAt: '2026-11-10T15:00:00.000Z' };
  const oldGeneration = getTrialMatchClubGeneration(oldProfile);
  const newGeneration = getTrialMatchClubGeneration(newProfile);

  assert.ok(oldGeneration < newGeneration);
  assert.equal(isTrialMatchFromCurrentClub({
    clubCreatedAtMs: oldGeneration,
    playedAt: '2026-11-09T15:05:00.000Z',
  }, oldProfile), true);
  assert.equal(isTrialMatchFromCurrentClub({
    clubCreatedAtMs: oldGeneration,
    playedAt: '2026-11-09T15:05:00.000Z',
  }, newProfile), false);
  assert.equal(isTrialMatchFromCurrentClub({
    createdAt: '2026-11-10T15:05:00.000Z',
  }, newProfile), true);
  assert.equal(isTrialMatchFromCurrentClub({
    createdAt: '2026-11-09T15:59:00.000Z',
  }, newProfile), false);
  assert.equal(getTrialMatchClubGeneration({
    createdAt: { seconds: 1794322800, nanoseconds: 0 },
  }), 1794322800000);
});

test('client retains the same request ID after transport failure and clears it after a committed result', () => {
  assert.match(store, /forge-rivals:pending-trial-match:/);
  assert.match(store, /createTrialMatchAction\(idToken, requestId\)/);
  assert.match(store, /pendingTrialMatchRequestRef = useRef/);
  assert.match(store, /pendingTrialMatchRequestRef\.current = \{ uid: user\.uid, requestId \}/);
  assert.match(store, /localStorage\.removeItem\(pendingKey\)/);
});


test('legacy scheduled fixtures cannot cross a club reset using a future startTime', () => {
  const currentProfile = { createdAt: '2026-11-10T15:00:00.000Z' };
  assert.equal(isTrialMatchFromCurrentClub({
    createdAt: '2026-11-09T14:00:00.000Z',
    startTime: '2026-11-12T15:00:00.000Z',
  }, currentProfile), false);
  assert.equal(isTrialMatchFromCurrentClub({
    startTime: '2026-11-12T15:00:00.000Z',
  }, currentProfile), false);
  assert.equal(isTrialMatchFromCurrentClub({
    createdAt: '2026-11-10T15:01:00.000Z',
    startTime: '2026-11-12T15:00:00.000Z',
  }, currentProfile), true);
});
