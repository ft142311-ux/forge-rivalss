'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import {
  applyPlayerCareToOwnedPlayers,
  isSamePlayerCareOperation,
  recoverAssignedSquadPlayers,
  refreshPlayerCareReceiptBalance,
} from '@/app/lib/player-care-utils';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { applyPlayerInjuryTreatmentToRosters } from '@/app/lib/player-injury-rules';
import { getInfrastructureEffects } from '@/app/lib/infrastructure-effects';
import { readManagerPlayerRosters } from '@/app/lib/player-roster-integrity';
import { assertPlayerNotMarketLocked } from '@/app/lib/player-roster-transitions';

type CareMode = 'energy' | 'form';
type Currency = 'credits' | 'crystals';

type CarePurchaseResult = {
  success: boolean;
  duplicate?: boolean;
  error?: string;
  [key: string]: any;
};

function safeNumber(value: unknown, fallback = 0): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readCurrencyBalance(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('INVALID_BALANCE');
  if (typeof value === 'string' && value.trim().length === 0) throw new Error('INVALID_BALANCE');
  const balance = Number(value);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error('INVALID_BALANCE');
  return balance;
}

function validOperationId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{12,100}$/.test(value);
}

async function commitCarePurchase(
  uid: string,
  operationId: string,
  currency: Currency,
  cost: number,
  description: string,
  operationType: string,
  targetId: string,
  mutate: (profile: Record<string, any>) => { profilePatch: Record<string, unknown>; result: Record<string, unknown> }
): Promise<CarePurchaseResult> {
  const db = getAdminDb();
  const profileRef = db.collection('players_v14').doc(uid);
  const ledgerRef = db.collection('economy_transactions').doc(`player_care_${uid}_${operationId}`);

  return db.runTransaction(async (tx) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const [profileSnap, ledgerSnap] = await Promise.all([tx.get(profileRef), tx.get(ledgerRef)]);
    if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
    if (ledgerSnap.exists) {
      const receipt = ledgerSnap.data() || {};
      if (!isSamePlayerCareOperation(receipt, {
        currency,
        amount: -cost,
        operationType,
        targetId,
      })) {
        throw new Error('IDEMPOTENCY_KEY_REUSED');
      }
      const profile = profileSnap.data() || {};
      return {
        ...refreshPlayerCareReceiptBalance(receipt.result, currency, profile[currency]),
        success: true,
        duplicate: true,
      };
    }

    const profile = profileSnap.data() || {};
    const balance = readCurrencyBalance(profile[currency]);
    if (balance < cost) throw new Error('INSUFFICIENT_FUNDS');

    const mutation = mutate(profile);
    const nextBalance = balance - cost;
    tx.update(profileRef, {
      ...mutation.profilePatch,
      [currency]: nextBalance,
      updatedAt: FieldValue.serverTimestamp(),
    });
    const result = { ...mutation.result, [currency]: nextBalance };
    tx.create(ledgerRef, {
      userId: uid,
      amount: -cost,
      currency,
      type: 'PLAYER_CARE',
      operationType,
      targetId,
      referenceId: operationId,
      description,
      balanceBefore: balance,
      balanceAfter: nextBalance,
      result,
      timestamp: FieldValue.serverTimestamp(),
    });
    return { success: true, duplicate: false, ...result };
  });
}

/** Restore one owned player's energy or improve their form. Costs and caps are server-authoritative. */
export async function purchasePlayerCareAction(
  idToken: string,
  playerId: string,
  mode: CareMode,
  operationId: string,
): Promise<CarePurchaseResult> {
  try {
    const { uid } = await requireServerActor(idToken);
    if (typeof playerId !== 'string' || playerId.length < 1 || playerId.length > 128) throw new Error('INVALID_PLAYER_ID');
    if (mode !== 'energy' && mode !== 'form') throw new Error('INVALID_CARE_MODE');
    if (!validOperationId(operationId)) throw new Error('INVALID_OPERATION_ID');

    const cost = mode === 'energy' ? 5_000 : 10_000;
    return await commitCarePurchase(
      uid,
      operationId,
      'credits',
      cost,
      mode === 'energy' ? 'Player energy recovery' : 'Player form boost',
      `PLAYER_CARE_${mode.toUpperCase()}`,
      playerId,
      (profile) => {
        const { ownedPlayers } = readManagerPlayerRosters(profile);
        const player = ownedPlayers.find((entry: any) => entry.id === playerId);
        if (!player) throw new Error('PLAYER_NOT_OWNED');
        assertPlayerNotMarketLocked(player);
        const mutation = applyPlayerCareToOwnedPlayers(
          ownedPlayers,
          playerId,
          mode,
          safeNumber(profile.managerSkills?.medical),
        );
        return {
          profilePatch: { ownedPlayers: mutation.updatedPlayers },
          result: { playerId, value: mutation.value, field: mutation.field },
        };
      }
    );
  } catch (error: any) {
    return { success: false, error: error?.message || 'PLAYER_CARE_FAILED' };
  }
}


/** Reduce one active injury through a paid, idempotent medical procedure. */
export async function treatPlayerInjuryAction(
  idToken: string,
  playerId: string,
  operationId: string,
): Promise<CarePurchaseResult> {
  try {
    const { uid } = await requireServerActor(idToken);
    if (typeof playerId !== 'string' || !playerId.trim() || playerId.length > 128) throw new Error('INVALID_PLAYER_ID');
    if (!validOperationId(operationId)) throw new Error('INVALID_OPERATION_ID');

    const cost = 25_000;
    return await commitCarePurchase(
      uid,
      operationId,
      'credits',
      cost,
      'Medical injury treatment',
      'PLAYER_INJURY_TREATMENT',
      playerId,
      (profile) => {
        const { ownedPlayers, youthAcademyPlayers } = readManagerPlayerRosters(profile);
        const player = ownedPlayers.find((entry: any) => entry.id === playerId)
          || youthAcademyPlayers.find((entry: any) => entry.id === playerId);
        if (!player) throw new Error('PLAYER_NOT_OWNED');
        assertPlayerNotMarketLocked(player, player.isYouth === true ? 'YOUTH_PLAYER_ON_MARKET' : 'PLAYER_ON_MARKET');
        const mutation = applyPlayerInjuryTreatmentToRosters(
          ownedPlayers,
          youthAcademyPlayers,
          playerId,
          Date.now(),
          safeNumber(getInfrastructureEffects(profile).healingSpeedMultiplier, 1),
        );
        return {
          profilePatch: {
            ownedPlayers: mutation.ownedPlayers,
            youthAcademyPlayers: mutation.youthAcademyPlayers,
          },
          result: {
            playerId,
            healed: mutation.healed,
            injuredUntil: mutation.injuredUntil,
            minutesSaved: mutation.minutesSaved,
          },
        };
      },
    );
  } catch (error: any) {
    return { success: false, error: error?.message || 'PLAYER_INJURY_TREATMENT_FAILED' };
  }
}

/** Restore all currently assigned squad players to 100 energy for a fixed fee. */
export async function recoverSquadEnergyAction(
  idToken: string,
  currency: Currency,
  operationId: string,
): Promise<CarePurchaseResult> {
  try {
    const { uid } = await requireServerActor(idToken);
    if (currency !== 'credits' && currency !== 'crystals') throw new Error('INVALID_CURRENCY');
    if (!validOperationId(operationId)) throw new Error('INVALID_OPERATION_ID');
    const cost = currency === 'credits' ? 75_000 : 150;

    return await commitCarePurchase(
      uid,
      operationId,
      currency,
      cost,
      currency === 'credits' ? 'Squad energy recovery' : 'Squad instant energy regeneration',
      'SQUAD_ENERGY_RECOVERY',
      'assigned-squad',
      (profile) => {
        const { ownedPlayers } = readManagerPlayerRosters(profile);
        const lineup = profile.lineup && typeof profile.lineup === 'object' && !Array.isArray(profile.lineup)
          ? profile.lineup
          : {};
        const assignedIds = new Set(
          Object.values(lineup).filter((id): id is string => typeof id === 'string' && id.length > 0),
        );
        for (const player of ownedPlayers) {
          if (assignedIds.has(player.id)) assertPlayerNotMarketLocked(player);
        }
        const mutation = recoverAssignedSquadPlayers(ownedPlayers, lineup);
        return {
          profilePatch: { ownedPlayers: mutation.updatedPlayers },
          result: { recoveredPlayers: mutation.recoveredPlayers },
        };
      }
    );
  } catch (error: any) {
    return { success: false, error: error?.message || 'SQUAD_RECOVERY_FAILED' };
  }
}
