import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMatchDraft } from '../src/app/lib/hero-draft-system.ts';

test('hero draft first pick is deterministic and balanced between home and away', () => {
  const makeTeam = prefix => ({
    id: prefix,
    players: ['Carry', 'Midlaner', 'Tank', 'Jungler', 'Support'].map((role, index) => ({
      id: `${prefix}_P${index + 1}`,
      name: `${prefix} Player ${index + 1}`,
      currentRole: role,
      role,
      heroMastery: {},
    })),
  });

  const home = makeTeam('DRAFT_HOME');
  const away = makeTeam('DRAFT_AWAY');
  let homeFirst = 0;
  let awayFirst = 0;
  for (let index = 0; index < 512; index += 1) {
    const seed = `DRAFT_ORDER_SEED_${String(index).padStart(4, '0')}`;
    const first = resolveMatchDraft(home, away, seed);
    const replay = resolveMatchDraft(home, away, seed);
    assert.deepEqual(replay, first, 'same match seed must reproduce draft order and picks');
    assert.equal(first.homePlayers.length, 5);
    assert.equal(first.awayPlayers.length, 5);
    assert.equal(first.summary.picks.home.length, 5);
    assert.equal(first.summary.picks.away.length, 5);
    if (first.summary.firstPickSide === 'home') homeFirst += 1;
    else if (first.summary.firstPickSide === 'away') awayFirst += 1;
    else assert.fail('draft must expose a valid first-pick side');
  }

  assert.equal(homeFirst + awayFirst, 512);
  assert.ok(homeFirst >= 180 && homeFirst <= 332, `home first-pick count was ${homeFirst}/512`);
  assert.ok(awayFirst >= 180 && awayFirst <= 332, `away first-pick count was ${awayFirst}/512`);
});
