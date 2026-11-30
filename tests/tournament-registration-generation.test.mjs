import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  getTournamentClubGeneration,
  isTournamentClubGenerationCurrent,
  normalizeTournamentClubGenerations,
} from '../src/app/lib/tournament-club-generation.ts';

const source = readFileSync(new URL('../src/app/actions/tournament-system.ts', import.meta.url), 'utf8');

test('tournament club generation accepts Firestore timestamps, dates, numeric values and ISO strings', () => {
  const millis = 1_798_000_000_000;
  assert.equal(getTournamentClubGeneration({ toMillis: () => millis }), millis);
  assert.equal(getTournamentClubGeneration({ toDate: () => new Date(millis) }), millis);
  assert.equal(getTournamentClubGeneration(new Date(millis)), millis);
  assert.equal(getTournamentClubGeneration(millis), millis);
  assert.equal(getTournamentClubGeneration(new Date(millis).toISOString()), millis);
});

test('invalid tournament club generations fail closed', () => {
  for (const value of [undefined, null, '', '  ', 'not-a-date', 0, -1, NaN, Infinity, true, {}]) {
    assert.equal(getTournamentClubGeneration(value), null);
  }
  assert.equal(getTournamentClubGeneration({ toMillis: () => { throw new Error('bad timestamp'); } }), null);
});

test('registered generation maps keep only valid UID snapshots', () => {
  assert.deepEqual(normalizeTournamentClubGenerations({
    ' manager-a ': 1_798_000_000_000,
    'manager-b': new Date(1_798_000_000_001),
    'manager-c': 'invalid',
    '': 1_798_000_000_002,
  }), {
    'manager-a': 1_798_000_000_000,
    'manager-b': 1_798_000_000_001,
  });
  assert.deepEqual(normalizeTournamentClubGenerations(null), {});
  assert.deepEqual(normalizeTournamentClubGenerations([]), {});
});

test('club generation comparison rejects a replacement profile with the same UID', () => {
  const original = 1_798_000_000_000;
  assert.equal(isTournamentClubGenerationCurrent(original, original), true);
  assert.equal(isTournamentClubGenerationCurrent(original, original + 1), false);
  assert.equal(isTournamentClubGenerationCurrent(original, null), false);
  assert.equal(isTournamentClubGenerationCurrent(null, original), false);
});

test('new tournament registrations snapshot the profile generation inside the transaction', () => {
  const start = source.indexOf('export async function registerForTournamentAction');
  const end = source.indexOf('export async function unregisterFromTournamentAction', start);
  assert.ok(start >= 0 && end > start);
  const action = source.slice(start, end);
  assert.match(action, /t\.get\(profileRef\)/);
  assert.match(action, /registrationGenerationVersion\) === 1/);
  assert.match(action, /registeredClubGenerations/);
  assert.match(action, /TOURNAMENT_CLUB_GENERATION_MISSING/);
  assert.doesNotMatch(action, /readManager\(db, uid\)/);
});

test('initialization rejects stale registrations and rechecks every human generation before publishing fixtures', () => {
  const start = source.indexOf('async function initializeTournament');
  const end = source.indexOf('async function participantSnapshot', start);
  assert.ok(start >= 0 && end > start);
  const initialization = source.slice(start, end);
  assert.match(initialization, /isTournamentClubGenerationCurrent\(registeredClubGenerations\[registeredIds\[index\]\], team\.clubCreatedAtMs\)/);
  assert.match(initialization, /TOURNAMENT_PARTICIPANT_GENERATION_CHANGED/);
  assert.match(initialization, /registeredIds: activeRegisteredIds/);
  assert.match(initialization, /registeredClubGenerations: activeRegisteredGenerations/);
});

test('tournament match XP is not credited to a replacement club with the same UID', () => {
  const start = source.indexOf('async function resolveTournamentMatch');
  const end = source.indexOf('async function stageMatchesDone', start);
  assert.ok(start >= 0 && end > start);
  const resolver = source.slice(start, end);
  assert.match(resolver, /CLUB_GENERATION_CHANGED/);
  assert.match(resolver, /isTournamentClubGenerationCurrent\(team\.clubCreatedAtMs/);
});

test('completed tournament history is routed to the matching active or archived club generation', () => {
  const start = source.indexOf('async function syncTournamentHistoryForParticipant');
  const end = source.indexOf('async function syncCompletedTournamentHistory', start);
  assert.ok(start >= 0 && end > start);
  const sync = source.slice(start, end);
  assert.match(sync, /clubSnapshot\)\.createdAt|clubSnapshot\?\.createdAt/);
  assert.match(sync, /TOURNAMENT_HISTORY_PROFILE_GENERATION_CHANGED/);
  assert.match(source.slice(end, source.indexOf('commitTournamentStageTransition', end)), /participant\.clubCreatedAtMs/);
});
