import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

test('Pyramid Cup prize replay validates the deterministic receipt and preserves the original credited amount', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  assert.ok(start >= 0 && end > start);
  const payout = source.slice(start, end);
  const playerGuard = payout.indexOf('if (!playerSnap.exists)');
  const receiptGuard = payout.indexOf('if (ledgerSnap.exists)');
  assert.ok(playerGuard >= 0 && receiptGuard > playerGuard);
  const replayEnd = payout.indexOf('const balance = resolveCupPrizeBalance', receiptGuard);
  assert.ok(replayEnd > receiptGuard);
  const replay = payout.slice(receiptGuard, replayEnd);
  assert.match(replay, /resolveCupPrizeReplayAmount\(receipt/);
  assert.match(replay, /if \(replayAmount === null\) throw new Error\('CUP_PRIZE_RECEIPT_CONFLICT'\)/);
  assert.match(replay, /if \(place === 'champion' && \(!trophyState\.hasChampionTrophy \|\| trophyState\.needsRepair\)\)/);
  assert.match(replay, /tx\.update\(playerRef, \{[\s\S]*trophies:/);
  assert.doesNotMatch(replay, /credits:/);
  assert.match(replay, /return replayAmount/);
  assert.doesNotMatch(replay, /return 0/);
});

test('Pyramid Cup reward balance and ledger are created in the same transaction', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  const payout = source.slice(start, end);
  assert.match(payout, /return db\.runTransaction\(async \(tx: any\) =>/);
  assert.match(payout, /tx\.update\(playerRef, \{[\s\S]*credits: balance\.balanceAfter/);
  assert.match(payout, /tx\.create\(ledgerRef, \{/);
});


test('Pyramid Cup preserves the existing division-based champion prize and finalist percentage policy', () => {
  assert.match(source, /DIVISION_CHAMPION_PRIZES: Record<number, number> = \{ 1: 4_000_000, 2: 1_800_000, 3: 900_000, 4: 350_000 \}/);
  assert.match(source, /Math\.floor\(base \* \(place === 'champion' \? 0\.10 : 0\.05\)\)/);
  assert.doesNotMatch(source, /DIVISION_CUP_PRIZES/);
});

test('Pyramid Cup never pays bots and never creates a zero-value receipt', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  const payout = source.slice(start, end);
  assert.match(payout, /team\.id\.startsWith\('BOT_'\)/);
  assert.match(payout, /if \(amount <= 0\) return 0/);
});

test('Pyramid Cup champion receives one separate trophy in the same payout transaction; finalist receives none', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  const payout = source.slice(start, end);
  assert.match(payout, /const trophyId = `pyramid-cup-season-\$\{season\}`/);
  assert.match(payout, /const shouldAddTrophy = place === 'champion' && !trophyState\.hasChampionTrophy/);
  assert.match(payout, /const shouldRepairTrophy = place === 'champion' && trophyState\.needsRepair/);
  assert.match(payout, /type: 'pyramid_cup_champion'/);
  assert.match(payout, /name: `Кубок Пирамиды — сезон \$\{season}`/);
  assert.match(payout, /trophies: championTrophies/);
  assert.match(payout, /tx\.update\(playerRef, \{/);
  assert.match(payout, /tx\.create\(ledgerRef, \{/);
});


test('Pyramid Cup uses the frozen bot flag and fails closed on invalid human reward data', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  const payout = source.slice(start, end);

  assert.match(payout, /typeof team\.isBot !== 'boolean'/);
  assert.match(payout, /if \(team\.isBot \|\| team\.id\.startsWith\('BOT_'\)\) return 0/);
  assert.match(payout, /CUP_PRIZE_RECIPIENT_PROFILE_MISSING/);
  assert.match(payout, /CUP_PRIZE_RECIPIENT_BALANCE_INVALID/);
});

test('Pyramid Cup completion is committed only after both recipient settlements resolve', () => {
  const finalStart = source.indexOf('if (round >= ROUND_COUNT)');
  const finalEnd = source.indexOf('const winners: Team[]', finalStart);
  assert.ok(finalStart >= 0 && finalEnd > finalStart);

  const finalization = source.slice(finalStart, finalEnd);
  const payouts = finalization.indexOf('const [championPrize, finalistPrize] = await Promise.all');
  const completionCommit = finalization.indexOf('commitCupRoundState', payouts);
  assert.ok(payouts >= 0 && completionCommit > payouts);
});


test('Pyramid Cup requires the recipient profile before replay and repairs missing or malformed champion trophies', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  const payout = source.slice(start, end);
  const playerGuard = payout.indexOf('if (!playerSnap.exists)');
  const receiptGuard = payout.indexOf('if (ledgerSnap.exists)');
  assert.ok(playerGuard >= 0 && receiptGuard > playerGuard);
  const replayEnd = payout.indexOf('const balance = resolveCupPrizeBalance', receiptGuard);
  const replay = payout.slice(receiptGuard, replayEnd);
  assert.match(replay, /resolveCupPrizeReplayAmount\(receipt/);
  assert.match(replay, /trophyState\.hasChampionTrophy/);
  assert.match(replay, /tx\.update\(playerRef, \{[\s\S]*trophies:/);
  assert.doesNotMatch(replay, /credits:/);
});


test('Pyramid Cup persists the monotonic final pairing before either prize can be credited', () => {
  const finalStart = source.indexOf('if (round >= ROUND_COUNT)');
  const finalEnd = source.indexOf('const winners: Team[]', finalStart);
  const finalization = source.slice(finalStart, finalEnd);
  const persistFinal = finalization.indexOf('const finalRoundCommitted = await commitCupRoundState');
  const payouts = finalization.indexOf('const [championPrize, finalistPrize] = await Promise.all');
  assert.ok(persistFinal >= 0 && payouts > persistFinal);
  assert.match(finalization, /if \(!finalRoundCommitted\)\s*\{\s*return/);
  assert.match(finalization, /payCupPrize\(db, season, winnerTeam, 'champion', expectedFinal\)/);
  assert.match(finalization, /payCupPrize\(db, season, finalistTeam, 'finalist', expectedFinal\)/);
});

test('each Cup prize transaction verifies the persisted final pairing before receipt replay or credit', () => {
  const start = source.indexOf('async function payCupPrize');
  const end = source.indexOf('async function leaveCupMatchUnresolved', start);
  const payout = source.slice(start, end);
  const cupRead = payout.indexOf('tx.get(cupRef)');
  const cupGuard = payout.indexOf('isCupFinalSettlementAuthorized(cupSnap.data(), expectedFinal)');
  const receiptReplay = payout.indexOf('if (ledgerSnap.exists)');
  assert.ok(cupRead >= 0 && cupGuard > cupRead && receiptReplay > cupGuard);
  assert.match(payout, /CUP_PRIZE_FINAL_RESULT_NOT_COMMITTED/);
  assert.match(payout, /CUP_PRIZE_RECIPIENT_FINAL_RESULT_MISMATCH/);
});
