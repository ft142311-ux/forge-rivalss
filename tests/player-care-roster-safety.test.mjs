import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('paid player-care operations validate both rosters and reject market-locked targets before mutation', () => {
  const source = read('../src/app/actions/player-care.ts');
  assert.equal((source.match(/readManagerPlayerRosters\(profile\)/g) || []).length, 3);
  assert.equal((source.match(/assertPlayerNotMarketLocked\(/g) || []).length, 3);
  assert.doesNotMatch(source, /Array\.isArray\(profile\.(?:ownedPlayers|youthAcademyPlayers)\)/);
  assert.match(source, /assertStagingSeasonOneResetNotInProgress\(tx, db\)/);
});

test('profile maintenance and player-management actions do not coerce malformed rosters to empty arrays', () => {
  const p2 = read('../src/app/actions/p2-management.ts');
  const lifecycle = read('../src/app/actions/player-lifecycle.ts');
  const care = read('../src/app/actions/player-care.ts');
  for (const [source, label] of [[p2, 'p2-management'], [lifecycle, 'player-lifecycle'], [care, 'player-care']]) {
    assert.doesNotMatch(source, /Array\.isArray\([^)]*\.(?:ownedPlayers|youthAcademyPlayers)\)[^\n]*\?[^\n]*:\s*\[\]/, label);
  }
  assert.match(p2, /syncPlayerMarketValuesWithDb/);
  assert.match(lifecycle, /syncPlayerLifecycleWithDb/);
});

test('all player-care roster mutations use the shared senior/youth ownership boundary', () => {
  const source = readFileSync(new URL('../src/app/actions/player-care.ts', import.meta.url), 'utf8');
  assert.match(source, /import \{ readManagerPlayerRosters \} from '@\/app\/lib\/player-roster-integrity';/);
  assert.equal((source.match(/readManagerPlayerRosters\(profile\)/g) || []).length, 3);
  assert.doesNotMatch(source, /Array\.isArray\(profile\.(?:ownedPlayers|youthAcademyPlayers)\)/);
});
