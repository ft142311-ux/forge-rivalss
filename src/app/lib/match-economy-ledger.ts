export type MatchEconomyReceiptExpectation = {
  userId: string;
  matchId: string;
  amount: number;
  /** When supplied, the receipt must belong to this exact club generation. */
  clubCreatedAtMs?: number;
};

export type MatchPlayerEffectReceiptExpectation = {
  userId: string;
  matchId: string;
  clubCreatedAtMs: number;
};

function readReceiptInteger(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim().length === 0) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * A match-revenue receipt proves that its balance credit committed atomically.
 * Legacy receipts remain valid only for callers that do not request generation
 * binding. Generation-aware callers reject missing or mismatched generations.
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
  if (expected.clubCreatedAtMs !== undefined &&
      (!Number.isSafeInteger(expected.clubCreatedAtMs) || expected.clubCreatedAtMs <= 0)) {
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

  if (expected.clubCreatedAtMs !== undefined &&
      readReceiptInteger(value.clubCreatedAtMs) !== expected.clubCreatedAtMs) {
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

/** Player progression receipts are idempotent only within the exact club generation. */
export function isValidMatchPlayerEffectReceipt(
  receipt: unknown,
  expected: MatchPlayerEffectReceiptExpectation,
): boolean {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  if (typeof expected.userId !== 'string' || !expected.userId.trim() ||
      typeof expected.matchId !== 'string' || !expected.matchId.trim() ||
      !Number.isSafeInteger(expected.clubCreatedAtMs) || expected.clubCreatedAtMs <= 0) {
    return false;
  }

  const value = receipt as Record<string, unknown>;
  return value.userId === expected.userId &&
    value.matchId === expected.matchId &&
    value.effect === 'PLAYER_PROGRESSION' &&
    readReceiptInteger(value.clubCreatedAtMs) === expected.clubCreatedAtMs;
}
