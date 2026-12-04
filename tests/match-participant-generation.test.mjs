import test from 'node:test';
import assert from 'node:assert/strict';
import { isMatchParticipantGenerationCurrent } from '../src/app/lib/match-report-utils.ts';

const homeUid = 'manager-home';
const awayUid = 'manager-away';
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const createdAtMs = createdAt.getTime();

test('unmarked legacy fixtures are accepted only when kickoff is within the current club lifetime', () => {
  const beforeRegistration = {
    type: 'league',
    homeId: homeUid,
    awayId: awayUid,
    startTime: new Date('2025-12-31T23:59:59.999Z'),
  };
  const afterRegistration = {
    ...beforeRegistration,
    startTime: new Date('2026-01-01T00:00:00.000Z'),
  };

  assert.equal(isMatchParticipantGenerationCurrent(beforeRegistration, homeUid, createdAt, true), false);
  assert.equal(isMatchParticipantGenerationCurrent(afterRegistration, homeUid, createdAt, true), true);
  assert.equal(isMatchParticipantGenerationCurrent(afterRegistration, awayUid, createdAt, true), true);
});

test('partially stamped fixtures fail closed for both participants', () => {
  const partial = {
    type: 'league',
    homeId: homeUid,
    awayId: awayUid,
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: createdAtMs,
  };

  assert.equal(isMatchParticipantGenerationCurrent(partial, homeUid, createdAt, true), false);
  assert.equal(isMatchParticipantGenerationCurrent(partial, awayUid, createdAt, true), false);
});

test('versioned fixtures require version 1 and both valid generation markers', () => {
  const complete = {
    type: 'league',
    homeId: homeUid,
    awayId: awayUid,
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: createdAtMs,
    awayClubCreatedAtMs: createdAtMs,
  };
  const missingVersion = { ...complete };
  delete missingVersion.participantGenerationVersion;
  const missingAwayMarker = { ...complete };
  delete missingAwayMarker.awayClubCreatedAtMs;
  const invalidAwayMarker = { ...complete, awayClubCreatedAtMs: null };

  assert.equal(isMatchParticipantGenerationCurrent(complete, homeUid, createdAt, true), true);
  assert.equal(isMatchParticipantGenerationCurrent(complete, awayUid, createdAt, true), true);
  assert.equal(isMatchParticipantGenerationCurrent(missingVersion, homeUid, createdAt, true), false);
  assert.equal(isMatchParticipantGenerationCurrent(missingAwayMarker, homeUid, createdAt, true), false);
  assert.equal(isMatchParticipantGenerationCurrent(invalidAwayMarker, awayUid, createdAt, true), false);
});

test('versioned Pyramid Cup fixtures fail closed when either generation marker is absent', () => {
  const cup = {
    type: 'cup',
    source: 'pyramid-cup',
    cupId: 'cup_s1_lALPHA',
    homeId: homeUid,
    awayId: awayUid,
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: createdAtMs,
  };

  assert.equal(isMatchParticipantGenerationCurrent(cup, homeUid, createdAt, true), false);
  assert.equal(isMatchParticipantGenerationCurrent(cup, awayUid, createdAt, true), false);
});

test('legacy unmarked Cup reports remain compatible only within the club lifetime', () => {
  const legacyCup = {
    type: 'cup',
    source: 'pyramid-cup',
    cupId: 'cup_s1_lALPHA',
    homeId: homeUid,
    awayId: awayUid,
    startTime: new Date('2026-02-01T00:00:00.000Z'),
  };
  const preRegistrationCup = {
    ...legacyCup,
    startTime: new Date('2025-12-31T00:00:00.000Z'),
  };

  assert.equal(isMatchParticipantGenerationCurrent(legacyCup, homeUid, createdAt, true), true);
  assert.equal(isMatchParticipantGenerationCurrent(preRegistrationCup, homeUid, createdAt, true), false);
});


test('legacy fixtures fail closed when the current club has no valid creation timestamp', () => {
  const fixture = {
    type: 'league',
    homeId: homeUid,
    awayId: awayUid,
    startTime: new Date('2026-02-01T00:00:00.000Z'),
  };
  for (const invalidCreatedAt of [undefined, null, 0, -1, '', 'not-a-date', {}, true]) {
    assert.equal(
      isMatchParticipantGenerationCurrent(fixture, homeUid, invalidCreatedAt, true),
      false,
      `invalid createdAt must not inherit a legacy fixture: ${String(invalidCreatedAt)}`,
    );
  }
});
