import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatchReportParticipantFilter,
  getMatchReportGroupIdQueryValues,
  MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS,
  MATCH_REPORT_PARTICIPANT_QUERY_GROUPS,
} from '../src/app/lib/match-report-query.ts';
import { getMatchReportCopyKey, MATCH_COLLECTIONS, MATCH_REPORT_COLLECTIONS } from '../src/app/lib/match-storage.ts';

test('report participant lookups are grouped into one identity query per mode collection', () => {
  const expected = [
    { collectionName: MATCH_COLLECTIONS.league, fields: ['homeId', 'awayId', 'homeUid', 'awayUid', 'hostId', 'challengerId'] },
    { collectionName: MATCH_COLLECTIONS.cup, fields: ['homeId', 'awayId', 'homeUid', 'awayUid'] },
    { collectionName: MATCH_COLLECTIONS.friendly, fields: ['hostId', 'challengerId', 'homeId', 'awayId', 'homeUid', 'awayUid'] },
    { collectionName: MATCH_COLLECTIONS.association, fields: ['hostId', 'challengerId', 'homeId', 'awayId', 'homeUid', 'awayUid'] },
    { collectionName: MATCH_COLLECTIONS.tournament, fields: ['homeId', 'awayId', 'homeUid', 'awayUid'] },
    { collectionName: MATCH_COLLECTIONS.trial, fields: ['homeId', 'awayId', 'homeUid', 'awayUid'] },
  ];
  assert.deepEqual(
    MATCH_REPORT_PARTICIPANT_QUERY_GROUPS.map(group => ({
      collectionName: group.collectionName,
      fields: [...group.fields],
    })),
    expected,
  );
  assert.deepEqual([...MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS], expected[0].fields);
  assert.deepEqual(
    MATCH_REPORT_PARTICIPANT_QUERY_GROUPS.map(group => group.collectionName),
    [...MATCH_REPORT_COLLECTIONS],
  );
});

test('report participant filter rejects blank identities and empty field lists', () => {
  assert.throws(
    () => createMatchReportParticipantFilter('   ', ['homeId']),
    /MATCH_REPORT_PARTICIPANT_QUERY_INVALID/,
  );
  assert.throws(
    () => createMatchReportParticipantFilter('manager-1', []),
    /MATCH_REPORT_PARTICIPANT_QUERY_INVALID/,
  );
  assert.doesNotThrow(() => createMatchReportParticipantFilter('manager-1', ['homeId', 'awayId']));
});


test('unknown, whitespace-shadowed and conflicting explicit match modes are rejected', () => {
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'unknown-mode', {
    type: 'unrecognized-mode',
    homeId: 'manager-1',
  }), null);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'cup-stored-in-league', {
    type: 'cup',
    homeId: 'manager-1',
  }), null);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'league-stored-in-cup', {
    matchType: 'league',
    awayId: 'manager-1',
  }), null);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'blank-primary-mode', {
    matchType: '   ',
    type: 'cup',
    homeId: 'manager-1',
  }), null);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'blank-primary-mode-canonical', {
    matchType: '   ',
    type: 'cup',
    reportCollection: MATCH_COLLECTIONS.cup,
    awayId: 'manager-1',
  }), `${MATCH_COLLECTIONS.cup}/blank-primary-mode-canonical`);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'conflicting-declaration', {
    type: 'league',
    reportCollection: MATCH_COLLECTIONS.cup,
    homeId: 'manager-1',
  }), null);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'invalid-declaration', {
    reportCollection: 'unknown_collection',
    homeId: 'manager-1',
  }), null);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'canonical-league', {
    type: 'league',
    reportCollection: MATCH_COLLECTIONS.league,
    homeId: 'manager-1',
  }), `${MATCH_COLLECTIONS.league}/canonical-league`);
});


test('league report group queries include string and numeric Firestore values', () => {
  assert.deepEqual(getMatchReportGroupIdQueryValues('1'), ['1', 1]);
  assert.deepEqual(getMatchReportGroupIdQueryValues(2), ['2', 2]);
  assert.deepEqual(getMatchReportGroupIdQueryValues('G1'), ['G1']);
  assert.deepEqual(getMatchReportGroupIdQueryValues(''), []);
});
