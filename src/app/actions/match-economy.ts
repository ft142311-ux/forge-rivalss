import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { assertMatchDocumentId } from '@/app/lib/match-id';
import { timestampToMillis } from '@/app/lib/timestamp-utils';
import { isValidMatchEconomyReceipt } from '@/app/lib/match-economy-ledger';
import { calculateMatchEconomyFromProfile, type MatchEconomy } from '@/app/lib/match-economy-rules';
export type { MatchEconomy } from '@/app/lib/match-economy-rules';

export async function calculateMatchEconomy(home: any, match: any, scoreA: number, scoreB: number): Promise<MatchEconomy> {
  return calculateMatchEconomyFromProfile(home, match, scoreA, scoreB);
}

/** Persist the already calculated match economy for a club. */
export async function recordMatchEconomy(
  uid: string,
  matchId: string,
  economy: MatchEconomy,
) {
  assertMatchDocumentId(matchId, { rejectBackslash: true });
  if (typeof uid !== 'string' || !uid.trim()) throw new Error('INVALID_MATCH_ECONOMY_UID');

  const amount = Number(economy?.totalRevenue);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('INVALID_MATCH_ECONOMY_AMOUNT');
  }

  const db = getAdminDb();
  const playerRef = db.collection('players_v14').doc(uid);
  const txRef = db.collection('economy_transactions').doc(`match_${matchId}_${uid}`);

  await db.runTransaction(async (t) => {
    const configRef = db.collection('system_v1').doc('season_config');
    const [playerSnap, txSnap, configSnap] = await Promise.all([
      t.get(playerRef), t.get(txRef), t.get(configRef),
    ]);
    if (configSnap.exists && (configSnap.data()?.stagingSeasonOneResetInProgress === true ||
        configSnap.data()?.stagingFreshSeasonOneReset === true)) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    if (!playerSnap.exists) throw new Error('PLAYER_NOT_FOUND');

    const player = playerSnap.data() || {};
    const clubCreatedAtMs = timestampToMillis(player.createdAt);
    if (!Number.isSafeInteger(clubCreatedAtMs) || clubCreatedAtMs <= 0) {
      throw new Error('MATCH_ECONOMY_CLUB_GENERATION_INVALID');
    }

    if (txSnap.exists) {
      // Keep the legacy identity check explicit, then require the immutable receipt
      // to match the current club generation before accepting an idempotent replay.
      const receipt = txSnap.data();
      if (!isValidMatchEconomyReceipt(txSnap.data(), { userId: uid, matchId, amount }) ||
          !isValidMatchEconomyReceipt(txSnap.data(), { userId: uid, matchId, amount, clubCreatedAtMs })) {
        throw new Error('IDEMPOTENCY_KEY_REUSED');
      }
      return;
    }

    const rawBalance = player.credits;
    if (rawBalance !== undefined && rawBalance !== null &&
        ((typeof rawBalance !== 'number' && typeof rawBalance !== 'string') ||
         (typeof rawBalance === 'string' && rawBalance.trim().length === 0))) {
      throw new Error('INVALID_MATCH_ECONOMY_BALANCE');
    }
    const before = rawBalance === undefined || rawBalance === null ? 0 : Number(rawBalance);
    if (!Number.isSafeInteger(before) || before < 0) {
      throw new Error('INVALID_MATCH_ECONOMY_BALANCE');
    }
    const after = before + amount;
    if (!Number.isSafeInteger(after) || after < 0) {
      throw new Error('INVALID_MATCH_ECONOMY_BALANCE');
    }

    t.update(playerRef, {
      credits: after,
      updatedAt: FieldValue.serverTimestamp(),
      lastMatchEconomy: economy,
      lastMatchId: matchId,
      [`matchEconomy.${matchId}`]: economy,
    });

    t.create(txRef, {
      userId: uid,
      amount,
      currency: 'credits',
      type: 'MATCH_REVENUE',
      referenceId: matchId,
      description: 'Official league match revenue',
      matchEconomy: economy,
      clubCreatedAtMs,
      balanceBefore: before,
      balanceAfter: after,
      timestamp: FieldValue.serverTimestamp(),
    });
  });
}
