import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getTournamentRuleSet,
  canRegisterTournament,
  canStartTournament,
  canEnterTournament,
  normalizeTournamentParticipantIds,
  normalizeTournamentParticipantGenerationMap,
  isTournamentParticipantGenerationCurrent,
  buildOlympicPairs,
} from '../src/game/foundation/tournaments.ts';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/foundation-management.ts', import.meta.url), 'utf8');

test('unknown foundation tournament rule IDs fail closed instead of selecting the open-olympic default', () => {
  assert.equal(getTournamentRuleSet('open-olympic').id, 'open-olympic');
  assert.equal(getTournamentRuleSet(' association-cup ').id, 'association-cup');
  for (const value of ['', 'unknown-rule', 'open-olympic-typo', null, 12]) {
    assert.throws(() => getTournamentRuleSet(value), /TOURNAMENT_RULE_NOT_FOUND/);
  }
});

test('association cup permits registration below its minimum and enforces the minimum only at start', () => {
  const rule = getTournamentRuleSet('association-cup');
  assert.equal(rule.minParticipants, 25);
  assert.equal(canRegisterTournament(rule, 1), true);
  assert.equal(canRegisterTournament(rule, 24), true);
  assert.equal(canStartTournament(rule, 24), false);
  assert.equal(canStartTournament(rule, 25), true);
  assert.equal(canEnterTournament(rule, 24), false);
});

test('tournament capacity helpers reject invalid counts and malformed bounds', () => {
  const bounded = { ...getTournamentRuleSet('open-olympic'), maxParticipants: 16 };
  assert.equal(canRegisterTournament(bounded, 16), true);
  assert.equal(canRegisterTournament(bounded, 17), false);
  for (const count of [-1, 1.5, NaN, Infinity]) {
    assert.equal(canRegisterTournament(bounded, count), false);
    assert.equal(canStartTournament(bounded, count), false);
  }
  assert.equal(canStartTournament({ ...bounded, minParticipants: 17 }, 16), false);
  assert.equal(canStartTournament({ ...bounded, minParticipants: -1 }, 16), false);
});

test('participant IDs are normalized and duplicate or malformed rosters are rejected', () => {
  assert.deepEqual(normalizeTournamentParticipantIds([' manager-a ', 'manager-b']), ['manager-a', 'manager-b']);
  for (const value of [null, {}, ['manager-a', ' manager-a '], [''], ['x'.repeat(129)], ['manager-a', 7]]) {
    assert.throws(() => normalizeTournamentParticipantIds(value), /TOURNAMENT_PARTICIPANTS_INVALID/);
  }
});

test('tournament generation snapshots require one valid immutable generation per entrant', () => {
  assert.deepEqual(normalizeTournamentParticipantGenerationMap({ 'manager-a': 1000, 'manager-b': 2000 }, ['manager-a', 'manager-b']), {
    'manager-a': 1000,
    'manager-b': 2000,
  });
  assert.equal(isTournamentParticipantGenerationCurrent(1000, 1000), true);
  assert.equal(isTournamentParticipantGenerationCurrent(1000, 2000), false);
  assert.equal(isTournamentParticipantGenerationCurrent(null, 1000), false);
  for (const value of [null, {}, { 'manager-a': 1000 }, { 'manager-a': 0, 'manager-b': 2000 }, { 'manager-a': '1000', 'manager-b': 2000 }]) {
    assert.throws(() => normalizeTournamentParticipantGenerationMap(value, ['manager-a', 'manager-b']), /TOURNAMENT_PARTICIPANT_GENERATION/);
  }
});

test('Olympic bracket pairing rejects duplicate entrants and invalid round numbers', () => {
  assert.deepEqual(buildOlympicPairs(['a', 'b', 'c'], 2), [
    { homeId: 'a', awayId: 'b', round: 2 },
    { homeId: 'c', awayId: 'BYE', round: 2, bye: true },
  ]);
  assert.throws(() => buildOlympicPairs(['a', 'a']), /TOURNAMENT_PARTICIPANTS_INVALID/);
  assert.throws(() => buildOlympicPairs(['a'], 0), /TOURNAMENT_ROUND_INVALID/);
});

test('foundation tournament creation, registration and start use separate capacity rules', () => {
  const createStart = source.indexOf('export async function createFoundationTournamentAction');
  const registerStart = source.indexOf('export async function registerFoundationTournamentAction');
  const resultStart = source.indexOf('export async function recordFoundationTournamentResultAction');
  const startStart = source.indexOf('export async function startFoundationTournamentAction');
  const create = source.slice(createStart, registerStart);
  const register = source.slice(registerStart, resultStart);
  const start = source.slice(startStart);

  assert.match(create, /getTournamentRuleSet\(ruleId\)/);
  assert.match(create, /tournamentName\.length > 80/);
  assert.match(create, /name: tournamentName \|\| rule\.name/);
  assert.match(register, /normalizeTournamentParticipantIds\(data\.participants\)/);
  assert.match(register, /canRegisterTournament\(rule, participants\.length \+ 1\)/);
  assert.doesNotMatch(register, /canEnterTournament\(/);
  assert.match(start, /canStartTournament\(rule, participants\.length\)/);
});


test('foundation tournament lifecycle snapshots and verifies every participant club generation', () => {
  assert.match(source, /participantClubCreatedAtMs/);
  assert.match(source, /normalizeTournamentParticipantGenerationMap\(\s*tournament\?\.participantClubCreatedAtMs,\s*participants,\s*\)/);
  assert.match(source, /assertFoundationTournamentGeneration\(/);
  assert.match(source, /generationCheckIds/);
  assert.match(source, /generationCheckIds\.map\(participantId => t\.get\(getFoundationManagerRef\(db, participantId\)\)\)/);
});
