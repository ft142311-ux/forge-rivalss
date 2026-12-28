import test from 'node:test';
import assert from 'node:assert/strict';

test('full 15-group league matrix simulates 840 deterministic BO1 fixtures with consistent standings inputs', {
  timeout: 20 * 60 * 1000,
}, async () => {
  const [{ runMatchEngine }, { createDeterministicBotSquad }] = await Promise.all([
    import('../src/app/lib/match-engine.ts'),
    import('../src/app/lib/match-simulation.ts'),
  ]);

  const groups = Array.from({ length: 15 }, (_, groupIndex) => {
    const groupId = `G${String(groupIndex + 1).padStart(2, '0')}`;
    return Array.from({ length: 8 }, (_, clubIndex) => {
      const id = `SEASON_MATRIX_${groupId}_C${clubIndex + 1}`;
      return {
        id,
        name: `${groupId} Club ${clubIndex + 1}`,
        players: createDeterministicBotSquad(id, 55).map((player, index) => ({
          ...player,
          id: `${id}_P${index + 1}`,
          form: 85 + (index % 4) * 5,
          fatigue: 90,
          chemistryMatches: 20,
          proStats: {
            lastHitting: 55 + index,
            reflexes: 58 + index,
            ganking: 52 + index,
            positioning: 60 + index,
            mapAwareness: 57 + index,
            objectiveControl: 54 + index,
            communication: 56 + index,
            tiltResistance: 62 + index,
            versatility: 53 + index,
            manaManagement: 59 + index,
          },
        })),
      };
    });
  });

  assert.equal(groups.length, 15);
  assert.ok(groups.every(group => group.length === 8));

  let simulated = 0;
  let replayChecks = 0;
  for (const [groupIndex, clubs] of groups.entries()) {
    const fixtures = [];
    let rotation = [...clubs];
    for (let round = 1; round <= 7; round += 1) {
      for (let slot = 0; slot < 4; slot += 1) {
        fixtures.push({
          round,
          home: rotation[slot],
          away: rotation[7 - slot],
        });
      }
      rotation = [rotation[0], rotation[7], ...rotation.slice(1, 7)];
    }
    fixtures.push(...fixtures.map(fixture => ({
      round: fixture.round + 7,
      home: fixture.away,
      away: fixture.home,
    })));

    assert.equal(fixtures.length, 56, `group ${groupIndex + 1} must have 56 fixtures`);
    const appearances = new Map(clubs.map(club => [club.id, 0]));
    const pairings = new Map();
    const roundCounts = new Map();
    for (const fixture of fixtures) {
      appearances.set(fixture.home.id, appearances.get(fixture.home.id) + 1);
      appearances.set(fixture.away.id, appearances.get(fixture.away.id) + 1);
      roundCounts.set(fixture.round, (roundCounts.get(fixture.round) || 0) + 1);
      const pair = [fixture.home.id, fixture.away.id].sort().join('|');
      pairings.set(pair, (pairings.get(pair) || 0) + 1);
    }
    assert.ok([...appearances.values()].every(count => count === 14));
    assert.ok([...roundCounts.values()].every(count => count === 4));
    assert.ok([...pairings.values()].every(count => count === 2));

    for (const [fixtureIndex, fixture] of fixtures.entries()) {
      const matchId = `SEASON_MATRIX_S1_${String(groupIndex + 1).padStart(2, '0')}_M${String(fixtureIndex + 1).padStart(2, '0')}`;
      const request = {
        matchId,
        mode: 'league',
        bestOf: 1,
        teamA: fixture.home,
        teamB: fixture.away,
      };
      const result = runMatchEngine(request);
      assert.equal(result.bestOf, 1);
      assert.equal(result.games.length, 1);
      assert.ok(result.winnerSide === 'home' || result.winnerSide === 'away');
      assert.equal(result.seriesScore === '1-0' || result.seriesScore === '0-1', true);
      assert.equal(result.homePlayersUsed, 5);
      assert.equal(result.awayPlayersUsed, 5);
      const game = result.games[0];
      assert.equal(game.scoreboard.length, 10);
      assert.equal(new Set(game.scoreboard.map(player => player.id)).size, 10);
      assert.ok(game.scoreboard.every(player =>
        Number.isFinite(player.matchRating) &&
        Number.isFinite(player.kills) &&
        Number.isFinite(player.deaths) &&
        Number.isFinite(player.assists) &&
        Number.isFinite(player.gold) &&
        Number.isFinite(player.xp)
      ));
      assert.ok(Number.isFinite(result.homeStrength));
      assert.ok(Number.isFinite(result.awayStrength));
      assert.ok(game.timeline.length > 0);
      simulated += 1;

      if (fixtureIndex === 0) {
        const replay = runMatchEngine(request);
        assert.deepEqual(replay, result, 'same match ID and snapshots must replay identically');
        replayChecks += 1;
      }
    }
  }

  assert.equal(simulated, 840);
  assert.equal(replayChecks, 15);
});
