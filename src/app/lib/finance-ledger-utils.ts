export type FinanceLedgerEntry = {
  id: string;
  amount: number;
  currency: 'credits' | 'crystals';
  type: string;
  description: string;
  referenceId: string;
  timestamp: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;

function timestampMillis(value: unknown): number | null {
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
              : Number.NaN;
    return Number.isFinite(milliseconds) ? milliseconds : null;
  } catch {
    return null;
  }
}

/** Build finance screens from posted ledger rows, grouped by the game's Moscow calendar. */
export function buildFinanceLedgerAnalytics(records: unknown, nowMs = Date.now()) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const moscowNow = new Date(now + MOSCOW_OFFSET_MS);
  moscowNow.setUTCHours(0, 0, 0, 0);
  const todayStart = moscowNow.getTime() - MOSCOW_OFFSET_MS;
  const firstDayStart = todayStart - 6 * DAY_MS;
  const buckets = Array.from({ length: 7 }, (_, index) => {
    const dayStart = firstDayStart + index * DAY_MS;
    return {
      day: new Date(dayStart + MOSCOW_OFFSET_MS).toISOString().slice(5, 10),
      income: 0,
      expenses: 0,
      netChange: 0,
    };
  });

  const validRows: Array<FinanceLedgerEntry & { timestampMs: number }> = [];
  if (Array.isArray(records)) {
    for (const raw of records) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const row = raw as Record<string, unknown>;
      const amount = row.amount;
      const currency = row.currency;
      const type = typeof row.type === 'string' ? row.type.trim() : '';
      const timestamp = timestampMillis(row.timestamp);
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount) ||
          (currency !== 'credits' && currency !== 'crystals') ||
          !type || timestamp === null || timestamp > now + 5 * 60 * 1000) continue;
      validRows.push({
        id: String(row.id || '').slice(0, 180),
        amount,
        currency,
        type,
        description: String(row.description || type).slice(0, 180),
        referenceId: String(row.referenceId || '').slice(0, 180),
        timestamp: new Date(timestamp).toISOString(),
        timestampMs: timestamp,
      });
    }
  }

  validRows.sort((left, right) => right.timestampMs - left.timestampMs);
  const windowRows = validRows.filter(row => row.timestampMs >= firstDayStart && row.timestampMs <= now);
  let income = 0;
  let expenses = 0;
  let netChange = 0;
  let transactionCount = 0;

  for (const row of windowRows) {
    if (row.currency !== 'credits') continue;
    const moscowDay = new Date(row.timestampMs + MOSCOW_OFFSET_MS);
    moscowDay.setUTCHours(0, 0, 0, 0);
    const index = Math.floor((moscowDay.getTime() - todayStart + 6 * DAY_MS) / DAY_MS);
    if (index < 0 || index >= buckets.length) continue;

    const bucket = buckets[index];
    const nextNet = netChange + row.amount;
    const nextBucketNet = bucket.netChange + row.amount;
    if (!Number.isSafeInteger(nextNet) || !Number.isSafeInteger(nextBucketNet)) continue;

    if (row.amount >= 0) {
      const nextIncome = income + row.amount;
      const nextBucketIncome = bucket.income + row.amount;
      if (!Number.isSafeInteger(nextIncome) || !Number.isSafeInteger(nextBucketIncome)) continue;
      income = nextIncome;
      bucket.income = nextBucketIncome;
    } else {
      const expense = Math.abs(row.amount);
      const nextExpenses = expenses + expense;
      const nextBucketExpenses = bucket.expenses + expense;
      if (!Number.isSafeInteger(nextExpenses) || !Number.isSafeInteger(nextBucketExpenses)) continue;
      expenses = nextExpenses;
      bucket.expenses = nextBucketExpenses;
    }

    netChange = nextNet;
    bucket.netChange = nextBucketNet;
    transactionCount += 1;
  }

  return {
    chartData: buckets,
    income,
    expenses,
    netChange,
    transactionCount,
    hasActivity: transactionCount > 0,
    recentTransactions: windowRows.slice(0, 100).map(({ timestampMs: _timestampMs, ...row }) => row),
    matchRevenue: windowRows.filter(row => row.currency === 'credits' && row.type === 'MATCH_REVENUE').slice(0, 20)
      .map(({ timestampMs: _timestampMs, ...row }) => row),
  };
}
