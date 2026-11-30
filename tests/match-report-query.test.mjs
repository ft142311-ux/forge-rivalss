import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatchReportParticipantFilter,
  MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS,
  MATCH_REPORT_PARTICIPANT_QUERY_GROUPS,
} from '../src/app/lib/match-report-query.ts';
import { MATCH_COLLECTIONS, MATCH_REPORT_COLLECTIONS } from '../src/app/lib/match-storage.ts';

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
