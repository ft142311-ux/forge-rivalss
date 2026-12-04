import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSeasonCalendar } from '../src/app/lib/leagues-data.ts';

const seasonStart = new Date('2026-11-30T15:00:00.000Z');

test('league calendar carries each human club generation into home and away fixtures across both legs', () => {
  const generationA = Date.parse('2026-11-01T10:00:00.000Z');
  const generationB = Date.parse('2026-11-02T11:00:00.000Z');
  const teams = Array.from({ length: 8 }, (_, index) => ({
    id: index === 0 ? 'manager-a' : index === 1 ? 'manager-b' : `BOT_ALPHA_L1_G1_R${index + 1}`,
    name: `Team ${index + 1}`,
    rank: index + 1,
    ...(index === 0 ? { clubCreatedAtMs: generationA } : {}),
    ...(index === 1 ? { clubCreatedAtMs: generationB } : {}),
  }));
  const matches = generateSeasonCalendar(teams, 1, 'ALPHA', seasonStart);
  assert.equal(matches.length, 56);
  const fixturesA = matches.filter(match => match.homeId === 'manager-a' || match.awayId === 'manager-a');
  const fixturesB = matches.filter(match => match.homeId === 'manager-b' || match.awayId === 'manager-b');
  assert.equal(fixturesA.length, 14);
  assert.equal(fixturesB.length, 14);
  for (const match of fixturesA) {
    const marker = match.homeId === 'manager-a' ? match.homeClubCreatedAtMs : match.awayClubCreatedAtMs;
    assert.equal(marker, generationA);
  }
  for (const match of fixturesB) {
    const marker = match.homeId === 'manager-b' ? match.homeClubCreatedAtMs : match.awayClubCreatedAtMs;
    assert.equal(marker, generationB);
  }
});

test('league calendar omits invalid and bot generation markers instead of writing undefined values', () => {
  const teams = Array.from({ length: 8 }, (_, index) => ({
    id: index === 0 ? 'manager-invalid' : `BOT_ALPHA_L1_G1_R${index + 1}`,
    name: `Team ${index + 1}`,
    rank: index + 1,
    ...(index === 0 ? { clubCreatedAtMs: Number.NaN } : {}),
  }));
  const matches = generateSeasonCalendar(teams, 1, 'ALPHA', seasonStart);
  for (const match of matches) {
    assert.equal(Object.prototype.hasOwnProperty.call(match, 'homeClubCreatedAtMs'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(match, 'awayClubCreatedAtMs'), false);
  }
});


test('league match API scopes Firestore reads to the requested group before mapping results', () => {
  const { readFileSync } = require('node:fs');
  const source = readFileSync(new URL('../src/app/api/league/matches/route.ts', import.meta.url), 'utf8');
  assert.match(source, /collection\('matches_v2'\)[\s\S]*?where\('season', '==', season\)[\s\S]*?where\('leagueId', '==', leagueId\)[\s\S]*?where\('level', '==', level\)[\s\S]*?where\('groupId', '==', group\)[\s\S]*?\.get\(\)/);
  assert.doesNotMatch(source, /collection\('matches_v2'\)\.where\('season', '==', season\)\.get\(\)/);
});
