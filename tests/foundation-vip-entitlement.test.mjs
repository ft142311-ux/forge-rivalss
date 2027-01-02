import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/foundation-advanced.ts', import.meta.url), 'utf8');

test('Foundation VIP vote weights use the canonical unexpired player entitlement', () => {
  assert.match(source, /import \{ resolveClubEntitlements \} from ['"]@\/app\/lib\/club-entitlements['"]/);
  assert.match(source, /const isVip = resolveClubEntitlements\(manager\)\.isVip/);
  assert.match(source, /const voteWeight = resolveClubEntitlements\(voter\)\.isVip \? 2 : 1/);
  assert.doesNotMatch(source, /Boolean\(manager\.isPremium \|\| manager\.vip \|\| manager\.premium\)/);
  assert.doesNotMatch(source, /\(voter\.isPremium \|\| voter\.vip \|\| voter\.premium\)/);
});

test('Foundation post-match visibility requires the authoritative manager profile', () => {
  const start = source.indexOf('export async function calculateFoundationPostMatchRatings');
  const end = source.indexOf('\nexport async function castGoldenJacketVoteAction', start);
  const action = source.slice(start, end);
  assert.match(action, /getFoundationManagerRef\(db, uid\)\.get\(\)/);
  assert.match(action, /const vip = resolveClubEntitlements\(data\)\.isVip/);
  assert.match(action, /if \(!manager\.exists\) throw new Error\('PLAYER_NOT_FOUND'\)/);
});
