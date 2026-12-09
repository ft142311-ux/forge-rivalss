import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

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
