import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateMatchCore } from '../src/app/lib/match-simulation.ts';
import { isValidMatchSeriesResult } from '../src/app/lib/match-series-progress.ts';

const roles = ['Carry', 'Midlaner', 'Tank', 'Jungler', 'Support'];
function team(id, overall, offset = 0) {
  return {
    id,
    name: id,
    players: roles.map((role, index) => ({
      id: id + '_p' + index,
      name: id + ' ' + role,
      role,
      currentRole: role,
      overallRating: overall + ((index % 3) - 1),
      form: 100,
      fatigue: 100,
      tilt: 0,
      chemistryMatches: 30,
      proStats: {
        lasthitting: overall + offset,
        manamanagement: overall,
        mapawareness: overall,
        positioning: overall + offset,
        communication: overall,
        versatility: overall,
        tiltresistance: overall,
        reflexes: overall + offset,
        ganking: overall,
        objectivecontrol: overall,
      },
    })),
  };
}

test('same match identity and snapshots produce byte-for-byte deterministic Match Engine output', () => {
  const input = {
    matchId: '900000000001',
    teamA: team('A', 72, 2),
    teamB: team('B', 69, -1),
    bestOf: 2,
  };
  const first = simulateMatchCore(input);
  const second = simulateMatchCore(input);
  assert.deepEqual(second, first);
  assert.equal(first.seed, input.matchId);
  assert.equal(first.games.length, 2);
  assert.equal(isValidMatchSeriesResult(2, {
    a: Number(first.seriesScore.split('-')[0]),
    b: Number(first.seriesScore.split('-')[1]),
  }, first.winnerSide), true);
});

test('BO1, BO2 and BO3 simulations always return a complete valid series contract', () => {
  const snapshots = { teamA: team('A', 74), teamB: team('B', 71) };
  for (const bestOf of [1, 2, 3]) {
    for (let index = 0; index < 12; index++) {
      const result = simulateMatchCore({
        matchId: '9000000001' + bestOf + String(index).padStart(2, '0'),
        ...snapshots,
        bestOf,
      });
      const [a, b] = result.seriesScore.split('-').map(Number);
      assert.equal(result.bestOf, bestOf);
      assert.deepEqual(result.games.map((game) => game.gameNumber), Array.from({ length: result.games.length }, (_, gameIndex) => gameIndex + 1));
      assert.equal(isValidMatchSeriesResult(bestOf, { a, b }, result.winnerSide), true,
        'format ' + bestOf + ' must produce a valid terminal score');
      assert.equal(result.games.length, bestOf === 2 ? 2 : (bestOf === 1 ? 1 : (a === 2 || b === 2 ? 2 + (a === 1 || b === 1 ? 1 : 0) : 3)));
    }
  }
});


test('resumed BO3 simulations continue with sequential game numbers after an existing result', () => {
  const result = simulateMatchCore({
    matchId: '900000000199',
    teamA: team('A', 74),
    teamB: team('B', 71),
    bestOf: 3,
    existingScore: { a: 1, b: 0 },
  });
  assert.deepEqual(result.games.map((game) => game.gameNumber),
    Array.from({ length: result.games.length }, (_, index) => index + 2));
  const [a, b] = result.seriesScore.split('-').map(Number);
  assert.equal(isValidMatchSeriesResult(3, { a, b }, result.winnerSide), true);
});


test('player scoreboard kill and death totals reconcile with each simulated map score', () => {
  for (let index = 0; index < 18; index++) {
    const result = simulateMatchCore({
      matchId: '9000000002' + String(index).padStart(3, '0'),
      teamA: team('A', 68 + (index % 9)),
      teamB: team('B', 67 + ((index * 2) % 11)),
      bestOf: 3,
    });
    for (const game of result.games) {
      const home = game.scoreboard.filter((player) => player.team === 'A');
      const away = game.scoreboard.filter((player) => player.team === 'B');
      assert.equal(home.length, 5);
      assert.equal(away.length, 5);
      assert.equal(home.reduce((sum, player) => sum + player.kills, 0), game.killScore.home);
      assert.equal(away.reduce((sum, player) => sum + player.kills, 0), game.killScore.away);
      assert.equal(home.reduce((sum, player) => sum + player.deaths, 0), game.killScore.away);
      assert.equal(away.reduce((sum, player) => sum + player.deaths, 0), game.killScore.home);
    }
  }
});

test('a different match identity changes the deterministic simulation seed', () => {
  const snapshots = { teamA: team('A', 70), teamB: team('B', 70) };
  const first = simulateMatchCore({ matchId: '900000000101', ...snapshots, bestOf: 2 });
  const second = simulateMatchCore({ matchId: '900000000102', ...snapshots, bestOf: 2 });
  assert.notEqual(second.seed, first.seed);
  assert.equal(first.seed, '900000000101');
  assert.equal(second.seed, '900000000102');
});
