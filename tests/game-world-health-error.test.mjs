import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/api/health/game-world/route.ts', import.meta.url), 'utf8');

test('public game-world health endpoint does not expose internal exception messages', () => {
  assert.match(source, /catch\\s*(?:\\([^)]*\\))?\\s*\\{[\\s\\S]*?status:\\s*'DEGRADED'[\\s\\S]*?error:\\s*'WORLD_HEALTH_UNAVAILABLE'/);
  assert.doesNotMatch(source, /error:\\s*error\\.message/);
  assert.doesNotMatch(source, /error:\\s*String\\(error\\)/);
});

test('game-world health check uses aggregate counts instead of loading every match document', () => {
  assert.match(source, /matchQuery\\.count\\(\\)\\.get\\(\\)/);
  assert.match(source, /\\.where\\('level',\\s*'==',\\s*level\\)[\\s\\S]*?\\.where\\('groupId',\\s*'==',\\s*group\\)[\\s\\S]*?\\.count\\(\\)[\\s\\S]*?\\.get\\(\\)/);
  assert.match(source, /const totalMatches = totalMatchesSnap\\.data\\(\\)\\.count/);
  assert.match(source, /matches:\\s*totalMatches/);
  assert.doesNotMatch(source, /const matchesSnap\\s*=\\s*await[\\s\\S]*?\\.get\\(\\)/);
});

test('game-world health endpoint logs internal failures server-side while returning a safe public error', () => {
  assert.match(source, /catch\\s*\\(error:\\s*any\\)\\s*\\{[\\s\\S]*?console\\.error\\('\\[WORLD HEALTH CHECK FAILED\\]:',\\s*error\\)/);
  assert.match(source, /error:\\s*'WORLD_HEALTH_UNAVAILABLE'/);
});

test('game-world health error responses are not cacheable', () => {
  assert.match(source, /status:\\s*500,\\s*headers:\\s*\\{\\s*'Cache-Control':\\s*'no-store, max-age=0'\\s*\\}/);
});

test('game-world readiness requires exactly 15 tables and 840 total league matches', () => {
  assert.match(source, /tablesSnap\\.size === EXPECTED_GROUPS/);
  assert.match(source, /totalMatches === expectedMatches/);
  assert.match(source, /const expectedMatches = EXPECTED_GROUPS \\* MATCHES_PER_GROUP/);
});
