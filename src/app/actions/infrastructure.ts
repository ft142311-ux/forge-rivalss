'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { ARENA_BASE_CAPACITY, getArenaExpansionQuote } from '@/app/lib/arena-expansion';
import {
  ALLOWED_CONSTRUCTION_IDS,
  getConstructionFinishMillis,
  getConstructionStartBlocker,
  getNextConstructionLevel,
  resolveConstructionFinalization,
  type ConstructionSection,
} from '@/app/lib/infrastructure-construction';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { applyInfrastructureCostDiscount } from '@/app/lib/infrastructure-effects';

const CONFIG: Record<ConstructionSection, { baseCost: number; baseHours: number }> = {
  arena: { baseCost: 15000, baseHours: 4 },
  hq: { baseCost: 25000, baseHours: 4 },
  bootcamp: { baseCost: 40000, baseHours: 4 },
  academy: { baseCost: 35000, baseHours: 4 },
  medical: { baseCost: 30000, baseHours: 4 },
};

function errorMessage(error: any) {
  return error instanceof Error ? error.message : String(error || 'CONSTRUCTION_FAILED');
}

export async function startConstructionAction(idToken: string, section: ConstructionSection, id: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    if (!CONFIG[section] || !ALLOWED_CONSTRUCTION_IDS[section]?.includes(id)) throw new Error('INVALID_CONSTRUCTION');

    const db = getAdminDb();
    const playerRef = db.collection('players_v14').doc(uid);

    await db.runTransaction(async (t) => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(playerRef);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const p = snap.data() || {};
      const sectionState = { ...(p[section] || {}) };
      const finishes = { ...(sectionState.constructionFinishes || {}) };
      const starts = { ...(sectionState.constructionStarts || {}) };

      // A due project must be finalized before another project can replace its target.
      const now = Date.now();
      const startBlocker = getConstructionStartBlocker(finishes, now);
      if (startBlocker) throw new Error(startBlocker);

      const nextLevel = getNextConstructionLevel(sectionState[id]);
      const grossCost = CONFIG[section].baseCost * nextLevel;
      const cost = applyInfrastructureCostDiscount(grossCost, p);
      const credits = Number(p.credits || 0);
      if (credits < cost) throw new Error('INSUFFICIENT_FUNDS');

      const startIso = new Date().toISOString();
      const finishIso = new Date(Date.now() + CONFIG[section].baseHours * nextLevel * 3600000).toISOString();
      const targets = { ...(sectionState.constructionTargets || {}) };
      const accelerated = { ...(sectionState.isAccelerated || {}) };

      starts[id] = startIso;
      finishes[id] = finishIso;
      targets[id] = nextLevel;
      accelerated[id] = false;

      sectionState.constructionStarts = starts;
      sectionState.constructionFinishes = finishes;
      sectionState.constructionTargets = targets;
      sectionState.isAccelerated = accelerated;

      t.update(playerRef, {
        credits: credits - cost,
        [section]: sectionState,
        updatedAt: FieldValue.serverTimestamp(),
      });

      const txRef = db.collection('economy_transactions').doc();
      t.set(txRef, {
        userId: uid,
        amount: -cost,
        currency: 'credits',
        type: 'INFRASTRUCTURE_CONSTRUCTION',
        referenceId: `${section}:${id}:L${nextLevel}`,
        description: `Construction ${section}/${id} level ${nextLevel}`,
        grossAmount: grossCost,
        discountAmount: grossCost - cost,
        balanceBefore: credits,
        balanceAfter: credits - cost,
        timestamp: FieldValue.serverTimestamp(),
      });
    });

    return { success: true };
  } catch (e) {
    return { success: false, error: errorMessage(e) };
  }
}

export async function startCapacityExpansionAction(idToken: string, seats: number) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const playerRef = db.collection('players_v14').doc(uid);

    await db.runTransaction(async (t) => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(playerRef);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const p = snap.data() || {};
      const arena = { ...(p.arena || {}) };
      const currentCapacity = Number(arena.capacity ?? ARENA_BASE_CAPACITY);
      const quote = getArenaExpansionQuote(seats, currentCapacity);
      const finishes = { ...(arena.constructionFinishes || {}) };
      const starts = { ...(arena.constructionStarts || {}) };
      const now = Date.now();

      const startBlocker = getConstructionStartBlocker(finishes, now);
      if (startBlocker) throw new Error(startBlocker);

      const credits = Number(p.credits ?? 0);
      if (!Number.isSafeInteger(credits) || credits < 0) throw new Error('INVALID_BALANCE');
      const cost = applyInfrastructureCostDiscount(quote.cost, p);
      if (credits < cost) throw new Error('INSUFFICIENT_FUNDS');

      const startIso = new Date(now).toISOString();
      const finishIso = new Date(now + quote.durationMs).toISOString();
      const targets = { ...(arena.constructionTargets || {}), capacity: quote.targetCapacity };
      const accelerated = { ...(arena.isAccelerated || {}), capacity: false };
      const details = { ...(arena.constructionDetails || {}), capacity: {
        seats: quote.seats,
        cost: quote.cost,
        durationHours: quote.durationHours,
        capacityBefore: currentCapacity,
        capacityAfter: quote.targetCapacity,
      } };

      starts.capacity = startIso;
      finishes.capacity = finishIso;
      arena.constructionStarts = starts;
      arena.constructionFinishes = finishes;
      arena.constructionTargets = targets;
      arena.isAccelerated = accelerated;
      arena.constructionDetails = details;

      t.update(playerRef, {
        credits: credits - cost,
        arena,
        updatedAt: FieldValue.serverTimestamp(),
      });

      const txRef = db.collection('economy_transactions').doc();
      t.set(txRef, {
        userId: uid,
        amount: -cost,
        currency: 'credits',
        type: 'ARENA_CAPACITY_EXPANSION',
        referenceId: `arena:capacity:+${quote.seats}:${quote.targetCapacity}`,
        description: `Arena capacity expansion by ${quote.seats} seats`,
        seats: quote.seats,
        capacityBefore: currentCapacity,
        capacityAfter: quote.targetCapacity,
        durationHours: quote.durationHours,
        grossAmount: quote.cost,
        discountAmount: quote.cost - cost,
        balanceBefore: credits,
        balanceAfter: credits - cost,
        timestamp: FieldValue.serverTimestamp(),
      });
    });

    return { success: true };
  } catch (e) {
    return { success: false, error: errorMessage(e) };
  }
}

export async function accelerateConstructionAction(idToken: string, section: string, id: string, multiplier: number) {
  try {
    const { uid } = await requireServerActor(idToken);
    const isArenaCapacity = section === 'arena' && id === 'capacity';
    if (!(section in CONFIG) || (!isArenaCapacity && !ALLOWED_CONSTRUCTION_IDS[section as ConstructionSection]?.includes(id))) {
      throw new Error('INVALID_ACCELERATION_TARGET');
    }
    const allowedMultiplierPrices: Record<number, number> = { 2: 100, 4: 250, 8: 600 };
    if (!Number.isFinite(multiplier) || !Object.prototype.hasOwnProperty.call(allowedMultiplierPrices, multiplier)) {
      throw new Error('INVALID_ACCELERATION');
    }
    const serverPrice = allowedMultiplierPrices[multiplier];
    const db = getAdminDb();
    const playerRef = db.collection('players_v14').doc(uid);

    await db.runTransaction(async (t) => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(playerRef);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const p = snap.data() || {};
      const sectionState = { ...(p[section] || {}) };
      const finish = sectionState.constructionFinishes?.[id];
      if (!finish) throw new Error('NO_ACTIVE_CONSTRUCTION');
      const now = Date.now();
      const resolution = resolveConstructionFinalization({
        section: section as ConstructionSection,
        id,
        finish,
        currentValue: sectionState[id],
        targetValue: sectionState.constructionTargets?.[id],
        nowMs: now,
      });
      if (resolution.due) throw new Error('CONSTRUCTION_COMPLETION_PENDING');
      const targetLevel = resolution.target;
      if (sectionState.isAccelerated?.[id]) throw new Error('CONSTRUCTION_ALREADY_ACCELERATED');

      const crystals = Number(p.crystals || 0);
      if (crystals < serverPrice) throw new Error('INSUFFICIENT_CRYSTALS');
      const remaining = getConstructionFinishMillis(finish) - now;
      const newFinish = new Date(now + Math.ceil(remaining / multiplier)).toISOString();

      sectionState.constructionFinishes = { ...(sectionState.constructionFinishes || {}), [id]: newFinish };
      sectionState.isAccelerated = { ...(sectionState.isAccelerated || {}), [id]: true };

      t.update(playerRef, { crystals: crystals - serverPrice, [section]: sectionState, updatedAt: FieldValue.serverTimestamp() });
      const txRef = db.collection('economy_transactions').doc();
      t.set(txRef, {
        userId: uid, amount: -serverPrice, currency: 'crystals', type: 'INFRASTRUCTURE_ACCELERATION',
        referenceId: `${section}:${id}:x${multiplier}`, description: `Acceleration x${multiplier}`,
        multiplier, price: serverPrice, targetLevel, balanceBefore: crystals, balanceAfter: crystals - serverPrice, timestamp: FieldValue.serverTimestamp()
      });
    });

    return { success: true };
  } catch (e) {
    return { success: false, error: errorMessage(e) };
  }
}

export async function finalizeConstructionsAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const playerRef = db.collection('players_v14').doc(uid);
    const now = Date.now();

    await db.runTransaction(async (t) => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(playerRef);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const p = snap.data() || {};
      const updates: Record<string, any> = { updatedAt: FieldValue.serverTimestamp() };

      for (const section of Object.keys(CONFIG) as ConstructionSection[]) {
        const state = { ...(p[section] || {}) };
        const finishes = { ...(state.constructionFinishes || {}) };
        const starts = { ...(state.constructionStarts || {}) };
        const targets = { ...(state.constructionTargets || {}) };
        const accelerated = { ...(state.isAccelerated || {}) };
        const details = { ...(state.constructionDetails || {}) };
        let changed = false;

        for (const [id, finish] of Object.entries(finishes)) {
          const resolution = resolveConstructionFinalization({
            section,
            id,
            finish,
            currentValue: state[id],
            targetValue: targets[id],
            nowMs: now,
          });
          if (!resolution.due) continue;
          state[id] = resolution.target;
          delete finishes[id]; delete starts[id]; delete targets[id]; delete accelerated[id]; delete details[id];
          changed = true;
        }

        if (changed) {
          state.constructionFinishes = finishes;
          state.constructionStarts = starts;
          state.constructionTargets = targets;
          state.isAccelerated = accelerated;
          state.constructionDetails = details;
          updates[section] = state;
        }
      }

      if (Object.keys(updates).length > 1) t.update(playerRef, updates);
    });

    return { success: true };
  } catch (e) {
    return { success: false, error: errorMessage(e) };
  }
}
