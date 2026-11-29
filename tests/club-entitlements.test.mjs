import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveClubEntitlements } from '../src/app/lib/club-entitlements.ts';

test('standard and license tiers resolve their permanent privileges', () => {
  assert.deepEqual(
    [4, 3, 2, 1].map(activeLicenseTier => {
      const value = resolveClubEntitlements({ activeLicenseTier }, 1_000);
      return [value.licenseName, value.managerXpMultiplier, value.squadLimit, value.maxBidMultiplier, value.dailyCrystalBonus];
    }),
    [
      ['Standard', 1, 7, 1.1, 0],
      ['B-Tier', 2, 8, 1.3, 0],
      ['A-Tier', 3, 10, 2, 0],
      ['S-Tier', 4, 12, 3, 10],
    ],
  );
});

test('VIP grants temporary top-tier privileges only while its expiry is in the future', () => {
  const active = resolveClubEntitlements({ activeLicenseTier: 4, isPremium: true, premiumUntil: '2026-12-01T00:00:00.000Z' }, Date.parse('2026-11-30T00:00:00.000Z'));
  assert.equal(active.isVip, true);
  assert.equal(active.managerXpMultiplier, 5);
  assert.equal(active.squadLimit, 15);
  assert.equal(active.maxBidMultiplier, 5);
  assert.equal(active.dailyCrystalBonus, 50);
  assert.equal(active.canJoinAssociation, true);
  assert.equal(active.canCreateAssociation, true);

  const expired = resolveClubEntitlements({ activeLicenseTier: 4, isPremium: true, premiumUntil: '2026-11-29T00:00:00.000Z' }, Date.parse('2026-11-30T00:00:00.000Z'));
  assert.equal(expired.isVip, false);
  assert.equal(expired.squadLimit, 7);
  assert.equal(expired.canJoinAssociation, false);
  assert.equal(expired.canCreateAssociation, false);
});

test('VIP expiry accepts Firestore timestamp-like values and invalid tiers fail closed', () => {
  const value = resolveClubEntitlements({
    activeLicenseTier: 99,
    isPremium: true,
    premiumUntil: { seconds: 2_000 },
  }, 1_000_000);
  assert.equal(value.licenseTier, 4);
  assert.equal(value.isVip, true);
  assert.equal(value.vipUntil, new Date(2_000_000).toISOString());
});
