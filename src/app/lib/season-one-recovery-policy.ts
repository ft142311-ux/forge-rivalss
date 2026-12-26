import { timestampToMillis } from './timestamp-utils';

/**
 * Fail-closed policy for the one-off Season 1 stuck-match recovery.
 * This is intentionally narrower than ordinary league settlement: recovery is
 * allowed only in a fully initialized Season 1 world and only for a stale
 * processing lock or a generation-quarantined fixture.
 */
export function getSeasonOneRecoveryConfigGateError(config: any): string | null {
  if (config?.stagingSeasonOneResetInProgress === true || config?.stagingFreshSeasonOneReset === true) {
    return 'STAGING_SEASON_ONE_RESET_IN_PROGRESS';
  }
  if (Number(config?.activeSeasonNumber) !== 1) {
    return 'ACTIVE_SEASON_MISMATCH';
  }
  if (config?.worldReady !== true) {
    return 'WORLD_NOT_READY';
  }
  return null;
}

/**
 * A targeted recovery must not become a general-purpose way to force-settle
 * any unfinished fixture. It is reserved for stale worker locks and fixtures
 * quarantined specifically for a participant-generation mismatch.
 */
export function getSeasonOneRecoveryMatchGateError(match: any, nowMs = Date.now()): string | null {
  if (!match || Number(match.season) !== 1 || Number(match.version) !== 140 ||
      String(match.type || 'league').toLowerCase() !== 'league') {
    return 'MATCH_IDENTITY_MISMATCH';
  }
  if (!Number.isFinite(nowMs) || nowMs <= 0) {
    return 'RECOVERY_CLOCK_INVALID';
  }

  if (match.settlementBlocked === true &&
      match.settlementBlockedReason !== 'MATCH_PARTICIPANT_GENERATION_CHANGED') {
    return 'MATCH_SETTLEMENT_BLOCKED';
  }

  if (match.isProcessing === true) {
    const lockAt = [
      match.processingStartedAt,
      match.updatedAt,
      match.lastUpdatedAt,
    ]
      .map(timestampToMillis)
      .find(value => Number.isFinite(value) && value > 0);
    const scheduledStartAt = timestampToMillis(match.startTime);
    const lockIsStale = lockAt !== undefined
      ? nowMs - lockAt >= 15 * 60 * 1000
      : Number.isFinite(scheduledStartAt) && nowMs - scheduledStartAt >= 2 * 60 * 60 * 1000;

    return lockIsStale ? null : 'PROCESSING_LOCK_NOT_STALE';
  }

  if (match.settlementBlocked === true &&
      match.settlementBlockedReason === 'MATCH_PARTICIPANT_GENERATION_CHANGED') {
    return null;
  }

  return 'MATCH_NOT_STUCK_OR_BLOCKED';
}
