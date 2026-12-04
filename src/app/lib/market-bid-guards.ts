import { isClubGenerationCurrent, resolveClubGeneration } from './club-generation';
export function resolveMarketBidExpiryMs(value: unknown): number | null {
  try {
    const candidate = value as any;
    const milliseconds = candidate && typeof candidate.toMillis === 'function'
      ? candidate.toMillis()
      : candidate instanceof Date
        ? candidate.getTime()
        : typeof candidate === 'number'
          ? candidate
          : typeof candidate === 'string'
            ? Date.parse(candidate)
            : candidate && typeof candidate.toDate === 'function'
              ? candidate.toDate().getTime()
              : NaN;
    return Number.isFinite(milliseconds) && milliseconds > 0 ? milliseconds : null;
  } catch {
    return null;
  }
}

export function resolveMarketBidPrice(currentBid: unknown, startingPrice: unknown): number | null {
  // A zero currentBid is an uninitialized opening value; enforce the listing's starting price.
  const raw = currentBid === null || currentBid === undefined || currentBid === 0 ? startingPrice : currentBid;
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
  const price = Number(raw);
  return Number.isSafeInteger(price) && price >= 0 ? price : null;
}


/**
 * A new standard-market bid is valid only while the seller's reservation
 * covers the lot's complete current expiry. Legacy records without a lot ID
 * remain supported only when their reservation timestamp exactly identifies
 * this lot; an unscoped or newer lock must never authorize a stale lot.
 */
export function isStandardMarketReservationValidForBid(
  player: any,
  marketId: string,
  lotExpiryMs: number,
  nowMs: number,
): boolean {
  if (!player || typeof player !== 'object' ||
      typeof marketId !== 'string' || !marketId.trim() ||
      !Number.isSafeInteger(lotExpiryMs) || !Number.isSafeInteger(nowMs) ||
      lotExpiryMs <= nowMs) return false;

  const lockId = String(player.transferMarketId || '').trim();
  const lockUntilMs = resolveMarketBidExpiryMs(player.onTransferUntil);
  if (lockId && lockId !== marketId) return false;
  if (lockUntilMs === null || lockUntilMs <= nowMs || lockUntilMs < lotExpiryMs) return false;
  // Without a market ID there is no safe way to distinguish a newer lock.
  return Boolean(lockId) || lockUntilMs === lotExpiryMs;
}

/**
 * Settlement may finish an already-bid legacy lot whose matching market ID
 * proves ownership even when the old expiry field used a non-date sentinel.
 * A legacy lot without an ID must instead match the seller's exact expiry.
 */
export function isStandardMarketReservationOwnedByLot(
  player: any,
  marketId: string,
  lotExpiryMs: number,
): boolean {
  if (!player || typeof player !== 'object' ||
      typeof marketId !== 'string' || !marketId.trim() ||
      !Number.isSafeInteger(lotExpiryMs) || lotExpiryMs <= 0) return false;

  const lockId = String(player.transferMarketId || '').trim();
  if (lockId) return lockId === marketId;
  return resolveMarketBidExpiryMs(player.onTransferUntil) === lotExpiryMs;
}


/**
 * Legacy market lots without a generation marker remain readable. Once a lot
 * records a generation, settlement and bidding must match that exact club
 * lifetime; a missing or malformed current profile timestamp fails closed.
 */
export function isMarketClubGenerationCurrent(
  lot: unknown,
  markerKey: 'sellerClubCreatedAtMs' | 'highestBidderClubCreatedAtMs',
  profile: unknown,
): boolean {
  if (!lot || typeof lot !== 'object' || Array.isArray(lot)) return false;
  const data = lot as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(data, markerKey)) return true;
  const currentProfile = profile && typeof profile === 'object' && !Array.isArray(profile)
    ? profile as Record<string, unknown>
    : {};
  return isClubGenerationCurrent(data[markerKey], currentProfile.createdAt);
}


/**
 * Financial movement must never infer ownership of legacy escrow from a UID alone.
 * A lot must carry a valid generation snapshot that matches the current profile.
 */
export function hasValidMarketClubGenerationMarker(
  lot: unknown,
  markerKey: 'sellerClubCreatedAtMs' | 'highestBidderClubCreatedAtMs',
): boolean {
  if (!lot || typeof lot !== 'object' || Array.isArray(lot)) return false;
  const data = lot as Record<string, unknown>;
  return Object.prototype.hasOwnProperty.call(data, markerKey) &&
    resolveClubGeneration(data[markerKey]) !== null;
}
