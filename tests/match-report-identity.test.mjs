import test from 'node:test';
import assert from 'node:assert/strict';
import { getCanonicalMatchReportCollection, getMatchReportCopyKey, getMatchReportScopedId, isMatchReportCollectionName, MATCH_COLLECTIONS } from '../src/app/lib/match-storage.ts';

test('report route identity includes its mode-specific collection', () => {
  assert.equal(getMatchReportScopedId(MATCH_COLLECTIONS.league, 'same-id'), 'matches_v2/same-id');
  assert.equal(getMatchReportScopedId(MATCH_COLLECTIONS.cup, 'same-id'), 'cup_matches/same-id');
  assert.notEqual(getMatchReportScopedId(MATCH_COLLECTIONS.league, 'same-id'), getMatchReportScopedId(MATCH_COLLECTIONS.cup, 'same-id'));
});

test('a document ID collision across modes produces two distinct report identities', () => {
  const leagueKey = getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'same-id', { type: 'league' });
  const cupKey = getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'same-id', { type: 'cup' });
  assert.equal(leagueKey, 'matches_v2/same-id');
  assert.equal(cupKey, 'cup_matches/same-id');
  assert.notEqual(leagueKey, cupKey);
});

test('known legacy mirror copies are excluded from the non-canonical collection', () => {
  assert.equal(getCanonicalMatchReportCollection({ type: 'pyramid-cup' }), MATCH_COLLECTIONS.cup);
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'same-id', { type: 'pyramid-cup' }), 'cup_matches/same-id');
  assert.equal(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'same-id', { type: 'pyramid-cup' }), null);
});

test('explicit shared match identities deduplicate copies while collection-only records remain distinct', () => {
  const sharedA = getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'doc-a', { matchInstanceId: 'global-1' });
  const sharedB = getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'doc-b', { matchInstanceId: 'global-1' });
  assert.equal(sharedA, sharedB);
  assert.notEqual(getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'same-id', {}), getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'same-id', {}));
});

test('collection selectors reject unknown Firestore paths', () => {
  assert.equal(isMatchReportCollectionName(MATCH_COLLECTIONS.cup), true);
  assert.equal(isMatchReportCollectionName('players_v14'), false);
});


test('generic reportId values do not merge unrelated documents across collections', () => {
  const leagueKey = getMatchReportCopyKey(MATCH_COLLECTIONS.league, 'same-id', { reportId: 'same-id' });
  const cupKey = getMatchReportCopyKey(MATCH_COLLECTIONS.cup, 'same-id', { reportId: 'same-id' });
  assert.notEqual(leagueKey, cupKey);
});
