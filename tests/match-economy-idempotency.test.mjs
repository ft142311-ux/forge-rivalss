import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidMatchEconomyReceipt, isValidMatchPlayerEffectReceipt } from '../src/app/lib/match-economy-ledger.ts';

const source = readFileSync(new URL('../src/app/actions/match-economy.ts', import.meta.url), 'utf8');

test('match revenue validates its document identity and amount before opening a transaction', () => {
  const start = source.indexOf('export async function recordMatchEconomy');
  assert.ok(start >= 0);
  const action = source.slice(start);
  const idValidation = action.indexOf("assertMatchDocumentId(matchId, { rejectBackslash: true })");
  const amountValidation = action.indexOf('Number.isSafeInteger(amount)');
  const transaction = action.indexOf('db.runTransaction');
  assert.ok(idValidation >= 0 && amountValidation > idValidation && transaction > amountValidation);
  assert.match(action, /throw new Error\('INVALID_MATCH_ECONOMY_UID'\)/);
  assert.match(action, /throw new Error\('INVALID_MATCH_ECONOMY_AMOUNT'\)/);
});

test('replayed match revenue receipts are accepted only for the same user, match and amount', () => {
  const start = source.indexOf('export async function recordMatchEconomy');
  const action = source.slice(start);
  assert.match(action, /if \(txSnap\.exists\) \{/);
  assert.ok(action.includes("isValidMatchEconomyReceipt(txSnap.data(), { userId: uid, matchId, amount, clubCreatedAtMs })"));
  assert.match(action, /throw new Error\('IDEMPOTENCY_KEY_REUSED'\)/);
  assert.match(action, /t\.create\(txRef,/);
});

test('match revenue rejects malformed, negative, fractional and overflowing club balances', () => {
  const start = source.indexOf('export async function recordMatchEconomy');
  const action = source.slice(start);
  const balanceRead = action.indexOf('const rawBalance = player.credits');
  const balanceGuard = action.indexOf("throw new Error('INVALID_MATCH_ECONOMY_BALANCE')");
  const firstWrite = action.indexOf('t.update(playerRef');
  assert.ok(balanceRead >= 0 && balanceGuard > balanceRead && firstWrite > balanceGuard);
  assert.match(action, /typeof rawBalance !== 'number' && typeof rawBalance !== 'string'/);
  assert.match(action, /typeof rawBalance === 'string' && rawBalance\.trim\(\)\.length === 0/);
  assert.match(action, /Number\.isSafeInteger\(before\) \|\| before < 0/);
  assert.match(action, /Number\.isSafeInteger\(after\) \|\| after < 0/);
  assert.match(action, /const after = before \+ amount/);
});

test('latest match economy records its match identity for scoped season cleanup', () => {
  assert.match(source, /lastMatchEconomy: economy,[\s\S]*?lastMatchId: matchId,/);
  assert.match(autonomous, /lastMatchEconomy: homeEconomy,[\s\S]*?lastMatchId: matchDoc\.id,/);
});

test('match revenue credits and ledger receipt use the same validated integer amount', () => {
  const start = source.indexOf('export async function recordMatchEconomy');
  const action = source.slice(start);
  assert.match(action, /const after = before \+ amount/);
  assert.match(action, /const clubCreatedAtMs = timestampToMillis\(player\.createdAt\)/);
  assert.match(action, /clubCreatedAtMs,/);
  assert.match(action, /amount,/);
  assert.doesNotMatch(action, /before \+ economy\.totalRevenue/);
});

const autonomous = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
const foundationCycle = readFileSync(new URL('../src/app/actions/foundation-cycle.ts', import.meta.url), 'utf8');

test('authoritative autonomous match settlement validates stored balance before writes', () => {
  const start = autonomous.indexOf('if (homeRef && homeSnap?.exists && !economyTxSnap?.exists)');
  const action = autonomous.slice(start);
  const balanceRead = action.indexOf("readSafeNonNegativeBalance(homePlayerData.credits, 'INVALID_MATCH_ECONOMY_BALANCE')");
  const firstWrite = action.indexOf('Object.assign(homeUpdate');
  assert.ok(balanceRead >= 0 && firstWrite > balanceRead);
  assert.match(autonomous, /typeof value !== 'number' && typeof value !== 'string'/);
  assert.match(autonomous, /typeof value === 'string' && value\.trim\(\)\.length === 0/);
  assert.match(action, /const after = before \+ homeEconomy\.totalRevenue/);
  assert.match(action, /Number\.isSafeInteger\(after\) \|\| after < 0/);
});

test('Foundation daily payroll and autonomous match settlement reject malformed stored balances', () => {
  assert.match(foundationCycle, /readFoundationNonNegativeInteger\(data\.credits, 'FOUNDATION_BALANCE_INVALID'\)/);
  assert.match(foundationCycle, /readFoundationNonNegativeInteger\(data\.crystals, 'FOUNDATION_BALANCE_INVALID'\)/);
  assert.match(foundationCycle, /const paid = Math\.min\(before, totalDue\)/);
  assert.match(autonomous, /function readSafeNonNegativeBalance\(value: unknown, errorCode: string\)/);
  assert.match(autonomous, /readSafeNonNegativeBalance\(homePlayerData\.credits, 'INVALID_MATCH_ECONOMY_BALANCE'\)/);
  assert.doesNotMatch(foundationCycle, /Math\.max\(0, Number\(data\.credits \|\| 0\)\)/);
});


const expectedMatchReceipt = {
  userId: 'club-1',
  matchId: 'league-match-1',
  amount: 450,
};

test('match economy replay accepts a matching receipt with an exact recorded balance delta', () => {
  assert.equal(isValidMatchEconomyReceipt({
    userId: 'club-1',
    referenceId: 'league-match-1',
    amount: 450,
    currency: 'credits',
    type: 'MATCH_REVENUE',
    balanceBefore: 1000,
    balanceAfter: 1450,
  }, expectedMatchReceipt), true);
});

test('match economy replay remains compatible with legacy receipts without balance snapshots', () => {
  assert.equal(isValidMatchEconomyReceipt({
    userId: 'club-1',
    referenceId: 'league-match-1',
    amount: '450',
    currency: 'credits',
    type: 'MATCH_REVENUE',
  }, expectedMatchReceipt), true);
});

test('match economy replay rejects partial, corrupt or inconsistent balance snapshots', () => {
  const base = {
    userId: 'club-1',
    referenceId: 'league-match-1',
    amount: 450,
    currency: 'credits',
    type: 'MATCH_REVENUE',
  };
  for (const patch of [
    { balanceBefore: 1000 },
    { balanceAfter: 1450 },
    { balanceBefore: -1, balanceAfter: 449 },
    { balanceBefore: 1000, balanceAfter: 1449 },
    { balanceBefore: 'corrupt', balanceAfter: 1450 },
    { balanceBefore: Number.MAX_SAFE_INTEGER, balanceAfter: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(isValidMatchEconomyReceipt({ ...base, ...patch }, expectedMatchReceipt), false);
  }
});

test('match economy replay rejects a receipt from another user, match, currency, type or amount', () => {
  const base = {
    userId: 'club-1',
    referenceId: 'league-match-1',
    amount: 450,
    currency: 'credits',
    type: 'MATCH_REVENUE',
    balanceBefore: 1000,
    balanceAfter: 1450,
  };
  for (const patch of [
    { userId: 'club-2' },
    { referenceId: 'league-match-2' },
    { amount: 451 },
    { currency: 'crystals' },
    { type: 'DAILY_REWARD' },
  ]) {
    assert.equal(isValidMatchEconomyReceipt({ ...base, ...patch }, expectedMatchReceipt), false);
  }
  assert.equal(isValidMatchEconomyReceipt(null, expectedMatchReceipt), false);
  assert.equal(isValidMatchEconomyReceipt([], expectedMatchReceipt), false);
});

test('both match revenue writers validate replay receipts and create immutable ledger keys', () => {
  assert.ok(source.includes("isValidMatchEconomyReceipt(txSnap.data(), { userId: uid, matchId, amount, clubCreatedAtMs })"));
  assert.ok(source.includes("t.create(txRef, {"));
  assert.ok(autonomous.includes("isValidMatchEconomyReceipt(economyTxSnap.data(), {"));
  assert.ok(autonomous.includes("tx.create(economyTxRef!, {"));
});


const expectedClubGenerationMs = 1794304800000;

test('generation-bound match revenue receipts reject missing or recycled club generations', () => {
  const receipt = {
    userId: 'club-1',
    referenceId: 'league-match-1',
    amount: 450,
    currency: 'credits',
    type: 'MATCH_REVENUE',
    balanceBefore: 1000,
    balanceAfter: 1450,
    clubCreatedAtMs: expectedClubGenerationMs,
  };
  const expected = { ...expectedMatchReceipt, clubCreatedAtMs: expectedClubGenerationMs };
  assert.equal(isValidMatchEconomyReceipt(receipt, expected), true);
  assert.equal(isValidMatchEconomyReceipt({ ...receipt, clubCreatedAtMs: expectedClubGenerationMs + 1 }, expected), false);
  const { clubCreatedAtMs: _ignored, ...legacyReceipt } = receipt;
  assert.equal(isValidMatchEconomyReceipt(legacyReceipt, expected), false);
  assert.equal(isValidMatchEconomyReceipt({ ...receipt, clubCreatedAtMs: String(expectedClubGenerationMs) }, expected), false);
});

test('player progression receipts require the same match, user, effect and club generation', () => {
  const expected = {
    matchId: 'league-match-1',
    userId: 'club-1',
    clubCreatedAtMs: expectedClubGenerationMs,
  };
  const receipt = {
    ...expected,
    effect: 'PLAYER_PROGRESSION',
    appliedAt: '2026-12-01T18:00:00.000Z',
  };
  assert.equal(isValidMatchPlayerEffectReceipt(receipt, expected), true);
  for (const patch of [
    { userId: 'club-2' },
    { matchId: 'league-match-2' },
    { effect: 'OTHER_EFFECT' },
    { clubCreatedAtMs: expectedClubGenerationMs + 1 },
    { clubCreatedAtMs: undefined },
    { clubCreatedAtMs: String(expectedClubGenerationMs) },
  ]) {
    assert.equal(isValidMatchPlayerEffectReceipt({ ...receipt, ...patch }, expected), false);
  }
  assert.equal(isValidMatchPlayerEffectReceipt(null, expected), false);
});
