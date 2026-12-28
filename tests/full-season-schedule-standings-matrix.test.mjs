import test from 'node:test';
import assert from 'node:assert/strict';

test('15-group season schedule and rebuilt standings preserve all 120 club slots', async () => {
  const [{ generateSeasonCalendar }, { calculateGroupStandings }] = await Promise.all([
    import('../src/app/lib/leagues-data.ts'),
    import('../src/app/actions/season-rollover-standings.ts'),
  ]);

  let totalFixtures = 0;
  let totalFinished = 0;
  let totalRows = 0;

  for (let groupIndex = 0; groupIndex < 15; groupIndex += 1) {
    const level = groupIndex < 1 ? 1 : groupIndex < 3 ? 2 : groupIndex < 7 ? 3 : 4;
    const group = level === 1 ? 1 : level === 2 ? groupIndex - 1 : level === 3 ? groupIndex - 3 : groupIndex - 7;
    const clubs = Array.from({ length: 8 }, (_, index) => ({
      id: `SEASON_STANDINGS_G${groupIndex + 1}_C${index + 1}`,
      name: `Group ${groupIndex + 1} Club ${index + 1}`,
      rank: index + 1,
    }));
    const fixtures = generateSeasonCalendar(clubs, 1, 'ALPHA', new Date('2026-01-01T15:00:00.000Z'));
    assert.equal(fixtures.length, 56, `group ${groupIndex + 1} must contain 56 fixtures`);

    const appearances = new Map(clubs.map(club => [club.id, 0]));
    const pairs = new Map();
    const rounds = new Map();
    const finishedFixtures = fixtures.map((fixture, index) => {
      appearances.set(fixture.homeId, appearances.get(fixture.homeId) + 1);
      appearances.set(fixture.awayId, appearances.get(fixture.awayId) + 1);
      rounds.set(fixture.tour, (rounds.get(fixture.tour) || 0) + 1);
      const pairKey = [fixture.homeId, fixture.awayId].sort().join('|');
      pairs.set(pairKey, (pairs.get(pairKey) || 0) + 1);

      // Deterministic balanced results: alternate home win, away win, and draw.
      const result = index % 3;
      const scoreA = result === 0 ? 2 : result === 1 ? 0 : 1;
      const scoreB = 2 - scoreA;
      return {
        ...fixture,
        id: `STANDINGS_G${groupIndex + 1}_M${index + 1}`,
        status: 'finished',
        isFinished: true,
        scoreA,
        scoreB,
        homeRank: clubs.find(club => club.id === fixture.homeId).rank,
        awayRank: clubs.find(club => club.id === fixture.awayId).rank,
      };
    });

    assert.ok([...appearances.values()].every(count => count === 14));
    assert.equal(rounds.size, 14);
    assert.ok([...rounds.values()].every(count => count === 4));
    assert.ok([...pairs.values()].every(count => count === 2));

    const sourceStats = Object.fromEntries(clubs.map(club => [club.id, {
      ...club, matchesPlayed: 0, wins: 0, draws: 0, losses: 0, points: 0, diff: 0,
    }]));
    const standings = calculateGroupStandings(sourceStats, finishedFixtures, 8);
    assert.equal(standings.length, 8);
    assert.equal(new Set(standings.map(row => row.id)).size, 8);
    assert.ok(standings.every(row => row.matchesPlayed === 14));
    assert.ok(standings.every(row => row.wins + row.draws + row.losses === 14));
    assert.ok(standings.every(row => row.points === row.wins * 3 + row.draws));
    assert.equal(standings.reduce((sum, row) => sum + row.diff, 0), 0);
    assert.equal(standings.reduce((sum, row) => sum + row.points, 0),
      standings.reduce((sum, row) => sum + row.wins * 3 + row.draws, 0));
    assert.equal(standings.reduce((sum, row) => sum + row.matchesPlayed, 0), 112);
    for (let index = 1; index < standings.length; index += 1) {
      const previous = standings[index - 1];
      const current = standings[index];
      assert.ok(previous.points > current.points ||
        (previous.points === current.points && previous.diff >= current.diff));
    }

    totalFixtures += fixtures.length;
    totalFinished += finishedFixtures.length;
    totalRows += standings.length;
  }

  assert.equal(totalFixtures, 840);
  assert.equal(totalFinished, 840);
  assert.equal(totalRows, 120);
});
