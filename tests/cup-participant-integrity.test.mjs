import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getCanonicalCupSeed, isCanonicalCupParticipantField, isCanonicalPyramidCupOpeningField, isPyramidCupRoundProgressionValid, isValidCupParticipantMatchSnapshot, isCupParticipantMatchSnapshotCompatible, isValidPyramidCupWinner, inspectCupFixtureIntegrity, inspectPreparedPyramidCupIntegrity } from '../src/app/lib/cup-participant-integrity.ts';

function createParticipants() {
  const participants = [];
  for (let level = 1; level <= 4; level += 1) {
    for (let group = 1; group <= Math.pow(2, level - 1); group += 1) {
      for (let rank = 1; rank <= 8; rank += 1) {
        const id = 'cup-d' + level + '-g' + group + '-r' + rank;
        participants.push({ id, name: 'Team ' + id, level, group, rank, isBot: id.startsWith('BOT_'), seed: getCanonicalCupSeed(level, group, rank) });
      }
    }
  }
  return participants;
}

function createBracket() {
  const participants = createParticipants();
  const restTeams = participants.filter(team => team.level === 1);
  let teams = participants.filter(team => team.level !== 1);
  const rounds = {};
  for (let round = 1; round <= 7; round += 1) {
    const pairings = [];
    for (let index = 0; index < teams.length; index += 2) {
      const home = teams[index];
      const away = teams[index + 1];
      pairings.push({ id: 'r' + round + '_m' + (pairings.length + 1), index: pairings.length + 1, home, away, status: round === 7 ? 'scheduled' : 'finished', winnerId: round === 7 ? null : home.id });
    }
    rounds['r' + round] = pairings;
    teams = round === 1 ? [...restTeams, ...pairings.map(pairing => pairing.home)] : pairings.map(pairing => pairing.home);
  }
  return { participants, restTeams, rounds };
}

test('canonical Cup field contains all 120 league slots exactly once', () => {
  assert.equal(isCanonicalCupParticipantField(createParticipants()), true);
});

test('Cup seeds are derived from division, rank and group rather than merely being unique', () => {
  const participants = createParticipants();
  assert.equal(getCanonicalCupSeed(2, 2, 1), 10);
  assert.equal(participants.find(team => team.level === 2 && team.group === 2 && team.rank === 1).seed, 10);
  assert.equal(getCanonicalCupSeed(4, 8, 8), 120);

  const swappedSeeds = createParticipants();
  const first = swappedSeeds.findIndex(team => team.level === 1 && team.group === 1 && team.rank === 1);
  const second = swappedSeeds.findIndex(team => team.level === 1 && team.group === 1 && team.rank === 2);
  [swappedSeeds[first].seed, swappedSeeds[second].seed] = [swappedSeeds[second].seed, swappedSeeds[first].seed];
  assert.equal(new Set(swappedSeeds.map(team => team.seed)).size, 120);
  assert.equal(isCanonicalCupParticipantField(swappedSeeds), false);
});

test('Cup field rejects duplicate slot coordinates, duplicate IDs and invalid ranks', () => {
  const duplicateSlot = createParticipants();
  duplicateSlot[1] = { ...duplicateSlot[1], rank: 1 };
  assert.equal(isCanonicalCupParticipantField(duplicateSlot), false);
  const duplicateId = createParticipants();
  duplicateId[1] = { ...duplicateId[1], id: duplicateId[0].id };
  assert.equal(isCanonicalCupParticipantField(duplicateId), false);
  const invalidRank = createParticipants();
  invalidRank[0] = { ...invalidRank[0], rank: 9 };
  assert.equal(isCanonicalCupParticipantField(invalidRank), false);
});

test('opening field excludes D1 and includes every D2-D4 participant exactly once', () => {
  const bracket = createBracket();
  assert.equal(isCanonicalPyramidCupOpeningField(bracket.participants, bracket.rounds.r1, bracket.restTeams), true);
  const d1InOpening = bracket.rounds.r1.map((pairing, index) => index === 0 ? { ...pairing, home: bracket.restTeams[0] } : pairing);
  assert.equal(isCanonicalPyramidCupOpeningField(bracket.participants, d1InOpening, bracket.restTeams), false);
  assert.equal(isCanonicalPyramidCupOpeningField(bracket.participants, bracket.rounds.r1.slice(1), bracket.restTeams), false);
});

test('round progression adds D1 in round two and carries only previous winners forward', () => {
  const bracket = createBracket();
  assert.equal(isPyramidCupRoundProgressionValid(bracket.rounds, 7, bracket.restTeams, bracket.participants), true);
  const wrongRoundTwo = { ...bracket.rounds, r2: bracket.rounds.r2.map((pairing, index) => index === 0 ? { ...pairing, home: bracket.rounds.r1[0].away } : pairing) };
  assert.equal(isPyramidCupRoundProgressionValid(wrongRoundTwo, 7, bracket.restTeams, bracket.participants), false);
  const wrongRoundThree = { ...bracket.rounds, r3: bracket.rounds.r3.map((pairing, index) => index === 0 ? { ...pairing, home: bracket.rounds.r2[0].away } : pairing) };
  assert.equal(isPyramidCupRoundProgressionValid(wrongRoundThree, 7, bracket.restTeams, bracket.participants), false);
  const invalidWinner = { ...bracket.rounds, r1: bracket.rounds.r1.map((pairing, index) => index === 0 ? { ...pairing, winnerId: 'not-a-participant' } : pairing) };
  assert.equal(isPyramidCupRoundProgressionValid(invalidWinner, 7, bracket.restTeams, bracket.participants), false);
});

test('season publication and active Cup diagnostics enforce shared validators and frozen snapshots', () => {
  const calendar = readFileSync(new URL('../src/app/actions/season-calendar.ts', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../src/app/api/admin/staging-cup-diagnostics/route.ts', import.meta.url), 'utf8');
  const integrity = readFileSync(new URL('../src/app/lib/cup-participant-integrity.ts', import.meta.url), 'utf8');
  assert.match(calendar, /inspectPreparedPyramidCupIntegrity\(/);
  assert.match(calendar, /INITIAL_CUP_FIXTURE_SCHEDULE_INVALID/);
  assert.match(calendar, /matches_v2/);
  assert.match(route, /isCanonicalPyramidCupOpeningField\(participants, rounds\.r1, restTeams\)/);
  assert.match(route, /isPyramidCupRoundProgressionValid\(rounds, currentRound, restTeams, participants\)/);
  assert.match(route, /isCupParticipantSnapshotRecordCompatible\(/);
  assert.match(integrity, /data\.cupId !== expectedCupId/);
  assert.match(integrity, /data\.teamId !== teamId/);
  assert.match(integrity, /isCupParticipantMatchSnapshotCompatible\(fixture\.homeTeamSnapshot/);
  assert.match(integrity, /isCupParticipantMatchSnapshotCompatible\(fixture\.awayTeamSnapshot/);
  assert.doesNotMatch(route, /JSON\.stringify\(fixture\.homeTeamSnapshot\)/);
});


test('round progression rejects D1 rest entrants in the opening round and malformed rest lists', () => {
  const bracket = createBracket();
  const d1InOpening = {
    ...bracket.rounds,
    r1: bracket.rounds.r1.map((pairing, index) =>
      index === 0 ? { ...pairing, home: bracket.restTeams[0] } : pairing
    ),
  };
  assert.equal(isPyramidCupRoundProgressionValid(d1InOpening, 1, bracket.restTeams, bracket.participants), false);

  const duplicateRest = [...bracket.restTeams.slice(0, 7), bracket.restTeams[0]];
  assert.equal(isPyramidCupRoundProgressionValid(bracket.rounds, 1, duplicateRest, bracket.participants), false);

  const nonD1Rest = bracket.restTeams.map((team, index) =>
    index === 0 ? { ...team, level: 2 } : team
  );
  assert.equal(isPyramidCupRoundProgressionValid(bracket.rounds, 1, nonD1Rest, bracket.participants), false);
});


test('frozen Cup participant snapshots require five distinct non-empty player IDs', () => {
  const snapshot = {
    id: 'cup-team-1',
    players: Array.from({ length: 5 }, (_, index) => ({ id: 'player-' + (index + 1) })),
  };
  assert.equal(isValidCupParticipantMatchSnapshot(snapshot, 'cup-team-1'), true);
  assert.equal(isValidCupParticipantMatchSnapshot(snapshot, 'cup-team-2'), false);
  assert.equal(isValidCupParticipantMatchSnapshot({ ...snapshot, players: snapshot.players.slice(0, 4) }, 'cup-team-1'), false);
  assert.equal(isValidCupParticipantMatchSnapshot({ ...snapshot, players: snapshot.players.map((player, index) => index === 4 ? { id: 'player-1' } : player) }, 'cup-team-1'), false);
  assert.equal(isValidCupParticipantMatchSnapshot({ ...snapshot, players: snapshot.players.map((player, index) => index === 4 ? {} : player) }, 'cup-team-1'), false);
  assert.equal(isValidCupParticipantMatchSnapshot(null, 'cup-team-1'), false);
});

test('Cup snapshot equality ignores object key order but preserves roster order and values', () => {
  const home = {
    id: 'home-team',
    players: Array.from({ length: 5 }, (_, index) => ({
      id: 'h-' + index,
      attributes: { role: 'carry', rating: 20 },
    })),
  };
  const stored = {
    players: home.players.map(player => ({
      attributes: { rating: 20, role: 'carry' },
      id: player.id,
    })),
    id: 'home-team',
  };
  assert.equal(isCupParticipantMatchSnapshotCompatible(stored, home, 'home-team'), true);
  assert.equal(isCupParticipantMatchSnapshotCompatible(
    { ...stored, players: [...stored.players].reverse() },
    home,
    'home-team',
  ), false);
  assert.equal(isCupParticipantMatchSnapshotCompatible(
    { ...stored, players: stored.players.map((player, index) => index === 0 ? { ...player, attributes: { ...player.attributes, rating: 21 } } : player) },
    home,
    'home-team',
  ), false);
  assert.equal(isCupParticipantMatchSnapshotCompatible({ ...stored, id: 'away-team' }, home, 'home-team'), false);
});


test('Cup participant field requires complete identities and unique seeds from 1 through 120', () => {
  const duplicateSeed = createParticipants();
  duplicateSeed[1] = { ...duplicateSeed[1], seed: duplicateSeed[0].seed };
  assert.equal(isCanonicalCupParticipantField(duplicateSeed), false);
  const invalidSeed = createParticipants();
  invalidSeed[0] = { ...invalidSeed[0], seed: 121 };
  assert.equal(isCanonicalCupParticipantField(invalidSeed), false);
  const missingName = createParticipants();
  missingName[0] = { ...missingName[0], name: '  ' };
  assert.equal(isCanonicalCupParticipantField(missingName), false);
  const malformedBotFlag = createParticipants();
  malformedBotFlag[0] = { ...malformedBotFlag[0], isBot: 'true' };
  assert.equal(isCanonicalCupParticipantField(malformedBotFlag), false);
});

test('every round preserves canonical participant name, division, group, rank, seed and bot identity', () => {
  const bracket = createBracket();
  const alteredSeed = { ...bracket.rounds, r3: bracket.rounds.r3.map((pairing, index) =>
    index === 0 ? { ...pairing, home: { ...pairing.home, seed: pairing.home.seed + 1 } } : pairing
  ) };
  assert.equal(isPyramidCupRoundProgressionValid(alteredSeed, 7, bracket.restTeams, bracket.participants), false);
  const alteredDivision = { ...bracket.rounds, r4: bracket.rounds.r4.map((pairing, index) =>
    index === 0 ? { ...pairing, away: { ...pairing.away, level: 99 } } : pairing
  ) };
  assert.equal(isPyramidCupRoundProgressionValid(alteredDivision, 7, bracket.restTeams, bracket.participants), false);
  const alteredName = { ...bracket.rounds, r2: bracket.rounds.r2.map((pairing, index) =>
    index === 0 ? { ...pairing, home: { ...pairing.home, name: 'Changed club' } } : pairing
  ) };
  assert.equal(isPyramidCupRoundProgressionValid(alteredName, 7, bracket.restTeams, bracket.participants), false);
});

test('Pyramid Cup accepts only a winner who is one of the match participants', () => {
  assert.equal(isValidPyramidCupWinner({ winnerId: 'home' }, 'home', 'away'), true);
  assert.equal(isValidPyramidCupWinner({ winnerId: 'away' }, 'home', 'away'), true);
  assert.equal(isValidPyramidCupWinner({ winnerId: 'foreign' }, 'home', 'away'), false);
  assert.equal(isValidPyramidCupWinner({ winnerId: ' ' }, 'home', 'away'), false);
  assert.equal(isValidPyramidCupWinner({ winnerId: 'home' }, 'home', 'home'), false);
});


function createPreparedCupDiagnosticFixture() {
  const season = 2;
  const cupId = `cup_s${season}_lALPHA`;
  const participants = createParticipants().map((team, index) => ({ ...team, clubCreatedAtMs: index + 1 }));
  const snapshotById = new Map(participants.map(team => [team.id, {
    cupId, teamId: team.id, season, clubCreatedAtMs: team.clubCreatedAtMs,
    matchSnapshot: { id: team.id, players: Array.from({ length: 5 }, (_, index) => ({ id: `${team.id}-player-${index + 1}` })) },
  }]));
  const eligible = participants.filter(team => team.level !== 1).sort((left, right) => left.seed - right.seed);
  const rounds = { r1: [] };
  const fixtures = [];
  for (let index = 0; index < 56; index += 1) {
    const home = eligible[eligible.length - 1 - index * 2];
    const away = eligible[eligible.length - 2 - index * 2];
    const pairingIndex = index + 1;
    const matchId = `cup_S${season}_R1_M${String(pairingIndex).padStart(2, '0')}`;
    const pairing = { id: `r1_m${pairingIndex}`, index: pairingIndex, matchId, home, away, status: 'scheduled', winnerId: null };
    rounds.r1.push(pairing);
    fixtures.push({
      id: matchId, type: 'cup', matchType: 'cup', source: 'pyramid-cup', cupId, cupRound: 1,
      season, leagueId: 'ALPHA', homeId: home.id, awayId: away.id,
      homeName: home.name, awayName: away.name, homeRank: home.rank, awayRank: away.rank,
      homeLevel: home.level, awayLevel: away.level, homeGroup: home.group, awayGroup: away.group,
      homeSeed: home.seed, awaySeed: away.seed,
      homeTeamSnapshot: snapshotById.get(home.id).matchSnapshot,
      awayTeamSnapshot: snapshotById.get(away.id).matchSnapshot,
      homeClubCreatedAtMs: home.clubCreatedAtMs, awayClubCreatedAtMs: away.clubCreatedAtMs,
      participantGenerationVersion: 1, bestOf: 1, status: 'scheduled', isFinished: false,
      affectsLeagueStandings: false,
    });
  }
  for (let round = 2; round <= 7; round += 1) rounds[`r${round}`] = [];
  const cup = {
    id: cupId, season, leagueId: 'ALPHA', name: 'Кубок Пирамиды', status: 'active', currentRound: 1,
    formatVersion: 4, format: 'D1_REST_OPENING_ROUND', totalRounds: 7,
    totalParticipants: 120, totalMatches: 119, preliminaryMatches: 56,
    openingRoundRestCount: 8, openingRoundRestTeams: participants.filter(team => team.level === 1),
    byeCount: 0, participants, rounds,
  };
  return {
    cup, season,
    snapshotDocuments: participants.map(team => ({ id: team.id, data: snapshotById.get(team.id) })),
    fixtureDocuments: fixtures.map(fixture => ({ id: fixture.id, data: fixture })),
  };
}

test('prepared Cup diagnostic requires the complete canonical season, roster snapshots and 56 exact fixtures', () => {
  const valid = createPreparedCupDiagnosticFixture();
  const result = inspectPreparedPyramidCupIntegrity(valid.cup, valid.season, valid.snapshotDocuments, valid.fixtureDocuments);
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(result.fixtureIntegrity, true);
  assert.equal(result.fixtureMetadataValid, true);
  assert.equal(result.fixtureSnapshotsValid, true);
  assert.equal(result.fixtureGenerationValid, true);
});

test('prepared Cup diagnostic rejects unique but misplaced seeds and altered fixture metadata', () => {
  const seedCorruption = createPreparedCupDiagnosticFixture();
  const teams = seedCorruption.cup.participants.map(team => ({ ...team }));
  const first = teams.findIndex(team => team.level === 1 && team.group === 1 && team.rank === 1);
  const second = teams.findIndex(team => team.level === 1 && team.group === 1 && team.rank === 2);
  [teams[first].seed, teams[second].seed] = [teams[second].seed, teams[first].seed];
  seedCorruption.cup = { ...seedCorruption.cup, participants: teams };
  assert.equal(inspectPreparedPyramidCupIntegrity(seedCorruption.cup, seedCorruption.season, seedCorruption.snapshotDocuments, seedCorruption.fixtureDocuments).participantFieldValid, false);

  const metadataCorruption = createPreparedCupDiagnosticFixture();
  const fixtures = metadataCorruption.fixtureDocuments.map(document => ({ ...document, data: { ...document.data } }));
  fixtures[0].data.homeSeed -= 1;
  const result = inspectPreparedPyramidCupIntegrity(metadataCorruption.cup, metadataCorruption.season, metadataCorruption.snapshotDocuments, fixtures);
  assert.equal(result.ready, false);
  assert.equal(result.fixtureMetadataValid, false);
  assert.equal(result.reason, 'CUP_PREPARED_FIXTURE_METADATA_INVALID');
});

test('prepared Cup diagnostic rejects missing, duplicated or generation-mismatched snapshots and fixtures', () => {
  const missingSnapshot = createPreparedCupDiagnosticFixture();
  missingSnapshot.snapshotDocuments.pop();
  assert.equal(inspectPreparedPyramidCupIntegrity(missingSnapshot.cup, missingSnapshot.season, missingSnapshot.snapshotDocuments, missingSnapshot.fixtureDocuments).snapshotsValid, false);

  const duplicateFixture = createPreparedCupDiagnosticFixture();
  duplicateFixture.fixtureDocuments.push(duplicateFixture.fixtureDocuments[0]);
  assert.equal(inspectPreparedPyramidCupIntegrity(duplicateFixture.cup, duplicateFixture.season, duplicateFixture.snapshotDocuments, duplicateFixture.fixtureDocuments).fixtureCollectionsUnambiguous, false);

  const generationMismatch = createPreparedCupDiagnosticFixture();
  const snapshotDocs = generationMismatch.snapshotDocuments.map(document => ({ ...document, data: { ...document.data } }));
  snapshotDocs[0].data.clubCreatedAtMs += 1;
  assert.equal(inspectPreparedPyramidCupIntegrity(generationMismatch.cup, generationMismatch.season, snapshotDocs, generationMismatch.fixtureDocuments).snapshotsValid, false);
});

test('one Cup fixture diagnostic checks contract, metadata, frozen snapshots, generation and result together', () => {
  const valid = createPreparedCupDiagnosticFixture();
  const pairing = valid.cup.rounds.r1[0];
  const fixture = valid.fixtureDocuments[0].data;
  const homeSnapshotData = valid.snapshotDocuments.find(document => document.id === pairing.home.id).data;
  const awaySnapshotData = valid.snapshotDocuments.find(document => document.id === pairing.away.id).data;
  const expected = { matchId: pairing.matchId, season: valid.season, round: 1, pairing, homeSnapshotData, awaySnapshotData };
  assert.equal(inspectCupFixtureIntegrity(fixture, expected).ready, true);
  assert.equal(inspectCupFixtureIntegrity({ ...fixture, awayClubCreatedAtMs: 999 }, expected).generationValid, false);
  assert.equal(inspectCupFixtureIntegrity({ ...fixture, winnerId: pairing.home.id }, expected).resultValid, false);
});
