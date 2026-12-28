import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectGroupReconciliation } from '../src/app/actions/season-rollover-standings.ts';

function buildGroup(groupIndex, season = 1) {
  const clubs = Array.from({ length: 8 }, (_, index) => ({
    id: `TABLE_S${season}_G${groupIndex}_C${index + 1}`,
    name: `Season ${season} Group ${groupIndex} Club ${index + 1}`,
    rank: index + 1,
  }));
  const fixtures = [];
  let matchId = groupIndex * 1000 + 1;
  let rotation = [...clubs];
  const firstLeg = [];
  for (let round = 1; round <= 7; round += 1) {
    const roundFixtures = [];
    for (let slot = 0; slot < 4; slot += 1) {
      roundFixtures.push({
        round,
        home: rotation[slot],
        away: rotation[7 - slot],
      });
    }
    firstLeg.push(roundFixtures);
    rotation = [rotation[0], rotation[7], ...rotation.slice(1, 7)];
  }
  const schedule = [
    ...firstLeg,
    ...firstLeg.map((roundFixtures, index) => roundFixtures.map(fixture => ({
      round: index + 8,
      home: fixture.away,
      away: fixture.home,
    }))),
  ];
  for (const roundFixtures of schedule) {
    assert.equal(roundFixtures.length, 4);
    for (const fixture of roundFixtures) {
      fixtures.push({
        id: String(matchId),
        matchId: String(matchId),
        season,
        groupId: `G${groupIndex}`,
        round: fixture.round,
        homeId: fixture.home.id,
        awayId: fixture.away.id,
        homeName: fixture.home.name,
        awayName: fixture.away.name,
        homeRank: fixture.home.rank,
        awayRank: fixture.away.rank,
        score: { home: 2, away: 0 },
        winnerId: fixture.home.id,
        status: 'finished',
        isFinished: true,
      });
      matchId += 1;
    }
  }
  const sourceStats = Object.fromEntries(clubs.map(club => [club.id, {
    ...club, isBot: false, matchesPlayed: 0, wins: 0, draws: 0, losses: 0, points: 0, diff: 0,
  }]));
  const slots = clubs.map(club => ({
    rank: club.rank, status: 'OCCUPIED', occupantId: club.id,
  }));
  return { fixtures, sourceStats, slots };
}

test('all 15 league groups reconcile 56 finished fixtures and 8 canonical slots each', () => {
  let totalFixtures = 0;
  let reconciledGroups = 0;
  for (let group = 1; group <= 15; group += 1) {
    const input = buildGroup(group);
    assert.equal(input.fixtures.length, 56);
    const appearances = new Map(Array.from({ length: 8 }, (_, index) => [index + 1, 0]));
    for (let round = 1; round <= 14; round += 1) {
      const roundFixtures = input.fixtures.filter(fixture => fixture.round === round);
      assert.equal(roundFixtures.length, 4, `group ${group} round ${round}`);
      const participants = roundFixtures.flatMap(fixture => [fixture.homeRank, fixture.awayRank]);
      assert.equal(new Set(participants).size, 8, `group ${group} round ${round} must use every club exactly once`);
      participants.forEach(rank => appearances.set(rank, appearances.get(rank) + 1));
    }
    assert.ok([...appearances.values()].every(count => count === 14));
    const result = inspectGroupReconciliation(input.sourceStats, input.fixtures, input.slots, 8);
    assert.equal(result.ready, true, `group ${group}: ${result.reasons.join(',')} ${JSON.stringify(result.slotConflicts)}`);
    assert.equal(result.completeFixtures, true);
    assert.equal(result.standings.length, 8);
    assert.equal(result.standings.reduce((sum, row) => sum + Number(row.matchesPlayed || 0), 0), 112);
    assert.ok(result.standings.every(row => row.matchesPlayed === 14));
    assert.ok(result.standings.every(row => row.wins + row.draws + row.losses === 14));
    totalFixtures += input.fixtures.length;
    reconciledGroups += 1;
  }
  assert.equal(reconciledGroups, 15);
  assert.equal(totalFixtures, 840);
});

test('standings reconciliation fails closed on missing fixture and duplicate slot rank', () => {
  const input = buildGroup(1);
  const missing = inspectGroupReconciliation(input.sourceStats, input.fixtures.slice(0, 55), input.slots, 8);
  assert.equal(missing.ready, false);
  assert.equal(missing.completeFixtures, false);

  const duplicateSlots = [...input.slots];
  duplicateSlots[7] = { ...duplicateSlots[7], rank: 7 };
  const duplicate = inspectGroupReconciliation(input.sourceStats, input.fixtures, duplicateSlots, 8);
  assert.equal(duplicate.ready, false);
  assert.ok(duplicate.reasons.includes('DUPLICATE_SLOT_RANKS'));
});
