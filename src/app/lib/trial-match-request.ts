/**
 * Stable, user-scoped identity for a trial-match creation attempt.
 * Retrying the same request after a dropped response must address the same
 * Firestore document, while a deliberate new attempt receives a new UUID.
 */
export function buildTrialMatchId(uid: unknown, requestId: unknown): string {
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
      typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) {
    throw new Error('INVALID_TRIAL_MATCH_REQUEST');
  }
  return `trial_${uid}_${requestId}`;
}


/** Returns the creation timestamp that identifies one manager-club lifetime. */
export function getTrialMatchClubGeneration(profile: unknown): number | null {
  const value = (profile as any)?.createdAt;
  let millis = Number.NaN;

  if (value instanceof Date) {
    millis = value.getTime();
  } else if (typeof value === 'number') {
    millis = value;
  } else if (typeof value === 'string') {
    millis = Date.parse(value);
  } else if (value && typeof value === 'object') {
    const timestamp = value as any;
    if (typeof timestamp.toMillis === 'function') {
      millis = Number(timestamp.toMillis());
    } else if (typeof timestamp.toDate === 'function') {
      const date = timestamp.toDate();
      millis = date instanceof Date ? date.getTime() : Number.NaN;
    } else if (typeof timestamp.seconds === 'number') {
      millis = timestamp.seconds * 1000 + Number(timestamp.nanoseconds || 0) / 1_000_000;
    } else if (typeof timestamp._seconds === 'number') {
      millis = timestamp._seconds * 1000 + Number(timestamp._nanoseconds || 0) / 1_000_000;
    }
  }

  return Number.isFinite(millis) && millis > 0 ? millis : null;
}

function timestampValueToMillis(value: unknown): number {
  if (value == null) return Number.NaN;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  if (typeof value === 'object') {
    const timestamp = value as any;
    if (typeof timestamp.toMillis === 'function') return Number(timestamp.toMillis());
    if (typeof timestamp.toDate === 'function') {
      const date = timestamp.toDate();
      return date instanceof Date ? date.getTime() : Number.NaN;
    }
    if (typeof timestamp.seconds === 'number') {
      return timestamp.seconds * 1000 + Number(timestamp.nanoseconds || 0) / 1_000_000;
    }
    if (typeof timestamp._seconds === 'number') {
      return timestamp._seconds * 1000 + Number(timestamp._nanoseconds || 0) / 1_000_000;
    }
  }
  return Number.NaN;
}

/**
 * A retried request may return its prior report only if that report belongs to
 * the currently active club lifetime. Legacy reports without a generation
 * marker are accepted only when their match timestamp is not older than the
 * current profile's createdAt value.
 */
export function isTrialMatchFromCurrentClub(match: unknown, profile: unknown): boolean {
  const currentGeneration = getTrialMatchClubGeneration(profile);
  const storedGeneration = Number((match as any)?.clubCreatedAtMs);

  if (Number.isFinite(storedGeneration) && storedGeneration > 0) {
    return currentGeneration !== null && storedGeneration === currentGeneration;
  }
  if (currentGeneration === null) return true;

  const report = match as any;
  const matchTime = [
    report?.startTime,
    report?.playedAt,
    report?.resolvedAt,
    report?.createdAt,
  ].map(timestampValueToMillis).find(Number.isFinite);

  return typeof matchTime === 'number' && matchTime >= currentGeneration;
}
