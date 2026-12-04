import { getTournamentClubGeneration } from './tournament-club-generation';

export const TOURNAMENT_HISTORY_SYNC_LEASE_MS = 120_000;
export const TOURNAMENT_HISTORY_SYNC_MAX_ATTEMPTS = 3;

export function isTournamentHistorySyncLeaseActive(token: unknown, leaseUntil: unknown, now = Date.now()): boolean {
  if (typeof token !== 'string' || token.trim().length === 0) return false;
  const expiry = getTournamentClubGeneration(leaseUntil);
  return expiry !== null && expiry > now;
}

export function getTournamentHistorySyncOperationalStatus(attemptCount: unknown): 'retrying' | 'attention_required' {
  return Math.max(0, Math.floor(Number(attemptCount) || 0)) >= TOURNAMENT_HISTORY_SYNC_MAX_ATTEMPTS
    ? 'attention_required'
    : 'retrying';
}

export function getTournamentHistorySyncErrorCode(error: unknown): string {
  const candidate = error && typeof error === 'object' && 'message' in error
    ? String((error as { message?: unknown }).message || '')
    : String(error || '');
  return /^[A-Z0-9_:-]{1,80}$/.test(candidate) ? candidate : 'TOURNAMENT_HISTORY_SYNC_FAILED';
}

export function resolveTournamentOperationalHealthState(input: {
  retryExhaustedMatchCount: number;
  historySyncOperationalStatus?: unknown;
  historySyncLastErrorCode?: unknown;
  registrationOperationalStatus?: unknown;
  registrationOperationalErrorCode?: unknown;
}) {
  const matchAttention = input.retryExhaustedMatchCount > 0;
  const historyStatus = String(input.historySyncOperationalStatus || '');
  const registrationStatus = String(input.registrationOperationalStatus || '');
  const historyAttention = historyStatus === 'attention_required' ||
    (!!historyStatus && !['healthy', 'completed', 'retrying', 'pending'].includes(historyStatus));
  const registrationAttention = registrationStatus === 'attention_required' ||
    (!!registrationStatus && !['healthy', 'completed', 'retrying', 'pending'].includes(registrationStatus));
  const retrying = ['retrying', 'pending'].includes(historyStatus) ||
    ['retrying', 'pending'].includes(registrationStatus);
  const operationalStatus = matchAttention || historyAttention || registrationAttention
    ? 'attention_required'
    : retrying ? 'retrying' : 'healthy';
  const errorCandidate = matchAttention
    ? 'TOURNAMENT_MATCH_RETRY_EXHAUSTED'
    : historyAttention
      ? input.historySyncLastErrorCode
      : registrationAttention
        ? input.registrationOperationalErrorCode
        : undefined;
  const operationalErrorCode = typeof errorCandidate === 'string' && /^[A-Z0-9_:-]{1,80}$/.test(errorCandidate)
    ? errorCandidate
    : undefined;
  return { operationalStatus, operationalErrorCode };
}
