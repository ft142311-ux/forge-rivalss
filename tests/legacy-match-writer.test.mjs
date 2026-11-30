import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

test('client game store exposes no legacy direct match writer', () => {
  assert.doesNotMatch(store, /\\brecordMatch\\b/);
  assert.doesNotMatch(store, /\\bsetDoc\\s*\\(/);
  assert.doesNotMatch(store, /collection\\(db,\\s*['"]matches_v2['"]\\)/);
});

test('match history creation remains server-authoritative and collection-scoped', () => {
  assert.match(store, /createTrialMatchAction\\(idToken, requestId\\)/);
  assert.match(store, /reportCollection: MATCH_COLLECTIONS\\.trial/);
  assert.match(store, /markMatchViewedAction\\(idToken, matchId, reportCollection\\)/);
  assert.match(rules, /match \\/matches_v2\\/\\{matchId\\}\\s*\\{[\\s\\S]*?allow write: if false;/);
  assert.match(rules, /match \\/cup_matches\\/\\{matchId\\}\\s*\\{[\\s\\S]*?allow write: if false;/);
});
