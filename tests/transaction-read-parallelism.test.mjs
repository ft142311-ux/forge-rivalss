import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('player mutations overlap the staging reset fence with the profile read', () => {
  const gameplay = read('../src/app/actions/gameplay.ts');
  const economy = read('../src/app/actions/economy.ts');
  const infrastructure = read('../src/app/actions/infrastructure.ts');

  assert.match(gameplay, /Promise\.all\(\[[\s\S]*?t\.get\(playerRef\)[\s\S]*?assertStagingSeasonOneResetNotInProgress\(t, db\)/);
  assert.match(gameplay, /Promise\.all\(\[[\s\S]*?t\.get\(ref\)[\s\S]*?assertStagingSeasonOneResetNotInProgress\(t, db\)/);
  assert.match(economy, /Promise\.all\(\[[\s\S]*?t\.get\(receiptRef\)[\s\S]*?t\.get\(playerRef\)[\s\S]*?assertStagingSeasonOneResetNotInProgress\(t, db\)/);
  assert.match(economy, /Promise\.all\(\[[\s\S]*?t\.get\(playerRef\)[\s\S]*?assertStagingSeasonOneResetNotInProgress\(t, db\)/);
  assert.match(infrastructure, /Promise\.all\(\[[\s\S]*?t\.get\(playerRef\)[\s\S]*?assertStagingSeasonOneResetNotInProgress\(t, db\)/);
});

test('optimized transactions do not leave the reset-fence read serialized before profile reads', () => {
  for (const path of [
    '../src/app/actions/gameplay.ts',
    '../src/app/actions/economy.ts',
    '../src/app/actions/infrastructure.ts',
  ]) {
    const source = read(path);
    assert.doesNotMatch(
      source,
      /await assertStagingSeasonOneResetNotInProgress\(t, db\);\s*const \w+ = await t\.get\(/,
      path,
    );
  }
});
