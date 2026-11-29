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
