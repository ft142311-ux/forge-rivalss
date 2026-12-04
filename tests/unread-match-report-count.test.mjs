import test from 'node:test';
import assert from 'node:assert/strict';
import { countUnreadMatchReportRecords } from '../src/app/lib/unread-match-report-count.ts';
import { MATCH_COLLECTIONS } from '../src/app/lib/match-storage.ts';

const uid = 'manager-1';
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const league = { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 };
const finishedAt = new Date('2026-02-01T00:00:00.000Z');
const record = (collectionName, id, match = {}) => ({
  collectionName, id,
  match: { id, reportCollection: collectionName, isFinished: true, startTime: finishedAt, ...match },
});

test('unread badge counts completed reports from every game mode exactly once', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'league-1', { homeId: uid }),
    record(MATCH_COLLECTIONS.cup, 'cup-1', { awayId: uid }),
    record(MATCH_COLLECTIONS.friendly, 'friendly-1', { hostId: uid }),
    record(MATCH_COLLECTIONS.association, 'cw-1', { challengerId: uid }),
    record(MATCH_COLLECTIONS.tournament, 'tournament-1', { homeId: uid }),
    record(MATCH_COLLECTIONS.trial, 'trial-1', { awayId: uid }),
    record(MATCH_COLLECTIONS.league, 'league-1', { homeId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 6);
});

test('legacy rank-based league reports require the exact league group and division', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'rank-match', {
      leagueId: 'ALPHA', level: 2, groupId: 'G1', homeRank: 3, awayRank: 4,
    }),
    record(MATCH_COLLECTIONS.league, 'wrong-group', {
      leagueId: 'ALPHA', level: 2, groupId: 'G2', homeRank: 3, awayRank: 4,
    }),
    record(MATCH_COLLECTIONS.league, 'wrong-division', {
      leagueId: 'ALPHA', level: 3, groupId: 'G1', homeRank: 3, awayRank: 4,
    }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 1);
});

test('viewed, unfinished, pre-registration and foreign reports are excluded', () => {
  const records = [
    record(MATCH_COLLECTIONS.cup, 'viewed', { homeId: uid, seen: true }),
    record(MATCH_COLLECTIONS.cup, 'viewed-status', { awayId: uid, reportStatus: 'viewed' }),
    record(MATCH_COLLECTIONS.tournament, 'unfinished', { homeId: uid, isFinished: false, status: 'scheduled' }),
    record(MATCH_COLLECTIONS.friendly, 'old', { hostId: uid, startTime: new Date('2025-12-31T23:59:59.000Z') }),
    record(MATCH_COLLECTIONS.association, 'foreign', { hostId: 'another-manager' }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 0);
});

test('finished status variants are accepted without requiring isFinished boolean', () => {
  const records = [
    record(MATCH_COLLECTIONS.tournament, 'resolved', { homeId: uid, isFinished: false, status: 'resolved' }),
    record(MATCH_COLLECTIONS.cup, 'completed', { awayId: uid, isFinished: false, status: 'completed' }),
    record(MATCH_COLLECTIONS.league, 'league-resolved', { homeId: uid, isFinished: false, status: 'resolved' }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 3);
});

test('different matches with the same Firestore ID in different collections remain separate', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'shared-report', { type: 'league', homeId: uid }),
    record(MATCH_COLLECTIONS.cup, 'shared-report', { type: 'cup', awayId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 2);
});

test('intentional report mirrors with a shared matchInstanceId are counted once', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'mirror-a', { homeId: uid, matchInstanceId: 'global-match-1' }),
    record(MATCH_COLLECTIONS.cup, 'mirror-b', { awayId: uid, matchInstanceId: 'global-match-1' }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 1);
});

test('legacy locally acknowledged bare IDs still suppress stale badge entries across collections', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'local-viewed', { homeId: uid }),
    record(MATCH_COLLECTIONS.cup, 'still-unread', { awayId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, ['local-viewed']), 1);
});

test('legacy bare viewed IDs do not suppress distinct reports with colliding document IDs', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'same-id', { type: 'league', homeId: uid }),
    record(MATCH_COLLECTIONS.cup, 'same-id', { type: 'cup', awayId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, ['same-id']), 2);
});

test('legacy bare viewed IDs suppress explicit mirrors even when mirror document IDs differ', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'legacy-mirror-a', {
      type: 'league', homeId: uid, matchInstanceId: 'shared-match',
    }),
    record(MATCH_COLLECTIONS.cup, 'legacy-mirror-b', {
      type: 'cup', awayId: uid, matchInstanceId: 'shared-match',
    }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, ['legacy-mirror-a']), 0);
});

test('a foreign report with the same ID makes a legacy bare acknowledgement ambiguous', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'same-id', { type: 'league', homeId: uid }),
    record(MATCH_COLLECTIONS.cup, 'same-id', { type: 'cup', awayId: 'another-manager' }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, ['same-id']), 1);
});

test('unread badge recognizes a manager UID even when legacy club identity fields differ', () => {
  const records = [
    record(MATCH_COLLECTIONS.cup, 'uid-fallback', {
      homeId: 'legacy-club-id',
      homeUid: ' manager-1 ',
    }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 1);
});

test('unread badge rejects blank manager identities', () => {
  const records = [
    record(MATCH_COLLECTIONS.cup, 'foreign-to-blank', { homeId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, '   ', createdAt, league), 0);
});


test('legacy rank-addressed and direct-UID reports both require a valid club lifetime', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'rank-without-match-time', {
      leagueId: 'ALPHA', level: 2, groupId: 'G1', homeRank: 3, awayRank: 4, startTime: undefined,
    }),
    record(MATCH_COLLECTIONS.league, 'uid-with-valid-match-time', { homeId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, null, league), 0);
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 1);
});


test('the one-time unread cutoff excludes historical reports across every mode but keeps newer reports', () => {
  const cutoff = Date.parse('2026-02-01T00:00:00.000Z');
  const records = [
    record(MATCH_COLLECTIONS.league, 'old-league', { homeId: uid, resolvedAt: new Date(cutoff - 1) }),
    record(MATCH_COLLECTIONS.cup, 'at-cutoff-cup', { awayId: uid, playedAt: new Date(cutoff) }),
    record(MATCH_COLLECTIONS.tournament, 'new-tournament', { homeId: uid, finishedAt: new Date(cutoff + 1) }),
    record(MATCH_COLLECTIONS.friendly, 'missing-time', { hostId: uid, startTime: undefined }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, [], cutoff), 1);
});

test('the unread cutoff does not change legacy callers that omit it', () => {
  const records = [record(MATCH_COLLECTIONS.cup, 'legacy-cup', { homeId: uid })];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 1);
});


test('collection-scoped local acknowledgement suppresses only the selected match when IDs collide', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'same-id', { type: 'league', homeId: uid }),
    record(MATCH_COLLECTIONS.cup, 'same-id', { type: 'cup', awayId: uid }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, [`${MATCH_COLLECTIONS.league}/same-id`]), 1);
});


test('Cup unread reports are counted only for the published club generation', () => {
  const generation = createdAt.getTime();
  const records = [
    record(MATCH_COLLECTIONS.cup, 'cup-current-generation', {
      type: 'cup', source: 'pyramid-cup', cupId: 'cup_s1_lALPHA',
      participantGenerationVersion: 1, homeId: uid,
      homeClubCreatedAtMs: generation, awayClubCreatedAtMs: generation - 10,
    }),
    record(MATCH_COLLECTIONS.cup, 'cup-recycled-generation', {
      type: 'cup', source: 'pyramid-cup', cupId: 'cup_s1_lALPHA',
      participantGenerationVersion: 1, homeId: uid,
      homeClubCreatedAtMs: generation - 1, awayClubCreatedAtMs: generation - 10,
    }),
    record(MATCH_COLLECTIONS.cup, 'cup-unverifiable-generation', {
      type: 'cup', source: 'pyramid-cup', cupId: 'cup_s1_lALPHA',
      participantGenerationVersion: 1, homeId: uid, homeClubCreatedAtMs: generation,
    }),
    record(MATCH_COLLECTIONS.cup, 'cup-legacy-generation', {
      type: 'cup', source: 'pyramid-cup', cupId: 'cup_s1_lALPHA', homeId: uid,
    }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 2);
});

test('unread count excludes unknown, whitespace-shadowed and mismatched explicit match modes', () => {
  const records = [
    record(MATCH_COLLECTIONS.league, 'unknown-league-copy', {
      type: 'unrecognized-mode',
      homeId: uid,
    }),
    record(MATCH_COLLECTIONS.league, 'cup-stored-in-league', {
      type: 'cup',
      awayId: uid,
    }),
    record(MATCH_COLLECTIONS.cup, 'league-stored-in-cup', {
      matchType: 'league',
      homeId: uid,
    }),
    record(MATCH_COLLECTIONS.league, 'blank-primary-mode-cup', {
      matchType: '   ',
      type: 'cup',
      homeId: uid,
    }),
    record(MATCH_COLLECTIONS.cup, 'valid-cup', {
      type: 'cup',
      reportCollection: MATCH_COLLECTIONS.cup,
      awayId: uid,
    }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 1);
});

test('unread cutoff falls back to a valid playedAt when resolvedAt is malformed', () => {
  const cutoff = Date.parse('2026-02-01T00:00:00.000Z');
  const records = [
    record(MATCH_COLLECTIONS.cup, 'cup-fallback-time', {
      awayId: uid,
      resolvedAt: 'not-a-date',
      playedAt: new Date(cutoff + 1),
    }),
  ];
  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league, [], cutoff), 1);
});

test('unread badge falls back from malformed kickoff values but rejects a valid stale kickoff', () => {
  const records = [
    record(MATCH_COLLECTIONS.cup, 'malformed-kickoff-fallback', {
      awayId: uid,
      startTime: { seconds: 'invalid' },
      playedAt: new Date('2026-02-02T00:00:00.000Z'),
    }),
    record(MATCH_COLLECTIONS.cup, 'stale-kickoff-after-resolution', {
      awayId: uid,
      startTime: new Date('2025-12-31T23:59:59.000Z'),
      playedAt: new Date('2026-02-03T00:00:00.000Z'),
      resolvedAt: new Date('2026-02-03T00:01:00.000Z'),
    }),
    record(MATCH_COLLECTIONS.cup, 'finished-at-only-fallback', {
      awayId: uid,
      startTime: undefined,
      playedAt: undefined,
      resolvedAt: undefined,
      finishedAt: new Date('2026-02-04T00:00:00.000Z'),
    }),
  ];

  assert.equal(countUnreadMatchReportRecords(records, uid, createdAt, league), 2);
});
