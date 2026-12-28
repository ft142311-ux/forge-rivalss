import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSeasonCalendar, TOTAL_GROUPS, TEAMS_PER_GROUP } from '../src/app/lib/leagues-data.ts';
import { calculateGroupStandings, hasCanonicalFixtureStructure, hasCompleteCanonicalFixtureSet } from '../src/app/actions/season-rollover-standings.ts';

test('15-group season calendar and standings reconcile all 840 league fixtures', { timeout: 20 * 60 * 1000 }, () => {
  const seasonStart = new Date('2026-09-21T15:00:00.000Z');
  let totalFixtures = 0;
  let totalStandingsRows = 0;

  for (let groupIndex = 0; groupIndex < TOTAL_GROUPS; groupIndex += 1) {
    const groupId = groupIndex + 1;
    const teams = Array.from({ length: TEAMS_PER_GROUP }, (_, index) => {
      const rank = index + 1;
      const isBot = rank !== 5;
      const id = isBot ? `BOT_MATRIX_G${groupId}_R${rank}` : `HUMAN_MATRIX_G${groupId}_R${rank}`;
      return { id, name: `Group ${groupId} Club ${rank}`, rank, isBot };
    });
    const fixtures = generateSeasonCalendar(teams, 1, 'ALPHA', seasonStart);
    assert.equal(fixtures.length, 56, `group ${groupId} fixture count`);
    assert.equal(hasCanonicalFixtureStructure(fixtures), true, `group ${groupId} canonical round robin`);

    const rounds = new Map();
    const pairs = new Map();
    for (const fixture of fixtures) {
      rounds.set(fixture.tour, (rounds.get(fixture.tour) || 0) + 1);
      const pair = [fixture.homeId, fixture.awayId].sort().join('|');
      pairs.set(pair, (pairs.get(pair) || 0) + 1);
      assert.equal(fixture.season, 1);
      assert.equal(fixture.type, 'league');
      assert.ok(Number.isFinite(Date.parse(fixture.startTime)));
    }
    assert.equal(rounds.size, 14);
    assert.ok([...rounds.values()].every(count => count === 4));
    assert.equal(pairs.size, 28);
    assert.ok([...pairs.values()].every(count => count === 2));

    const completed = fixtures.map((fixture, index) => {
      const homeWins = (index + groupId) % 2 === 0;
      const homeScore = homeWins ? 2 : 0;
      const awayScore = homeWins ? 0 : 2;
      return {
        ...fixture,
        scoreA: homeScore,
        scoreB: awayScore,
        winnerId: homeWins ? fixture.homeId : fixture.awayId,
        status: 'finished',
        isFinished: true,
      };
    });
    assert.equal(hasCompleteCanonicalFixtureSet(completed), true, `group ${groupId} completed results`);

    const sourceStats = Object.fromEntries(teams.map(team => [team.id, {
      ...team, matchesPlayed: 0, wins: 0, draws: 0, losses: 0, points: 0, diff: 0,
    }]));
    const slots = teams.map(team => ({
      rank: team.rank,
      status: team.isBot ? 'FREE' : 'OCCUPIED',
      occupantId: team.isBot ? null : team.id,
    }));
    const standings = calculateGroupStandings(sourceStats, completed, TEAMS_PER_GROUP, slots);
    assert.equal(standings.length, 8);
    assert.equal(new Set(standings.map(row => row.id)).size, 8);
    assert.ok(standings.every(row => row.matchesPlayed === 14));
    assert.equal(standings.reduce((sum, row) => sum + row.matchesPlayed, 0), 112);
    totalFixtures += fixtures.length;
    totalStandingsRows += standings.length;
  }

  assert.equal(totalFixtures, 840);
  assert.equal(totalStandingsRows, 120);
});
