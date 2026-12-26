export function readCurrencyBalance(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error('CURRENCY_BALANCE_INVALID');
  }
  if (typeof value === 'string' && value.trim().length === 0) {
    throw new Error('CURRENCY_BALANCE_INVALID');
  }
  const balance = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(balance) || balance < 0) {
    throw new Error('CURRENCY_BALANCE_INVALID');
  }
  return balance;
}
