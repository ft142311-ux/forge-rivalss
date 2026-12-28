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
  for (let home = 0; home < clubs.length; home += 1) {
    for (let away = 0; away < clubs.length; away += 1) {
      if (home === away) continue;
      fixtures.push({
        id: String(matchId),
        matchId: String(matchId),
        season,
        groupId: `G${groupIndex}`,
        round: Math.floor((matchId - groupIndex * 1000 - 1) / 4) + 1,
        homeId: clubs[home].id,
        awayId: clubs[away].id,
        homeName: clubs[home].name,
        awayName: clubs[away].name,
        homeRank: clubs[home].rank,
        awayRank: clubs[away].rank,
        score: { home: 2, away: 0 },
        winnerId: clubs[home].id,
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
