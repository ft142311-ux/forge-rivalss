import { FieldValue } from 'firebase-admin/firestore';
import { assertStagingSeasonOneResetNotInProgress } from './staging-season-one-write-fence';
import { calculatePlayerMarketValue } from './moba-data';
import { readManagerPlayerRosters } from './player-roster-integrity';
import { timestampToMillis } from './timestamp-utils';
import {
  ageFromBirthDate,
  resolvePlayerBirthDate,
  PLAYER_AGE_SYSTEM_VERSION,
} from './player-lifecycle-utils';

const FATIGUE_RECOVERY_PER_DAY = 10;

function validateManagerId(uid: string): void {
  if (typeof uid !== 'string' || !uid.trim() || uid.length > 128 || uid.includes('/')) {
    throw new Error('INVALID_MANAGER_ID');
  }
}

/** Rebuild indicative market values without ever replacing malformed rosters with empty arrays. */
export async function syncPlayerMarketValuesWithDb(db: any, uid: string) {
  validateManagerId(uid);
  const profileRef = db.collection('players_v14').doc(uid);

  return db.runTransaction(async (tx: any) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const snap = await tx.get(profileRef);
    if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');

    const { ownedPlayers, youthAcademyPlayers } = readManagerPlayerRosters(snap.data() || {});
    const updateMarketValue = (player: any) => {
      const marketValue = calculatePlayerMarketValue(player);
      if (!Number.isSafeInteger(marketValue) || marketValue < 0) {
        throw new Error('PLAYER_MARKET_VALUE_INVALID');
      }
      return { ...player, marketValue, price: marketValue };
    };
    const nextOwnedPlayers = ownedPlayers.map(updateMarketValue);
    const nextYouthAcademyPlayers = youthAcademyPlayers.map(updateMarketValue);

    tx.update(profileRef, {
      ownedPlayers: nextOwnedPlayers,
      youthAcademyPlayers: nextYouthAcademyPlayers,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { success: true };
  });
}

/** Advance player ages and passive fatigue recovery only from validated canonical rosters. */
export async function syncPlayerLifecycleWithDb(db: any, uid: string, nowMs = Date.now()) {
  validateManagerId(uid);
  if (!Number.isSafeInteger(nowMs) || nowMs <= 0) throw new Error('INVALID_PLAYER_LIFECYCLE_TIME');
  const profileRef = db.collection('players_v14').doc(uid);
  const nowIso = new Date(nowMs).toISOString();

  return db.runTransaction(async (tx: any) => {
    await assertStagingSeasonOneResetNotInProgress(tx, db);
    const snap = await tx.get(profileRef);
    if (!snap.exists) return { success: false, error: 'PLAYER_NOT_FOUND' };

    const { ownedPlayers } = readManagerPlayerRosters(snap.data() || {});
    let changed = false;
    let recovered = false;

    const updatedPlayers = ownedPlayers.map((player: any) => {
      const rawAge = Number(player.age);
      const legacyAge = Number(player.baseAge);
      const currentAge = (Number.isFinite(rawAge) && rawAge > 0)
        ? rawAge
        : ((Number.isFinite(legacyAge) && legacyAge > 0) ? legacyAge : (player.isYouth ? 15 : 18));
      const needsMigration = Number(player.ageSystemVersion ?? 0) !== PLAYER_AGE_SYSTEM_VERSION;
      const birthDate = resolvePlayerBirthDate(player, currentAge, nowMs, needsMigration);
      const age = ageFromBirthDate(birthDate, nowMs);
      const lastFatigueAt = timestampToMillis(player.lastFatigueAt || player.hiredAt || nowIso) || nowMs;
      const elapsedDays = Math.max(0, (nowMs - lastFatigueAt) / (24 * 60 * 60 * 1000));
      const recovery = Math.floor(elapsedDays * FATIGUE_RECOVERY_PER_DAY);
      const rawFatigue = Number(player.fatigue);
      const currentFatigue = (Number.isFinite(rawFatigue) && rawFatigue >= 0)
        ? Math.max(0, Math.min(100, rawFatigue))
        : 100;
      const nextFatigue = Math.min(100, currentFatigue + recovery);
      if (
        needsMigration ||
        birthDate !== player.birthDate ||
        !player.birthDate ||
        player.ageDisplay !== age.display ||
        Math.abs(Number(player.age ?? -1) - age.numeric) >= 0.001 ||
        nextFatigue !== currentFatigue
      ) changed = true;
      if (nextFatigue !== currentFatigue) recovered = true;
      return {
        ...player,
        birthDate,
        age: age.numeric,
        ageDisplay: age.display,
        ageSystemVersion: PLAYER_AGE_SYSTEM_VERSION,
        fatigue: nextFatigue,
        lastFatigueAt: recovery > 0 ? nowIso : (player.lastFatigueAt || nowIso),
      };
    });

    if (changed) {
      tx.update(profileRef, {
        ownedPlayers: updatedPlayers,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    return { success: true, changed, recovered, players: updatedPlayers };
  });
}
