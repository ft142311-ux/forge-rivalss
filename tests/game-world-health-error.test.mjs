import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/api/health/game-world/route.ts', import.meta.url), 'utf8');

test('public game-world health endpoint does not expose internal exception messages', () => {
  assert.match(source, /catch\s*\{[\s\S]*?status:\s*'DEGRADED'[\s\S]*?error:\s*'GAME_WORLD_HEALTH_CHECK_FAILED'/);
  assert.doesNotMatch(source, /error:\s*error\.message/);
  assert.doesNotMatch(source, /error:\s*String\(error\)/);
});
