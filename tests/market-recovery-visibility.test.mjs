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
