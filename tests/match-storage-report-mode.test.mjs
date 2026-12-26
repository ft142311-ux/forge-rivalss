import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCanonicalMatchReportCollection,
  MATCH_COLLECTIONS,
} from '../src/app/lib/match-storage.ts';

test('canonical report collection resolves supported match modes and legacy aliases', () => {
  const cases = [
    [{ type: 'league' }, MATCH_COLLECTIONS.league],
    [{ type: 'cup' }, MATCH_COLLECTIONS.cup],
    [{ type: 'pyramid-cup' }, MATCH_COLLECTIONS.cup],
    [{ matchType: 'Pyramid Cup' }, MATCH_COLLECTIONS.cup],
    [{ type: 'tournament' }, MATCH_COLLECTIONS.tournament],
    [{ type: 'friendly-match' }, MATCH_COLLECTIONS.friendly],
    [{ matchType: 'friendly_match' }, MATCH_COLLECTIONS.friendly],
    [{ type: 'cw-basket' }, MATCH_COLLECTIONS.association],
    [{ type: 'trial-match' }, MATCH_COLLECTIONS.trial],
    [{ type: 'training' }, MATCH_COLLECTIONS.training],
  ];

  for (const [match, expected] of cases) {
    assert.equal(getCanonicalMatchReportCollection(match), expected);
  }
});

test('unknown explicit match modes are not silently classified as league reports', () => {
  assert.equal(getCanonicalMatchReportCollection({ type: 'unregistered-mode' }), null);
  assert.equal(getCanonicalMatchReportCollection({ matchType: 'scrim-final-v2' }), null);
});

test('mode-less legacy reports honor a declared collection and otherwise retain league fallback', () => {
  assert.equal(
    getCanonicalMatchReportCollection({ reportCollection: MATCH_COLLECTIONS.cup }),
    MATCH_COLLECTIONS.cup,
  );
  assert.equal(getCanonicalMatchReportCollection({}), MATCH_COLLECTIONS.league);
});
