import { timestampToMillis } from './timestamp-utils';

/**
 * One-time baseline for unread reports. Reports completed before the user
 * installs this migration are historical and must not keep the menu badge alive.
 */
const sessionCutoffs = new Map<string, number>();

export function resolveReportUnreadCutoff(savedValue: unknown, nowMs: number): number {
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) return 0;
  const saved = Number(savedValue);
  if (!Number.isSafeInteger(saved) || saved <= 0) return nowMs;
  return Math.min(saved, nowMs);
}

export function getReportUnreadCutoff(uid: string): number {
  if (typeof window === 'undefined' || !uid) return Number.MAX_SAFE_INTEGER;
  const key = `forge_rivals_report_unread_cutoff_v1_${uid}`;
  try {
    const saved = window.localStorage.getItem(key);
    if (saved) {
      const cutoff = resolveReportUnreadCutoff(saved, Date.now());
      sessionCutoffs.set(uid, cutoff);
      if (String(cutoff) !== saved) window.localStorage.setItem(key, String(cutoff));
      return cutoff;
    }
    const cutoff = sessionCutoffs.get(uid) ?? Date.now();
    sessionCutoffs.set(uid, cutoff);
    window.localStorage.setItem(key, String(cutoff));
    return cutoff;
  } catch {
    // Keep one stable in-memory baseline when browser storage is unavailable.
    const existing = sessionCutoffs.get(uid);
    if (existing !== undefined) return existing;
    const cutoff = Date.now();
    sessionCutoffs.set(uid, cutoff);
    return cutoff;
  }
}

export function getReportTimestamp(match: any): number {
  const value = match?.resolvedAt ?? match?.playedAt ?? match?.finishedAt ?? match?.createdAt ?? match?.startTime;
  const millis = timestampToMillis(value);
  return Number.isFinite(millis) ? millis : 0;
}
