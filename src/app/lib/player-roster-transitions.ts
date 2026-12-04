import { FieldValue } from 'firebase-admin/firestore';
import { assertStagingSeasonOneResetNotInProgress } from './staging-season-one-write-fence';
import { calculatePlayerMarketValue } from './moba-data';
import { resolveClubGeneration } from './club-generation';
import {
  hasValidMarketClubGenerationMarker,
  isMarketClubGenerationCurrent,
  isStandardMarketReservationValidForBid,
  resolveMarketBidExpiryMs,
} from './market-bid-guards';
import {
  isAuctionLotRecoveryLocked,
  normalizeAuctionUserId,
  resolveAuctionBidderId,
  resolveAuctionCurrency,
  resolveAuctionPrice,
  resolveRecordedAuctionEscrowAmount,
} from './auction-settlement';
import {
  readFoundationNonNegativeInteger,
  readFoundationRoster,
} from '@/game/foundation/guards';

const DIRECT_PURCHASE_COMMISSION_RATE = 0.05;

function readRoster(value: unknown, errorCode: string): any[] {
  try {
    return readFoundationRoster(value ?? []);
  } catch {
    throw new Error(errorCode);
  }
}

function assertNoCrossRosterOwnership(
  otherRoster: any[],
  playerId: string,
  errorCode = 'PLAYER_OWNERSHIP_AMBIGUOUS',
): void {
  if (otherRoster.some(player => player.id === playerId)) {
    throw new Error(errorCode);
  }
}

/** A player with any persisted market lock cannot be moved, released or trained. */
export function assertPlayerNotMarketLocked(player: any, errorCode = 'PLAYER_ON_MARKET'): void {
  if (!player || typeof player !== 'object') throw new Error('PLAYER_NOT_FOUND');
  const hasMarketId = player.transferMarketId !== undefined &&
    player.transferMarketId !== null && String(player.transferMarketId).trim() !== '';
  const hasTransferExpiry = player.onTransferUntil !== undefined &&
    player.onTransferUntil !== null && player.onTransferUntil !== '';
  if (hasMarketId || hasTransferExpiry) throw new Error(errorCode);
}

function assertYouthTrainingNotActive(player: any, nowMs: number): void {
  const rawFinish = player?.dailyTrainingFinishTime;
  if (rawFinish === undefined || rawFinish === null || rawFinish === '') return;
  const finishMs = resolveMarketBidExpiryMs(rawFinish);
  if (finishMs === null) throw new Error('YOUTH_TRAINING_STATE_INVALID');
  if (finishMs > nowMs) throw new Error('YOUTH_TRAINING_IN_PROGRESS');
}

function validateTransitionIdentity(uid: string, playerId: string): void {
  if (typeof uid !== 'string' || !uid.trim() || uid.length > 128) {
    throw new Error('INVALID_MANAGER');
  }
  if (typeof playerId !== 'string' || !playerId.trim() || playerId.length > 128) {
    throw new Error('INVALID_PLAYER_ID');
  }
}

function readMarketBalance(value: unknown): number {
  return readFoundationNonNegativeInteger(value, 'AUCTION_BALANCE_INVALID');
}

/**
 * Legacy buy-now endpoint. It may settle only an unbid standard lot; auction
 * bids and escrow must go through the generation-aware bid/expiry lifecycle.
 */
export async function buyMarketPlayerWithDb(
  db: any,
  buyerId: string,
  marketId: string,
  nowMs = Date.now(),
) {
  if (typeof buyerId !== 'string' || !buyerId.trim() || buyerId.length > 128 ||
      typeof marketId !== 'string' || !marketId.trim() || marketId.length > 180 ||
      marketId.includes('/') || !Number.isSafeInteger(nowMs) || nowMs <= 0) {
    throw new Error('INVALID_MARKET_LOT');
  }

  const marketRef = db.collection('market_v7').doc(marketId);
  return db.runTransaction(async (tx: any) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const lotSnap = await tx.get(marketRef);
    if (!lotSnap.exists) throw new Error('LOT_NOT_FOUND');

    const lot = lotSnap.data() || {};
    if (isAuctionLotRecoveryLocked(lot)) throw new Error('MARKET_ESCROW_RECOVERY_REQUIRED');
    if (lot.status === 'settled' || lot.status === 'expired') throw new Error('MARKET_LOT_NOT_ACTIVE');
    if (lot.isPro === true || lot.isYouth === true) throw new Error('INVALID_MARKET_LOT_TYPE');

    const sellerId = normalizeAuctionUserId(lot.sellerId);
    if (!sellerId || sellerId === 'system' || sellerId === buyerId ||
        sellerId.length > 128 || sellerId.includes('/')) {
      throw new Error('INVALID_BUYER');
    }
    const bidderId = resolveAuctionBidderId(lot);
    const escrowAmount = resolveRecordedAuctionEscrowAmount(lot.escrowedAmount);
    if (bidderId || escrowAmount > 0) throw new Error('MARKET_AUCTION_ALREADY_HAS_BID');

    const expiryMs = resolveMarketBidExpiryMs(lot.expiresAt);
    if (expiryMs === null) throw new Error('MARKET_EXPIRY_INVALID');
    if (expiryMs <= nowMs) throw new Error('LOT_EXPIRED');

    const currency = resolveAuctionCurrency(lot.currency);
    if (currency !== 'credits') throw new Error('INVALID_MARKET_CURRENCY');
    const price = resolveAuctionPrice(lot.currentBid, lot.startingPrice, lot.price);
    const openingPrice = resolveAuctionPrice(undefined, lot.startingPrice, lot.price);
    if (!Number.isSafeInteger(price) || price <= 0) throw new Error('INVALID_PRICE');
    if (price !== openingPrice) throw new Error('MARKET_AUCTION_ALREADY_HAS_BID');

    const playerId = String(lot.heroData?.id || '').trim() ||
      String(lot.playerId || '').trim();
    if (!playerId || playerId.length > 128) throw new Error('PLAYER_DATA_MISSING');
    if (lot.heroData?.id && String(lot.heroData.id) !== playerId) {
      throw new Error('MARKET_PLAYER_ID_MISMATCH');
    }

    const buyerRef = db.collection('players_v14').doc(buyerId);
    const sellerRef = db.collection('players_v14').doc(sellerId);
    const buyerLedgerRef = db.collection('economy_transactions').doc('market_' + marketId + '_buyer');
    const sellerLedgerRef = db.collection('economy_transactions').doc('market_' + marketId + '_seller');
    const transferRef = db.collection('transfer_history').doc('market_' + marketId + '_transfer');
    const legacyTransferQuery = db.collection('transfer_history')
      .where('marketId', '==', marketId)
      .limit(1);

    const [
      buyerSnap,
      sellerSnap,
      buyerLedgerSnap,
      sellerLedgerSnap,
      transferSnap,
      legacyTransferSnap,
    ] = await Promise.all([
      tx.get(buyerRef),
      tx.get(sellerRef),
      tx.get(buyerLedgerRef),
      tx.get(sellerLedgerRef),
      tx.get(transferRef),
      tx.get(legacyTransferQuery),
    ]);

    if (!buyerSnap.exists || !sellerSnap.exists) throw new Error('MANAGER_NOT_FOUND');
    if (buyerLedgerSnap.exists || sellerLedgerSnap.exists ||
        transferSnap.exists || !legacyTransferSnap.empty) {
      throw new Error('MARKET_SETTLEMENT_ALREADY_RECORDED');
    }

    const buyer = buyerSnap.data() || {};
    const seller = sellerSnap.data() || {};
    const buyerClubCreatedAtMs = resolveClubGeneration(buyer.createdAt);
    const sellerClubCreatedAtMs = resolveClubGeneration(seller.createdAt);
    if (buyerClubCreatedAtMs === null) throw new Error('MARKET_BIDDER_GENERATION_MISSING');
    if (!hasValidMarketClubGenerationMarker(lot, 'sellerClubCreatedAtMs') ||
        sellerClubCreatedAtMs === null ||
        !isMarketClubGenerationCurrent(lot, 'sellerClubCreatedAtMs', seller)) {
      throw new Error('MARKET_SELLER_GENERATION_CHANGED');
    }

    const sellerPlayers = readRoster(seller.ownedPlayers, 'PLAYER_ROSTER_INVALID');
    const sellerYouthPlayers = readRoster(seller.youthAcademyPlayers, 'YOUTH_ROSTER_INVALID');
    const buyerPlayers = readRoster(buyer.ownedPlayers, 'PLAYER_ROSTER_INVALID');
    const buyerYouthPlayers = readRoster(buyer.youthAcademyPlayers, 'YOUTH_ROSTER_INVALID');

    assertNoCrossRosterOwnership(sellerYouthPlayers, playerId);
    assertNoCrossRosterOwnership(buyerYouthPlayers, playerId, 'PLAYER_ALREADY_OWNED');
    if (buyerPlayers.some(player => player.id === playerId)) {
      throw new Error('PLAYER_ALREADY_OWNED');
    }

    const sellerIndex = sellerPlayers.findIndex(player => player.id === playerId);
    if (sellerIndex < 0) throw new Error('PLAYER_NO_LONGER_OWNED');
    const sellerPlayer = sellerPlayers[sellerIndex];
    if (!isStandardMarketReservationValidForBid(sellerPlayer, marketId, expiryMs, nowMs)) {
      throw new Error('MARKET_LOT_STALE');
    }

    const buyerBalance = readMarketBalance(buyer.credits);
    const sellerBalance = readMarketBalance(seller.credits);
    if (buyerBalance < price) throw new Error('INSUFFICIENT_FUNDS');

    const commission = Math.floor(price * DIRECT_PURCHASE_COMMISSION_RATE);
    const sellerIncome = price - commission;
    const buyerAfter = buyerBalance - price;
    const sellerAfter = sellerBalance + sellerIncome;
    if (!Number.isSafeInteger(buyerAfter) || buyerAfter < 0 ||
        !Number.isSafeInteger(sellerAfter) || sellerAfter < 0) {
      throw new Error('AUCTION_BALANCE_INVALID');
    }

    const marketValue = calculatePlayerMarketValue(sellerPlayer);
    if (!Number.isSafeInteger(marketValue) || marketValue < 0) {
      throw new Error('PLAYER_MARKET_VALUE_INVALID');
    }
    const soldPlayer = {
      ...sellerPlayer,
      onTransferUntil: null,
      transferMarketId: null,
      marketValue,
      price: marketValue,
      hiredAt: sellerPlayer.hiredAt || new Date(nowMs).toISOString(),
    };
    const nextSellerPlayers = [...sellerPlayers];
    nextSellerPlayers.splice(sellerIndex, 1);
    const nextBuyerPlayers = [...buyerPlayers, soldPlayer];

    tx.update(buyerRef, {
      credits: buyerAfter,
      ownedPlayers: nextBuyerPlayers,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.update(sellerRef, {
      credits: sellerAfter,
      ownedPlayers: nextSellerPlayers,
      updatedAt: FieldValue.serverTimestamp(),
    });
    tx.delete(marketRef);
    tx.create(buyerLedgerRef, {
      userId: buyerId,
      clubCreatedAtMs: buyerClubCreatedAtMs,
      amount: -price,
      currency: 'credits',
      type: 'TRANSFER_MARKET_PURCHASE',
      referenceId: marketId,
      description: 'Purchase player ' + String(soldPlayer.name || playerId),
      balanceBefore: buyerBalance,
      balanceAfter: buyerAfter,
      timestamp: FieldValue.serverTimestamp(),
    });
    tx.create(sellerLedgerRef, {
      userId: sellerId,
      clubCreatedAtMs: sellerClubCreatedAtMs,
      amount: sellerIncome,
      currency: 'credits',
      type: 'TRANSFER_MARKET_SALE',
      referenceId: marketId,
      description: 'Sale proceeds after ' + commission + ' credits commission',
      commission,
      balanceBefore: sellerBalance,
      balanceAfter: sellerAfter,
      timestamp: FieldValue.serverTimestamp(),
    });
    tx.create(transferRef, {
      playerId,
      playerName: soldPlayer.name || playerId,
      buyerId,
      sellerId,
      buyerClubCreatedAtMs,
      sellerClubCreatedAtMs,
      price,
      commission,
      sellerIncome,
      currency: 'credits',
      marketId,
      createdAt: FieldValue.serverTimestamp(),
      settlement: 'direct-market-purchase',
    });

    return { success: true, player: soldPlayer, price, commission, sellerIncome };
  });
}

/** Promote one eligible youth player without allowing duplicate ownership. */
export async function promoteYouthPlayerWithDb(
  db: any,
  uid: string,
  playerId: string,
  nowMs = Date.now(),
) {
  validateTransitionIdentity(uid, playerId);
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error('INVALID_PLAYER_TIME');
  const profileRef = db.collection('players_v14').doc(uid);

  return db.runTransaction(async (tx: any) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
    const profile = profileSnap.data() || {};
    const youth = readRoster(profile.youthAcademyPlayers, 'YOUTH_ROSTER_INVALID');
    const owned = readRoster(profile.ownedPlayers, 'PLAYER_ROSTER_INVALID');
    const index = youth.findIndex(player => player.id === playerId);
    if (index < 0) throw new Error('YOUTH_NOT_FOUND');
    assertNoCrossRosterOwnership(owned, playerId);
    const player = youth[index];
    assertPlayerNotMarketLocked(player, 'YOUTH_PLAYER_ON_MARKET');
    assertYouthTrainingNotActive(player, nowMs);
    const age = Number(player.age);
    if (!Number.isFinite(age) || age < 0 || age > 100) throw new Error('YOUTH_PLAYER_AGE_INVALID');
    if (age < 18) throw new Error('YOUTH_TOO_YOUNG');

    const marketValue = calculatePlayerMarketValue(player);
    if (!Number.isSafeInteger(marketValue) || marketValue < 0) {
      throw new Error('PLAYER_MARKET_VALUE_INVALID');
    }
    const promoted = { ...player, isYouth: false, marketValue, price: marketValue };
    const nextYouth = [...youth];
    nextYouth.splice(index, 1);
    tx.update(profileRef, {
      youthAcademyPlayers: nextYouth,
      ownedPlayers: [...owned, promoted],
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { success: true, player: promoted };
  });
}

/** Release a youth player only after confirming that no market or training lock owns it. */
export async function releaseYouthPlayerWithDb(
  db: any,
  uid: string,
  playerId: string,
  nowMs = Date.now(),
) {
  validateTransitionIdentity(uid, playerId);
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error('INVALID_PLAYER_TIME');
  const profileRef = db.collection('players_v14').doc(uid);

  return db.runTransaction(async (tx: any) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
    const profile = profileSnap.data() || {};
    const youth = readRoster(profile.youthAcademyPlayers, 'YOUTH_ROSTER_INVALID');
    const owned = readRoster(profile.ownedPlayers, 'PLAYER_ROSTER_INVALID');
    const index = youth.findIndex(player => player.id === playerId);
    if (index < 0) throw new Error('YOUTH_NOT_FOUND');
    assertNoCrossRosterOwnership(owned, playerId);
    assertPlayerNotMarketLocked(youth[index], 'YOUTH_PLAYER_ON_MARKET');
    assertYouthTrainingNotActive(youth[index], nowMs);

    const nextYouth = [...youth];
    nextYouth.splice(index, 1);
    tx.update(profileRef, {
      youthAcademyPlayers: nextYouth,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { success: true };
  });
}

/** Release a first-team player only when no market lock or duplicate owner exists. */
export async function releaseOwnedPlayerWithDb(
  db: any,
  uid: string,
  playerId: string,
) {
  validateTransitionIdentity(uid, playerId);
  const profileRef = db.collection('players_v14').doc(uid);

  return db.runTransaction(async (tx: any) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const profileSnap = await tx.get(profileRef);
    if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
    const profile = profileSnap.data() || {};
    const owned = readRoster(profile.ownedPlayers, 'PLAYER_ROSTER_INVALID');
    const youth = readRoster(profile.youthAcademyPlayers, 'YOUTH_ROSTER_INVALID');
    const index = owned.findIndex(player => player.id === playerId);
    if (index < 0) throw new Error('UNIT_NOT_OWNED');
    assertNoCrossRosterOwnership(youth, playerId);
    assertPlayerNotMarketLocked(owned[index]);

    const nextOwned = [...owned];
    nextOwned.splice(index, 1);
    tx.update(profileRef, {
      ownedPlayers: nextOwned,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { success: true };
  });
}
