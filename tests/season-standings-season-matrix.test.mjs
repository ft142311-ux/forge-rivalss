import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSeasonCalendar } from '../src/app/lib/leagues-data.ts';
import { calculateGroupStandings, hasCompleteCanonicalFixtureSet } from '../src/app/actions/season-rollover-standings.ts';

test('full 15-group, 840-fixture season rebuilds 120 complete standings rows without duplicates', {
  timeout: 10 * 60 * 1000,
}, () => {
  const groups = [
    ...Array.from({ length: 1 }, (_, index) => ({ tier: 1, group: index + 1 })),
    ...Array.from({ length: 2 }, (_, index) => ({ tier: 2, group: index + 1 })),
    ...Array.from({ length: 4 }, (_, index) => ({ tier: 3, group: index + 1 })),
    ...Array.from({ length: 8 }, (_, index) => ({ tier: 4, group: index + 1 })),
  ];
  const seasonStart = new Date('2026-09-21T15:00:00.000Z');
  const globalFixtureIds = new Set();
  const globalClubIds = new Set();
  let totalFixtures = 0;
  let totalRows = 0;

  for (const { tier, group } of groups) {
    const leagueId = `D${tier}-G${group}`;
    const clubs = Array.from({ length: 8 }, (_, index) => ({
      id: `S1_${leagueId}_C${index + 1}`,
      name: `${leagueId} Club ${index + 1}`,
      rank: index + 1,
    }));
    clubs.forEach(club => globalClubIds.add(club.id));
    const fixtures = generateSeasonCalendar(clubs, tier, leagueId, seasonStart).map((fixture, index) => {
      const homeWins = (index + tier + group) % 2 === 0;
      const matchId = `S1_${leagueId}_M${String(index + 1).padStart(2, '0')}`;
      assert.ok(!globalFixtureIds.has(matchId));
      globalFixtureIds.add(matchId);
      return {
        ...fixture,
        id: matchId,
        matchId,
        scoreA: homeWins ? 2 : 0,
        scoreB: homeWins ? 0 : 2,
        winnerId: homeWins ? fixture.homeId : fixture.awayId,
        status: 'finished',
        isFinished: true,
      };
    });

    assert.equal(fixtures.length, 56);
    assert.equal(hasCompleteCanonicalFixtureSet(fixtures), true, leagueId);
    const stats = Object.fromEntries(clubs.map(club => [club.id, {
      ...club, matchesPlayed: 0, wins: 0, draws: 0, losses: 0, points: 0, diff: 0,
    }]));
    const slots = clubs.map(club => ({
      rank: club.rank,
      status: 'OCCUPIED',
      occupantId: club.id,
    }));
    const standings = calculateGroupStandings(stats, fixtures, 8, slots);
    assert.equal(standings.length, 8, leagueId);
    assert.equal(new Set(standings.map(row => row.id)).size, 8, leagueId);
    assert.deepEqual(standings.map(row => row.id).sort(), clubs.map(club => club.id).sort(), leagueId);
    assert.ok(standings.every(row => row.matchesPlayed === 14), leagueId);
    assert.equal(standings.reduce((sum, row) => sum + row.matchesPlayed, 0), 112, leagueId);
    assert.equal(standings.reduce((sum, row) => sum + row.wins + row.draws + row.losses, 0), 112, leagueId);
    totalFixtures += fixtures.length;
    totalRows += standings.length;
  }

  assert.equal(groups.length, 15);
  assert.equal(globalClubIds.size, 120);
  assert.equal(globalFixtureIds.size, 840);
  assert.equal(totalFixtures, 840);
  assert.equal(totalRows, 120);
});
