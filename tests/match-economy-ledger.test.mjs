import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidMatchEconomyReceipt,
  isValidMatchPlayerEffectReceipt,
} from '../src/app/lib/match-economy-ledger.ts';

const economyExpected = {
  userId: 'club-1',
  matchId: 'match-1',
  amount: 250,
  clubCreatedAtMs: 1_800_000_000_000,
};

const economyReceipt = {
  userId: 'club-1',
  referenceId: 'match-1',
  currency: 'credits',
  type: 'MATCH_REVENUE',
  amount: 250,
  balanceBefore: 1_000,
  balanceAfter: 1_250,
  clubCreatedAtMs: 1_800_000_000_000,
};

test('match economy receipt accepts an exact generation-bound balance credit', () => {
  assert.equal(isValidMatchEconomyReceipt(economyReceipt, economyExpected), true);
});

test('match economy receipt rejects a receipt from a recycled club generation', () => {
  assert.equal(isValidMatchEconomyReceipt({
    ...economyReceipt,
    clubCreatedAtMs: 1_799_000_000_000,
  }, economyExpected), false);
});

test('match economy receipt rejects mismatched identity, currency, type, and amount', () => {
  for (const patch of [
    { userId: 'another-club' },
    { referenceId: 'another-match' },
    { currency: 'crystals' },
    { type: 'TRANSFER' },
    { amount: 251 },
  ]) {
    assert.equal(isValidMatchEconomyReceipt({ ...economyReceipt, ...patch }, economyExpected), false);
  }
});

test('match economy receipt rejects partial or inconsistent balance snapshots', () => {
  assert.equal(isValidMatchEconomyReceipt({
    ...economyReceipt,
    balanceAfter: undefined,
  }, economyExpected), false);
  assert.equal(isValidMatchEconomyReceipt({
    ...economyReceipt,
    balanceAfter: 1_251,
  }, economyExpected), false);
});

test('match economy receipt rejects unsafe and negative balance arithmetic', () => {
  assert.equal(isValidMatchEconomyReceipt({
    ...economyReceipt,
    balanceBefore: Number.MAX_SAFE_INTEGER,
    balanceAfter: Number.MAX_SAFE_INTEGER,
  }, { ...economyExpected, amount: 1 }), false);
  assert.equal(isValidMatchEconomyReceipt({
    ...economyReceipt,
    balanceBefore: -1,
    balanceAfter: 249,
  }, economyExpected), false);
});

test('legacy economy receipts remain valid only when generation binding is not requested', () => {
  const legacyReceipt = {
    userId: 'club-1',
    referenceId: 'match-1',
    currency: 'credits',
    type: 'MATCH_REVENUE',
    amount: '250',
  };
  assert.equal(isValidMatchEconomyReceipt(legacyReceipt, {
    userId: 'club-1',
    matchId: 'match-1',
    amount: 250,
  }), true);
  assert.equal(isValidMatchEconomyReceipt(legacyReceipt, economyExpected), false);
});

test('match player-effect receipt requires the exact club generation', () => {
  const receipt = {
    userId: 'club-1',
    matchId: 'match-1',
    effect: 'PLAYER_PROGRESSION',
    clubCreatedAtMs: 1_800_000_000_000,
  };
  const expected = {
    userId: 'club-1',
    matchId: 'match-1',
    clubCreatedAtMs: 1_800_000_000_000,
  };
  assert.equal(isValidMatchPlayerEffectReceipt(receipt, expected), true);
  assert.equal(isValidMatchPlayerEffectReceipt({
    ...receipt,
    clubCreatedAtMs: 1_799_000_000_000,
  }, expected), false);
  assert.equal(isValidMatchPlayerEffectReceipt({
    ...receipt,
    effect: 'OTHER_EFFECT',
  }, expected), false);
});
