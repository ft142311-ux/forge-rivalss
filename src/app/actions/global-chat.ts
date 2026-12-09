'use server';

import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { resolveClubEntitlements } from '@/app/lib/club-entitlements';

/** Server-enforced anti-spam limits for the global chat. */
const CHAT_COOLDOWN_MS = 1_500;
const CHAT_WINDOW_MS = 60_000;
const CHAT_MAX_MESSAGES_PER_WINDOW = 12;

/**
 * Creates a global-chat message using only server-verified identity and profile
 * fields. The client supplies text only; rate limits are committed atomically
 * with the message so concurrent requests cannot bypass the cooldown.
 */
export async function sendGlobalChatMessageAction(idToken: string, rawText: string) {
  try {
    const actor = await requireServerActor(idToken);
    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (!text || text.length > 1000) throw new Error('INVALID_CHAT_MESSAGE');

    const db = getAdminDb();
    const profileRef = db.collection('players_v14').doc(actor.uid);
    const rateRef = db.collection('global_chat_rate_limits_v1').doc(actor.uid);
    const messageRef = db.collection('global_chat_v2').doc();
    const requestNow = Date.now();

    await db.runTransaction(async (tx) => {
      const [profileSnap, rateSnap] = await Promise.all([
        tx.get(profileRef),
        tx.get(rateRef),
      ]);
      if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');

      const rate = rateSnap.exists ? (rateSnap.data() || {}) : {};
      const lastSentAt = Number(rate.lastSentAt || 0);
      const previousWindowStart = Number(rate.windowStart || 0);
      const previousCount = Number(rate.messageCount || 0);
      if (
        !Number.isSafeInteger(lastSentAt) || lastSentAt < 0 ||
        !Number.isSafeInteger(previousWindowStart) || previousWindowStart < 0 ||
        !Number.isSafeInteger(previousCount) || previousCount < 0
      ) {
        throw new Error('CHAT_RATE_STATE_INVALID');
      }
      if (requestNow - lastSentAt < CHAT_COOLDOWN_MS) {
        throw new Error('CHAT_RATE_LIMITED');
      }

      const windowIsActive = requestNow >= previousWindowStart
        && requestNow - previousWindowStart < CHAT_WINDOW_MS;
      const windowStart = windowIsActive ? previousWindowStart : requestNow;
      const messageCount = windowIsActive ? previousCount : 0;
      if (messageCount >= CHAT_MAX_MESSAGES_PER_WINDOW) {
        throw new Error('CHAT_RATE_LIMITED');
      }

      const profile = profileSnap.data() || {};
      const displayName = typeof profile.displayName === 'string'
        ? profile.displayName.trim().slice(0, 80) || 'Manager'
        : 'Manager';
      const clubName = typeof profile.clubName === 'string'
        ? profile.clubName.trim().slice(0, 80) || displayName
        : displayName;
      const clubLogo = typeof profile.clubLogo === 'string'
        ? profile.clubLogo.slice(0, 2048)
        : '';
      const isPremium = resolveClubEntitlements(profile, requestNow).isVip;

      tx.create(messageRef, {
        userId: actor.uid,
        userName: displayName,
        clubName,
        clubLogo,
        isPremium,
        text,
        createdAt: new Date(requestNow).toISOString(),
      });
      tx.set(rateRef, {
        lastSentAt: requestNow,
        windowStart,
        messageCount: messageCount + 1,
        updatedAt: new Date(requestNow).toISOString(),
      });
    });

    return { success: true as const, messageId: messageRef.id };
  } catch (error: any) {
    return {
      success: false as const,
      error: String(error?.message || 'GLOBAL_CHAT_SEND_FAILED').slice(0, 100),
    };
  }
}
