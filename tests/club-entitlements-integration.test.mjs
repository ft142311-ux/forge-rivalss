import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('match XP, daily reward, association permissions and roster creation use shared entitlements', () => {
  assert.match(source('../src/app/actions/universal-match-resolver.ts'), /resolveClubEntitlements\(homeData\)\.managerXpMultiplier/);
  assert.match(source('../src/app/actions/trial-match-resolver.ts'), /resolveClubEntitlements\(currentProfile\)\.managerXpMultiplier/);
  assert.match(source('../src/app/actions/economy.ts'), /entitlements\.licenseTier === 1/);
  assert.match(source('../src/app/actions/economy.ts'), /getPremiumDailyCrystalBonus\(entitlements\.isVip\)/);
  assert.match(source('../src/app/actions/associations.ts'), /resolveClubEntitlements\(profile\)\.canJoinAssociation/);
  assert.match(source('../src/app/actions/associations.ts'), /resolveClubEntitlements\(profile\)\.canCreateAssociation/);
  assert.match(source('../src/app/actions/shop.ts'), /owned\.length >= resolveClubEntitlements\(data\)\.squadLimit/);
  assert.match(source('../src/app/lib/youth-academy.ts'), /owned\.length >= resolveClubEntitlements\(profile, nowMs\)\.squadLimit/);
});

test('both auction transaction paths use bidder entitlements through the shared ceiling resolver', () => {
  const auction = source('../src/app/lib/auction-bid.ts');
  assert.equal((auction.match(/resolveAuctionBidLimits\(\{/g) || []).length, 2);
  assert.equal((auction.match(/resolveClubEntitlements\(/g) || []).length, 2);
});

test('VIP shop copy does not promise unsupported sponsor multipliers or unlimited bidding', () => {
  const shop = source('../src/app/shop/page.tsx');
  assert.doesNotMatch(shop, /Sponsor Bonus|Бонус Спонсоров|Безлимитные торги|Unlimited bidding logic/);
  assert.match(shop, /5x manager XP/);
  assert.match(shop, /VIP-статус профиля/);
});

test('VIP renewals extend the remaining term and accept Firestore timestamp values', () => {
  const shop = source('../src/app/actions/shop.ts');
  assert.match(shop, /function readTimestampMillis\(value: unknown\)/);
  assert.match(shop, /timestamp\.toMillis\(\)/);
  assert.match(shop, /const extensionBase = currentUntil > now \? currentUntil : now/);
  assert.match(shop, /extensionBase \+ 30 \* 24 \* 60 \* 60 \* 1000/);
  assert.doesNotMatch(shop, /PREMIUM_ALREADY_ACTIVE/);
});

test('legacy economy daily rewards use shared VIP entitlements while shop renewals preserve Firestore timestamp semantics', () => {
  const economy = source('../src/app/actions/economy.ts');
  assert.match(economy, /resolveClubEntitlements\(p, Date\.now\(\)\)/);
  assert.match(economy, /getPremiumDailyCrystalBonus\(entitlements\.isVip\)/);

  const shop = source('../src/app/actions/shop.ts');
  assert.match(shop, /function readTimestampMillis\(value: unknown\)/);
  assert.match(shop, /const extensionBase = currentUntil > now \? currentUntil : now/);
  assert.match(shop, /extensionBase \+ 30 \* 24 \* 60 \* 60 \* 1000/);
  assert.doesNotMatch(shop, /PREMIUM_ALREADY_ACTIVE/);
});

test('profile renders entitlements from the live profile snapshot and displays VIP expiry', () => {
  const profile = source('../src/app/profile/page.tsx');
  assert.match(profile, /resolveClubEntitlements\(profile \?\? vipFallback, entitlementNow\)/);
  assert.match(profile, /entitlements\.squadLimit/);
  assert.match(profile, /entitlements\.managerXpMultiplier/);
  assert.match(profile, /VIP active until|VIP действует до/);
  assert.match(profile, /entitlements\.vipUntil/);
});

test('active VIP remains visible in the shop and can be renewed before expiry', () => {
  const shop = source('../src/app/shop/page.tsx');
  assert.match(shop, /resolveClubEntitlements\(\{ activeLicenseTier, isPremium, premiumUntil \}, entitlementNow\)/);
  assert.match(shop, /isPremiumActive \? t\.premiumInfo\.renew : t\.premiumInfo\.buy/);
  assert.match(shop, /EXTEND VIP BY 30 DAYS/);
  assert.match(shop, /ПРОДЛИТЬ VIP ЕЩЁ НА 30 ДНЕЙ/);
  assert.doesNotMatch(shop, /isPremiumActive \? \(/);
});

test('profile and shop refresh time-based VIP entitlements without requiring a data write', () => {
  for (const path of ['../src/app/profile/page.tsx', '../src/app/shop/page.tsx']) {
    const page = source(path);
    assert.match(page, /setInterval\(\(\) => setEntitlementNow\(Date\.now\(\)\), 60_000\)/);
    assert.match(page, /clearInterval\(interval\)/);
  }
});


test('license and VIP purchases use transaction receipts to prevent duplicate charges on retries', () => {
  const shop = source('../src/app/actions/shop.ts');
  const licenseAction = shop.slice(shop.indexOf('export async function purchaseLicenseAction'), shop.indexOf('export async function purchasePremiumShopAction'));
  const premiumAction = shop.slice(shop.indexOf('export async function purchasePremiumShopAction'), shop.indexOf('export async function purchaseDiamondPackAction'));
  for (const action of [licenseAction, premiumAction]) {
    assert.match(action, /shop_operation_receipts/);
    assert.match(action, /IDEMPOTENCY_KEY_REUSED/);
    assert.match(action, /receiptSnap.exists/);
    assert.match(action, /t\.create\(receiptRef/);
    assert.match(action, /INVALID_OPERATION_ID/);
  }
  const page = source('../src/app/shop/page.tsx');
  assert.match(page, /getPendingEntitlementOperationId\(user\?\.uid \|\| 'unknown', 'premium'\)/);
  assert.match(page, /getPendingEntitlementOperationId\(user\?\.uid \|\| 'unknown', 'license', tier\)/);
  assert.match(page, /clearPendingEntitlementOperationId\(user\?\.uid \|\| 'unknown', 'premium'\)/);
  assert.match(page, /clearPendingEntitlementOperationId\(user\?\.uid \|\| 'unknown', 'license', tier\)/);
  assert.match(page, /window\.localStorage\.setItem\(key, operationId\)/);
});
