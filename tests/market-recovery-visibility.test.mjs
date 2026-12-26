import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const myBidsPage = readFileSync(new URL('../src/app/transfers/my-bids/page.tsx', import.meta.url), 'utf8');
const recoveryNotice = readFileSync(new URL('../src/components/game/MarketRecoveryNotice.tsx', import.meta.url), 'utf8');

test('My Bids query includes legacy winning-bidder aliases as well as the bidder history array', () => {
  assert.match(myBidsPage, /or\([\s\S]*where\('bidders', 'array-contains', user\.uid\)[\s\S]*where\('highestBidderId', '==', user\.uid\)[\s\S]*where\('highestBidderUid', '==', user\.uid\)[\s\S]*\)/);
});

test('market recovery notice explains malformed auction expiry in Russian and English', () => {
  assert.match(recoveryNotice, /AUCTION_EXPIRY_INVALID/);
  assert.match(recoveryNotice, /Срок аукциона повреждён или не распознан/);
  assert.match(recoveryNotice, /The auction expiry is malformed or could not be read/);
});


test('market recovery notice explains an unverifiable legacy bidder generation in Russian and English', () => {
  assert.match(recoveryNotice, /BIDDER_GENERATION_UNVERIFIABLE/);
  assert.match(recoveryNotice, /нет подтверждённого поколения клуба покупателя/);
  assert.match(recoveryNotice, /no verifiable bidder club generation/);
});


test('market recovery notice explains existing transfer history, refund and settlement receipts in Russian and English', () => {
  const causes = [
    ['AUCTION_TRANSFER_HISTORY_ALREADY_EXISTS', 'История передачи для этого лота уже существует', 'Transfer history already exists for this lot'],
    ['AUCTION_REFUND_LEDGER_ALREADY_EXISTS', 'Возврат по этому лоту уже записан в финансовом журнале', 'A refund for this lot already exists in the economy ledger'],
    ['AUCTION_SETTLEMENT_LEDGER_ALREADY_EXISTS', 'Расчёт по этому лоту уже записан в финансовом журнале', 'A settlement receipt for this lot already exists in the economy ledger'],
  ];
  for (const [code, russian, english] of causes) {
    assert.ok(recoveryNotice.includes(code), `missing recovery cause ${code}`);
    assert.ok(recoveryNotice.includes(russian), `missing Russian explanation for ${code}`);
    assert.ok(recoveryNotice.includes(english), `missing English explanation for ${code}`);
  }
});

test('unknown market recovery reasons use neutral reconciliation copy instead of blaming the bidder', () => {
  assert.match(recoveryNotice, /unknownRecoveryCause/);
  assert.match(recoveryNotice, /Причина остановки аукциона не распознана/);
  assert.match(recoveryNotice, /The auction recovery reason is not recognized/);
  assert.doesNotMatch(recoveryNotice, /recoveryCauses\.BIDDER_CLUB_GENERATION_CHANGED\)\[/);
});

test('market recovery notice surfaces verified buyer and seller generation diagnostics', () => {
  assert.match(recoveryNotice, /recoveryExpectedBidderGenerationMs/);
  assert.match(recoveryNotice, /recoveryObservedBidderGenerationMs/);
  assert.match(recoveryNotice, /recoverySellerGenerationMs/);
  assert.match(recoveryNotice, /Поколение покупателя/);
  assert.match(recoveryNotice, /Поколение продавца/);
  assert.match(recoveryNotice, /Buyer generation/);
  assert.match(recoveryNotice, /Seller generation recorded in the lot/);
  assert.match(recoveryNotice, /Number\.isSafeInteger\(value\)/);
});


test('market recovery notice explains malformed seller and buyer rosters in Russian and English', () => {
  const causes = [
    ['AUCTION_SELLER_ROSTER_INVALID', 'Ростер продавца повреждён', 'The seller roster is malformed'],
    ['AUCTION_SELLER_PLAYER_DUPLICATE', 'Игрок несколько раз указан в основном ростере продавца', 'The player appears more than once in the seller roster'],
    ['AUCTION_BUYER_ROSTER_INVALID', 'Ростер покупателя повреждён', 'The buyer roster is malformed'],
  ];
  for (const [code, russian, english] of causes) {
    assert.ok(recoveryNotice.includes(code), `missing recovery cause ${code}`);
    assert.ok(recoveryNotice.includes(russian), `missing Russian explanation for ${code}`);
    assert.ok(recoveryNotice.includes(english), `missing English explanation for ${code}`);
  }
});
