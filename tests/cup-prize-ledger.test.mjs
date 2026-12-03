import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isCupFinalSettlementAuthorized, resolveCupPrizeBalance, resolveCupPrizeReplayAmount, resolveCupPrizeTrophyState } from '../src/app/lib/cup-prize-ledger.ts';

const expected = {
  userId: 'human-club-1',
  amount: 400_000,
  currency: 'credits',
  type: 'PYRAMID_CUP_CHAMPION_REWARD',
  referenceId: 'cup_s1_lALPHA',
  division: 1,
  clubCreatedAtMs: Date.parse('2026-11-01T00:00:00.000Z'),
};
const receipt = { ...expected, balanceBefore: 100_000, balanceAfter: 500_000 };

test('matching Cup reward receipt replay returns the original credited amount', () => {
  assert.equal(resolveCupPrizeReplayAmount(receipt, expected), 400_000);
});

test('Cup reward receipt replay validates its recorded balance delta and accepts legacy receipts without balance fields', () => {
  assert.equal(resolveCupPrizeReplayAmount(receipt, expected), 400_000);
  const { balanceBefore, balanceAfter, ...legacyReceipt } = receipt;
  assert.equal(resolveCupPrizeReplayAmount(legacyReceipt, expected), 400_000);
  const unfencedReceipt = { ...legacyReceipt };
  delete unfencedReceipt.clubCreatedAtMs;
  assert.equal(resolveCupPrizeReplayAmount(unfencedReceipt, expected), null,
    'legacy receipts without a participant generation cannot be replayed as a current club award');
  assert.equal(resolveCupPrizeReplayAmount({ ...legacyReceipt, balanceBefore }, expected), null);

  for (const corrupted of [
    { ...receipt, balanceBefore: -1 },
    { ...receipt, balanceAfter: 499_999 },
    { ...receipt, balanceAfter: '500000' },
    { ...receipt, balanceBefore: Number.MAX_SAFE_INTEGER, balanceAfter: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(resolveCupPrizeReplayAmount(corrupted, expected), null);
  }
});

test('Cup reward receipt replay rejects mismatched identity, amount, currency, type, reference or division', () => {
  for (const patch of [
    { userId: 'another-club' },
    { amount: 399_999 },
    { currency: 'gems' },
    { type: 'PYRAMID_CUP_FINALIST_REWARD' },
    { referenceId: 'cup_s2_lALPHA' },
    { division: 2 },
    { clubCreatedAtMs: expected.clubCreatedAtMs + 1 },
  ]) {
    assert.equal(resolveCupPrizeReplayAmount({ ...receipt, ...patch }, expected), null);
  }
  assert.equal(resolveCupPrizeReplayAmount(null, expected), null);
  assert.equal(resolveCupPrizeReplayAmount(receipt, { ...expected, amount: 0 }), null);
  assert.equal(resolveCupPrizeReplayAmount({ ...receipt, division: '1' }, expected), null,
    'persisted division must be a canonical number, not a coercible string');
  assert.equal(resolveCupPrizeReplayAmount(receipt, { ...expected, division: '1' }), null,
    'expected division must already be a canonical number');
});

test('Cup prize settlement uses the replay amount instead of recording a false zero on retry', () => {
  const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function finishTechnically', start);
  const settlement = source.slice(start, end);
  assert.match(settlement, /resolveCupPrizeReplayAmount\(receipt/);
  assert.match(settlement, /participantSnapshotRef\(db, season, team\.id\)/);
  assert.match(settlement, /resolveCupParticipantGenerationMarker\(/);
  assert.match(settlement, /clubCreatedAtMs: participantGenerationMs/);
  assert.match(settlement, /return replayAmount/);
});


test('Cup prize balance accepts canonical legacy integer strings and absent zero balances without allowing overflow', () => {
  assert.deepEqual(resolveCupPrizeBalance(100_000, 35_000), {
    balanceBefore: 100_000,
    balanceAfter: 135_000,
  });
  assert.deepEqual(resolveCupPrizeBalance('100000', 35_000), {
    balanceBefore: 100_000,
    balanceAfter: 135_000,
  });
  assert.deepEqual(resolveCupPrizeBalance(' 100000 ', 35_000), {
    balanceBefore: 100_000,
    balanceAfter: 135_000,
  });
  assert.deepEqual(resolveCupPrizeBalance(undefined, 35_000), {
    balanceBefore: 0,
    balanceAfter: 35_000,
  });
  assert.deepEqual(resolveCupPrizeBalance(null, 35_000), {
    balanceBefore: 0,
    balanceAfter: 35_000,
  });

  for (const invalidBalance of ['', '   ', 'not-a-number', '1.5', '-1', Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5, true, {}]) {
    assert.equal(resolveCupPrizeBalance(invalidBalance, 35_000), null);
  }

  assert.equal(resolveCupPrizeBalance(Number.MAX_SAFE_INTEGER, 35_000), null);
  assert.equal(resolveCupPrizeBalance(100_000, 0), null);
  assert.equal(resolveCupPrizeBalance(100_000, Number.MAX_SAFE_INTEGER), null);
});

test('Cup champion trophy state validates canonical awards and normalizes malformed or duplicate season entries', () => {
  assert.deepEqual(resolveCupPrizeTrophyState(undefined, 1), {
    existingTrophies: [],
    hasChampionTrophy: false,
    needsRepair: false,
  });

  const canonical = {
    id: 'pyramid-cup-season-2',
    name: 'Кубок Пирамиды — сезон 2',
    type: 'pyramid_cup_champion',
    date: '2026-11-27T12:00:00.000Z',
    season: 2,
  };
  const existing = [{ id: 'other-trophy' }, canonical];
  assert.deepEqual(resolveCupPrizeTrophyState(existing, 2), {
    existingTrophies: existing,
    hasChampionTrophy: true,
    needsRepair: false,
  });

  const corrupted = { id: 'pyramid-cup-season-2', name: 'Wrong award', type: 'other', date: 'invalid', season: 3 };
  assert.deepEqual(resolveCupPrizeTrophyState([{ id: 'other-trophy' }, corrupted], 2), {
    existingTrophies: [{ id: 'other-trophy' }],
    hasChampionTrophy: false,
    needsRepair: true,
  });

  assert.deepEqual(resolveCupPrizeTrophyState([canonical, { ...canonical }], 2), {
    existingTrophies: [canonical],
    hasChampionTrophy: true,
    needsRepair: true,
  });
  assert.equal(resolveCupPrizeTrophyState({}, 1), null);
  assert.equal(resolveCupPrizeTrophyState('invalid', 1), null);
  assert.equal(resolveCupPrizeTrophyState([], 0), null);
  assert.equal(resolveCupPrizeTrophyState([], 1.5), null);
});

test('Cup prize settlement refuses malformed balances and trophy collections instead of overwriting them', () => {
  const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function finishTechnically', start);
  const settlement = source.slice(start, end);

  assert.match(settlement, /resolveCupPrizeBalance\(player\.credits, amount\)/);
  assert.match(settlement, /resolveCupPrizeTrophyState\(player\.trophies, season\)/);
  assert.match(settlement, /CUP_PRIZE_RECIPIENT_GENERATION_CHANGED/);
  assert.match(settlement, /CUP_PRIZE_RECIPIENT_GENERATION_UNVERIFIABLE/);
  assert.match(settlement, /CUP_PRIZE_RECIPIENT_BALANCE_INVALID/);
  assert.match(settlement, /CUP_PRIZE_TROPHY_COLLECTION_INVALID/);
  assert.match(settlement, /credits: balance\.balanceAfter/);
  assert.match(settlement, /balanceBefore: balance\.balanceBefore, balanceAfter: balance\.balanceAfter/);
});


const expectedFinal = {
  round: 7,
  matchId: 'cup_S1_R7_M01',
  winnerId: 'human-champion',
  finalistId: 'human-finalist',
};
const persistedFinalCup = {
  status: 'active',
  currentRound: 7,
  rounds: {
    r7: [{
      id: 'r7_m1',
      index: 1,
      matchId: 'cup_S1_R7_M01',
      status: 'finished',
      winnerId: 'human-champion',
      home: { id: 'human-finalist' },
      away: { id: 'human-champion' },
    }],
  },
};

test('Cup prize authorization requires the exact final pairing to be persisted first', () => {
  assert.equal(isCupFinalSettlementAuthorized(persistedFinalCup, expectedFinal), true);
  assert.equal(isCupFinalSettlementAuthorized({
    ...persistedFinalCup,
    status: 'completed',
    winnerId: 'human-champion',
    finalistId: 'human-finalist',
  }, expectedFinal), true);
});

test('Cup prize authorization rejects stale, incomplete, or conflicting final results', () => {
  const variants = [
    { ...persistedFinalCup, currentRound: 6 },
    { ...persistedFinalCup, rounds: { r7: [{ ...persistedFinalCup.rounds.r7[0], matchId: 'another-match' }] } },
    { ...persistedFinalCup, rounds: { r7: [{ ...persistedFinalCup.rounds.r7[0], winnerId: 'human-finalist' }] } },
    { ...persistedFinalCup, rounds: { r7: [{ ...persistedFinalCup.rounds.r7[0], status: 'scheduled' }] } },
    { ...persistedFinalCup, rounds: { r7: [] } },
    { ...persistedFinalCup, rounds: { r7: [persistedFinalCup.rounds.r7[0], persistedFinalCup.rounds.r7[0]] } },
    { ...persistedFinalCup, status: 'completed', winnerId: 'another-club', finalistId: 'human-finalist' },
  ];
  for (const cup of variants) assert.equal(isCupFinalSettlementAuthorized(cup, expectedFinal), false);
  assert.equal(isCupFinalSettlementAuthorized(persistedFinalCup, { ...expectedFinal, finalistId: 'another-club' }), false);
  assert.equal(isCupFinalSettlementAuthorized(null, expectedFinal), false);
});
