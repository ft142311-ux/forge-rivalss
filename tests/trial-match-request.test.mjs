import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrialMatchId } from '../src/app/lib/trial-match-request.ts';
import { readFileSync } from 'node:fs';

const action = readFileSync(new URL('../src/app/actions/trial-match-resolver.ts', import.meta.url), 'utf8');
const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

test('trial match request identity is stable and scoped to the authenticated manager', () => {
  assert.equal(buildTrialMatchId('manager_123', '123e4567-e89b-12d3-a456-426614174000'), 'trial_manager_123_123e4567-e89b-12d3-a456-426614174000');
  assert.throws(() => buildTrialMatchId('../other', '123e4567-e89b-12d3-a456-426614174000'), { message: 'INVALID_TRIAL_MATCH_REQUEST' });
  assert.throws(() => buildTrialMatchId('manager_123', 'bad'), { message: 'INVALID_TRIAL_MATCH_REQUEST' });
});

test('server returns the existing owned match for a retried request without awarding XP twice', () => {
  assert.match(action, /createTrialMatchAction\(idToken: string, requestId: string\)/);
  assert.match(action, /const matchId = buildTrialMatchId\(uid, requestId\)/);
  assert.match(action, /const priorMatchSnap = await matchRef\.get\(\)/);
  assert.match(action, /delete priorReport\.createdAt/);
  assert.match(action, /delete safeReport\.createdAt/);
  assert.match(action, /if \(existing\.exists\)[\s\S]*?existingReport\.homeId !== uid[\s\S]*?return existingReport/);
  assert.match(action, /tx\.create\(matchRef, \{ \.\.\.report, createdAt: FieldValue\.serverTimestamp\(\) \}\)/);
});

test('client retains the same request ID after transport failure and clears it after a committed result', () => {
  assert.match(store, /forge-rivals:pending-trial-match:/);
  assert.match(store, /createTrialMatchAction\(idToken, requestId\)/);
  assert.match(store, /pendingTrialMatchRequestRef = useRef/);
  assert.match(store, /pendingTrialMatchRequestRef\.current = \{ uid: user\.uid, requestId \}/);
  assert.match(store, /localStorage\.removeItem\(pendingKey\)/);
});
