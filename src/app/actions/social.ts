'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { readFoundationRoster } from '@/game/foundation/guards';
import { applyFoundationDailyTrainingBonus, readFoundationDailyTrainingBonus, trainingCap } from '@/game/foundation/training';
import { PLAYER_SKILL_KEYS } from '@/game/player-skills';
import { getConstructionFinishMillis } from '@/app/lib/infrastructure-construction';
import { createFriendGiftId } from '@/app/lib/social-gift-id';

/** Accepts a pending request as its recipient and creates the notification atomically. */
export async function acceptFriendRequestAction(idToken: string, requestId: string, language: 'ru' | 'en') {
  try {
    const { uid } = await requireServerActor(idToken);
    if (!requestId || requestId.length > 180) throw new Error('INVALID_REQUEST_ID');
    const db = getAdminDb();
    const requestRef = db.collection('friend_requests_v4').doc(requestId);
    const notificationRef = db.collection('notifications_v7').doc();

    await db.runTransaction(async (tx) => {
      const requestSnap = await tx.get(requestRef);
      if (!requestSnap.exists) throw new Error('FRIEND_REQUEST_NOT_FOUND');
      const request: any = requestSnap.data() || {};
      if (request.toId !== uid) throw new Error('FORBIDDEN');
      if (request.status !== 'pending') throw new Error('FRIEND_REQUEST_NOT_PENDING');

      const fromId = String(request.fromId || '');
      if (!fromId || fromId === uid) throw new Error('INVALID_FRIEND_REQUEST');
      const recipientName = String(request.toName || 'Manager').slice(0, 80);
      const title = language === 'ru' ? 'Запрос принят!' : 'Request Accepted!';
      const description = language === 'ru'
        ? `Менеджер ${recipientName} теперь ваш друг.`
        : `Manager ${recipientName} is now your friend.`;

      tx.update(requestRef, {
        status: 'accepted',
        updatedAt: new Date().toISOString(),
      });
      tx.set(notificationRef, {
        userId: fromId,
        title,
        description,
        type: 'social',
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
    });

    return { success: true };
  } catch (error: any) {
    return { success: false, error: error?.message || 'FRIEND_REQUEST_ACCEPT_FAILED' };
  }
}


const DAILY_GIFT_POOL = [
  { type: 'architect', value: 2, ru: 'Архитектор Метавселенной 2', en: 'Metaverse Architect 2' },
  { type: 'architect', value: 6, ru: 'Архитектор Метавселенной 6', en: 'Metaverse Architect 6' },
  { type: 'architect', value: 12, ru: 'Архитектор Метавселенной 12', en: 'Metaverse Architect 12' },
  { type: 'teambuilding', value: 1, ru: 'Тимбилдинг на Мальдивах 1', en: 'Team Building Maldives 1' },
  { type: 'teambuilding', value: 3, ru: 'Тимбилдинг на Мальдивах 3', en: 'Team Building Maldives 3' },
  { type: 'teambuilding', value: 6, ru: 'Тимбилдинг на Мальдивах 6', en: 'Team Building Maldives 6' },
  { type: 'secret', value: 0, ru: 'Секретный Сундук', en: 'Secret Chest' },
  { type: 'grant', value: 1_000_000, ru: 'Венчурный Грант 1', en: 'Venture Grant 1' },
  { type: 'grant', value: 3_000_000, ru: 'Венчурный Грант 3', en: 'Venture Grant 3' },
  { type: 'grant', value: 5_000_000, ru: 'Венчурный Грант 5', en: 'Venture Grant 5' },
  { type: 'shard', value: 50, ru: 'Осколок Еремеевита 50', en: 'Jeremejevite Shard 50' },
  { type: 'shard', value: 100, ru: 'Осколок Еремеевита 100', en: 'Jeremejevite Shard 100' },
  { type: 'shard', value: 250, ru: 'Осколок Еремеевита 250', en: 'Jeremejevite Shard 250' },
  { type: 'curse', value: 1, ru: 'Проклятие Гения 1', en: 'Genius Curse 1' },
  { type: 'curse', value: 3, ru: 'Проклятие Гения 3', en: 'Genius Curse 3' },
  { type: 'curse', value: 6, ru: 'Проклятие Гения 6', en: 'Genius Curse 6' },
] as const;

function moscowCalendarDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value || '';
  return value('year') + '-' + value('month') + '-' + value('day');
}

/** S-Tier managers receive one server-generated gift per Moscow calendar day. */
export async function generateDailyFriendGiftAction(idToken: string, language: 'ru' | 'en') {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const profileRef = db.collection('players_v14').doc(uid);
    const today = moscowCalendarDate();

    return await db.runTransaction(async (tx) => {
      await assertStagingSeasonOneResetNotInProgress(tx, db);
      const profileSnap = await tx.get(profileRef);
      if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
      const profile = profileSnap.data() || {};
      if (Number(profile.activeLicenseTier) !== 1) throw new Error('S_TIER_REQUIRED');

      const existingGifts = Array.isArray(profile.availableGiftsToSend) ? profile.availableGiftsToSend : [];
      if (profile.lastGiftGenDate === today) {
        return { success: true, generated: false, gift: existingGifts[existingGifts.length - 1] || null };
      }
      // Never silently destroy unspent gifts when the next daily gift is generated.
      // A hard cap protects the profile document from unbounded growth; managers
      // can send their pending gifts before another one is issued.
      if (existingGifts.length >= 100) throw new Error('GIFT_INVENTORY_FULL');

      const template = DAILY_GIFT_POOL[Math.floor(Math.random() * DAILY_GIFT_POOL.length)];
      const gift = {
        id: createFriendGiftId(),
        type: template.type,
        value: template.value,
        label: language === 'ru' ? template.ru : template.en,
        createdAt: new Date().toISOString(),
        claimed: false,
      };
      tx.update(profileRef, {
        availableGiftsToSend: [...existingGifts, gift],
        lastGiftGenDate: today,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { success: true, generated: true, gift };
    });
  } catch (error: any) {
    return { success: false, error: error?.message || 'GIFT_GENERATION_FAILED' };
  }
}

/** Moves an existing S-Tier gift to a confirmed friend's inbox exactly once. */
export async function sendFriendGiftAction(idToken: string, giftId: string, friendId: string, language: 'ru' | 'en' = 'ru') {
  try {
    const { uid } = await requireServerActor(idToken);
    const cleanGiftId = String(giftId || '').trim();
    const cleanFriendId = String(friendId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(cleanGiftId)) throw new Error('INVALID_GIFT_ID');
    if (!cleanFriendId || cleanFriendId.length > 128 || cleanFriendId === uid) throw new Error('INVALID_FRIEND');

    const db = getAdminDb();
    const senderRef = db.collection('players_v14').doc(uid);
    const recipientRef = db.collection('players_v14').doc(cleanFriendId);
    const receiptRef = db.collection('gift_transfer_receipts_v1').doc(uid + '_' + cleanGiftId);
    const notificationRef = db.collection('notifications_v7').doc();

    return await db.runTransaction(async (tx) => {
      await assertStagingSeasonOneResetNotInProgress(tx, db);
      const receiptSnap = await tx.get(receiptRef);
      if (receiptSnap.exists) return { success: true, duplicate: true };

      const [senderSnap, recipientSnap] = await Promise.all([tx.get(senderRef), tx.get(recipientRef)]);
      if (!senderSnap.exists) throw new Error('PLAYER_NOT_FOUND');
      if (!recipientSnap.exists) throw new Error('FRIEND_NOT_FOUND');

      // Resolve only the exact accepted relationship in either direction.
      // The old fromId-only queries loaded every request ever sent by each user.
      const outgoingFriendshipQuery = db.collection('friend_requests_v4')
        .where('fromId', '==', uid)
        .where('toId', '==', cleanFriendId)
        .where('status', '==', 'accepted')
        .limit(1);
      const incomingFriendshipQuery = db.collection('friend_requests_v4')
        .where('fromId', '==', cleanFriendId)
        .where('toId', '==', uid)
        .where('status', '==', 'accepted')
        .limit(1);
      const [outgoingFriendship, incomingFriendship] = await Promise.all([
        tx.get(outgoingFriendshipQuery), tx.get(incomingFriendshipQuery),
      ]);
      if (outgoingFriendship.empty && incomingFriendship.empty) {
        throw new Error('FRIENDSHIP_REQUIRED');
      }

      const sender = senderSnap.data() || {};
      const recipient = recipientSnap.data() || {};
      if (Number(sender.activeLicenseTier) !== 1) throw new Error('S_TIER_REQUIRED');

      const available = Array.isArray(sender.availableGiftsToSend) ? sender.availableGiftsToSend : [];
      const gift = available.find((item: any) => item && String(item.id) === cleanGiftId);
      if (!gift || gift.claimed === true) throw new Error('GIFT_NOT_AVAILABLE');
      if (!['architect', 'teambuilding', 'grant', 'shard', 'curse', 'secret'].includes(String(gift.type))) throw new Error('INVALID_GIFT_TYPE');
      if (!Number.isFinite(Number(gift.value)) || Number(gift.value) < 0) throw new Error('INVALID_GIFT_VALUE');

      const received = Array.isArray(recipient.receivedGifts) ? recipient.receivedGifts : [];
      if (received.length >= 100) throw new Error('GIFT_INBOX_FULL');
      if (received.some((item: any) => String(item?.id) === cleanGiftId && item?.senderId === uid)) {
        throw new Error('GIFT_ALREADY_RECEIVED');
      }

      const senderName = String(sender.clubName || sender.displayName || 'Manager').slice(0, 80);
      const transferredGift = {
        id: cleanGiftId,
        type: gift.type,
        value: Number(gift.value) || 0,
        label: String(gift.label || 'Gift').slice(0, 120),
        senderId: uid,
        senderName,
        createdAt: new Date().toISOString(),
        claimed: false,
      };
      const sentHistory = Array.isArray(sender.giftHistory) ? sender.giftHistory : [];
      const receivedHistory = Array.isArray(recipient.giftHistory) ? recipient.giftHistory : [];
      const historyBase = {
        giftId: cleanGiftId,
        giftType: transferredGift.type,
        label: transferredGift.label,
        value: transferredGift.value,
        senderId: uid,
        senderName,
        recipientId: cleanFriendId,
        recipientName: String(recipient.clubName || recipient.displayName || 'Manager').slice(0, 80),
        createdAt: transferredGift.createdAt,
      };
      tx.update(senderRef, {
        availableGiftsToSend: available.filter((item: any) => String(item?.id) !== cleanGiftId),
        giftHistory: [...sentHistory, { ...historyBase, direction: 'sent', status: 'sent' }].slice(-50),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.update(recipientRef, {
        receivedGifts: [...received, transferredGift],
        giftHistory: [...receivedHistory, { ...historyBase, direction: 'received', status: 'received' }].slice(-50),
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.create(receiptRef, {
        senderId: uid, recipientId: cleanFriendId, giftId: cleanGiftId,
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.create(notificationRef, {
        userId: cleanFriendId,
        title: language === 'ru' ? 'Новый подарок!' : 'New gift received!',
        description: language === 'ru'
          ? senderName + ' отправил вам: ' + transferredGift.label
          : senderName + ' sent you: ' + transferredGift.label,
        type: 'gift',
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { success: true };
    });
  } catch (error: any) {
    return { success: false, error: error?.message || 'GIFT_SEND_FAILED' };
  }
}



const SECRET_GIFT_LOOT = [
  { name: 'Divine Rapier', type: 'artifact', rarity: 'Legendary' },
  { name: 'Abyssal Blade', type: 'artifact', rarity: 'Epic' },
  { name: 'Satanic', type: 'artifact', rarity: 'Epic' },
  { name: 'Healing Salve', type: 'consumable', rarity: 'Rare' },
  { name: 'Clarity', type: 'consumable', rarity: 'Rare' },
] as const;

function giftStableIndex(seed: string, length: number): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % length;
}

/** Claims and applies a received bonus atomically; duplicate claims are harmless. */
export async function claimFriendGiftAction(idToken: string, giftId: string, language: 'ru' | 'en' = 'ru') {
  try {
    const { uid } = await requireServerActor(idToken);
    const cleanGiftId = String(giftId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,120}$/.test(cleanGiftId)) throw new Error('INVALID_GIFT_ID');

    const db = getAdminDb();
    const profileRef = db.collection('players_v14').doc(uid);
    const receiptRef = db.collection('gift_claim_receipts_v1').doc(uid + '_' + cleanGiftId);

    return await db.runTransaction(async (tx) => {
      await assertStagingSeasonOneResetNotInProgress(tx, db);
      const [profileSnap, receiptSnap] = await Promise.all([tx.get(profileRef), tx.get(receiptRef)]);
      if (receiptSnap.exists) return { success: true, duplicate: true };
      if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');

      const profile: any = profileSnap.data() || {};
      const received = Array.isArray(profile.receivedGifts) ? profile.receivedGifts : [];
      const giftIndex = received.findIndex((item: any) => item && String(item.id) === cleanGiftId && item.claimed !== true);
      if (giftIndex < 0) throw new Error('GIFT_NOT_FOUND');
      const gift: any = received[giftIndex];
      const amount = Number(gift.value);
      if (!Number.isSafeInteger(amount) || amount < 0) throw new Error('INVALID_GIFT_VALUE');
      const senderUid = String(gift.senderId || '');
      const senderRef = senderUid && senderUid !== uid ? db.collection('players_v14').doc(senderUid) : null;
      const senderSnap = senderRef ? await tx.get(senderRef) : null;

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const today = moscowCalendarDate(new Date(now));
      const updatedReceived = received.filter((_: any, index: number) => index !== giftIndex);
      const giftHistory = Array.isArray(profile.giftHistory) ? profile.giftHistory : [];
      const historyIndex = giftHistory.findIndex((entry: any) =>
        entry && entry.giftId === cleanGiftId && entry.direction === 'received'
      );
      const nextGiftHistory = giftHistory.slice();
      const claimedHistory = {
        giftId: cleanGiftId,
        giftType: String(gift.type),
        label: String(gift.label || 'Gift').slice(0, 120),
        value: amount,
        senderId: String(gift.senderId || ''),
        senderName: String(gift.senderName || 'Manager').slice(0, 80),
        recipientId: uid,
        recipientName: String(profile.clubName || profile.displayName || 'Manager').slice(0, 80),
        direction: 'received',
        status: 'claimed',
        createdAt: String(gift.createdAt || nowIso),
        claimedAt: nowIso,
      };
      if (historyIndex >= 0) nextGiftHistory[historyIndex] = { ...nextGiftHistory[historyIndex], ...claimedHistory };
      else nextGiftHistory.push(claimedHistory);
      const patch: Record<string, any> = {
        receivedGifts: updatedReceived,
        giftHistory: nextGiftHistory.slice(-50),
        updatedAt: FieldValue.serverTimestamp(),
      };
      let effect: Record<string, any> = {};
      let monetaryLedgerEntry: Record<string, any> | null = null;

      switch (gift.type) {
        case 'grant': {
          if (![1_000_000, 3_000_000, 5_000_000].includes(amount)) throw new Error('INVALID_GIFT_VALUE');
          const credits = Number(profile.credits);
          if (!Number.isSafeInteger(credits) || credits < 0 || credits + amount > Number.MAX_SAFE_INTEGER) throw new Error('INVALID_CREDITS_BALANCE');
          patch.credits = credits + amount;
          monetaryLedgerEntry = {
            amount,
            currency: 'credits',
            balanceBefore: credits,
            balanceAfter: credits + amount,
          };
          effect = { currency: 'credits', amount };
          break;
        }
        case 'shard': {
          if (![50, 100, 250].includes(amount)) throw new Error('INVALID_GIFT_VALUE');
          const crystals = Number(profile.crystals);
          if (!Number.isSafeInteger(crystals) || crystals < 0 || crystals + amount > Number.MAX_SAFE_INTEGER) throw new Error('INVALID_CRYSTALS_BALANCE');
          patch.crystals = crystals + amount;
          monetaryLedgerEntry = {
            amount,
            currency: 'crystals',
            balanceBefore: crystals,
            balanceAfter: crystals + amount,
          };
          effect = { currency: 'crystals', amount };
          break;
        }
        case 'architect': {
          if (![2, 6, 12].includes(amount)) throw new Error('INVALID_GIFT_VALUE');
          const sections = ['arena', 'hq', 'bootcamp', 'academy', 'medical'];
          let target: { section: string; id: string; finishMs: number } | null = null;
          for (const section of sections) {
            const finishes = profile[section]?.constructionFinishes || {};
            for (const [id, finish] of Object.entries(finishes)) {
              const finishMs = getConstructionFinishMillis(finish);
              if (finishMs <= now) continue;
              if (!target || finishMs < target.finishMs) target = { section, id, finishMs };
            }
          }
          if (!target) throw new Error('NO_ACTIVE_CONSTRUCTION');
          const nextFinish = Math.max(now, target.finishMs - amount * 60 * 60 * 1000);
          const sectionState = { ...(profile[target.section] || {}) };
          sectionState.constructionFinishes = {
            ...(sectionState.constructionFinishes || {}),
            [target.id]: new Date(nextFinish).toISOString(),
          };
          patch[target.section] = sectionState;
          effect = { section: target.section, constructionId: target.id, hoursReduced: amount, finishAt: new Date(nextFinish).toISOString() };
          break;
        }
        case 'teambuilding': {
          if (![1, 3, 6].includes(amount)) throw new Error('INVALID_GIFT_VALUE');
          const roster = readFoundationRoster(profile.ownedPlayers || []);
          if (!roster.length) throw new Error('ROSTER_EMPTY');
          const requestedTrainingBonus = Math.min(0.24, amount * 0.04);
          let appliedTrainingBonus = 0;
          patch.ownedPlayers = roster.map((player) => {
            const rested = { ...player, form: 100, fatigue: 0 };
            const currentBonus = readFoundationDailyTrainingBonus(rested, today);
            const bonus = Math.min(requestedTrainingBonus, Math.max(0, 0.25 - currentBonus));
            if (bonus <= 0) return rested;
            appliedTrainingBonus = Math.max(appliedTrainingBonus, bonus);
            return applyFoundationDailyTrainingBonus(rested, bonus, today);
          });
          effect = { playersRestored: roster.length, dailyTrainingBonus: appliedTrainingBonus };
          break;
        }
        case 'curse': {
          if (![1, 3, 6].includes(amount)) throw new Error('INVALID_GIFT_VALUE');
          const roster = readFoundationRoster(profile.ownedPlayers || []);
          if (!roster.length) throw new Error('ROSTER_EMPTY');
          const playerIndex = giftStableIndex(uid + ':' + cleanGiftId + ':player', roster.length);
          const skillIndex = giftStableIndex(uid + ':' + cleanGiftId + ':skill', PLAYER_SKILL_KEYS.length);
          const player = roster[playerIndex];
          const skill = PLAYER_SKILL_KEYS[skillIndex];
          const currentSkill = Number(player.proStats?.[skill] ?? 0);
          const skillCap = trainingCap(player, skill);
          const nextSkill = Math.min(skillCap, currentSkill + amount * 2);
          const fatigue = Number(player.fatigue);
          if (!Number.isFinite(currentSkill) || currentSkill < 0 || currentSkill > 100) throw new Error('PLAYER_SKILL_INVALID');
          if (!Number.isFinite(fatigue) || fatigue < 0 || fatigue > 100) throw new Error('PLAYER_FATIGUE_INVALID');
          const nextPlayer = {
            ...player,
            proStats: { ...player.proStats, [skill]: nextSkill },
            trainingProgress: { ...(player.trainingProgress || {}), [skill]: nextSkill >= skillCap ? 0 : Number(player.trainingProgress?.[skill] || 0) },
            fatigue: Math.min(100, fatigue + amount * 5),
          };
          patch.ownedPlayers = roster.map((item, index) => index === playerIndex ? nextPlayer : item);
          effect = { playerId: player.id, playerName: String((player as any).name || ''), skill, fatigueAdded: amount * 5 };
          break;
        }
        case 'secret': {
          if (amount !== 0) throw new Error('INVALID_GIFT_VALUE');
          const loot = SECRET_GIFT_LOOT[giftStableIndex(uid + ':' + cleanGiftId + ':loot', SECRET_GIFT_LOOT.length)];
          const inventory = Array.isArray(profile.giftLootInventory) ? profile.giftLootInventory : [];
          const item = {
            id: 'loot_' + cleanGiftId,
            name: loot.name,
            type: loot.type,
            rarity: loot.rarity,
            source: 'secret_friend_gift',
            receivedAt: nowIso,
          };
          patch.giftLootInventory = [...inventory, item];
          effect = { loot: item };
          break;
        }
        default:
          throw new Error('UNKNOWN_GIFT_TYPE');
      }

      const claimedEntryIndex = nextGiftHistory.findIndex((entry: any) =>
        entry && entry.giftId === cleanGiftId && entry.direction === 'received'
      );
      if (claimedEntryIndex >= 0) {
        nextGiftHistory[claimedEntryIndex] = { ...nextGiftHistory[claimedEntryIndex], effect };
        patch.giftHistory = nextGiftHistory.slice(-50);
      }

      tx.update(profileRef, patch);
      if (monetaryLedgerEntry) {
        const ledgerRef = db.collection('economy_transactions').doc(`friend_gift_${uid}_${cleanGiftId}`);
        tx.create(ledgerRef, {
          userId: uid,
          amount: monetaryLedgerEntry.amount,
          currency: monetaryLedgerEntry.currency,
          type: 'FRIEND_GIFT',
          referenceId: cleanGiftId,
          description: `Friend gift: ${String(gift.label || gift.type || 'Gift').slice(0, 120)}`,
          balanceBefore: monetaryLedgerEntry.balanceBefore,
          balanceAfter: monetaryLedgerEntry.balanceAfter,
          senderId: senderUid || null,
          timestamp: FieldValue.serverTimestamp(),
        });
      }
      if (senderRef && senderSnap?.exists) {
        const senderProfile = senderSnap.data() || {};
        const senderHistory = Array.isArray(senderProfile.giftHistory) ? senderProfile.giftHistory : [];
        const senderHistoryIndex = senderHistory.findIndex((entry: any) =>
          entry && entry.giftId === cleanGiftId && entry.direction === 'sent'
        );
        if (senderHistoryIndex >= 0) {
          const updatedSenderHistory = senderHistory.slice();
          updatedSenderHistory[senderHistoryIndex] = {
            ...updatedSenderHistory[senderHistoryIndex],
            status: 'claimed',
            claimedAt: nowIso,
            effect,
          };
          tx.update(senderRef, { giftHistory: updatedSenderHistory.slice(-50), updatedAt: FieldValue.serverTimestamp() });
        }
      }
      tx.create(receiptRef, {
        userId: uid,
        giftId: cleanGiftId,
        giftType: gift.type,
        giftLabel: String(gift.label || 'Gift').slice(0, 120),
        senderId: String(gift.senderId || ''),
        senderName: String(gift.senderName || 'Manager').slice(0, 80),
        effect,
        claimedAt: FieldValue.serverTimestamp(),
      });
      const notificationRef = db.collection('notifications_v7').doc();
      tx.create(notificationRef, {
        userId: uid,
        title: language === 'ru' ? 'Подарок активирован' : 'Gift claimed',
        description: language === 'ru'
          ? 'Бонус «' + String(gift.label || 'Подарок') + '» успешно применён.'
          : 'Gift "' + String(gift.label || 'Gift') + '" was applied.',
        type: 'gift',
        read: false,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { success: true, effect };
    });
  } catch (error: any) {
    return { success: false, error: error?.message || 'GIFT_CLAIM_FAILED' };
  }
}
