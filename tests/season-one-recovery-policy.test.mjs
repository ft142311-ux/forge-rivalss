import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getSeasonOneRecoveryConfigGateError,
  getSeasonOneRecoveryMatchGateError,
} from '../src/app/lib/season-one-recovery-policy.ts';

const NOW = 1_800_000_000_000;
const stale = millis => ({ toMillis: () => millis });

test('targeted recovery requires an explicitly initialized Season 1 world', () => {
  assert.equal(getSeasonOneRecoveryConfigGateError({
    activeSeasonNumber: 1,
    worldReady: true,
  }), null);
  assert.equal(getSeasonOneRecoveryConfigGateError({
    worldReady: true,
  }), 'ACTIVE_SEASON_MISMATCH');
  assert.equal(getSeasonOneRecoveryConfigGateError({
    activeSeasonNumber: 1,
  }), 'WORLD_NOT_READY');
  assert.equal(getSeasonOneRecoveryConfigGateError({
    activeSeasonNumber: 1,
    worldReady: false,
  }), 'WORLD_NOT_READY');
});

test('targeted recovery refuses to run during a staging Season 1 reset', () => {
  assert.equal(getSeasonOneRecoveryConfigGateError({
    activeSeasonNumber: 1,
    worldReady: true,
    stagingSeasonOneResetInProgress: true,
  }), 'STAGING_SEASON_ONE_RESET_IN_PROGRESS');
  assert.equal(getSeasonOneRecoveryConfigGateError({
    activeSeasonNumber: 1,
    worldReady: true,
    stagingFreshSeasonOneReset: true,
  }), 'STAGING_SEASON_ONE_RESET_IN_PROGRESS');
});

test('targeted recovery accepts only stale processing locks', () => {
  const base = { season: 1, version: 140, type: 'league', isProcessing: true };
  assert.equal(getSeasonOneRecoveryMatchGateError({
    ...base,
    processingStartedAt: stale(NOW - 16 * 60 * 1000),
  }, NOW), null);
  assert.equal(getSeasonOneRecoveryMatchGateError({
    ...base,
    processingStartedAt: stale(NOW - 14 * 60 * 1000),
  }, NOW), 'PROCESSING_LOCK_NOT_STALE');
});

test('targeted recovery may retry a fixture quarantined for participant-generation mismatch', () => {
  assert.equal(getSeasonOneRecoveryMatchGateError({
    season: 1,
    version: 140,
    type: 'league',
    isProcessing: false,
    settlementBlocked: true,
    settlementBlockedReason: 'MATCH_PARTICIPANT_GENERATION_CHANGED',
  }, NOW), null);
});

test('targeted recovery cannot bypass other settlement quarantines or force-settle a normal fixture', () => {
  assert.equal(getSeasonOneRecoveryMatchGateError({
    season: 1,
    version: 140,
    type: 'league',
    isProcessing: false,
    settlementBlocked: true,
    settlementBlockedReason: 'MATCH_ECONOMY_RECEIPT_CONFLICT',
  }, NOW), 'MATCH_SETTLEMENT_BLOCKED');
  assert.equal(getSeasonOneRecoveryMatchGateError({
    season: 1,
    version: 140,
    type: 'league',
    isProcessing: false,
  }, NOW), 'MATCH_NOT_STUCK_OR_BLOCKED');
  assert.equal(getSeasonOneRecoveryMatchGateError({
    season: 1,
    version: 140,
    type: 'pyramid_cup',
    isProcessing: true,
    processingStartedAt: stale(NOW - 60 * 60 * 1000),
  }, NOW), 'MATCH_IDENTITY_MISMATCH');
});

test('targeted recovery uses scheduled kickoff only when processing timestamps are absent', () => {
  assert.equal(getSeasonOneRecoveryMatchGateError({
    season: 1,
    version: 140,
    type: 'league',
    isProcessing: true,
    startTime: stale(NOW - 2 * 60 * 60 * 1000 - 1),
  }, NOW), null);
  assert.equal(getSeasonOneRecoveryMatchGateError({
    season: 1,
    version: 140,
    type: 'league',
    isProcessing: true,
    startTime: stale(NOW - 90 * 60 * 1000),
  }, NOW), 'PROCESSING_LOCK_NOT_STALE');
});
