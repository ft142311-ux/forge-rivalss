import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ONLINE_WINDOW_MS, isManagerOnline } = require('../functions/manager-presence-policy.js');

const NOW = Date.parse('2026-11-21T15:00:00.000Z');

test('considers a manager online inside the heartbeat window', () => {
  assert.equal(isManagerOnline(NOW - 45_000, NOW), true);
});

test('keeps the exact two-minute boundary online', () => {
  assert.equal(isManagerOnline(NOW - ONLINE_WINDOW_MS, NOW), true);
});

test('marks a manager offline after the heartbeat window expires', () => {
  assert.equal(isManagerOnline(NOW - ONLINE_WINDOW_MS - 1, NOW), false);
});

test('fails closed for missing or malformed presence timestamps', () => {
  for (const value of [undefined, null, '', 'not-a-date', NaN, {}, { toDate: () => 'invalid' }]) {
    assert.equal(isManagerOnline(value, NOW), false);
  }
});

test('fails closed for future timestamps', () => {
  assert.equal(isManagerOnline(NOW + 1, NOW), false);
});

test('accepts Date, ISO string, and Firestore Timestamp-like values', () => {
  const seenAt = NOW - 1_000;
  assert.equal(isManagerOnline(new Date(seenAt), NOW), true);
  assert.equal(isManagerOnline(new Date(seenAt).toISOString(), NOW), true);
  assert.equal(isManagerOnline({ toMillis: () => seenAt }, NOW), true);
  assert.equal(isManagerOnline({ toDate: () => new Date(seenAt) }, NOW), true);
});


test('public presence refresh returns derived booleans only and bounds requested IDs', async () => {
  const action = readFileSync(new URL('../src/app/actions/manager-presence.ts', import.meta.url), 'utf8');
  assert.match(action, /getPublicManagerPresenceAction/);
  assert.match(action, /getAuth\(\)\.verifyIdToken\(idToken, true\)/);
  assert.match(action, /managerIds\.length > 100/);
  assert.match(action, /isOnline:\s*isManagerOnline\(/);
  assert.doesNotMatch(action, /lastSeen:\s*snapshot\.data/);
});

test('manager directory refreshes online state periodically and only while visible', () => {
  const page = readFileSync(new URL('../src/app/managers/all/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /getPublicManagerPresenceAction\(idToken, ids\)/);
  assert.match(page, /setInterval\([\s\S]*?60_000\)/);
  assert.match(page, /document\.visibilityState !== 'visible'/);
  assert.match(page, /visibilitychange/);
});

test('authenticated managers publish a server-timestamped heartbeat globally', () => {
  const heartbeat = readFileSync(new URL('../src/components/game/ManagerPresenceHeartbeat.tsx', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8');
  assert.match(heartbeat, /recordManagerPresenceAction/);
  assert.match(heartbeat, /document\.visibilityState !== 'visible'/);
  assert.match(heartbeat, /HEARTBEAT_INTERVAL_MS\s*=\s*60_000/);
  assert.match(layout, /ManagerPresenceHeartbeat/);
});

test('public manager directory exposes a safe profile projection and excludes bot-only profiles', () => {
  const action = readFileSync(new URL('../src/app/actions/public-managers.ts', import.meta.url), 'utf8');
  const implementation = action.slice(action.indexOf('export async function listPublicManagersAction'));
  assert.match(implementation, /collection\('players_v14'\)/);
  assert.match(implementation, /displayName/);
  assert.match(implementation, /data\.isBot === true/);
  assert.doesNotMatch(implementation, /ownedPlayers|credits|crystals|email/);
});
