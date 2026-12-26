'use strict';

const SEASON = 1;
const CALENDAR_REVISION = 3;

/** Pure config builder kept separate so tests never initialize Firebase Admin. */
function buildSuccessfulRebuildConfig(adminSdk, seasonStart) {
  return {
    activeSeasonNumber: SEASON,
    phase: 'REGULAR_SEASON',
    worldReady: true,
    seasonStart: seasonStart.toISOString(),
    nextSeasonStart: new Date(seasonStart.getTime() + 17 * 86400000).toISOString(),
    calendarRevision: CALENDAR_REVISION,
    rebuildStatus: 'STAGE_3A8_COMPLETE',
    rebuildError: adminSdk.firestore.FieldValue.delete(),
    updatedAt: adminSdk.firestore.FieldValue.serverTimestamp(),
  };
}

function resolveRebuildSeasonStart(config, now = new Date(), freshLocalWorld = false) {
  if (freshLocalWorld) {
    const firstKickoff = new Date(now.getTime());
    firstKickoff.setUTCHours(15, 0, 0, 0);
    if (firstKickoff.getTime() <= now.getTime()) {
      firstKickoff.setUTCDate(firstKickoff.getUTCDate() + 1);
    }
    return firstKickoff;
  }
  const configured = config && config.seasonStart ? new Date(config.seasonStart) : null;
  if (configured && !Number.isNaN(configured.getTime())) return configured;
  return new Date('2026-09-21T15:00:00.000Z');
}

module.exports = { buildSuccessfulRebuildConfig, resolveRebuildSeasonStart };
