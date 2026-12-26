import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMatchTeamSnapshot } from '../src/app/lib/match-simulation.ts';

test('duplicate active lineup slots and duplicate roster records never count one player twice', () => {
  const now = Date.now();
  const players = [
    { id: 'carry', name: 'Carry', role: 'Carry' },
    { id: 'injured-bench', name: 'Injured bench', role: 'Midlaner', isInjured: true, injuredUntil: new Date(now + 60_000).toISOString() },
    { id: 'offlane', name: 'Offlane', role: 'Tank' },
    { id: 'jungle', name: 'Jungle', role: 'Jungler' },
    { id: 'support', name: 'Support', role: 'Support' },
    { id: 'bench-mid', name: 'Bench mid', role: 'Midlaner' },
    { id: 'offlane', name: 'Duplicate offlane record', role: 'Tank' },
  ];

  const snapshot = buildMatchTeamSnapshot({
    id: 'club-a',
    clubName: 'Club A',
    ownedPlayers: players,
    lineup: {
      carry: 'carry',
      mid: 'carry',
      offlane: 'offlane',
      support: 'jungle',
      full_support: 'support',
    },
  }, 'Club A', 'club-a', 'league');

  const ids = snapshot.players.map(player => String(player.id));
  assert.deepEqual(ids, ['carry', 'offlane', 'jungle', 'support', 'bench-mid']);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.includes('injured-bench'), false);
  assert.equal(snapshot.players.length, 5);
});

test('match snapshots skip blank or unknown lineup identities without creating duplicate placeholders', () => {
  const snapshot = buildMatchTeamSnapshot({
    id: 'club-b',
    clubName: 'Club B',
    ownedPlayers: [
      { id: 'p1', name: 'Player 1', role: 'Carry' },
      { id: 'p2', name: 'Player 2', role: 'Midlaner' },
      { id: 'p3', name: 'Player 3', role: 'Tank' },
      { id: 'p4', name: 'Player 4', role: 'Jungler' },
      { id: 'p5', name: 'Player 5', role: 'Support' },
    ],
    lineup: { carry: '', mid: 'missing', offlane: 'p3', support: 'p4', full_support: 'p5' },
  }, 'Club B', 'club-b', 'league');

  assert.deepEqual(snapshot.players.map(player => player.id), ['p3', 'p4', 'p5', 'p1', 'p2']);
  assert.equal(new Set(snapshot.players.map(player => player.id)).size, 5);
});
