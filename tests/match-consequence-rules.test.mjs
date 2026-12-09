import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMatchConsequencePlayerIds } from '../src/app/lib/match-consequence-rules.ts';

test('match consequences include every persisted owned participant even when the client submits a subset', () => {
  const roles = [
    { playerId: 'carry-1' },
    { playerId: 'mid-1' },
    { playerId: 'offlane-1' },
    { playerId: 'support-1' },
    { playerId: 'full-support-1' },
  ];
  const owned = new Set(roles.map(role => role.playerId));
  assert.deepEqual(
    resolveMatchConsequencePlayerIds(roles, owned, ['carry-1']),
    roles.map(role => role.playerId),
  );
  assert.deepEqual(
    resolveMatchConsequencePlayerIds(roles, owned, []),
    roles.map(role => role.playerId),
  );
});

test('match consequences ignore bot slots, deduplicate roles and exclude players no longer owned', () => {
  const roles = [
    { playerId: 'carry-1' },
    { playerId: 'BOT_FILLER_1' },
    { playerId: 'mid-1' },
    { playerId: 'carry-1' },
    { playerId: 'bot_filler_2' },
    { playerId: 'sold-player' },
  ];
  assert.deepEqual(
    resolveMatchConsequencePlayerIds(roles, new Set(['carry-1', 'mid-1']), []),
    ['carry-1', 'mid-1'],
  );
});

test('match consequences reject forged client IDs and empty or unowned snapshots', () => {
  const roles = [{ playerId: 'carry-1' }];
  assert.throws(
    () => resolveMatchConsequencePlayerIds(roles, new Set(['carry-1']), ['opponent-1']),
    /MATCH_PLAYER_NOT_USED/,
  );
  assert.throws(
    () => resolveMatchConsequencePlayerIds([], new Set(['carry-1']), []),
    /MATCH_LINEUP_SNAPSHOT_MISSING/,
  );
  assert.throws(
    () => resolveMatchConsequencePlayerIds([{ playerId: 'BOT_FILLER_1' }], new Set(), []),
    /MATCH_LINEUP_SNAPSHOT_MISSING/,
  );
  assert.throws(
    () => resolveMatchConsequencePlayerIds(roles, new Set(), []),
    /MATCH_PLAYER_NOT_OWNED/,
  );
});
