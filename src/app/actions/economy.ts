
'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getMoscowDateString } from '@/app/lib/time-utils';
import { getDailyRewardForDay, getNextDailyRewardDay, getPremiumDailyCrystalBonus } from '@/app/lib/daily-reward';
import { requireServerActor } from '@/lib/server-auth';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { resolveClubEntitlements } from '@/app/lib/club-entitlements';

/**
 * @fileOverview Защищенный слой экономики.
 * Все изменения баланса проходят через этот модуль.
 */

function readCurrencyBalance(value: unknown) {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('INVALID_BALANCE');
  if (typeof value === 'string' && value.trim().length === 0) throw new Error('INVALID_BALANCE');
  const balance = Number(value);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('INVALID_BALANCE');
  return balance;
}

function readTimestampMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === 'object') {
    const timestamp = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number; _seconds?: number };
    try {
      if (typeof timestamp.toMillis === 'function') return timestamp.toMillis();
      if (typeof timestamp.toDate === 'function') return timestamp.toDate().getTime();
    } catch {
      return 0;
    }
    const seconds = Number(timestamp.seconds ?? timestamp._seconds);
    if (Number.isFinite(seconds)) return seconds * 1000;
  }
  return 0;
}

/**
 * Публичный экшн для получения ежедневной награды.
 */
export async function claimDailyRewardAction(idToken: string) {
  try {
    const { uid: userId } = await requireServerActor(idToken);
    const db = getAdminDb();
  const today = getMoscowDateString();
  const playerRef = db.collection('players_v14').doc(userId);
  const receiptRef = db.collection('daily_reward_receipts').doc(`${userId}_${today}`);

  try {
    const result = await db.runTransaction(async (t) => {
      const [receiptSnap, pSnap] = await Promise.all([
        t.get(receiptRef),
        t.get(playerRef),
        assertStagingSeasonOneResetNotInProgress(t, db),
      ]);
      if (receiptSnap.exists) return receiptSnap.data()?.result;
      if (!pSnap.exists) throw new Error("PLAYER_NOT_FOUND");

      const p = pSnap.data()!;
      if (p.lastRewardClaimDate === today) return { success: true, alreadyClaimed: true, rewardDay: Number(p.rewardDay || 1), claimedDate: today, credits: 0, crystals: 0, premiumBonus: 0, licenseBonus: 0 };

      const rewardDay = getNextDailyRewardDay(p.rewardDay, Boolean(p.lastRewardClaimDate));
      const { credits, crystals: baseCrystals } = getDailyRewardForDay(rewardDay);
      const entitlements = resolveClubEntitlements(p, Date.now());
      const premiumBonus = getPremiumDailyCrystalBonus(entitlements.isVip);
      const licenseBonus = entitlements.licenseTier === 1 ? 10 : 0;
      const crystals = baseCrystals + premiumBonus + licenseBonus;
      const creditsBefore = readCurrencyBalance(p.credits);
      const crystalsBefore = readCurrencyBalance(p.crystals);
      const creditsAfter = creditsBefore + credits;
      const crystalsAfter = crystalsBefore + crystals;
      if (!Number.isSafeInteger(creditsAfter) || !Number.isSafeInteger(crystalsAfter)) {
        throw new Error('INVALID_BALANCE');
      }
      const result = { success: true, alreadyClaimed: false, rewardDay, claimedDate: today, credits, crystals, premiumBonus, licenseBonus };

      t.update(playerRef, {
        credits: creditsAfter,
        crystals: crystalsAfter,
        lastRewardClaimDate: today,
        rewardDay,
        updatedAt: FieldValue.serverTimestamp()
      });

      t.create(db.collection('economy_transactions').doc(`daily_reward_${userId}_${today}_credits`), {
        userId,
        amount: credits,
        currency: 'credits',
        type: 'DAILY_REWARD',
        referenceId: today,
        description: `Daily reward day ${rewardDay}${licenseBonus ? ' + S-Tier license stipend' : ''}${premiumBonus ? ' + VIP bonus' : ''}`,
        balanceBefore: creditsBefore,
        balanceAfter: creditsAfter,
        timestamp: FieldValue.serverTimestamp()
      });
      t.create(db.collection('economy_transactions').doc(`daily_reward_${userId}_${today}_crystals`), {
        userId,
        amount: crystals,
        currency: 'crystals',
        type: 'DAILY_REWARD',
        referenceId: today,
        description: `Daily reward day ${rewardDay}`,
        balanceBefore: crystalsBefore,
        balanceAfter: crystalsAfter,
        timestamp: FieldValue.serverTimestamp()
      });
      t.create(receiptRef, {
        userId,
        date: today,
        rewardDay,
        result,
        createdAt: FieldValue.serverTimestamp()
      });

      return result;
    });

    return result;
  } catch (e: any) {
    return { success: false, error: e?.message || 'DAILY_REWARD_FAILED' };
  }
  } catch (e: any) {
    return { success: false, error: e?.message || 'AUTHENTICATION_FAILED' };
  }
}

function readTimestampMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === 'object') {
    const timestamp = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number; _seconds?: number };
    try {
      if (typeof timestamp.toMillis === 'function') return timestamp.toMillis();
      if (typeof timestamp.toDate === 'function') return timestamp.toDate().getTime();
    } catch {
      return 0;
    }
    const seconds = Number(timestamp.seconds ?? timestamp._seconds);
    if (Number.isFinite(seconds)) return seconds * 1000;
  }
  return 0;
}

/**
 * Публичный экшн для получения ежедневной награды.
 */
export async function claimDailyRewardAction(idToken: string) {
  try {
    const { uid: userId } = await requireServerActor(idToken);
    const db = getAdminDb();
  const today = getMoscowDateString();
  const playerRef = db.collection('players_v14').doc(userId);
  const receiptRef = db.collection('daily_reward_receipts').doc(`${userId}_${today}`);

  try {
    const result = await db.runTransaction(async (t) => {
      const [receiptSnap, pSnap] = await Promise.all([
        t.get(receiptRef),
        t.get(playerRef),
        assertStagingSeasonOneResetNotInProgress(t, db),
      ]);
      if (receiptSnap.exists) return receiptSnap.data()?.result;
      if (!pSnap.exists) throw new Error("PLAYER_NOT_FOUND");

      const p = pSnap.data()!;
      if (p.lastRewardClaimDate === today) return { success: true, alreadyClaimed: true, rewardDay: Number(p.rewardDay || 1), claimedDate: today, credits: 0, crystals: 0, premiumBonus: 0, licenseBonus: 0 };

      const rewardDay = getNextDailyRewardDay(p.rewardDay, Boolean(p.lastRewardClaimDate));
      const { credits, crystals: baseCrystals } = getDailyRewardForDay(rewardDay);
      const entitlements = resolveClubEntitlements(p, Date.now());
      const premiumBonus = getPremiumDailyCrystalBonus(entitlements.isVip);
      const licenseBonus = entitlements.licenseTier === 1 ? 10 : 0;
      const crystals = baseCrystals + premiumBonus + licenseBonus;
      const creditsBefore = readCurrencyBalance(p.credits);
      const crystalsBefore = readCurrencyBalance(p.crystals);
      const creditsAfter = creditsBefore + credits;
      const crystalsAfter = crystalsBefore + crystals;
      if (!Number.isSafeInteger(creditsAfter) || !Number.isSafeInteger(crystalsAfter)) {
        throw new Error('INVALID_BALANCE');
      }
      const result = { success: true, alreadyClaimed: false, rewardDay, claimedDate: today, credits, crystals, premiumBonus, licenseBonus };

      t.update(playerRef, {
        credits: creditsAfter,
        crystals: crystalsAfter,
        lastRewardClaimDate: today,
        rewardDay,
        updatedAt: FieldValue.serverTimestamp()
      });

      t.create(db.collection('economy_transactions').doc(`daily_reward_${userId}_${today}_credits`), {
        userId,
        amount: credits,
        currency: 'credits',
        type: 'DAILY_REWARD',
        referenceId: today,
        description: `Daily reward day ${rewardDay}${licenseBonus ? ' + S-Tier license stipend' : ''}${premiumBonus ? ' + VIP bonus' : ''}`,
        balanceBefore: creditsBefore,
        balanceAfter: creditsAfter,
        timestamp: FieldValue.serverTimestamp()
      });
      t.create(db.collection('economy_transactions').doc(`daily_reward_${userId}_${today}_crystals`), {
        userId,
        amount: crystals,
        currency: 'crystals',
        type: 'DAILY_REWARD',
        referenceId: today,
        description: `Daily reward day ${rewardDay}`,
        balanceBefore: crystalsBefore,
        balanceAfter: crystalsAfter,
        timestamp: FieldValue.serverTimestamp()
      });
      t.create(receiptRef, {
        userId,
        date: today,
        rewardDay,
        result,
        createdAt: FieldValue.serverTimestamp()
      });

      return result;
    });

    return result;
  } catch (e: any) {
    return { success: false, error: e?.message || 'DAILY_REWARD_FAILED' };
  }
  } catch (e: any) {
    return { success: false, error: e?.message || 'AUTHENTICATION_FAILED' };
  }
}

