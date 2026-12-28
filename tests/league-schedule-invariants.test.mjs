import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateSeasonCalendar,
  TEAMS_PER_GROUP,
  SEASON_DURATION_DAYS,
} from '../src/app/lib/leagues-data.ts';

function teams() {
  return Array.from({ length: TEAMS_PER_GROUP }, (_, index) => ({
    id: 'TEAM_' + (index + 1),
    name: 'Team ' + (index + 1),
    rank: index + 1,
  }));
}

test('one league group produces 56 fixtures across 14 rounds', () => {
  const fixtures = generateSeasonCalendar(teams(), 1, 'ALPHA', new Date('2026-09-21T15:00:00.000Z'));
  assert.equal(fixtures.length, 56);
  assert.equal(SEASON_DURATION_DAYS, 14);
  const perRound = new Map();
  for (const fixture of fixtures) perRound.set(fixture.tour, (perRound.get(fixture.tour) || 0) + 1);
  assert.deepEqual([...perRound.keys()].sort((a, b) => a - b), Array.from({ length: 14 }, (_, i) => i + 1));
  assert.deepEqual([...perRound.values()], Array(14).fill(4));
});

test('every unordered team pair meets exactly twice with reversed home and away sides', () => {
  const input = teams();
  const fixtures = generateSeasonCalendar(input, 3, 'ALPHA', new Date('2026-09-21T15:00:00.000Z'));
  const pairCounts = new Map();
  const homeCounts = new Map(input.map(team => [team.id, 0]));
  const awayCounts = new Map(input.map(team => [team.id, 0]));
  for (const fixture of fixtures) {
    const pair = [fixture.homeId, fixture.awayId].sort().join('|');
    pairCounts.set(pair, (pairCounts.get(pair) || 0) + 1);
    homeCounts.set(fixture.homeId, homeCounts.get(fixture.homeId) + 1);
    awayCounts.set(fixture.awayId, awayCounts.get(fixture.awayId) + 1);
  }
  assert.equal(pairCounts.size, 28);
  assert.ok([...pairCounts.values()].every(count => count === 2));
  assert.ok([...homeCounts.values()].every(count => count === 7));
  assert.ok([...awayCounts.values()].every(count => count === 7));
  for (const fixture of fixtures.filter(item => item.tour <= 7)) {
    assert.ok(fixtures.some(reverse =>
      reverse.tour === fixture.tour + 7 &&
      reverse.homeId === fixture.awayId &&
      reverse.awayId === fixture.homeId
    ), 'second-half fixture must reverse the exact first-half pairing');
  }
});

test('fixtures are deterministically dated on the configured 18:00 Moscow league slot', () => {
  const start = new Date('2026-09-21T15:00:00.000Z');
  const first = generateSeasonCalendar(teams(), 1, 'ALPHA', start);
  const second = generateSeasonCalendar(teams(), 1, 'ALPHA', start);
  assert.deepEqual(first, second);
  for (const fixture of first) {
    const date = new Date(fixture.startTime);
    assert.equal(date.getUTCHours(), 15);
    assert.equal(date.getUTCMinutes(), 0);
    assert.equal(date.getUTCSeconds(), 0);
    assert.equal(date.getTime(), start.getTime() + (fixture.tour - 1) * 86400000);
  }
});

test('league calendar source fails closed on duplicate or mismatched persisted fixture identities', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/app/actions/season-calendar.ts', import.meta.url), 'utf8');
  assert.ok(source.includes("throw new Error('LEAGUE_EXISTING_FIXTURE_KEY_MISMATCH')"));
  assert.ok(source.includes("throw new Error('LEAGUE_DUPLICATE_FIXTURE_IDENTITY')"));
  assert.ok(source.includes("if (data.fixtureKey && String(data.fixtureKey) !== fixtureKey)"));
  assert.ok(source.includes("if (existingByFixtureKey.has(fixtureKey))"));
});

test('canonical 15-group league shape produces exactly 840 fixtures and 14 appearances per team', () => {
  const start = new Date('2026-09-21T15:00:00.000Z');
  const groups = [
    ...Array.from({ length: 1 }, (_, i) => ({ tier: 1, group: i + 1 })),
    ...Array.from({ length: 2 }, (_, i) => ({ tier: 2, group: i + 1 })),
    ...Array.from({ length: 4 }, (_, i) => ({ tier: 3, group: i + 1 })),
    ...Array.from({ length: 8 }, (_, i) => ({ tier: 4, group: i + 1 })),
  ];
  assert.equal(groups.length, 15);
  let total = 0;
  const identities = new Set();
  for (const { tier, group } of groups) {
    const fixtures = generateSeasonCalendar(teams(), tier, 'D' + tier + '-G' + group, start);
    assert.equal(fixtures.length, 56);
    const appearances = new Map(teams().map(team => [team.id, 0]));
    for (const fixture of fixtures) {
      assert.ok(fixture.homeId && fixture.awayId && fixture.homeId !== fixture.awayId);
      assert.ok(fixture.tour >= 1 && fixture.tour <= 14);
      const identity = [tier, group, fixture.tour, fixture.homeId, fixture.awayId].join('|');
      assert.ok(!identities.has(identity), 'fixture identity must be unique across the full league');
      identities.add(identity);
      appearances.set(fixture.homeId, appearances.get(fixture.homeId) + 1);
      appearances.set(fixture.awayId, appearances.get(fixture.awayId) + 1);
    }
    assert.ok([...appearances.values()].every(count => count === 14));
    total += fixtures.length;
  }
  assert.equal(total, 840);
  assert.equal(identities.size, 840);
});
