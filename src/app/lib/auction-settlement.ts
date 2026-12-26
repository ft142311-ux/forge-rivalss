export type AuctionCurrency = 'credits' | 'crystals';

/** Normalize manager IDs from persisted auction documents; blank legacy fields are not identities. */
export function normalizeAuctionUserId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Resolve canonical and legacy bidder fields without letting a blank canonical value mask a valid UID alias. */
export function resolveAuctionBidderId(lot: any): string {
  if (!lot || typeof lot !== 'object') return '';
  return normalizeAuctionUserId(lot.highestBidderId) || normalizeAuctionUserId(lot.highestBidderUid);
}

/** Legacy lots without a currency field are credit-denominated. */
export function resolveAuctionCurrency(value: unknown): AuctionCurrency {
  if (value === undefined || value === null || value === '') return 'credits';
  if (value === 'credits' || value === 'crystals') return value;
  throw new Error('UNSUPPORTED_AUCTION_CURRENCY');
}

/** A system seller is valid only when the lot is explicitly marked as a system lot. */
export function isSystemAuctionSeller(sellerId: unknown, isSystem: unknown): boolean {
  return normalizeAuctionUserId(sellerId) === 'system' && isSystem === true;
}

export function normalizeAuctionBalance(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('AUCTION_BALANCE_INVALID');
  if (typeof value === 'string' && value.trim() === '') return 0;
  const balance = Number(value);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('AUCTION_BALANCE_INVALID');
  return balance;
}

/** Resolve the authoritative auction price without silently flooring corrupt values. */
export function resolveAuctionPrice(currentBid: unknown, startingPrice: unknown, price: unknown): number {
  const isAbsent = (value: unknown) => value === undefined || value === null || value === '' || value === 0;
  const raw = !isAbsent(currentBid) ? currentBid : !isAbsent(startingPrice) ? startingPrice : price;
  if (isAbsent(raw)) return 0;
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    throw new Error('AUCTION_PRICE_INVALID');
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    throw new Error('AUCTION_PRICE_INVALID');
  }
  const amount = Number(raw);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('AUCTION_PRICE_INVALID');
  }
  return amount;
}

export function resolveRecordedAuctionEscrowAmount(value: unknown): number {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error('AUCTION_ESCROW_AMOUNT_INVALID');
  }
  if (typeof value === 'string' && value.trim() === '') {
    throw new Error('AUCTION_ESCROW_AMOUNT_INVALID');
  }
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('AUCTION_ESCROW_AMOUNT_INVALID');
  }
  return amount;
}

export function resolveAuctionMaxBid(value: unknown, fallback: number): number {
  const raw = value === undefined || value === null || value === '' || value === 0 ? fallback : value;
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    throw new Error('MARKET_BID_LIMITS_INVALID');
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    throw new Error('MARKET_BID_LIMITS_INVALID');
  }
  const amount = Number(raw);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error('MARKET_BID_LIMITS_INVALID');
  }
  return amount;
}

/**
 * Resolve the single authoritative bid ceiling shared by server transactions
 * and the transfer-market UI. Standard and PRO lots scale from the live bid
 * (or a higher opening price); Youth lots retain their four-times-current-bid
 * cap. A persisted lot ceiling may narrow, but never expand, entitlements.
 */
export function resolveAuctionBidLimits({
  currentBid,
  startingPrice,
  configuredMaxBid,
  maxBidMultiplier,
  marketKind,
}: {
  currentBid: number;
  startingPrice: unknown;
  configuredMaxBid: unknown;
  maxBidMultiplier: number;
  marketKind: 'standard' | 'pro' | 'youth';
}): { currentBid: number; maxBid: number } {
  if (!Number.isSafeInteger(currentBid) || currentBid < 0 ||
      !Number.isFinite(maxBidMultiplier) || maxBidMultiplier <= 0) {
    throw new Error('MARKET_BID_LIMITS_INVALID');
  }
  const maxBidBase = marketKind === 'youth'
    ? currentBid
    : Math.max(currentBid, resolveAuctionMaxBid(startingPrice, currentBid));
  const entitlementMaxBid = Math.floor(maxBidBase * maxBidMultiplier);
  const defaultMaxBid = marketKind === 'youth'
    ? Math.min(currentBid * 4, entitlementMaxBid)
    : entitlementMaxBid;
  if (!Number.isSafeInteger(entitlementMaxBid) || !Number.isSafeInteger(defaultMaxBid)) {
    throw new Error('MARKET_BID_LIMITS_INVALID');
  }
  const maxBid = Math.min(resolveAuctionMaxBid(configuredMaxBid, defaultMaxBid), entitlementMaxBid);
  if (!Number.isSafeInteger(maxBid) || maxBid < 0) throw new Error('MARKET_BID_LIMITS_INVALID');
  return { currentBid, maxBid };
}

export function resolveAuctionEscrow({
  currency,
  escrowCurrency,
  escrowedAmount,
  price,
  bidderId,
  buyerExists,
}: {
  currency: string;
  escrowCurrency: unknown;
  escrowedAmount: unknown;
  price: number;
  bidderId: string;
  buyerExists: boolean;
}) {
  const amount = resolveRecordedAuctionEscrowAmount(escrowedAmount);
  if (amount <= 0) {
    return { amount: 0, hasRecordedEscrow: false, hasValidEscrow: false };
  }
  if (escrowCurrency !== currency) {
    throw new Error('AUCTION_ESCROW_CURRENCY_MISMATCH');
  }
  if (!bidderId || !buyerExists) {
    throw new Error('AUCTION_ESCROW_BIDDER_UNAVAILABLE');
  }
  if (!Number.isSafeInteger(price) || price <= 0 || amount !== price) {
    throw new Error('AUCTION_ESCROW_AMOUNT_MISMATCH');
  }
  return {
    amount,
    hasRecordedEscrow: true,
    hasValidEscrow: true,
  };
}

/** Validate the escrow already attached to a lot before accepting another bid. */
export function resolvePreviousAuctionBidEscrow({
  currency,
  escrowCurrency,
  escrowedAmount,
  currentBid,
  previousBidderId,
}: {
  currency: string;
  escrowCurrency: unknown;
  escrowedAmount: unknown;
  currentBid: number;
  previousBidderId: string;
}) {
  const amount = resolveRecordedAuctionEscrowAmount(escrowedAmount);
  if (amount <= 0) return 0;
  if (escrowCurrency !== currency) {
    throw new Error('AUCTION_ESCROW_CURRENCY_MISMATCH');
  }
  if (!previousBidderId) {
    throw new Error('AUCTION_ESCROW_BIDDER_UNAVAILABLE');
  }
  if (!Number.isSafeInteger(currentBid) || currentBid <= 0 || amount !== currentBid) {
    throw new Error('AUCTION_ESCROW_AMOUNT_MISMATCH');
  }
  return amount;
}

/**
 * Daily system-lot rotation may remove only lots that have never reserved
 * bidder funds. Any bidder or escrow record must remain for normal settlement.
 */
export function canPruneUnbidSystemAuctionLot(lot: any): boolean {
  if (!lot || typeof lot !== 'object') return false;
  if (resolveAuctionBidderId(lot)) return false;
  const rawEscrow = lot.escrowedAmount;
  if (rawEscrow === undefined || rawEscrow === null || rawEscrow === 0 || rawEscrow === '0' || rawEscrow === '') {
    return true;
  }
  if (typeof rawEscrow !== 'number' && typeof rawEscrow !== 'string') return false;
  if (typeof rawEscrow === 'string' && rawEscrow.trim() === '') return false;
  const amount = Number(rawEscrow);
  return Number.isSafeInteger(amount) && amount === 0;
}


/** A lot with an unresolved escrow-recovery marker must not be purchased directly. */
export function isAuctionLotRecoveryLocked(lot: any): boolean {
  if (!lot || typeof lot !== 'object') return false;
  return lot.recoveryRequired === true ||
    lot.escrowRecoveryRequired === true ||
    lot.settlementRecoveryRequired === true ||
    lot.recoveryLocked === true ||
    lot.recoveryStatus === 'required' ||
    lot.recoveryStatus === 'pending' ||
    lot.recoveryStatus === 'failed' ||
    lot.recoveryFailedAt !== undefined && lot.recoveryFailedAt !== null;
}
