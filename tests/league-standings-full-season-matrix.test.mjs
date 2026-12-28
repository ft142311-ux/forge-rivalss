import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateGroupStandings, hasCompleteCanonicalFixtureSet } from '../src/app/actions/season-rollover-standings.ts';

test('all 15 league groups produce internally consistent standings after 840 BO2 fixtures', () => {
  let totalFixtures = 0;
  let totalAppearances = 0;
  for (let groupIndex = 0; groupIndex < 15; groupIndex += 1) {
    const groupId = `TABLE_G${String(groupIndex + 1).padStart(2, '0')}`;
    const teams = Array.from({ length: 8 }, (_, index) => {
      const id = `${groupId}_C${index + 1}`;
      return { id, name: `${groupId} Club ${index + 1}`, rank: index + 1, isBot: true };
    });
    const stats = Object.fromEntries(teams.map(team => [team.id, {
      ...team, matchesPlayed: 0, wins: 0, draws: 0, losses: 0, points: 0, diff: 0,
    }]));
    const slots = teams.map(team => ({ rank: team.rank, status: 'FREE', occupantId: null }));
    const fixtures = [];
    let rotation = [...teams];
    for (let round = 1; round <= 7; round += 1) {
      for (let slot = 0; slot < 4; slot += 1) {
        const home = rotation[slot];
        const away = rotation[7 - slot];
        const homeWins = (round + slot + groupIndex) % 2 === 0;
        fixtures.push({
          id: `${groupId}_R${round}_M${slot + 1}`,
          homeId: home.id, homeRank: home.rank, homeName: home.name,
          awayId: away.id, awayRank: away.rank, awayName: away.name,
          scoreA: homeWins ? 2 : 0, scoreB: homeWins ? 0 : 2,
          winnerId: homeWins ? home.id : away.id,
          isFinished: true, status: 'finished',
        });
      }
      rotation = [rotation[0], rotation[7], ...rotation.slice(1, 7)];
    }
    const firstHalf = [...fixtures];
    fixtures.push(...firstHalf.map((fixture, index) => ({
      ...fixture,
      id: `${groupId}_R${fixture.id.split('_R')[1]}_RETURN`,
      homeId: fixture.awayId, homeRank: fixture.awayRank, homeName: fixture.awayName,
      awayId: fixture.homeId, awayRank: fixture.homeRank, awayName: fixture.homeName,
      scoreA: fixture.scoreB, scoreB: fixture.scoreA,
      winnerId: fixture.winnerId === fixture.homeId ? fixture.awayId : fixture.homeId,
    })));

    assert.equal(fixtures.length, 56);
    assert.equal(hasCompleteCanonicalFixtureSet(fixtures, 8), true, `${groupId} fixture structure/results`);
    const table = calculateGroupStandings(stats, fixtures, 8, slots);
    assert.equal(table.length, 8);
    assert.equal(new Set(table.map(row => row.id)).size, 8);
    assert.deepEqual(table.map(row => row.matchesPlayed).sort((a,b) => a-b), Array(8).fill(14));
    assert.ok(table.every(row => row.wins + row.draws + row.losses === 14));
    assert.ok(table.every(row => row.points === row.wins * 3 + row.draws));
    assert.equal(table.reduce((sum,row) => sum + row.matchesPlayed, 0), 112);
    totalFixtures += fixtures.length;
    totalAppearances += table.reduce((sum,row) => sum + row.matchesPlayed, 0);
  }
  assert.equal(totalFixtures, 840);
  assert.equal(totalAppearances, 1680);
});
