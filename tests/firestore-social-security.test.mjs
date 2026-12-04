import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

test('retiring and retired accounts fail the shared Firestore signed-in gate', () => {
  const signedInRule = rules.match(/function signedIn\(\)\s*\{([\s\S]*?)\n    \}/);
  assert.ok(signedInRule, 'shared signed-in rule exists');
  assert.match(signedInRule[1], /inactive_club_retirements_v1/);
  assert.match(signedInRule[1], /inactive_clubs_v1/);
  assert.match(signedInRule[1], /!exists\(/);
});

test('global chat is server-created and Premium identity comes from the authenticated manager profile', () => {
  const chatRule = rules.match(/match \/global_chat_v2\/{msgId}\s*\{([\s\S]*?)\n    \}/);
  assert.ok(chatRule, 'global chat rule exists');
  assert.match(chatRule[1], /allow create, update, delete: if false/);

  const action = readFileSync(new URL('../src/app/actions/global-chat.ts', import.meta.url), 'utf8');
  assert.match(action, /requireServerActor\(idToken\)/);
  assert.match(action, /collection\('players_v14'\)\.doc\(actor\.uid\)/);
  assert.match(action, /resolveClubEntitlements\(profile, requestNow\)\.isVip/);
  assert.match(action, /isPremium,/);
  assert.match(action, /CHAT_COOLDOWN_MS = 1_500/);
  assert.match(action, /CHAT_WINDOW_MS = 60_000/);
  assert.match(action, /CHAT_MAX_MESSAGES_PER_WINDOW = 12/);
  assert.match(action, /collection\('global_chat_rate_limits_v1'\)\.doc\(actor\.uid\)/);
  assert.match(action, /db\.runTransaction/);
  assert.match(action, /tx\.get\(rateRef\)/);
  assert.match(action, /CHAT_RATE_LIMITED/);
  assert.match(action, /tx\.create\(messageRef/);
  assert.match(action, /tx\.set\(rateRef/);
});

test('only the friend-request recipient can accept a pending request', () => {
  const friendRule = rules.match(/match \/friend_requests_v4\/{reqId}\s*\{([\s\S]*?)\n    \}/);
  assert.ok(friendRule, 'friend request rule exists');
  const updateRule = friendRule[1].match(/allow update: if([\s\S]*?);/);
  assert.ok(updateRule, 'friend request update rule exists');
  assert.match(updateRule[1], /request\.auth\.uid\s*==\s*resource\.data\.toId/);
  assert.match(updateRule[1], /request\.resource\.data\.status\s*==\s*'accepted'/);
  assert.doesNotMatch(updateRule[1], /request\.auth\.uid\s*==\s*resource\.data\.fromId/);
});

test('notifications are readable only by their recipient and never client-writable', () => {
  const notificationRule = rules.match(/match \/notifications_v7\/{notificationId}\s*\{([\s\S]*?)\n    \}/);
  assert.ok(notificationRule, 'notification rule exists');
  assert.match(notificationRule[1], /allow read: if signedIn\(\)\s*&&\s*resource\.data\.userId\s*==\s*request\.auth\.uid/);
  assert.match(notificationRule[1], /allow create, update, delete: if false/);
});

test('private messages are server-created with trusted, time-limited VIP identity', () => {
  const messageRule = rules.match(/match \/private_messages_v3\/{msgId}\s*\{([\s\S]*?)\n    \}/);
  assert.ok(messageRule, 'private message rule exists');
  assert.match(messageRule[1], /allow create: if false/);

  const action = readFileSync(new URL('../src/app/actions/private-messages.ts', import.meta.url), 'utf8');
  assert.match(action, /requireServerActor\(idToken\)/);
  assert.match(action, /tx\.get\(senderRef\)/);
  assert.match(action, /tx\.get\(receiverRef\)/);
  assert.match(action, /resolveClubEntitlements\(sender, now\)\.isVip/);
  assert.match(action, /createdAt: FieldValue\.serverTimestamp\(\)/);
  assert.match(action, /participants: \[uid, receiverId\]/);
  const page = readFileSync(new URL('../src/app/chats/private/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /sendPrivateMessageAction\(/);
  assert.doesNotMatch(page, /addDocumentNonBlocking\(collection\(db, 'private_messages_v3'\)/);

  const updateRule = messageRule[1].match(/allow update: if([\s\S]*?);/);
  assert.ok(updateRule, 'private message read receipt rule exists');
  assert.match(updateRule[1], /request\.auth\.uid == resource\.data\.receiverId/);
  assert.match(updateRule[1], /resource\.data\.read == false/);
  assert.match(updateRule[1], /request\.resource\.data\.read == true/);
  assert.doesNotMatch(updateRule[1], /request\.auth\.uid in resource\.data\.participants/);
});

test('friend gifts are generated and transferred only by S-Tier through server transactions', () => {
  const socialActions = readFileSync(new URL('../src/app/actions/social.ts', import.meta.url), 'utf8');
  const generation = socialActions.match(/export async function generateDailyFriendGiftAction[\s\S]*?(?=\/\*\* Moves an existing)/);
  assert.ok(generation, 'server-side daily gift generator exists');
  assert.match(generation[0], /requireServerActor\(idToken\)/);
  assert.match(generation[0], /activeLicenseTier\) !== 1/);
  assert.match(generation[0], /lastGiftGenDate/);
  assert.match(generation[0], /createFriendGiftId\(\)/);
  assert.match(generation[0], /availableGiftsToSend:\s*\[\.\.\.existingGifts,\s*gift\]/);
  assert.match(generation[0], /GIFT_INVENTORY_FULL/);
  assert.match(generation[0], /existingGifts\[existingGifts\.length - 1\]/);
  assert.match(generation[0], /runTransaction/);

  const transfer = socialActions.match(/export async function sendFriendGiftAction[\s\S]*$/);
  assert.ok(transfer, 'server-side gift transfer exists');
  assert.match(transfer[0], /requireServerActor\(idToken\)/);
  assert.match(transfer[0], /activeLicenseTier\) !== 1/);
  assert.match(transfer[0], /FRIENDSHIP_REQUIRED/);
  assert.match(transfer[0], /availableGiftsToSend/);
  assert.match(transfer[0], /receivedGifts/);
  assert.match(transfer[0], /received\.length >= 100/);
  assert.match(transfer[0], /GIFT_INBOX_FULL/);
  assert.match(transfer[0], /gift_transfer_receipts_v1/);
  assert.match(transfer[0], /giftHistory/);
  assert.match(transfer[0], /direction: 'sent'/);
  assert.match(transfer[0], /direction: 'received'/);
  assert.match(transfer[0], /slice\(-50\)/);
  assert.match(transfer[0], /notifications_v7/);
  assert.match(transfer[0], /runTransaction/);
});

test('gift claiming is authenticated, transactional, idempotent and applies only canonical effects', () => {
  const action = readFileSync(new URL('../src/app/actions/social.ts', import.meta.url), 'utf8');
  const claim = action.match(/export async function claimFriendGiftAction[\s\S]*$/);
  assert.ok(claim, 'gift claim action exists');
  assert.match(claim[0], /requireServerActor\(idToken\)/);
  assert.match(claim[0], /assertStagingSeasonOneResetNotInProgress/);
  assert.match(claim[0], /gift_claim_receipts_v1/);
  assert.match(claim[0], /receiptSnap\.exists/);
  for (const giftType of ['grant', 'shard', 'architect', 'teambuilding', 'curse', 'secret']) {
    assert.match(claim[0], new RegExp("case '" + giftType + "'"));
  }
  assert.match(claim[0], /receivedGifts/);
  assert.match(claim[0], /giftLootInventory/);
  assert.match(claim[0], /giftHistory/);
  assert.match(claim[0], /status: 'claimed'/);
  assert.match(claim[0], /claimedAt: nowIso/);
  assert.match(claim[0], /senderHistoryIndex/);
  assert.match(claim[0], /claimedEntryIndex/);
  assert.match(claim[0], /nextGiftHistory\[claimedEntryIndex\].*effect/);
  assert.match(claim[0], /patch\.giftHistory = nextGiftHistory\.slice\(-50\)/);
  assert.match(claim[0], /effect,\s*\n\s*\};/);
  assert.match(claim[0], /tx\.update\(senderRef/);
  assert.match(claim[0], /tx\.update\(profileRef, patch\)/);
  assert.match(claim[0], /tx\.create\(receiptRef/);
});

test('friends page exposes received gifts and claims through the game store', () => {
  const page = readFileSync(new URL('../src/app/managers/friends/page.tsx', import.meta.url), 'utf8');
  const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
  assert.match(page, /receivedGifts/);
  assert.match(page, /claimGift\(gift\)/);
  assert.match(store, /NO_ACTIVE_CONSTRUCTION/);
  assert.match(store, /Подарок сохранён/);
  assert.match(page, /giftLootInventory/);
  assert.match(page, /giftHistory/);
  assert.match(page, /GIFT HISTORY|ИСТОРИЯ ПОДАРКОВ/);
  assert.match(page, /effectLabel/);
  assert.match(page, /hoursReduced/);
  assert.match(store, /giftHistory: GiftHistoryEntry\[\]/);
  assert.match(store, /claimFriendGiftAction/);
  assert.match(store, /const claimGift = useCallback/);
});

test('gift transfer friendship checks are bounded to the exact accepted pair', () => {
  const socialActions = readFileSync(new URL('../src/app/actions/social.ts', import.meta.url), 'utf8');
  const transfer = socialActions.match(/export async function sendFriendGiftAction[\s\S]*?(?=\n\n\nconst SECRET_GIFT_LOOT)/);
  assert.ok(transfer, 'gift transfer action exists');
  assert.match(transfer[0], /where\('fromId', '==', uid\)[\s\S]*?where\('toId', '==', cleanFriendId\)[\s\S]*?where\('status', '==', 'accepted'\)[\s\S]*?limit\(1\)/);
  assert.match(transfer[0], /where\('fromId', '==', cleanFriendId\)[\s\S]*?where\('toId', '==', uid\)[\s\S]*?where\('status', '==', 'accepted'\)[\s\S]*?limit\(1\)/);
  assert.match(transfer[0], /outgoingFriendship\.empty && incomingFriendship\.empty/);

  const indexes = JSON.parse(readFileSync(new URL('../firestore.indexes.json', import.meta.url), 'utf8'));
  assert.ok(indexes.indexes.some((index) =>
    index.collectionGroup === 'friend_requests_v4' &&
    ['fromId', 'toId', 'status'].every((field) =>
      index.fields.some((entry) => entry.fieldPath === field && entry.order === 'ASCENDING')
    )
  ), 'exact accepted-friendship composite index exists');
});


test('global chat derives VIP identity from the unexpired entitlement, not the stale boolean alone', () => {
  const action = readFileSync(new URL('../src/app/actions/global-chat.ts', import.meta.url), 'utf8');
  assert.match(action, /resolveClubEntitlements\(profile, requestNow\)\.isVip/);
  assert.doesNotMatch(action, /const isPremium = profile\.isPremium === true/);
});


test('private message sending uses an atomic per-sender cooldown and rolling window', () => {
  const action = readFileSync(new URL('../src/app/actions/private-messages.ts', import.meta.url), 'utf8');
  assert.match(action, /PRIVATE_MESSAGE_COOLDOWN_MS = 1_500/);
  assert.match(action, /PRIVATE_MESSAGE_WINDOW_MS = 60_000/);
  assert.match(action, /PRIVATE_MESSAGE_MAX_PER_WINDOW = 20/);
  assert.match(action, /private_message_rate_limits_v1/);
  assert.match(action, /tx\.get\(rateRef\)/);
  assert.match(action, /PRIVATE_MESSAGE_RATE_LIMITED/);
  assert.match(action, /tx\.set\(rateRef/);
  assert.match(action, /db\.runTransaction/);
});
