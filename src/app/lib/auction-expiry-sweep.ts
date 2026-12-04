import { randomUUID } from 'node:crypto';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { isSystemAuctionSeller, normalizeAuctionBalance, resolveAuctionCurrency, resolveAuctionEscrow, resolveAuctionPrice, normalizeAuctionUserId, resolveAuctionBidderId, resolveRecordedAuctionEscrowAmount, isAuctionLotRecoveryLocked } from './auction-settlement';
import { hasValidMarketClubGenerationMarker, isMarketClubGenerationCurrent, isStandardMarketReservationOwnedByLot, resolveMarketBidExpiryMs } from './market-bid-guards';
import { resolveClubGeneration } from './club-generation';
import { readFoundationRoster } from '@/game/foundation/guards';
import {
  canAcceptYouthAuctionPurchase,
  isYouthMarketLockOwnedByLot,
  isYouthMarketLockValidForLot,
} from './youth-academy-rules';

function safeRecoveryEscrowAmount(value: unknown): number | null {
  try {
    const amount = resolveRecordedAuctionEscrowAmount(value);
    return amount > 0 ? amount : null;
  } catch {
    return null;
  }
}

function readAuctionSettlementRoster(value: unknown, errorCode: string): any[] {
  try {
    return readFoundationRoster(value ?? []);
  } catch {
    throw new Error(errorCode);
  }
}

function buildAuctionRecoveryPatch(
  lot: any,
  reason: string,
  escrowAmount: number | null,
  currency: string | null,
  observedBidder: any = null,
) {
  const bidderId = resolveAuctionBidderId(lot);
  return {
    status: 'recovery_required',
    recoveryVersion: 1,
    recoveryReason: reason,
    recoveryEscrowAmount: escrowAmount,
    recoveryCurrency: currency,
    recoveryEscrowCurrency: lot.escrowCurrency ?? null,
    recoveryObservedCurrency: lot.currency ?? null,
    recoveryObservedPrice: lot.currentBid ?? lot.startingPrice ?? lot.price ?? null,
    recoveryBidderId: bidderId || null,
    recoveryExpectedBidderGenerationMs: resolveClubGeneration(lot.highestBidderClubCreatedAtMs),
    recoveryObservedBidderGenerationMs: observedBidder
      ? resolveClubGeneration(observedBidder.createdAt)
      : null,
    recoverySellerId: normalizeAuctionUserId(lot.sellerId) || null,
    recoverySellerGenerationMs: resolveClubGeneration(lot.sellerClubCreatedAtMs),
    recoveryPlayerId: String(lot.heroData?.id || '').trim() || String(lot.playerId || '').trim() || null,
    recoveryDetectedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

/**
 * Finalizes expired transfer-market listings from the server only.
 *
 * A listing is settled exactly once: the market document is re-read inside a
 * Firestore transaction and deleted only after the seller/buyer/player state is
 * reconciled. If the leading bidder is no longer eligible, the lot expires
 * without a sale and the seller's player is unlocked. Recorded escrow whose
 * bidder generation cannot be verified is quarantined instead of miscredited.
 */
async function settleCandidate(candidate: any, db: any, nowMs = Date.now()) {
    const transferRef = db.collection('transfer_history').doc(`auction_settlement_${candidate.id}_transfer`);
    try {
      const result = await db.runTransaction(async (tx: any) => {
        const lotRef = db.collection('market_v7').doc(candidate.id);
        const resetConfigRef = db.collection('system_v1').doc('season_config');
        const [lotSnap, resetConfigSnap] = await Promise.all([tx.get(lotRef), tx.get(resetConfigRef)]);
        // Recheck inside the settlement transaction: a sweep may have acquired
        // its lease before the reset marker was asserted.
        if (resetConfigSnap.exists && (resetConfigSnap.data()?.stagingSeasonOneResetInProgress === true ||
            resetConfigSnap.data()?.stagingFreshSeasonOneReset === true)) {
          return 'SKIPPED';
        }
        if (!lotSnap.exists) return 'SKIPPED';
        const lot: any = lotSnap.data() || {};
        const settlementEventPrefix = lot.isPro === true || lot.isYouth === true
          ? 'SPECIAL_AUCTION'
          : 'STANDARD_AUCTION';
        if (lot.status === 'settled' || lot.status === 'expired' || isAuctionLotRecoveryLocked(lot)) return 'SKIPPED';
        const expiryMs = resolveMarketBidExpiryMs(lot.expiresAt);
        if (expiryMs !== null && expiryMs > nowMs) return 'SKIPPED';

        const sellerId = normalizeAuctionUserId(lot.sellerId);
        const bidderId = resolveAuctionBidderId(lot);
        const playerId = String(lot.heroData?.id || '').trim() || String(lot.playerId || '').trim();

        const isSystemSeller = isSystemAuctionSeller(sellerId, lot.isSystem);
        const sellerRef = isSystemSeller || !sellerId ? null : db.collection('players_v14').doc(sellerId);
        const buyerRef = bidderId ? db.collection('players_v14').doc(bidderId) : null;
        const sellerSnap = sellerRef ? await tx.get(sellerRef) : null;
        const buyerSnap = buyerRef ? await tx.get(buyerRef) : null;
        const seller: any = sellerSnap?.exists ? sellerSnap.data() || {} : {};
        const buyer: any = buyerSnap?.exists ? buyerSnap.data() || {} : {};

        // Replayed or partially restored lots must be checked against every
        // settlement artifact before any sale, refund, or reservation cleanup.
        // This runs before roster validation so a damaged profile cannot bypass
        // the financial idempotency fence.
        const settlementReplayRefs = {
          buyerDebit: db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_buyer`),
          sellerCredit: db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_seller`),
          refund: db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_refund`),
        };
        const legacyTransferQuery = db.collection('transfer_history')
          .where('marketId', '==', candidate.id)
          .limit(1);
        const [
          stableTransferSnap,
          legacyTransferSnap,
          buyerDebitSnap,
          sellerCreditSnap,
          refundSnap,
        ] = await Promise.all([
          tx.get(transferRef),
          tx.get(legacyTransferQuery),
          tx.get(settlementReplayRefs.buyerDebit),
          tx.get(settlementReplayRefs.sellerCredit),
          tx.get(settlementReplayRefs.refund),
        ]);
        const hasPriorTransfer = stableTransferSnap.exists || !legacyTransferSnap.empty;
        const hasPriorSettlementLedger = buyerDebitSnap.exists || sellerCreditSnap.exists;
        if (hasPriorTransfer || hasPriorSettlementLedger || refundSnap.exists) {
          let recoveryCurrency: string | null = null;
          try {
            recoveryCurrency = resolveAuctionCurrency(lot.currency);
          } catch {
            // Preserve the original currency fields as recovery evidence.
          }
          const recoveryReason = hasPriorTransfer
            ? 'AUCTION_TRANSFER_HISTORY_ALREADY_EXISTS'
            : refundSnap.exists
              ? 'AUCTION_REFUND_LEDGER_ALREADY_EXISTS'
              : 'AUCTION_SETTLEMENT_LEDGER_ALREADY_EXISTS';
          tx.update(lotRef, buildAuctionRecoveryPatch(
            lot,
            recoveryReason,
            safeRecoveryEscrowAmount(lot.escrowedAmount),
            recoveryCurrency,
            buyerSnap?.exists ? buyer : null,
          ));
          return 'RECOVERY_REQUIRED';
        }

        if (expiryMs === null) {
          let recoveryCurrency: string | null = null;
          try {
            recoveryCurrency = resolveAuctionCurrency(lot.currency);
          } catch {
            // Preserve the original currency fields; an unsupported value is part of the recovery evidence.
          }
          tx.update(lotRef, buildAuctionRecoveryPatch(
            lot,
            'AUCTION_EXPIRY_INVALID',
            safeRecoveryEscrowAmount(lot.escrowedAmount),
            recoveryCurrency,
            buyerSnap?.exists ? buyer : null,
          ));
          return 'RECOVERY_REQUIRED';
        }
        const sellerGenerationMatches = isMarketClubGenerationCurrent(lot, 'sellerClubCreatedAtMs', seller);
        const buyerGenerationMatches = isMarketClubGenerationCurrent(lot, 'highestBidderClubCreatedAtMs', buyer);
        const sellerGenerationVerified = hasValidMarketClubGenerationMarker(lot, 'sellerClubCreatedAtMs') && sellerGenerationMatches;
        const buyerGenerationVerified = hasValidMarketClubGenerationMarker(lot, 'highestBidderClubCreatedAtMs') && buyerGenerationMatches;
        const sellerClubCreatedAtMs = sellerGenerationVerified ? resolveClubGeneration(seller.createdAt) : null;
        const buyerClubCreatedAtMs = buyerGenerationVerified ? resolveClubGeneration(buyer.createdAt) : null;
        const playerArrayKey = lot.isYouth === true ? 'youthAcademyPlayers' : 'ownedPlayers';
        const rawSellerPlayers = seller[playerArrayKey];
        const rawBuyerPlayers = buyer[playerArrayKey];
        const otherPlayerArrayKey = lot.isYouth === true ? 'ownedPlayers' : 'youthAcademyPlayers';
        const rawSellerOtherPlayers = seller[otherPlayerArrayKey];
        const rawBuyerOtherPlayers = buyer[otherPlayerArrayKey];
        // Seller data is validated first because a verified seller reservation
        // may be safely released even when a recreated bidder's profile is corrupt.
        let sellerPlayers: any[];
        let sellerOtherPlayers: any[];
        try {
          if (Array.isArray(rawSellerPlayers) &&
              rawSellerPlayers.filter((player: any) => String(player?.id) === playerId).length > 1) {
            throw new Error('AUCTION_SELLER_PLAYER_DUPLICATE');
          }
          sellerPlayers = readAuctionSettlementRoster(rawSellerPlayers, 'AUCTION_SELLER_ROSTER_INVALID');
          sellerOtherPlayers = readAuctionSettlementRoster(rawSellerOtherPlayers, 'AUCTION_SELLER_ROSTER_INVALID');
        } catch (error: any) {
          const recoveryReason = error?.message === 'AUCTION_SELLER_PLAYER_DUPLICATE'
            ? 'AUCTION_SELLER_PLAYER_DUPLICATE'
            : 'AUCTION_SELLER_ROSTER_INVALID';
          let recoveryCurrency: string | null = null;
          try {
            recoveryCurrency = resolveAuctionCurrency(lot.currency);
          } catch {
            // Preserve the original currency fields as recovery evidence.
          }
          tx.update(lotRef, buildAuctionRecoveryPatch(
            lot,
            recoveryReason,
            safeRecoveryEscrowAmount(lot.escrowedAmount),
            recoveryCurrency,
            buyerSnap?.exists ? buyer : null,
          ));
          return 'RECOVERY_REQUIRED';
        }
        const sellerMatches = sellerPlayers.filter((player: any) => String(player?.id) === playerId).length;
        if (sellerMatches > 1) throw new Error('AUCTION_SELLER_PLAYER_DUPLICATE');
        const sellerHasCrossRosterDuplicate = sellerOtherPlayers.some((player: any) => String(player?.id) === playerId);
        const sellerIndex = sellerPlayers.findIndex((player: any) => String(player?.id) === playerId);
        // A stale lot must not sell or unlock a player already reserved by a
        // newer listing. Only non-youth legacy lots may omit their lock ID.
        const sellerPlayerLockIdMatchesLot = lot.isYouth === true
          ? isYouthMarketLockOwnedByLot(sellerIndex >= 0 ? sellerPlayers[sellerIndex] : null, candidate.id)
          : isStandardMarketReservationOwnedByLot(
              sellerIndex >= 0 ? sellerPlayers[sellerIndex] : null,
              candidate.id,
              expiryMs,
            );
        const sellerLockUntilMs = sellerIndex >= 0
          ? resolveMarketBidExpiryMs(sellerPlayers[sellerIndex]?.onTransferUntil)
          : null;
        const sellerPlayerLockCoversLot = lot.isYouth !== true ||
          isYouthMarketLockValidForLot(
            sellerIndex >= 0 ? sellerPlayers[sellerIndex] : null,
            candidate.id,
            expiryMs,
            sellerLockUntilMs,
          );
        const sellerPlayerLockMatchesLot = sellerPlayerLockIdMatchesLot && sellerPlayerLockCoversLot;
        // A recreated seller profile may still contain the exact old lot lock.
        // Clear only that exact reservation (same lot ID and exact expiry); never
        // touch a newer listing or a player with an ambiguous cross-roster owner.
        const canUnlockSellerPlayer = Boolean(
          sellerRef && sellerSnap?.exists && sellerIndex >= 0 &&
          sellerPlayerLockIdMatchesLot &&
          !sellerHasCrossRosterDuplicate && (sellerGenerationVerified || sellerLockUntilMs === expiryMs)
        );
        const quarantine = (reason: string, escrowAmount: number | null, recoveryCurrency: string | null, allowSellerUnlock = true) => {
          if (allowSellerUnlock && canUnlockSellerPlayer) {
            sellerPlayers[sellerIndex] = {
              ...sellerPlayers[sellerIndex],
              onTransferUntil: null,
              transferMarketId: null,
            };
            tx.update(sellerRef!, {
              [playerArrayKey]: sellerPlayers,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
          tx.update(lotRef, buildAuctionRecoveryPatch(
            lot,
            reason,
            escrowAmount,
            recoveryCurrency,
            buyerSnap?.exists ? buyer : null,
          ));
          return 'RECOVERY_REQUIRED';
        };

        const systemPlayer: any = isSystemSeller && lot.heroData?.id === playerId ? lot.heroData : null;
        let currency: ReturnType<typeof resolveAuctionCurrency>;
        try {
          currency = resolveAuctionCurrency(lot.currency);
        } catch {
          return quarantine(
            'UNSUPPORTED_AUCTION_CURRENCY',
            safeRecoveryEscrowAmount(lot.escrowedAmount),
            null,
          );
        }

        let price: number;
        try {
          price = resolveAuctionPrice(lot.currentBid, lot.startingPrice, lot.price);
        } catch {
          return quarantine(
            'AUCTION_PRICE_INVALID',
            safeRecoveryEscrowAmount(lot.escrowedAmount),
            currency,
          );
        }

        let recordedEscrowAmount: number;
        try {
          recordedEscrowAmount = resolveRecordedAuctionEscrowAmount(lot.escrowedAmount);
        } catch {
          return quarantine('AUCTION_ESCROW_AMOUNT_INVALID', null, currency);
        }

        if (bidderId && buyerSnap?.exists && !buyerGenerationVerified) {
          const recoveryReason = hasValidMarketClubGenerationMarker(lot, 'highestBidderClubCreatedAtMs')
            ? 'BIDDER_CLUB_GENERATION_CHANGED'
            : 'BIDDER_GENERATION_UNVERIFIABLE';
          return quarantine(recoveryReason, recordedEscrowAmount > 0 ? recordedEscrowAmount : null, currency);
        }

        if (sellerHasCrossRosterDuplicate) {
          return quarantine(
            'AUCTION_SELLER_CROSS_ROSTER_DUPLICATE',
            recordedEscrowAmount > 0 ? recordedEscrowAmount : null,
            currency,
            false,
          );
        }

        if (recordedEscrowAmount > 0) {
          if (lot.escrowCurrency !== currency) {
            return quarantine('AUCTION_ESCROW_CURRENCY_MISMATCH', recordedEscrowAmount, currency);
          }
          if (!Number.isSafeInteger(price) || price <= 0 || recordedEscrowAmount !== price) {
            return quarantine('AUCTION_ESCROW_AMOUNT_MISMATCH', recordedEscrowAmount, currency);
          }

          // A recorded escrow must never be credited to a newly-created club
          // that happens to reuse the bidder UID. Missing bidder profiles are
          // also quarantined because there is no safe refund destination.
          if (!bidderId || !buyerSnap?.exists || !buyerGenerationVerified) {
            const recoveryReason = !bidderId
              ? 'BIDDER_ID_MISSING'
              : !buyerSnap?.exists
                ? 'BIDDER_PROFILE_MISSING'
                : hasValidMarketClubGenerationMarker(lot, 'highestBidderClubCreatedAtMs')
                  ? 'BIDDER_CLUB_GENERATION_CHANGED'
                  : 'BIDDER_GENERATION_UNVERIFIABLE';
            return quarantine(recoveryReason, recordedEscrowAmount, currency);
          }
        }

        // Do not inspect a replacement bidder's roster until the generation
        // fence above can quarantine old escrow and safely release the seller's
        // exact, still-owned reservation.
        let buyerPlayers: any[];
        let buyerOtherPlayers: any[];
        try {
          buyerPlayers = readAuctionSettlementRoster(rawBuyerPlayers, 'AUCTION_BUYER_ROSTER_INVALID');
          buyerOtherPlayers = readAuctionSettlementRoster(rawBuyerOtherPlayers, 'AUCTION_BUYER_ROSTER_INVALID');
        } catch {
          return quarantine(
            'AUCTION_BUYER_ROSTER_INVALID',
            recordedEscrowAmount > 0 ? recordedEscrowAmount : null,
            currency,
          );
        }
        const buyerHasCrossRosterDuplicate = buyerOtherPlayers.some((player: any) => String(player?.id) === playerId);
        const buyerYouthCapacityAvailable = lot.isYouth !== true ||
          canAcceptYouthAuctionPurchase(buyerPlayers, buyer.academy, playerId);
        const buyerDoesNotAlreadyOwnPlayer = !buyerHasCrossRosterDuplicate;
        const buyerBalance = normalizeAuctionBalance(buyer[currency]);

        const escrow = resolveAuctionEscrow({
          currency,
          escrowCurrency: lot.escrowCurrency,
          escrowedAmount: lot.escrowedAmount,
          price,
          bidderId,
          buyerExists: Boolean(buyerSnap?.exists),
        });
        const escrowedAmount = escrow.amount;
        const hasRecordedEscrow = escrow.hasRecordedEscrow;
        const hasValidEscrow = escrow.hasValidEscrow;
        const sellerExists = isSystemSeller
          ? Boolean(systemPlayer && sellerGenerationMatches)
          : Boolean(sellerSnap?.exists && sellerGenerationVerified && sellerMatches === 1 && sellerPlayerLockMatchesLot && !sellerHasCrossRosterDuplicate);
        const validSale = Boolean(
          sellerExists && buyerSnap?.exists && buyerRef && buyerGenerationVerified && bidderId !== sellerId && price > 0 &&
          (hasValidEscrow || buyerBalance >= price) && buyerYouthCapacityAvailable && buyerDoesNotAlreadyOwnPlayer &&
          !buyerPlayers.some((player: any) => String(player?.id) === playerId)
        );

        if (validSale) {
          const sourcePlayer = isSystemSeller ? systemPlayer : sellerPlayers[sellerIndex];
          const player = { ...sourcePlayer, onTransferUntil: null, transferMarketId: null };
          if (!isSystemSeller) sellerPlayers.splice(sellerIndex, 1);
          buyerPlayers.push(player);
          const commission = isSystemSeller ? 0 : Math.floor(price * 0.05);
          const sellerIncome = price - commission;
          tx.update(buyerRef!, { ...(hasValidEscrow ? {} : { [currency]: buyerBalance - price }), [playerArrayKey]: buyerPlayers, updatedAt: FieldValue.serverTimestamp() });
          if (!hasValidEscrow) {
            tx.set(db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_buyer`), {
              userId: bidderId,
              clubCreatedAtMs: buyerClubCreatedAtMs,
              amount: -price,
              currency,
              type: `${settlementEventPrefix}_SETTLEMENT_DEBIT`,
              referenceId: candidate.id,
              description: 'Auction settlement debit (legacy listing without valid escrow)',
              balanceBefore: buyerBalance,
              balanceAfter: buyerBalance - price,
              timestamp: FieldValue.serverTimestamp(),
            });
          }
          if (sellerRef) {
            const sellerBefore = normalizeAuctionBalance(seller[currency]);
            const sellerAfter = sellerBefore + sellerIncome;
            if (!Number.isSafeInteger(sellerAfter)) throw new Error('AUCTION_BALANCE_INVALID');
            tx.update(sellerRef, {
              [currency]: sellerAfter,
              [playerArrayKey]: sellerPlayers,
              updatedAt: FieldValue.serverTimestamp(),
            });
            tx.set(db.collection('economy_transactions').doc(`auction_settlement_${candidate.id}_seller`), {
              userId: sellerId,
              clubCreatedAtMs: sellerClubCreatedAtMs,
              amount: sellerIncome,
              currency,
              type: `${settlementEventPrefix}_SETTLEMENT_CREDIT`,
              referenceId: candidate.id,
              description: 'Auction sale proceeds after commission',
              balanceBefore: sellerBefore,
              balanceAfter: sellerAfter,
              timestamp: FieldValue.serverTimestamp(),
            });
          }
          tx.set(transferRef, {
            playerId, playerName: player.name || lot.heroData?.name || 'Player',
            buyerId: bidderId, sellerId, price, currency, commission, sellerIncome,
            buyerClubCreatedAtMs,
            sellerClubCreatedAtMs: isSystemSeller ? null : sellerClubCreatedAtMs,
            marketId: candidate.id, createdAt: FieldValue.serverTimestamp(), settlement: 'expired-auction',
            sellerType: isSystemSeller ? 'system' : 'manager',
          });
          tx.delete(lotRef);
          return 'SOLD';
        }

        // No valid winner: unlock the seller's player and refund any recorded escrow.
        // A malformed/legacy lot can name the seller as its own bidder. In that
        // case the buyer and seller references are the same document, so combine
        // the refund and unlock into one update rather than leaving the escrow stuck.
        if (hasRecordedEscrow && buyerRef && buyerSnap?.exists) {
          if (!buyerGenerationVerified) throw new Error('AUCTION_BIDDER_GENERATION_CHANGED');
          const refundRef = settlementReplayRefs.refund;
          const refundedBalance = buyerBalance + escrowedAmount;
          if (!Number.isSafeInteger(refundedBalance)) throw new Error('AUCTION_BALANCE_INVALID');
          const buyerPatch: any = {
            [currency]: refundedBalance,
            updatedAt: FieldValue.serverTimestamp(),
          };
          if (canUnlockSellerPlayer && sellerRef!.path === buyerRef.path) {
            sellerPlayers[sellerIndex] = { ...sellerPlayers[sellerIndex], onTransferUntil: null, transferMarketId: null };
            buyerPatch[playerArrayKey] = sellerPlayers;
          } else if (canUnlockSellerPlayer) {
            sellerPlayers[sellerIndex] = { ...sellerPlayers[sellerIndex], onTransferUntil: null, transferMarketId: null };
            tx.update(sellerRef!, { [playerArrayKey]: sellerPlayers, updatedAt: FieldValue.serverTimestamp() });
          }
          tx.update(buyerRef, buyerPatch);
          tx.set(refundRef, {
            userId: bidderId,
            clubCreatedAtMs: buyerClubCreatedAtMs,
            amount: escrowedAmount,
            currency,
            type: `${settlementEventPrefix}_SETTLEMENT_REFUND`,
            referenceId: candidate.id,
            description: 'Refund for an auction that could not be settled',
            balanceBefore: buyerBalance,
            balanceAfter: refundedBalance,
            timestamp: FieldValue.serverTimestamp(),
          });
        } else if (canUnlockSellerPlayer) {
          sellerPlayers[sellerIndex] = { ...sellerPlayers[sellerIndex], onTransferUntil: null, transferMarketId: null };
          tx.update(sellerRef!, { [playerArrayKey]: sellerPlayers, updatedAt: FieldValue.serverTimestamp() });
        }
        tx.delete(lotRef);
        return 'EXPIRED';
      });
      return { result, error: null as null };
    } catch (error: any) {
      return { result: null as null, error: { id: candidate.id, error: error?.message || 'MARKET_SETTLEMENT_FAILED' } };
    }
}

export async function runTransferMarketExpirySweepWithDb(
  db: any,
  options: { maxRuntimeMs?: number; maxPages?: number; pageSize?: number; concurrency?: number; now?: () => number } = {},
) {
  const now = options.now || (() => Date.now());
  const startedAt = now();
  const initialConfig = await db.collection('system_v1').doc('season_config').get();
  if (initialConfig.exists && (initialConfig.data()?.stagingSeasonOneResetInProgress === true ||
      initialConfig.data()?.stagingFreshSeasonOneReset === true)) {
    return { success: true, skipped: true, reason: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS', scanned: 0, settled: 0 };
  }
  const maxRuntimeMs = Number.isSafeInteger(options.maxRuntimeMs) && options.maxRuntimeMs! > 0
    ? options.maxRuntimeMs!
    : 210_000;
  const maxPages = Number.isSafeInteger(options.maxPages) && options.maxPages! > 0
    ? options.maxPages!
    : Number.POSITIVE_INFINITY;
  const pageSize = Number.isSafeInteger(options.pageSize) && options.pageSize! > 0
    ? options.pageSize!
    : 200;
  const concurrency = Number.isSafeInteger(options.concurrency) && options.concurrency! > 0
    ? Math.min(options.concurrency!, 4)
    : 4;
  const leaseMs = 360_000;
  const market = db.collection('market_v7');
  const stateRef = db.collection('system_jobs_v1').doc('market_expiry_sweep');
  const ownerToken = randomUUID();
  const errors: Array<{ id: string; error: string }> = [];
  let scanned = 0;
  let dueCount = 0;
  let settled = 0;
  let sold = 0;
  let expiredWithoutSale = 0;
  let recoveryRequired = 0;
  let skipped = 0;
  let pages = 0;
  let cursorId: string | null = null;
  let leaseAcquired = false;
  let complete = false;
  let continuation = false;

  const configRef = db.collection('system_v1').doc('season_config');
  const lease = await db.runTransaction(async (tx: any) => {
    const [snapshot, configSnap] = await Promise.all([tx.get(stateRef), tx.get(configRef)]);
    if (configSnap.exists && (configSnap.data()?.stagingSeasonOneResetInProgress === true ||
        configSnap.data()?.stagingFreshSeasonOneReset === true)) {
      return { acquired: false, cursorId: null, resetInProgress: true };
    }
    const state = snapshot.exists ? snapshot.data() || {} : {};
    const activeUntil = typeof state.leaseUntilMs === 'number' ? state.leaseUntilMs : 0;
    if (typeof state.leaseOwner === 'string' && state.leaseOwner && activeUntil > now()) {
      return { acquired: false, cursorId: null };
    }
    const savedCursor = typeof state.cursorId === 'string' && state.cursorId ? state.cursorId : null;
    tx.set(stateRef, {
      leaseOwner: ownerToken,
      leaseUntilMs: now() + leaseMs,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return { acquired: true, cursorId: savedCursor };
  });

  if (!lease.acquired && lease.resetInProgress) {
    return {
      success: true, complete: false, continuation: false, busy: false,
      skipped: true, reason: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS', scanned: 0, settled: 0,
    };
  }

  if (!lease.acquired) {
    return {
      success: false, complete: false, continuation: true, busy: true,
      scanned, due: dueCount, settled, sold, expiredWithoutSale, skipped,
      errors: [{ id: 'market_expiry_sweep', error: 'MARKET_EXPIRY_SWEEP_BUSY' }],
    };
  }

  leaseAcquired = true;
  cursorId = lease.cursorId;

  const saveProgress = async (nextCursorId: string | null, finished: boolean) => {
    await db.runTransaction(async (tx: any) => {
      const snapshot = await tx.get(stateRef);
      const state = snapshot.exists ? snapshot.data() || {} : {};
      if (state.leaseOwner !== ownerToken) throw new Error('MARKET_EXPIRY_LEASE_LOST');
      tx.set(stateRef, {
        cursorId: finished ? null : nextCursorId,
        leaseOwner: finished ? null : ownerToken,
        leaseUntilMs: finished ? 0 : now() + leaseMs,
        updatedAt: FieldValue.serverTimestamp(),
        ...(finished ? { lastCompletedAt: FieldValue.serverTimestamp() } : {}),
      }, { merge: true });
    });
    leaseAcquired = !finished;
  };

  try {
    while (true) {
      if (now() - startedAt >= maxRuntimeMs || pages >= maxPages) {
        continuation = true;
        break;
      }

      let query = market.orderBy(FieldPath.documentId()).limit(pageSize);
      if (cursorId) query = query.startAfter(cursorId);
      const page = await query.get();
      if (page.empty) {
        complete = true;
        await saveProgress(null, true);
        break;
      }

      scanned += page.size;
      pages++;
      const pageDue: any[] = [];
      for (const doc of page.docs) {
        const lot = doc.data() || {};
        if (lot.status === 'settled' || lot.status === 'expired' || isAuctionLotRecoveryLocked(lot)) continue;
        const expiresAt = resolveMarketBidExpiryMs(lot.expiresAt);
        // Invalid expiry is handled transactionally by settleCandidate and moved
        // to recovery_required; it must not remain an invisible active lot.
        if (expiresAt === null || expiresAt <= now()) pageDue.push(doc);
      }

      dueCount += pageDue.length;
      let pageCompleted = true;
      for (let offset = 0; offset < pageDue.length; offset += concurrency) {
        if (now() - startedAt >= maxRuntimeMs) {
          pageCompleted = false;
          continuation = true;
          break;
        }
        const outcomes = await Promise.all(
          pageDue.slice(offset, offset + concurrency).map((candidate) => settleCandidate(candidate, db, now())),
        );
        for (let outcomeIndex = 0; outcomeIndex < outcomes.length; outcomeIndex++) {
          const outcome = outcomes[outcomeIndex];
          if (outcome.error) {
            if (errors.length < 50) errors.push(outcome.error);
            // Keep the cursor before this page. Successful siblings are safe to
            // replay (their settlement artifacts make them idempotent), while
            // the failed candidate must remain reachable on the next sweep.
            pageCompleted = false;
          } else if (outcome.result === 'SOLD') {
            settled++;
            sold++;
          } else if (outcome.result === 'EXPIRED') {
            settled++;
            expiredWithoutSale++;
          } else if (outcome.result === 'RECOVERY_REQUIRED') {
            recoveryRequired++;
            if (errors.length < 50) errors.push({
              id: pageDue[offset + outcomeIndex]?.id || 'unknown',
              error: 'MARKET_ESCROW_RECOVERY_REQUIRED',
            });
          } else {
            skipped++;
          }
        }
        if (!pageCompleted) break;
      }

      // Never advance beyond a partially processed page or a failed settlement.
      // Settled lots are idempotently skipped on retry, while failed/unprocessed
      // lots remain reachable from the previously persisted cursor.
      if (!pageCompleted) break;

      cursorId = page.docs[page.docs.length - 1].id;
      const lastPage = page.size < pageSize;
      if (lastPage) {
        complete = true;
        await saveProgress(null, true);
        break;
      }
      await saveProgress(cursorId, false);
    }
  } finally {
    if (leaseAcquired) {
      await db.runTransaction(async (tx: any) => {
        const snapshot = await tx.get(stateRef);
        const state = snapshot.exists ? snapshot.data() || {} : {};
        if (state.leaseOwner === ownerToken) {
          tx.set(stateRef, {
            leaseOwner: null,
            leaseUntilMs: 0,
            updatedAt: FieldValue.serverTimestamp(),
          }, { merge: true });
        }
      });
    }
  }

  return {
    success: errors.length === 0,
    complete,
    continuation: continuation || !complete,
    busy: false,
    scanned,
    due: dueCount,
    settled,
    sold,
    expiredWithoutSale,
    recoveryRequired,
    skipped,
    errors: errors.slice(0, 50),
  };
}
