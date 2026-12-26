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

test('match consequence lookup reads report collections in parallel with stable priority', () => {
  const gameplay = read('../src/app/actions/gameplay.ts');
  assert.match(gameplay, /const matchCandidates = MATCH_REPORT_COLLECTIONS\.map/);
  assert.match(gameplay, /Promise\.all\([\s\S]*?matchCandidates\.map\(\(\{ ref \}\) => ref\.get\(\)\)/);
  assert.match(gameplay, /matchSnapshots\.findIndex\(snapshot => snapshot\.exists\)/);
  assert.match(gameplay, /matchCandidates\[matchIndex\]\.ref/);
  assert.doesNotMatch(gameplay, /for \(const collectionName of MATCH_REPORT_COLLECTIONS\)[\s\S]*?await candidate\.get\(\)/);
});
