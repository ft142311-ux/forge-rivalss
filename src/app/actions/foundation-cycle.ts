'use server';

import { FieldPath, FieldValue, type Firestore, type Transaction, type DocumentReference } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { assertCronSecret } from '@/lib/server-cron-auth';
import { getFoundationManagerRef } from './foundation-manager-ref';
import { FOUNDATION_COLLECTIONS, DEFAULT_TACTICS } from '@/game/foundation/config';
import { calculateDailyPlayerSalary, resolveFoundationPlayerSalary, salaryPeriodKey } from '@/game/foundation/economy';
import { calculateMarketValue } from '@/game/foundation/player-system';
import { deterministicDailyEvent } from '@/game/foundation/events';
import { clamp } from '@/game/foundation/player-system';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { readFoundationNonNegativeInteger, readFoundationRoster, readFoundationStaff, readFoundationStaffSalary } from '@/game/foundation/guards';
import { assertFoundationDailyEventRecord, assertFoundationDailyPayrollLedger } from '@/game/foundation/daily-cycle-integrity';
import { resolveYouthCareerRetention } from '@/app/lib/youth-career-rules';

const CYCLE_VERSION = 1;
const STAFF_SALARY_SHARE = 1;

function moscowDateKey(now = new Date()) { return salaryPeriodKey(now); }

function normalizePlayers(players: any[]) {
  return players.map((player: any) => {
    const role = player.currentRole || player.role || 'Support';
    const normalized = {
      ...player,
      currentRole: role,
      form: clamp(Number(player.form ?? 100)),
      fatigue: clamp(Number(player.fatigue ?? 100)),
      tilt: clamp(Number(player.tilt ?? 0)),
      proStats: { ...(player.proStats || {}) },
      proTalents: { ...(player.proTalents || {}) },
      trainingProgress: { ...(player.trainingProgress || {}) },
      skillCaps: { ...(player.skillCaps || {}) },
      skillInclinations: { ...(player.skillInclinations || {}) },
      trainingPropensity: Number.isFinite(Number(player.trainingPropensity)) ? Number(player.trainingPropensity) : 50,
      physical: Number.isFinite(Number(player.physical)) ? Number(player.physical) : 50,
      resilience: Number.isFinite(Number(player.resilience)) ? Number(player.resilience) : 50,
    };
    normalized.salary = resolveFoundationPlayerSalary(normalized as any);
    normalized.marketValue = calculateMarketValue(normalized);
    normalized.price = normalized.marketValue;
    return normalized;
  });
}

async function processManager(db: Firestore, ref: DocumentReference, now: Date) {
  const periodKey = moscowDateKey(now);
  return db.runTransaction(async (t: Transaction) => {
    await assertStagingSeasonOneResetNotInProgress(t, db);
    const snap = await t.get(ref);
    if (!snap.exists) return { processed: false };
    const data = snap.data() || {};
    const cycleRef = db.collection(FOUNDATION_COLLECTIONS.cycles).doc(`${ref.id}_${periodKey}`);
    const eventRef = db.collection(FOUNDATION_COLLECTIONS.events).doc(`${ref.id}_${periodKey}`);
    const txRef = db.collection(FOUNDATION_COLLECTIONS.economy).doc(`foundation_salary_${ref.id}_${periodKey}`);
    const [cycleSnap, eventSnap, txSnap] = await Promise.all([
      t.get(cycleRef),
      t.get(eventRef),
      t.get(txRef),
    ]);

    // Validate persisted event state even when the event was created before
    // the delayed cron. A partially resolved event must never be applied again.
    const existingEventRecord = eventSnap.exists
      ? assertFoundationDailyEventRecord(eventSnap.data() || {}, ref.id, periodKey)
      : null;

    // The marker and its receipt are committed atomically. If only one exists,
    // or their financial snapshots disagree, do not silently treat the day as
    // complete and do not debit the manager a second time.
    if (cycleSnap.exists || txSnap.exists) {
      if (!cycleSnap.exists || !txSnap.exists) {
        throw new Error('FOUNDATION_PAYROLL_LEDGER_MISMATCH');
      }
      const cycleRecord = cycleSnap.data() || {};
      const payrollRecord = txSnap.data() || {};
      assertFoundationDailyPayrollLedger(cycleRecord, payrollRecord, ref.id, periodKey);
      if (
        typeof cycleRecord.eventId === 'string' &&
        cycleRecord.eventId.length > 0 &&
        (!existingEventRecord || existingEventRecord.event.id !== cycleRecord.eventId)
      ) {
        throw new Error('FOUNDATION_DAILY_EVENT_LEDGER_MISMATCH');
      }
      return { processed: false };
    }

    const youthRetention = resolveYouthCareerRetention(data, ref.id, periodKey, now.getTime());
    const players = normalizePlayers(readFoundationRoster(data.ownedPlayers));
    const grossPlayerSalary = calculateDailyPlayerSalary(players);
    const staff = readFoundationStaff(data.staff);
    const staffSalary = Object.values(staff).reduce((sum: number, member: any) => {
      if (!member) return sum;
      const salary = readFoundationStaffSalary(member.salary);
      const next = sum + salary;
      if (!Number.isSafeInteger(next)) throw new Error('FOUNDATION_SALARY_INVALID');
      return next;
    }, 0) * STAFF_SALARY_SHARE;
    const totalDue = grossPlayerSalary + staffSalary;
    if (!Number.isSafeInteger(totalDue) || totalDue < 0) throw new Error('FOUNDATION_SALARY_INVALID');
    const before = readFoundationNonNegativeInteger(data.credits, 'FOUNDATION_BALANCE_INVALID');
    const crystals = readFoundationNonNegativeInteger(data.crystals, 'FOUNDATION_BALANCE_INVALID');
    const paid = Math.min(before, totalDue);
    const unpaid = totalDue - paid;
    const generatedEvent = deterministicDailyEvent({ ...data, id: ref.id, ownedPlayers: players, credits: before, crystals }, periodKey);
    // Prefer the persisted event: a player may have resolved it before a
    // delayed cron retry. The cycle records its ID but never reopens it.
    const event = existingEventRecord?.event || generatedEvent;
    const eventPlayers = players;

    const updates: any = {
      ownedPlayers: eventPlayers,
      youthAcademyPlayers: youthRetention.remaining,
      youthAcademyDepartureHistory: youthRetention.departureHistory,
      credits: before - paid,
      foundationVersion: CYCLE_VERSION,
      foundationCycle: {
        lastProcessedDate: periodKey,
        playerSalary: grossPlayerSalary,
        staffSalary,
        amountDue: totalDue,
        paid,
        unpaid,
        eventId: event?.id || null,
        processedAt: now.toISOString(),
      },
      fans: data.fans || { mood: 50, communitySize: 1000, attendanceLast3: [], attendance: 0 },
      tactics: { ...DEFAULT_TACTICS, ...(data.tactics || {}), direction: ['easy','mid','hard'].includes(String(data.tactics?.direction)) ? data.tactics.direction : DEFAULT_TACTICS.direction },
      updatedAt: FieldValue.serverTimestamp(),
    };
    t.update(ref, updates);
    // Create-only markers make a partially missing cycle marker or receipt
    // fail closed instead of overwriting a prior payroll transaction.
    t.create(cycleRef, { userId: ref.id, date: periodKey, paid, unpaid, playerSalary: grossPlayerSalary, staffSalary, amountDue: totalDue, eventId: event?.id || null, youthDepartures: youthRetention.departures.length, createdAt: FieldValue.serverTimestamp() });
    t.create(txRef, {
      userId: ref.id,
      amount: -paid,
      currency: 'credits',
      type: 'DAILY_SALARY',
      description: 'Daily player and staff salary at 00:00 MSK',
      playerSalary: grossPlayerSalary,
      staffSalary,
      amountDue: totalDue,
      paid,
      unpaid,
      periodKey,
      eventId: event?.id || null,
      youthDepartures: youthRetention.departures.length,
      balanceBefore: before,
      balanceAfter: before - paid,
      timestamp: FieldValue.serverTimestamp(),
    });
    if (event && !eventSnap.exists) {
      t.create(eventRef, { userId: ref.id, date: periodKey, event, applied: false, resolvedAt: null, createdAt: FieldValue.serverTimestamp() });
    }
    return { processed: true, paid, unpaid, playerSalary: grossPlayerSalary, staffSalary, youthDepartures: youthRetention.departures.length, eventId: event?.id || null };
  });
}

export async function runFoundationDailyCycle(cronSecret: string) {
  assertCronSecret(cronSecret);
  const db = getAdminDb();
  const now = new Date();
  const resetConfigSnap = await db.collection('system_v1').doc('season_config').get();
  const resetConfig = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
  if (resetConfig.stagingSeasonOneResetInProgress === true || resetConfig.stagingFreshSeasonOneReset === true) {
    return {
      success: false,
      error: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS',
      date: moscowDateKey(now),
      scanned: 0,
      pages: 0,
      processed: 0,
      paid: 0,
      unpaid: 0,
      failed: 0,
      errors: [],
      version: CYCLE_VERSION,
    };
  }
  const managers = db.collection(FOUNDATION_COLLECTIONS.managers);
  const pageSize = 200;
  let cursor: any = null;
  let scanned = 0;
  let pages = 0;
  let processed = 0;
  let paid = 0;
  let unpaid = 0;
  let youthDepartures = 0;
  const errors: Array<{ managerId: string; error: string }> = [];
  let resetBlocked = false;

  // Stable document-ID pagination prevents managers after the first 500 from
  // being silently skipped. Each manager transaction remains independently
  // idempotent through the existing per-date cycle document.
  while (true) {
    let query = managers.orderBy(FieldPath.documentId()).limit(pageSize);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.empty) break;
    pages++;
    scanned += page.size;

    for (const doc of page.docs) {
      try {
        const result = await processManager(db, doc.ref, now);
        if (result.processed) {
          processed++;
          paid += result.paid || 0;
          unpaid += result.unpaid || 0;
          youthDepartures += result.youthDepartures || 0;
        }
      } catch (error: any) {
        const message = String(error?.message || 'FOUNDATION_MANAGER_CYCLE_FAILED');
        if (message === 'STAGING_SEASON_ONE_RESET_IN_PROGRESS') {
          resetBlocked = true;
          break;
        }
        errors.push({ managerId: doc.id, error: message.slice(0, 240) });
        console.warn(`[FOUNDATION] cycle failed for ${doc.id}`, error);
      }
    }
    if (resetBlocked) break;
    cursor = page.docs[page.docs.length - 1];
    if (page.size < pageSize) break;
  }

  return {
    success: errors.length === 0 && !resetBlocked,
    error: resetBlocked ? 'STAGING_SEASON_ONE_RESET_IN_PROGRESS' : undefined,
    date: moscowDateKey(now),
    scanned,
    pages,
    processed,
    paid,
    unpaid,
    youthDepartures,
    failed: errors.length,
    errors: errors.slice(0, 50),
    version: CYCLE_VERSION,
  };
}

export async function syncFoundationForManager(idToken: string) {
  const { requireServerActor } = await import('@/lib/server-auth');
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const ref = getFoundationManagerRef(db, uid);
  return db.runTransaction(async (t: Transaction) => {
    await assertStagingSeasonOneResetNotInProgress(t, db);
    const snap = await t.get(ref);
    if (!snap.exists) return { success: false, error: 'PLAYER_NOT_FOUND' };
    const data = snap.data() || {};
    const players = normalizePlayers(readFoundationRoster(data.ownedPlayers));
    t.update(ref, {
      ownedPlayers: players,
      foundationVersion: CYCLE_VERSION,
      tactics: { ...DEFAULT_TACTICS, ...(data.tactics || {}) },
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { success: true, migrated: true };
  });
}
