import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCupRoundPairings, resolveCupRoundTransition } from '../src/app/lib/cup-round-state.ts';

const scheduled = {
  id: 'r7_m1',
  matchId: 'cup_S1_R7_M01',
  status: 'scheduled',
  winnerId: null,
  scoreA: null,
  scoreB: null,
  home: { id: 'club-home' },
  away: { id: 'club-away' },
};
const finished = {
  ...scheduled,
  status: 'finished',
  winnerId: 'club-home',
  scoreA: 2,
  scoreB: 1,
  technicalDecision: false,
};

test('stale cycle snapshots cannot regress a persisted finished pairing', () => {
  const merged = mergeCupRoundPairings([finished], [scheduled]);
  assert.equal(merged[0].status, 'finished');
  assert.equal(merged[0].winnerId, 'club-home');
  assert.equal(merged[0].scoreA, 2);
});

test('a newer finished result advances a persisted scheduled pairing', () => {
  const merged = mergeCupRoundPairings([scheduled], [finished]);
  assert.equal(merged[0].status, 'finished');
  assert.equal(merged[0].winnerId, 'club-home');
  assert.equal(merged[0].scoreB, 1);
});

test('conflicting winners fail closed instead of overwriting a committed bracket result', () => {
  assert.throws(
    () => mergeCupRoundPairings([finished], [{ ...finished, winnerId: 'club-away' }]),
    /CUP_ROUND_RESULT_CONFLICT/,
  );
});

test('changed participant or fixture identities cannot be merged into an existing pairing', () => {
  assert.throws(
    () => mergeCupRoundPairings([scheduled], [{ ...scheduled, home: { id: 'replacement-club' } }]),
    /CUP_ROUND_PAIRING_IDENTITY_CONFLICT/,
  );
  assert.throws(
    () => mergeCupRoundPairings([scheduled], [{ ...scheduled, matchId: 'cup_S1_R6_M01' }]),
    /CUP_ROUND_PAIRING_IDENTITY_CONFLICT/,
  );
});

test('duplicate, missing and malformed pairings fail closed', () => {
  assert.throws(() => mergeCupRoundPairings([scheduled], [scheduled, scheduled]), /CUP_ROUND_STATE_INVALID/);
  assert.throws(() => mergeCupRoundPairings([scheduled, scheduled], [scheduled, scheduled]), /CUP_ROUND_STATE_INVALID/);
  assert.throws(() => mergeCupRoundPairings([scheduled], []), /CUP_ROUND_STATE_INVALID/);
  assert.throws(() => mergeCupRoundPairings([scheduled], [{ ...scheduled, winnerId: 'foreign-club', status: 'finished' }]), /CUP_ROUND_STATE_INVALID/);
});

test('pairing status and identity values are normalized before monotonic comparison', () => {
  const legacyFinished = {
    ...finished,
    id: ' r7_m1 ',
    status: ' FINISHED ',
    winnerId: ' club-home ',
    home: { id: ' club-home ' },
    away: { id: ' club-away ' },
  };
  const merged = mergeCupRoundPairings([legacyFinished], [scheduled]);
  assert.equal(merged[0].status, 'finished');
  assert.equal(merged[0].id, 'r7_m1');
  assert.equal(merged[0].winnerId, 'club-home');
  assert.equal(merged[0].home.id, 'club-home');
});


const nextPairing = (homeId, awayId) => ({
  id: 'r2_m1',
  matchId: null,
  status: 'scheduled',
  winnerId: null,
  home: { id: homeId },
  away: { id: awayId },
});

test('round transition uses persisted winners when a worker submits a stale scheduled snapshot', () => {
  const result = resolveCupRoundTransition([finished], [scheduled], [nextPairing('club-home', 'd1-rest')], ['d1-rest']);
  assert.equal(result.mergedPairings[0].status, 'finished');
  assert.equal(result.mergedPairings[0].winnerId, 'club-home');
  assert.deepEqual(new Set(result.advancingTeamIds), new Set(['club-home', 'd1-rest']));
});

test('round transition refuses to advance while any persisted pairing is unfinished', () => {
  assert.throws(
    () => resolveCupRoundTransition([scheduled], [scheduled], [nextPairing('club-home', 'd1-rest')], ['d1-rest']),
    /CUP_ROUND_TRANSITION_INCOMPLETE/,
  );
});

test('round transition rejects stale or duplicate next-round participants', () => {
  assert.throws(
    () => resolveCupRoundTransition([finished], [scheduled], [nextPairing('club-away', 'd1-rest')], ['d1-rest']),
    /CUP_ROUND_ADVANCEMENT_CONFLICT/,
  );
  assert.throws(
    () => resolveCupRoundTransition([finished], [scheduled], [nextPairing('club-home', 'd1-rest')], ['club-home']),
    /CUP_ROUND_ADVANCEMENT_CONFLICT/,
  );
  assert.throws(
    () => resolveCupRoundTransition([finished], [scheduled], [nextPairing('club-home', 'd1-rest')], [{ id: 'd1-rest' }]),
    /CUP_ROUND_ADVANCEMENT_CONFLICT/,
  );
});


test('legacy finished pairings recover a missing fixture ID without regressing the result', () => {
  const legacyFinished = { ...finished, matchId: null };
  const merged = mergeCupRoundPairings([legacyFinished], [scheduled]);
  assert.equal(merged[0].status, 'finished');
  assert.equal(merged[0].winnerId, 'club-home');
  assert.equal(merged[0].scoreA, 2);
  assert.equal(merged[0].matchId, 'cup_S1_R7_M01');
});

test('newer finished results retain a fixture ID from the persisted scheduled pairing', () => {
  const legacyIncomingFinished = { ...finished, matchId: null };
  const merged = mergeCupRoundPairings([scheduled], [legacyIncomingFinished]);
  assert.equal(merged[0].status, 'finished');
  assert.equal(merged[0].winnerId, 'club-home');
  assert.equal(merged[0].scoreB, 1);
  assert.equal(merged[0].matchId, 'cup_S1_R7_M01');
});
