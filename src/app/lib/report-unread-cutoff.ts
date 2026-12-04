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
  // A malformed higher-priority timestamp must not hide a valid fallback.
  // This value drives both queue ordering and the one-time unread cutoff.
  const candidates = [
    match?.resolvedAt,
    match?.playedAt,
    match?.finishedAt,
    match?.createdAt,
    match?.startTime,
  ];
  for (const value of candidates) {
    if (value == null) continue;
    try {
      const millis = timestampToMillis(value);
      if (Number.isFinite(millis) && millis > 0) return millis;
    } catch {
      // Continue to the next canonical timestamp when a legacy value is malformed.
    }
  }
  return 0;
}
