import 'server-only';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getGlobalSeasonInfo } from '@/app/lib/time-utils';
import { resolveNextSeasonTarget, resolveSeasonLifecycleWindow } from './season-boundary';
import { logger } from '@/app/lib/logger';
import { activatePublishedSeason, ensureSeasonCalendar, publishPreparedSeason } from './season-calendar';
import { runTournamentCycle } from './tournament-system';
import { preparePyramidCupForSeason, runPyramidCupCycle } from './cup-engine';
import { resolveDailyMatches } from './autonomous-cycle';
import { prepareSeasonRollover } from './season-rollover';
import { validateRolloverPlan } from './season-rollover-plan';
import { isRolloverPlanPublicationReady } from './season-awards-policy';
import { isCalendarReady } from './season-calendar-gate';
import { acquireSeasonOrchestratorLock, releaseSeasonOrchestratorLock } from './season-orchestrator-lock';

/**
 * @fileOverview Глобальный оркестратор сезона v169.
 *
 * Важное правило архитектуры:
 *   1) ensureSeasonCalendar() строит и проверяет календарь;
 *   2) publishPreparedSeason() отдельно публикует следующий сезон;
 *   3) регистрация никогда не генерирует таблицы/слоты/матчи.
 */
async function runSeasonOrchestratorUnlocked() {
  try {
    const db = getAdminDb();
    const resetConfigSnap = await db.collection('system_v1').doc('season_config').get();
    const resetConfig = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetConfig.adminControl?.schedulerPaused === true) {
      return {
        success: true,
        action: 'ADMIN_PAUSED' as const,
        schedulerPaused: true,
        worldReady: resetConfig.worldReady === true,
        season: Number(resetConfig.activeSeasonNumber || 0),
        writesStarted: false,
      };
    }
    if (resetConfig.stagingSeasonOneResetInProgress === true || resetConfig.stagingFreshSeasonOneReset === true) {
      return {
        action: 'WORLD_BUILDING' as const,
        worldReady: false,
        reason: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS',
        writesStarted: false,
      };
    }
    let world: any = await ensureSeasonCalendar();
    // Do not run the broad daily match resolver when the calendar is blocked on
    // season rollover. prepareSeasonRollover owns settlement of the prior season
    // and validates the canonical fixture set before allowing the new season.
    let catchUp: any = { skipped: true, reason: 'ROLLOVER_GATE_FIRST' };
    const preparedWorldCanPublish = world?.prepared === true && world?.worldReady !== true;
    if (!world?.waitingForSeasonResults && !isCalendarReady(world) && !preparedWorldCanPublish) {
      return { action: 'WORLD_BUILDING' as const, worldReady: false, season: world?.seasonNumber, calendar: world };
    }
    if (world?.waitingForSeasonResults) {
      const configForRetry = await db.collection('system_v1').doc('season_config').get();
      const configData = configForRetry.exists ? configForRetry.data() || {} : {};
      const sourceSeason = Number(configData.activeSeasonNumber || world.seasonNumber || 1);
      const targetSeason = Number(world.targetSeasonNumber || sourceSeason + 1);

      // A missed match is not cancelled by the calendar. If the season has
      // crossed into offseason with canonical league fixtures still unfinished,
      // run the same idempotent resolver in explicit recovery mode. This path is
      // reached only while rollover is blocked on source-season results; normal
      // daily settlement remains paused after the boundary.
      const retryInfo = getGlobalSeasonInfo();
      const retryLifecycle = resolveSeasonLifecycleWindow({
        seasonStart: configData.seasonStart || retryInfo.currentSeasonStart,
        nextSeasonStart: configData.nextSeasonStart || retryInfo.nextSeasonStart,
        now: new Date(),
      });
      catchUp = await resolveDailyMatches({
        allowOffseasonRecovery: retryLifecycle.leagueMatchesPaused,
      });
      if (catchUp?.success !== true) {
        logger.warn('Season rollover blocked because overdue-match settlement failed', catchUp);
        return { action: 'WAITING_FOR_SEASON_RESULTS' as const, worldReady: false, season: sourceSeason, rollover: { ready: false, reason: 'OVERDUE_MATCH_SETTLEMENT_FAILED' }, catchUp };
      }

      const rolloverRetry = await prepareSeasonRollover(db, sourceSeason, targetSeason);
      if (!rolloverRetry.ready) {
        logger.warn('Season rollover remains blocked after overdue-match catch-up', rolloverRetry);
        return { action: 'WAITING_FOR_SEASON_RESULTS' as const, worldReady: false, season: sourceSeason, rollover: rolloverRetry, catchUp };
      }
      // The rollover plan now exists. Run the idempotent calendar bootstrap again
      // in the same tick so the new season is provisioned without another day wait.
      world = await ensureSeasonCalendar();
      if ((world as any).waitingForSeasonResults || (world.worldReady !== true && world.prepared !== true)) {
        return { action: 'WORLD_BUILDING' as const, worldReady: false, season: world.seasonNumber, rollover: (world as any).rollover, catchUp };
      }
    }
    // A prepared calendar is not the active season. Publish it by the
    // offseason deadline, then wait for the exact configured activation boundary.
    if (world?.prepared === true) {
      const configSnap = await db.collection('system_v1').doc('season_config').get();
      const config = configSnap.exists ? configSnap.data() || {} : {};
      if (config.preparedWorldReady !== true || Number(config.preparedSeasonNumber) !== Number(world.seasonNumber)) {
        return { action: 'WORLD_BUILDING' as const, worldReady: config.worldReady === true, season: config.activeSeasonNumber, reason: 'PREPARED_WORLD_NOT_READY', calendar: world, catchUp };
      }

      // The Pyramid Cup belongs to the upcoming season and must exist before
      // publication/activation. Build its immutable participant snapshot from
      // the prepared calendar, then verify every opening fixture before publish.
      let pyramidCupPreparation: any;
      try {
        pyramidCupPreparation = await preparePyramidCupForSeason(Number(world.seasonNumber));
      } catch (error: any) {
        pyramidCupPreparation = { success: false, reason: String(error?.message || 'CUP_PREPARATION_FAILED') };
      }
      if (pyramidCupPreparation?.success !== true) {
        logger.warn('Prepared season is waiting for Pyramid Cup generation', pyramidCupPreparation);
        return {
          action: 'PYRAMID_CUP_PREPARATION_BLOCKED' as const,
          worldReady: true,
          season: Number(config.activeSeasonNumber || world.seasonNumber),
          targetSeason: Number(world.seasonNumber),
          pyramidCup: pyramidCupPreparation,
          calendar: world,
          catchUp,
        };
      }

      if (config.preparedPublished !== true) {
        const publication: any = await publishPreparedSeason();
        if (publication?.success !== true) {
          logger.warn('Prepared season is waiting for safe publication', publication);
          return { action: 'PUBLICATION_BLOCKED' as const, worldReady: config.worldReady === true, season: config.activeSeasonNumber, publication, calendar: world, catchUp };
        }
      }

      const activationAtMs = new Date(config.preparedSeasonStart || world.seasonStart || '').getTime();
      if (!Number.isFinite(activationAtMs) || Date.now() < activationAtMs) {
        return {
          action: 'SEASON_PUBLISHED_WAITING_ACTIVATION' as const,
          worldReady: true,
          season: Number(config.activeSeasonNumber || world.seasonNumber),
          targetSeason: Number(config.preparedSeasonNumber),
          activationAt: Number.isFinite(activationAtMs) ? new Date(activationAtMs).toISOString() : null,
          calendar: world,
          catchUp,
        };
      }

      const activation: any = await activatePublishedSeason();
      if (activation?.success !== true) {
        logger.warn('Published season is waiting for safe activation', activation);
        return { action: 'ACTIVATION_BLOCKED' as const, worldReady: true, season: Number(config.activeSeasonNumber || world.seasonNumber), activation, calendar: world, catchUp };
      }
      world = { ...world, success: true, action: 'SEASON_ACTIVATED', worldReady: true, prepared: false, seasonNumber: activation.targetSeason || world.seasonNumber, activation };
      // End this scheduler tick at the atomic boundary. Do not immediately run
      // catch-up settlement or another lifecycle transition against the new world.
      return {
        action: 'SEASON_ACTIVATED' as const,
        worldReady: true,
        season: world.seasonNumber,
        activation,
        calendar: world,
      };
    }

    if (!world?.waitingForSeasonResults && world?.worldReady === true) {
      catchUp = await resolveDailyMatches();
    }
    const [tournaments, pyramidCup] = await Promise.all([
      runTournamentCycle(process.env.CRON_SECRET || ''),
      runPyramidCupCycle(),
    ]);

    const configRef = db.collection('system_v1').doc('season_config');

    // Finalize the 14th-round results as soon as the final fixtures are due,
    // before Day 15 freezes league simulation. The archive/placement plan is
    // the barrier for advancing to GENERATING_NEXT.
    const beforeFinalizeSnap = await configRef.get();
    if (beforeFinalizeSnap.exists && (beforeFinalizeSnap.data() || {}).phase === 'FINALIZING') {
      const activeSeason = Number((beforeFinalizeSnap.data() || {}).activeSeasonNumber || world.seasonNumber || 1);
      const rollover = await prepareSeasonRollover(db, activeSeason, activeSeason + 1);
      if (!rollover.ready) {
        return { action: 'WAITING_FOR_SEASON_RESULTS' as const, worldReady: true, season: activeSeason, catchUp, rollover };
      }
    }

    const result = await db.runTransaction(async (t) => {
      const snap = await t.get(configRef);
      if (!snap.exists) {
        return { action: 'WORLD_NOT_READY' as const };
      }

      const config = snap.data() || {};
      if (config.worldReady !== true) {
        return {
          action: 'WORLD_BUILDING' as const,
          season: Number(config.activeSeasonNumber || world.seasonNumber),
        };
      }

      const info = getGlobalSeasonInfo();
      const nowMs = Date.now();
      const lifecycle = resolveSeasonLifecycleWindow({
        seasonStart: config.seasonStart || info.currentSeasonStart,
        nextSeasonStart: config.nextSeasonStart || info.nextSeasonStart,
        now: new Date(nowMs),
      });
      const finalizationAtMs = lifecycle.finalizationAt.getTime();

      if (config.phase === 'REGULAR_SEASON' || config.phase === 'ACTIVE') {
        if (Number.isFinite(finalizationAtMs) && nowMs >= finalizationAtMs) {
          t.update(configRef, {
            phase: 'FINALIZING',
            finalizationStartedAt: FieldValue.serverTimestamp(),
            offseasonScheduledAt: lifecycle.offseasonStartAt.toISOString(),
            offseasonStartedAt: lifecycle.offseasonStartAt,
            preparationStartedAt: FieldValue.serverTimestamp(),
            preparationTargetSeason: Number(config.activeSeasonNumber || world.seasonNumber || 1) + 1,
            updatedAt: FieldValue.serverTimestamp(),
          });
          return { action: 'START_FINALIZATION' as const };
        }
        return { action: 'RESOLVE_MATCHES' as const };
      }

      if (config.phase === 'FINALIZING') {
        t.update(configRef, {
          phase: 'GENERATING_NEXT',
          nextSeasonNumber: Number(config.activeSeasonNumber || 1) + 1,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { action: 'GENERATE_NEXT' as const };
      }

      return { action: 'IDLE' as const, phase: config.phase };
    });

    return {
      ...result,
      worldReady: world.worldReady,
      season: world.seasonNumber,
      createdMatches: world.createdMatches,
      repairedMatches: world.repairedMatches,
      tournaments,
      pyramidCup,
      matchSettlement: catchUp,
    };
  } catch (e: any) {
    logger.error('Orchestrator failed', e);
    return { action: 'ERROR' as const, error: e.message };
  }
}



/**
 * Public scheduler entry point. The Firestore lease is acquired before any
 * calendar, match, tournament, or cup work and released only by its owner.
 */
export async function runSeasonOrchestrator() {
  const db = getAdminDb();
  // Check the administrator pause before acquiring the scheduler lease so a
  // paused tick performs no Firestore writes at all.
  const pauseSnap = await db.collection('system_v1').doc('season_config').get();
  const pauseConfig = pauseSnap.exists ? pauseSnap.data() || {} : {};
  if (pauseConfig.adminControl?.schedulerPaused === true) {
    return {
      success: true,
      action: 'ADMIN_PAUSED' as const,
      schedulerPaused: true,
      worldReady: pauseConfig.worldReady === true,
      season: Number(pauseConfig.activeSeasonNumber || 0),
      writesStarted: false,
    };
  }
  const lock = await acquireSeasonOrchestratorLock(db);
  if (!lock.acquired) {
    return {
      action: 'ORCHESTRATOR_LOCKED' as const,
      success: true,
      skipped: true,
      retryAfter: new Date(lock.expiresAtMs).toISOString(),
      writesStarted: false,
    };
  }

  try {
    return await runSeasonOrchestratorUnlocked();
  } finally {
    // Cleanup is best-effort: a transient Firestore failure must not replace
    // the scheduler's actual result with a rejected request. The lease has a
    // bounded TTL and will become reclaimable if this delete cannot complete.
    try {
      await releaseSeasonOrchestratorLock(db, lock.ownerId, lock.token);
    } catch (releaseError: any) {
      logger.error('Failed to release season orchestrator lease; it will expire by TTL', {
        ownerId: lock.ownerId,
        error: releaseError?.message || String(releaseError),
      });
    }
  }
}

/** Read the active season from the canonical config document. */
export async function getActiveSeasonNumber(db: any = getAdminDb()): Promise<number> {
  const snap = await db.collection('system_v1').doc('season_config').get();
  if (!snap.exists) return 1;
  const value = Number((snap.data() || {}).activeSeasonNumber || 1);
  return Number.isSafeInteger(value) && value >= 1 ? value : 1;
}

/**
 * Prepare the next season only after the prior season's archive and
 * promotion/relegation plan pass the canonical integrity checks.
 * The calendar bootstrap remains the single owner of world provisioning.
 */
export async function buildNextSeasonWorld() {
  const db = getAdminDb();
  const configRef = db.collection('system_v1').doc('season_config');
  const snap = await configRef.get();
  if (!snap.exists) return { success: false, action: 'WORLD_NOT_READY', reason: 'SEASON_CONFIG_MISSING' };
  const config = snap.data() || {};
  const sourceSeason = Number(config.activeSeasonNumber || 1);
  const phase = String(config.phase || '').toUpperCase();
  const nextSeasonPreparationPhases = ['FINALIZING', 'GENERATING_NEXT', 'WORLD_BUILDING', 'PREPARING_NEXT_SEASON', 'PREPARATION', 'PUBLISHED'];
  const transitionRequested = nextSeasonPreparationPhases.includes(phase);
  const configuredTargets = [config.nextSeasonNumber, config.preparationTargetSeason]
    .map((value: any) => Number(value))
    .filter((value: number) => Number.isSafeInteger(value) && value > sourceSeason);
  // Ignore any stale target beyond the immediate successor. During a transition
  // phase, the build-only entry point must still prepare exactly sourceSeason + 1.
  const targetSeason = configuredTargets.length || transitionRequested
    ? resolveNextSeasonTarget(sourceSeason, configuredTargets.length ? Math.max(...configuredTargets) : sourceSeason + 1)
    : sourceSeason;
  if (!Number.isSafeInteger(targetSeason) || targetSeason < sourceSeason || targetSeason > sourceSeason + 1) {
    return { success: false, action: 'WORLD_NOT_READY', sourceSeason, targetSeason, reason: 'INVALID_TARGET_SEASON' };
  }
  if (targetSeason === sourceSeason + 1 && !nextSeasonPreparationPhases.includes(phase)) {
    return {
      success: false,
      action: 'WORLD_NOT_READY',
      sourceSeason,
      targetSeason,
      phase: phase || 'UNKNOWN',
      reason: 'TRANSITION_PHASE_NOT_READY',
      writesStarted: false,
    };
  }
  if (targetSeason === sourceSeason && config.worldReady === true) {
    return { success: true, action: 'NEXT_SEASON_READY', sourceSeason: Math.max(1, sourceSeason - 1), targetSeason, worldReady: true, alreadyPrepared: true };
  }

  let rollover: any = null;
  if (targetSeason === sourceSeason + 1) {
    const planSnap = await db.collection('league_season_rollovers_v1').doc(`S${targetSeason}`).get();
    const savedPlan = planSnap.exists ? planSnap.data() || {} : null;
    if (savedPlan?.mode !== 'recovery_carry_forward' &&
        validateRolloverPlan(savedPlan, sourceSeason, targetSeason).valid &&
        isRolloverPlanPublicationReady(savedPlan)) {
      rollover = { ready: true, alreadyPrepared: true, sourceSeason, targetSeason };
    } else {
      rollover = await prepareSeasonRollover(db, sourceSeason, targetSeason);
    }
    if (!rollover.ready) {
      return { success: false, action: 'WAITING_FOR_SEASON_RESULTS', sourceSeason, targetSeason, rollover };
    }
  }
  const world: any = await ensureSeasonCalendar(targetSeason > sourceSeason ? targetSeason : undefined);
  return {
    success: world.success === true && Number(world.seasonNumber) === targetSeason,
    action: world.prepared === true ? 'NEXT_SEASON_PREPARED' : 'WORLD_BUILDING',
    sourceSeason: targetSeason > sourceSeason ? sourceSeason : Math.max(1, sourceSeason - 1), targetSeason, rollover, world,
  };
}

/**
 * Compatibility alias for existing callers. It is intentionally build-only;
 * publication is available only through publishPreparedSeason().
 */
export const generateNextSeasonWorld = buildNextSeasonWorld;

/**
 * Build and publish the next season ahead of time; activate only when its
 * scheduled boundary has arrived.
 */
export async function activateNextSeason() {
  // Keep every entry point behind the same Cup-preparation, publication and
  // scheduled-activation gates. A direct build/publish/activate sequence here
  // could otherwise bypass the Pyramid Cup prerequisite or start early.
  return runSeasonOrchestrator();
}

/**
 * Explicit one-shot recovery for the disposable Season 1 test world.
 * Do not use for later seasons: their normal strict rollover path is preserved.
 */
export async function finishTestSeason1AndPrepareSeason2() {
  // This one-shot recovery exists only for the disposable local emulator.
  // Keep the guard inside the action as well as at any HTTP entry point so a
  // future caller cannot accidentally run it against shared staging/Production.
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';
  const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
  if (!/^(127[.]0[.]0[.]1|localhost):[0-9]+$/.test(emulatorHost) || projectId !== 'demo-forge-rivals') {
    return { success: false, action: 'LOCAL_EMULATOR_ONLY', reason: 'DISPOSABLE_SEASON_1_RECOVERY_REQUIRES_LOCAL_EMULATOR', writesStarted: false };
  }
  const db = getAdminDb();
  const configRef = db.collection('system_v1').doc('season_config');
  const initialSnap = await configRef.get();
  if (!initialSnap.exists) return { success: false, action: 'WORLD_NOT_READY', reason: 'SEASON_CONFIG_MISSING' };
  const initial = initialSnap.data() || {};
  const sourceSeason = Number(initial.activeSeasonNumber || 1);
  if (sourceSeason !== 1) {
    return { success: false, action: 'RECOVERY_NOT_APPLICABLE', reason: 'ACTIVE_SEASON_IS_NOT_1', activeSeason: sourceSeason, writesStarted: false };
  }
  if (initial.worldReady !== true) {
    return { success: false, action: 'WORLD_NOT_READY', reason: 'SEASON_1_WORLD_NOT_READY', writesStarted: false };
  }

  // Only table-stat reconciliation is waived. The rollover implementation still
  // requires all 15 tables, all 840 canonical fixtures, 56 fixtures per group,
  // eight unambiguous slots per group, and uses its normal lock/ledger/idempotency.
  const rollover = await prepareSeasonRollover(db, 1, 2, true);
  if (rollover?.ready !== true) {
    return { success: false, action: 'WAITING_FOR_SEASON_RESULTS', sourceSeason: 1, targetSeason: 2, rollover };
  }

  const transition = await db.runTransaction(async (tx: any) => {
    const fresh = await tx.get(configRef);
    if (!fresh.exists) return { success: false, reason: 'SEASON_CONFIG_MISSING' };
    const current = fresh.data() || {};
    if (Number(current.activeSeasonNumber || 1) !== 1) {
      return { success: false, reason: 'ACTIVE_SEASON_CHANGED', activeSeason: current.activeSeasonNumber };
    }
    if (current.worldReady !== true) return { success: false, reason: 'WORLD_NOT_READY' };
    tx.update(configRef, {
      phase: 'GENERATING_NEXT',
      nextSeasonNumber: 2,
      preparationTargetSeason: 2,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { success: true };
  });
  if (transition?.success !== true) {
    return { success: false, action: 'WORLD_NOT_READY', reason: transition?.reason || 'TRANSITION_GATE_FAILED', transition, rollover };
  }

  // Provision and publish via the existing canonical path. Publication remains
  // fenced; if preparation fails, the normal orchestrator can retry it.
  const build: any = await buildNextSeasonWorld();
  if (build?.success !== true || build?.world?.prepared !== true) {
    return { success: false, action: build?.action || 'WORLD_BUILDING', reason: 'SEASON_2_PREPARATION_INCOMPLETE', rollover, build };
  }
  const publication: any = await publishPreparedSeason();
  return {
    success: publication?.success === true,
    action: publication?.success === true ? 'SEASON_2_PUBLISHED' : 'SEASON_2_PUBLICATION_BLOCKED',
    sourceSeason: 1,
    targetSeason: 2,
    rollover,
    build,
    publication,
  };
}
