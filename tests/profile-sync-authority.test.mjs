import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
const setup = readFileSync(new URL('../src/app/setup/page.tsx', import.meta.url), 'utf8');

test('profile listener receives metadata-only transitions from cache to server', () => {
  assert.match(store, /onSnapshot\(playerRef, \{ includeMetadataChanges: true \}/);
  assert.match(store, /snapshot\.metadata\.fromCache/);
});

test('a cache miss waits for server confirmation instead of treating absence as authoritative', () => {
  const cachedAbsence = store.indexOf("} else if (snapshot.metadata.fromCache)");
  const confirmedAbsence = store.indexOf("server-confirmed profile document is missing", cachedAbsence);
  assert.ok(cachedAbsence >= 0 && confirmedAbsence > cachedAbsence);
  const branch = store.slice(cachedAbsence, confirmedAbsence);
  assert.match(branch, /isInitialSyncDone: hasCachedProfile \? prev\.isInitialSyncDone : false/);
});

test('a server-confirmed missing profile clears cached club state and leaves the user at setup', () => {
  const start = store.indexOf("server-confirmed profile document is missing");
  const end = store.indexOf("}, (error) => {", start);
  const branch = store.slice(start, end);
  assert.match(branch, /saveToLocal\(/);
  assert.match(branch, /\.\.\.DEFAULT_STATE/);
  assert.match(branch, /isTeamLoaded: false/);
  assert.match(branch, /isInitialSyncDone: true/);
});

test('registration API version is validated before profile fetch and client hydration', () => {
  const versionGate = setup.indexOf("if (result.version !== 'v170')");
  const profileFetch = setup.indexOf("fetchSetupStage('/api/player/profile'");
  const clientHydration = setup.indexOf('saveToLocal({', profileFetch);

  assert.ok(versionGate >= 0, 'registration API version gate must exist');
  assert.ok(profileFetch > versionGate, 'profile fetch must happen after the version gate');
  assert.ok(clientHydration > profileFetch, 'client state hydration must happen after the profile fetch');
});
