import test from 'node:test';
import assert from 'node:assert/strict';
import { generateScoutedPlayer } from '../src/app/lib/moba-data.ts';
import {
  appendYouthDepartureHistory,
  resolveYouthCareerRetention,
  YOUTH_CAREER_BASE_DAILY_DEPARTURE_CHANCE,
  YOUTH_DEPARTURE_HISTORY_LIMIT,
} from '../src/app/lib/youth-career-rules.ts';

const NOW = 1_800_000_000_000;
const DAY = '2027-01-15';

function youth(id, seed = id) {
  const player = generateScoutedPlayer(0, 0, seed, NOW);
  player.id = id;
  return player;
}

test('youth career decisions are deterministic per manager, day and player', () => {
  const player = youth('youth-538');
  const profile = { ownedPlayers: [], youthAcademyPlayers: [player], academy: {} };
  const first = resolveYouthCareerRetention(profile, 'manager-1', DAY, NOW);
  const retry = resolveYouthCareerRetention(profile, 'manager-1', DAY, NOW);
  assert.deepEqual(first, retry);
  assert.equal(first.departures.length, 1);
  assert.equal(first.remaining.length, 0);
  assert.equal(first.departures[0].id, 'youth-538');
  assert.equal(first.departureChance, YOUTH_CAREER_BASE_DAILY_DEPARTURE_CHANCE);
});

test('Youth Club reduces daily career departures without affecting other academy bonuses', () => {
  const player = youth('youth-538');
  const profile = { ownedPlayers: [], youthAcademyPlayers: [player], academy: { discoLevel: 10 } };
  const result = resolveYouthCareerRetention(profile, 'manager-1', DAY, NOW);
  assert.equal(result.departures.length, 0);
  assert.equal(result.remaining.length, 1);
  assert.equal(result.departureChance, YOUTH_CAREER_BASE_DAILY_DEPARTURE_CHANCE * 0.25);
});

test('training, market reservations, senior-roster duplicates and adult players cannot depart', () => {
  const reserved = { ...youth('reserved'), transferMarketId: 'active-lot' };
  const training = { ...youth('training'), dailyTrainingFinishTime: new Date(NOW + 60_000).toISOString() };
  const adult = { ...youth('adult'), baseAge: 18, age: 18, birthDate: new Date(NOW - 18 * 7 * 86400000).toISOString() };
  const duplicate = youth('senior-duplicate');
  const profile = {
    ownedPlayers: [{ ...duplicate, isYouth: false }],
    youthAcademyPlayers: [reserved, training, adult, duplicate],
    academy: {},
  };
  const result = resolveYouthCareerRetention(profile, 'manager-1', DAY, NOW);
  assert.equal(result.departures.length, 0);
  assert.equal(result.remaining.length, 4);
});

test('departure history is bounded and rejects malformed records', () => {
  const existing = Array.from({ length: YOUTH_DEPARTURE_HISTORY_LIMIT + 2 }, (_, index) => ({
    id: 'old-' + index,
    name: 'Old player ' + index,
    date: DAY,
    age: 16,
  }));
  const next = appendYouthDepartureHistory(existing, [{
    id: 'new-player',
    name: 'New Player',
    date: DAY,
    age: 17,
  }]);
  assert.equal(next.length, YOUTH_DEPARTURE_HISTORY_LIMIT);
  assert.equal(next.at(-1).id, 'new-player');
  assert.throws(() => appendYouthDepartureHistory([{ id: 'bad' }], []), /YOUTH_DEPARTURE_HISTORY_INVALID/);
});

test('legacy departure history is trimmed even when no youth remain', () => {
  const history = Array.from({ length: YOUTH_DEPARTURE_HISTORY_LIMIT + 5 }, (_, index) => ({
    id: 'legacy-' + index,
    name: 'Legacy Player ' + index,
    date: DAY,
    age: 16,
  }));
  const result = resolveYouthCareerRetention({
    ownedPlayers: [],
    youthAcademyPlayers: [],
    youthAcademyDepartureHistory: history,
  }, 'manager-1', DAY, NOW);
  assert.equal(result.departureHistory.length, YOUTH_DEPARTURE_HISTORY_LIMIT);
  assert.equal(result.departureHistory[0].id, 'legacy-5');
  assert.equal(result.departureHistory.at(-1).id, 'legacy-24');
});

test('unrelated malformed facilities cannot block youth retention or the daily payroll caller', () => {
  const player = youth('youth-538');
  const profile = {
    ownedPlayers: [],
    youthAcademyPlayers: [player],
    academy: { discoLevel: 0 },
    hq: { financeLevel: -1 },
    staff: { doctor: { id: 'legacy-doctor', role: 'doctor', salary: 0 } },
  };
  const result = resolveYouthCareerRetention(profile, 'manager-1', DAY, NOW);
  assert.equal(result.departureChance, YOUTH_CAREER_BASE_DAILY_DEPARTURE_CHANCE);
  assert.equal(result.departures.length, 1);

  const invalidAcademy = resolveYouthCareerRetention({
    ...profile,
    academy: { discoLevel: -1 },
  }, 'manager-1', DAY, NOW);
  assert.equal(invalidAcademy.departureChance, 0);
  assert.equal(invalidAcademy.departures.length, 0);
  assert.equal(invalidAcademy.remaining.length, 1);
});
