import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const legacyActions = readFileSync(new URL('../src/app/actions/p2-management.ts', import.meta.url), 'utf8');
const youthActions = readFileSync(new URL('../src/app/actions/youth-academy.ts', import.meta.url), 'utf8');
const youthDomain = readFileSync(new URL('../src/app/lib/youth-academy.ts', import.meta.url), 'utf8');
const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

test('obsolete paid youth scouting action is not exported', () => {
  assert.doesNotMatch(legacyActions, /export async function scoutYouthPlayerAction/);
  assert.doesNotMatch(legacyActions, /YOUTH_SCOUTING/);
});

test('current youth scouting remains routed through the youth academy domain action', () => {
  assert.match(youthActions, /scoutYouthCandidatesWithDb\(getAdminDb\(\), uid\)/);
  assert.match(youthDomain, /export async function scoutYouthCandidatesWithDb/);
  assert.match(youthDomain, /scoutingRevision/);
  assert.match(store, /scoutYouthCandidatesAction/);
});
