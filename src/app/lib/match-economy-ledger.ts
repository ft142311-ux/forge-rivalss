export type MatchEconomyReceiptExpectation = {
  userId: string;
  matchId: string;
  amount: number;
  clubCreatedAtMs?: number;
};

export type MatchPlayerEffectReceiptExpectation = {
  userId: string;
  matchId: string;
  clubCreatedAtMs: number;
};

function isValidGenerationTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function readReceiptInteger(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * A match-revenue receipt proves that its balance credit committed atomically.
 * Legacy receipts without snapshots remain valid; partial or inconsistent
 * snapshots must not suppress a retry or hide a reused idempotency key.
 */
export function isValidMatchEconomyReceipt(
  receipt: unknown,
  expected: MatchEconomyReceiptExpectation,
): boolean {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  if (typeof expected.userId !== 'string' || !expected.userId.trim() ||
      typeof expected.matchId !== 'string' || !expected.matchId.trim() ||
      !Number.isSafeInteger(expected.amount) || expected.amount < 0) {
    return false;
  }

  const value = receipt as Record<string, unknown>;
  if (value.userId !== expected.userId ||
      value.referenceId !== expected.matchId ||
      value.currency !== 'credits' ||
      value.type !== 'MATCH_REVENUE' ||
      readReceiptInteger(value.amount) !== expected.amount) {
    return false;
  }

  // A generation-aware caller must never let a legacy or recycled receipt
  // suppress the current club's match revenue.
  if (expected.clubCreatedAtMs !== undefined &&
      (!isValidGenerationTimestamp(expected.clubCreatedAtMs) ||
       !isValidGenerationTimestamp(value.clubCreatedAtMs) ||
       value.clubCreatedAtMs !== expected.clubCreatedAtMs)) {
    return false;
  }

  const hasBalanceBefore = Object.prototype.hasOwnProperty.call(value, 'balanceBefore');
  const hasBalanceAfter = Object.prototype.hasOwnProperty.call(value, 'balanceAfter');
  if (hasBalanceBefore !== hasBalanceAfter) return false;
  if (!hasBalanceBefore) return true;

  const balanceBefore = readReceiptInteger(value.balanceBefore);
  const balanceAfter = readReceiptInteger(value.balanceAfter);
  if (balanceBefore === null || balanceAfter === null) return false;
  const expectedBalanceAfter = balanceBefore + expected.amount;
  return Number.isSafeInteger(expectedBalanceAfter) && balanceAfter === expectedBalanceAfter;
}


/** A post-match progression receipt is valid only for the exact club generation. */
export function isValidMatchPlayerEffectReceipt(
  receipt: unknown,
  expected: MatchPlayerEffectReceiptExpectation,
): boolean {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  if (typeof expected.userId !== 'string' || !expected.userId.trim() ||
      typeof expected.matchId !== 'string' || !expected.matchId.trim() ||
      !isValidGenerationTimestamp(expected.clubCreatedAtMs)) {
    return false;
  }

  const value = receipt as Record<string, unknown>;
  return value.userId === expected.userId &&
    value.matchId === expected.matchId &&
    value.effect === 'PLAYER_PROGRESSION' &&
    isValidGenerationTimestamp(value.clubCreatedAtMs) &&
    value.clubCreatedAtMs === expected.clubCreatedAtMs;
}
