'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { calculatePlayerMarketValue, StaffRole, generateScoutedPlayer, generateStaffMember } from '@/app/lib/moba-data';
import { isFoundationSkill } from '@/game/foundation/skills';
import { readFoundationRoster } from '@/game/foundation/guards';
import {
  assertPlayerNotMarketLocked,
  buyMarketPlayerWithDb,
  promoteYouthPlayerWithDb,
  releaseOwnedPlayerWithDb,
  releaseYouthPlayerWithDb,
} from '@/app/lib/player-roster-transitions';

function err(e: any) { return e instanceof Error ? e.message : String(e || 'P2_ACTION_FAILED'); }
function money(n: any) { return Math.max(0, Math.floor(Number(n) || 0)); }

/** Rebuilds market values from authoritative player skills. */
export async function syncPlayerMarketValuesAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection('players_v14').doc(uid);
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const p = snap.data() || {};
      const players = Array.isArray(p.ownedPlayers) ? p.ownedPlayers : [];
      const youth = Array.isArray(p.youthAcademyPlayers) ? p.youthAcademyPlayers : [];
      const update = (x: any) => ({ ...x, marketValue: calculatePlayerMarketValue(x), price: calculatePlayerMarketValue(x) });
      t.update(ref, { ownedPlayers: players.map(update), youthAcademyPlayers: youth.map(update), updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true };
  } catch (e) { return { success: false, error: err(e) }; }
}

/** Buys an unbid standard transfer-market lot atomically. */
export async function buyMarketPlayerAction(idToken: string, marketId: string) {
  try {
    const { uid: buyerId } = await requireServerActor(idToken);
    return await buyMarketPlayerWithDb(getAdminDb(), buyerId, marketId);
  } catch (e) {
    return { success: false, error: err(e) };
  }
}

/** Completes a daily training session and awards XP/form/fatigue changes. */
export async function completeDailyTrainingAction(idToken: string, playerId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection('players_v14').doc(uid);
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref); if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const p = snap.data() || {};
      const players: any[] = readFoundationRoster(p.ownedPlayers ?? []);
      const youth = readFoundationRoster(p.youthAcademyPlayers ?? []);
      const i = players.findIndex(x => x.id === playerId);
      if (i < 0) throw new Error('UNIT_NOT_FOUND');
      if (youth.some(x => x.id === playerId)) throw new Error('PLAYER_OWNERSHIP_AMBIGUOUS');
      const player = players[i];
      assertPlayerNotMarketLocked(player);
      if (!player.dailyTrainingFinishTime || new Date(String(player.dailyTrainingFinishTime)).getTime() > Date.now()) throw new Error('TRAINING_NOT_FINISHED');
      const focus = String(player.dailyTrainingFocus || 'lastHitting');
      if (!isFoundationSkill(focus)) throw new Error('INVALID_TRAINING_FOCUS');
      const stats = { ...(player.proStats || {}) };
      const talents = { ...(player.proTalents || {}) };
      const old = Math.max(0, Number(stats[focus] || 0));
      const cap = Math.max(old, Number(talents[focus] || old));
      const gain = old < cap ? 1 : (Math.random() < 0.25 ? 1 : 0);
      stats[focus] = Math.min(100, old + gain);
      const xpStats = { ...(player.xpStats || {}), [focus]: Number((player.xpStats || {})[focus] || 0) + 100 };
      const overall = Math.round(Object.values(stats).reduce((a: number, v: any) => a + Number(v || 0), 0) / Math.max(1, Object.keys(stats).length));
      const next = { ...player, proStats: stats, xpStats, overallRating: Math.max(Number(player.overallRating || 0), overall), form: Math.min(100, Number(player.form || 0) + 2), fatigue: Math.max(0, Number(player.fatigue || 0) - 8), dailyTrainingFocus: null, dailyTrainingStartedAt: null, dailyTrainingFinishTime: null };
      next.marketValue = calculatePlayerMarketValue(next); next.price = next.marketValue;
      players[i] = next;
      t.update(ref, { ownedPlayers: players, updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true };
  } catch (e) { return { success: false, error: err(e) }; }
}

/** Promotes a youth player to the first team without any contract layer. */
export async function promoteYouthPlayerAction(idToken: string, playerId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    return await promoteYouthPlayerWithDb(getAdminDb(), uid, playerId);
  } catch (e) {
    return { success: false, error: err(e) };
  }
}

export async function releaseYouthPlayerAction(idToken: string, playerId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    return await releaseYouthPlayerWithDb(getAdminDb(), uid, playerId);
  } catch (e) {
    return { success: false, error: err(e) };
  }
}

export async function scoutYouthPlayerAction(idToken: string) {
  try { const { uid }=await requireServerActor(idToken); const db=getAdminDb(); const ref=db.collection('players_v14').doc(uid); return await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db); const s=await t.get(ref); if(!s.exists) throw new Error('PLAYER_NOT_FOUND'); const p=s.data()||{}; const cost=25000; if(money(p.credits)<cost) throw new Error('INSUFFICIENT_FUNDS'); const candidates=Array.isArray(p.scoutingCandidates)?p.scoutingCandidates:[]; const candidate=generateScoutedPlayer(candidates.length,Number(p.staff?.scout?.skills?.primary||10)); candidate.marketValue=calculatePlayerMarketValue(candidate); candidate.price=candidate.marketValue; const before=money(p.credits); const after=before-cost; t.update(ref,{credits:after,scoutingCandidates:[...candidates,candidate],updatedAt:FieldValue.serverTimestamp()}); const tx=db.collection('economy_transactions').doc(); t.set(tx,{userId:uid,amount:-cost,currency:'credits',type:'YOUTH_SCOUTING',referenceId:candidate.id,description:'Youth scouting',balanceBefore:before,balanceAfter:after,timestamp:FieldValue.serverTimestamp()}); return {success:true,candidate}; }); } catch(e){return {success:false,error:err(e)}}
}

export async function hireStaffAction(idToken: string, role: StaffRole) {
  try { const {uid}=await requireServerActor(idToken); const db=getAdminDb(); const ref=db.collection('players_v14').doc(uid); const allowed=['coach','analyst','scout','doctor','financier']; if(!allowed.includes(role)) throw new Error('INVALID_STAFF_ROLE'); await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);const s=await t.get(ref);if(!s.exists)throw new Error('PLAYER_NOT_FOUND');const p=s.data()||{};if(p.staff?.[role])throw new Error('STAFF_ROLE_OCCUPIED');const member=generateStaffMember(role);const cost=50000; const before=money(p.credits); if(before<cost)throw new Error('INSUFFICIENT_FUNDS');const after=before-cost;const staff={...(p.staff||{}),[role]:member};t.update(ref,{credits:after,staff,updatedAt:FieldValue.serverTimestamp()});const tx=db.collection('economy_transactions').doc();t.set(tx,{userId:uid,amount:-cost,currency:'credits',type:'STAFF_HIRE',referenceId:member.id,description:`Hire ${role}`,balanceBefore:before,balanceAfter:after,timestamp:FieldValue.serverTimestamp()});});return{success:true}; } catch(e){return{success:false,error:err(e)}}
}

export async function fireStaffAction(idToken: string, role: StaffRole) {
  try { const {uid}=await requireServerActor(idToken); const db=getAdminDb(); await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);const ref=db.collection('players_v14').doc(uid);const s=await t.get(ref);if(!s.exists)throw new Error('PLAYER_NOT_FOUND');const p=s.data()||{};if(!p.staff?.[role])throw new Error('STAFF_NOT_FOUND');t.update(ref,{staff:{...(p.staff||{}),[role]:null},updatedAt:FieldValue.serverTimestamp()});});return{success:true}; } catch(e){return{success:false,error:err(e)}}
}



const PLAYER_ACTION_COSTS = {
  fatigueCredits: 5000,
  fatigueCrystals: 5,
  formCredits: 10000,
  injuryCredits: 25000,
  injuryCrystals: 25,
} as const;

async function mutateOwnedPlayer(
  idToken: string,
  playerId: string,
  mutation: (player: any, manager: any) => { player?: any; manager?: any; result?: any }
) {
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const ref = db.collection('players_v14').doc(uid);
  return db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
    const snap = await t.get(ref);
    if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
    const manager = snap.data() || {};
    const players: any[] = [...readFoundationRoster(manager.ownedPlayers ?? [])];
    const youth = readFoundationRoster(manager.youthAcademyPlayers ?? []);
    const index = players.findIndex(x => x.id === playerId);
    if (index < 0) throw new Error('UNIT_NOT_OWNED');
    if (youth.some(x => x.id === playerId)) throw new Error('PLAYER_OWNERSHIP_AMBIGUOUS');
    assertPlayerNotMarketLocked(players[index]);
    const result = mutation(players[index], manager);
    if (result.player) players[index] = result.player;
    const managerUpdates = result.manager || {};
    for (const currency of ['credits', 'crystals'] as const) {
      if (Object.prototype.hasOwnProperty.call(managerUpdates, currency)) {
        const balanceBefore = money(manager[currency]);
        const balanceAfter = money(managerUpdates[currency]);
        const amount = balanceAfter - balanceBefore;
        if (amount !== 0) {
          const ledgerRef = db.collection('economy_transactions').doc();
          t.set(ledgerRef, {
            userId: uid,
            amount,
            currency,
            type: 'PLAYER_CARE_PURCHASE',
            referenceId: playerId,
            description: `Player care operation: ${currency}`,
            balanceBefore,
            balanceAfter,
            timestamp: FieldValue.serverTimestamp(),
          });
        }
      }
    }
    t.update(ref, { ...managerUpdates, ownedPlayers: players, updatedAt: FieldValue.serverTimestamp() });
    return result.result || { success: true };
  });
}

/** Restore one player's fatigue for credits. */
export async function recoverPlayerFatigueCreditsAction(idToken: string, playerId: string) {
  try {
    return await mutateOwnedPlayer(idToken, playerId, (player, manager) => {
      const balance = money(manager.credits);
      if (Number(player.fatigue ?? 100) >= 100) throw new Error('FATIGUE_ALREADY_FULL');
      if (balance < PLAYER_ACTION_COSTS.fatigueCredits) throw new Error('INSUFFICIENT_FUNDS');
      const next = { ...player, fatigue: 100 };
      next.marketValue = calculatePlayerMarketValue(next); next.price = next.marketValue;
      return { player: next, manager: { credits: balance - PLAYER_ACTION_COSTS.fatigueCredits }, result: { success: true, fatigue: 100 } };
    });
  } catch (e) { return { success: false, error: err(e) }; }
}

/** Restore one player's fatigue for crystals. */
export async function recoverPlayerFatigueCrystalsAction(idToken: string, playerId: string) {
  try {
    return await mutateOwnedPlayer(idToken, playerId, (player, manager) => {
      const balance = money(manager.crystals);
      if (Number(player.fatigue ?? 100) >= 100) throw new Error('FATIGUE_ALREADY_FULL');
      if (balance < PLAYER_ACTION_COSTS.fatigueCrystals) throw new Error('INSUFFICIENT_CRYSTALS');
      const next = { ...player, fatigue: 100 };
      next.marketValue = calculatePlayerMarketValue(next); next.price = next.marketValue;
      return { player: next, manager: { crystals: balance - PLAYER_ACTION_COSTS.fatigueCrystals }, result: { success: true, fatigue: 100 } };
    });
  } catch (e) { return { success: false, error: err(e) }; }
}

/** Raise one player's form by 15 points, capped at 100. */
export async function boostPlayerFormAction(idToken: string, playerId: string) {
  try {
    return await mutateOwnedPlayer(idToken, playerId, (player, manager) => {
      const balance = money(manager.credits);
      if (Number(player.form || 0) >= 100) throw new Error('FORM_ALREADY_MAX');
      if (balance < PLAYER_ACTION_COSTS.formCredits) throw new Error('INSUFFICIENT_FUNDS');
      const next = { ...player, form: Math.min(100, Number(player.form || 0) + 15) };
      next.marketValue = calculatePlayerMarketValue(next); next.price = next.marketValue;
      return { player: next, manager: { credits: balance - PLAYER_ACTION_COSTS.formCredits }, result: { success: true, form: next.form } };
    });
  } catch (e) { return { success: false, error: err(e) }; }
}

/** Instantly heals an injured player. */
export async function healPlayerAction(idToken: string, playerId: string) {
  try {
    return await mutateOwnedPlayer(idToken, playerId, (player, manager) => {
      if (!player.isInjured && !player.injuredUntil) throw new Error('PLAYER_NOT_INJURED');
      const balance = money(manager.credits);
      if (balance < PLAYER_ACTION_COSTS.injuryCredits) throw new Error('INSUFFICIENT_FUNDS');
      const next = { ...player, isInjured: false, injuredUntil: null };
      next.marketValue = calculatePlayerMarketValue(next); next.price = next.marketValue;
      return { player: next, manager: { credits: balance - PLAYER_ACTION_COSTS.injuryCredits }, result: { success: true, healed: true } };
    });
  } catch (e) { return { success: false, error: err(e) }; }
}

/** Permanently releases one owned player only when it is not reserved on the market. */
export async function releaseOwnedPlayerAction(idToken: string, playerId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    return await releaseOwnedPlayerWithDb(getAdminDb(), uid, playerId);
  } catch (e) {
    return { success: false, error: err(e) };
  }
}

export async function getP2ManagementSummaryAction(idToken: string) {
  try { const {uid}=await requireServerActor(idToken); const s=await getAdminDb().collection('players_v14').doc(uid).get(); if(!s.exists)throw new Error('PLAYER_NOT_FOUND'); const p=s.data()||{}; const players=Array.isArray(p.ownedPlayers)?p.ownedPlayers:[]; const youth=Array.isArray(p.youthAcademyPlayers)?p.youthAcademyPlayers:[]; const staff=Object.values(p.staff||{}).filter(Boolean) as any[]; return {success:true,playerCount:players.length,youthCount:youth.length,staffCount:staff.length,playerSalaries:players.reduce((a:any,x:any)=>a+money(x.salary),0),staffSalaries:staff.reduce((a:any,x:any)=>a+money(x.salary),0),rosterMarketValue:players.reduce((a:any,x:any)=>a+calculatePlayerMarketValue(x),0)}; } catch(e){return{success:false,error:err(e)}}
}
