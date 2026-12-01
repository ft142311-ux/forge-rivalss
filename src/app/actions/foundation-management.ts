'use server';

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { getFoundationManagerRef } from './foundation-manager-ref';
import { applyTraining, readFoundationDailyTrainingBonus } from '@/game/foundation/training';
import { salaryPeriodKey } from '@/game/foundation/economy';
import { calculateTeamSynergy } from '@/game/foundation/synergy';
import { associationExperienceGain, validateSingleAssociation, qualifiesForAssociationCup } from '@/game/foundation/associations';
import { getTournamentRuleSet, canRegisterTournament, canStartTournament, normalizeTournamentParticipantIds, normalizeTournamentParticipantGenerationMap, isTournamentParticipantGenerationCurrent, buildOlympicPairs } from '@/game/foundation/tournaments';
import { FOUNDATION_COLLECTIONS } from '@/game/foundation/config';
import { deterministicDailyEvent } from '@/game/foundation/events';
import { isFoundationSkill } from '@/game/foundation/skills';
import { resolveTrainingFinishTimeMs } from '@/app/lib/player-training-guards';
import { resolveClubGeneration } from '@/app/lib/club-generation';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { readFoundationNonNegativeInteger, readFoundationRoster, readFoundationStaff } from '@/game/foundation/guards';
import { assertFoundationDailyEventRecord } from '@/game/foundation/daily-cycle-integrity';
import type { FoundationRole } from '@/game/foundation/types';

function errorOf(e: any) { return e?.message || 'FOUNDATION_ACTION_FAILED'; }

function requireFoundationTournamentGeneration(managerData: any): number {
  const generationMs = resolveClubGeneration(managerData?.createdAt);
  if (generationMs === null) throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_UNVERIFIABLE');
  return generationMs;
}

function assertFoundationTournamentGeneration(expected: unknown, managerData: any) {
  const currentGenerationMs = resolveClubGeneration(managerData?.createdAt);
  if (currentGenerationMs === null) throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_UNVERIFIABLE');
  if (!isTournamentParticipantGenerationCurrent(expected, currentGenerationMs)) {
    throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_CHANGED');
  }
}

export async function setFoundationTrainingFocusAction(idToken: string, playerId: string, skill: string | null) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = getFoundationManagerRef(db, uid);
    if (skill !== null && !isFoundationSkill(skill)) throw new Error('INVALID_TRAINING_SKILL');
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      const players = [...readFoundationRoster(data.ownedPlayers)];
      const idx = players.findIndex((p: any) => String(p.id) === String(playerId));
      if (idx < 0) throw new Error('UNIT_NOT_FOUND');
      const p = players[idx] || {};
      players[idx] = {
        ...p, trainingFocus: skill, dailyTrainingFocus: skill,
        trainingProgress: p.trainingProgress || {}, skillCaps: p.skillCaps || {}, skillInclinations: p.skillInclinations || {},
        trainingPropensity: Number.isFinite(Number(p.trainingPropensity)) ? Number(p.trainingPropensity) : 50,
        physical: Number.isFinite(Number(p.physical)) ? Number(p.physical) : 50,
        resilience: Number.isFinite(Number(p.resilience)) ? Number(p.resilience) : 50,
      };
      t.update(ref, { ownedPlayers: players, updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function completePlayerTrainingAction(idToken: string, playerId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    return await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const ref = getFoundationManagerRef(db, uid);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      const players: any[] = [...readFoundationRoster(data.ownedPlayers)];
      const index = players.findIndex(p => p.id === playerId);
      if (index < 0) throw new Error('UNIT_NOT_FOUND');
      const player = players[index];
      const finishAtMs = resolveTrainingFinishTimeMs(player.dailyTrainingFinishTime);
      if (finishAtMs === null) throw new Error('TRAINING_FINISH_TIME_INVALID');
      if (finishAtMs > Date.now()) throw new Error('TRAINING_NOT_READY');
      const focus = player.dailyTrainingFocus || player.trainingFocus;
      if (!focus) throw new Error('TRAINING_FOCUS_MISSING');
      if (!isFoundationSkill(focus)) throw new Error('INVALID_TRAINING_SKILL');
      const staff = readFoundationStaff(data.staff);
      const staffBonus = staff.coach ? 1.08 : 1;
      const periodKey = salaryPeriodKey();
      const eventBonus = readFoundationDailyTrainingBonus(player, periodKey);
      const trainingMinutes = Math.round(90 * staffBonus * (1 + eventBonus));
      const result = applyTraining(player, focus, trainingMinutes);
      players[index] = {
        ...result.player,
        dailyTrainingBonus: 0,
        dailyTrainingBonusDate: periodKey,
        dailyTrainingFinishTime: null,
        lastTrainingCompletedAt: new Date().toISOString(),
      };
      const synergy = calculateTeamSynergy(players.filter(p => Object.values(data.lineup || {}).includes(p.id)).slice(0, 5));
      t.update(ref, { ownedPlayers: players, teamSynergy: synergy, updatedAt: FieldValue.serverTimestamp() });
      return { success: true, result: result.result, teamSynergy: synergy };
    });
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function recalculateTeamSynergyAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = getFoundationManagerRef(db, uid);
    return await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      const lineup = data.lineup || {};
      const players = readFoundationRoster(data.ownedPlayers).filter((p: any) => Object.values(lineup).includes(p.id)).slice(0, 5);
      const synergy = calculateTeamSynergy(players);
      t.update(ref, { teamSynergy: synergy, updatedAt: FieldValue.serverTimestamp() });
      return { success: true, synergy };
    });
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

/**
 * Deprecated compatibility endpoint.
 *
 * Match outcomes and attendance are authoritative match-engine data. A client
 * must never be able to submit a boolean win/loss or stadium capacity to grant
 * fan growth. Official match settlement owns this update; this legacy action
 * intentionally fails closed until it can resolve a verified finished fixture.
 */
export async function updateFansAfterOfficialHomeMatchAction(idToken: string, _won: boolean, _capacity = 10000) {
  try {
    await requireServerActor(idToken);
    throw new Error('OFFICIAL_MATCH_RESULT_REQUIRED');
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function createFoundationTournamentAction(idToken: string, ruleId: string, name?: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const rule = getTournamentRuleSet(ruleId);
    if (name !== undefined && typeof name !== 'string') throw new Error('INVALID_TOURNAMENT_NAME');
    const tournamentName = typeof name === 'string' ? name.trim() : '';
    if (tournamentName.length > 80) throw new Error('INVALID_TOURNAMENT_NAME');
    const db = getAdminDb();
    const managerRef = getFoundationManagerRef(db, uid);
    const ref = db.collection(FOUNDATION_COLLECTIONS.tournaments).doc();
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const manager = await t.get(managerRef);
      if (!manager.exists) throw new Error('PLAYER_NOT_FOUND');
      const managerData = manager.data() || {};
      const creatorGenerationMs = requireFoundationTournamentGeneration(managerData);
      const associationId = managerData.associationId || null;
      if (rule.id === 'association-cup' || rule.id === 'open-olympic') {
        if (!associationId) throw new Error('NO_ASSOCIATION');
        const assocRef = db.collection(FOUNDATION_COLLECTIONS.associations).doc(associationId);
        const assoc = await t.get(assocRef);
        if (!assoc.exists) throw new Error('ASSOCIATION_NOT_FOUND');
        const assocData = assoc.data() || {};
        if (rule.id === 'association-cup' && !qualifiesForAssociationCup(Array.isArray(assocData.memberIds) ? assocData.memberIds.length : 0)) throw new Error('ASSOCIATION_CUP_MIN_25');
        if (rule.id === 'open-olympic' && assocData.ownerId && assocData.ownerId !== uid) throw new Error('ASSOCIATION_LEADER_ONLY');
      }
      t.create(ref, { id: ref.id, name: tournamentName || rule.name, ruleId: rule.id, rule, status: 'registration', participants: [uid], participantClubCreatedAtMs: { [uid]: creatorGenerationMs }, associationId, createdBy: uid, createdAt: FieldValue.serverTimestamp() });
    });
    return { success: true, tournamentId: ref.id };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function registerFoundationTournamentAction(idToken: string, tournamentId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection(FOUNDATION_COLLECTIONS.tournaments).doc(tournamentId);
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const managerRef = getFoundationManagerRef(db, uid);
      const [snap, manager] = await Promise.all([t.get(ref), t.get(managerRef)]);
      if (!snap.exists) throw new Error('TOURNAMENT_NOT_FOUND');
      if (!manager.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      if (data.status !== 'registration') throw new Error('TOURNAMENT_NOT_OPEN');
      const managerData = manager.data() || {};
      if (data.associationId && managerData.associationId !== data.associationId) throw new Error('ASSOCIATION_MISMATCH');
      const currentGenerationMs = requireFoundationTournamentGeneration(managerData);
      const participants = normalizeTournamentParticipantIds(data.participants);
      const participantGenerations = normalizeTournamentParticipantGenerationMap(data.participantClubCreatedAtMs, participants);
      if (participants.includes(uid)) {
        assertFoundationTournamentGeneration(participantGenerations[uid], managerData);
        return;
      }
      const rule = getTournamentRuleSet(data.ruleId);
      if (data.rule !== undefined && data.rule !== null &&
          (!data.rule || typeof data.rule !== 'object' || Array.isArray(data.rule) || data.rule.id !== rule.id)) {
        throw new Error('TOURNAMENT_RULE_SNAPSHOT_INVALID');
      }
      if (!canRegisterTournament(rule, participants.length + 1)) throw new Error('TOURNAMENT_FULL');
      t.update(ref, { participants: [...participants, uid], participantClubCreatedAtMs: { ...participantGenerations, [uid]: currentGenerationMs }, updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function recordFoundationTournamentResultAction(idToken: string, tournamentId: string, matchId: string, winnerId: string, loserId: string, winnerPoints = 1, loserPoints = 0) {
  try {
    const { uid } = await requireServerActor(idToken);
    const ids = [tournamentId, matchId, winnerId, loserId];
    if (ids.some(value => typeof value !== 'string' || !value.trim() || value.length > 128)) {
      throw new Error('INVALID_TOURNAMENT_RESULT_ID');
    }
    if (winnerId === loserId) throw new Error('INVALID_TOURNAMENT_RESULT_PARTICIPANTS');
    const homePoints = Number(winnerPoints);
    const awayPoints = Number(loserPoints);
    if (!Number.isSafeInteger(homePoints) || !Number.isSafeInteger(awayPoints) ||
        homePoints < 0 || awayPoints < 0 || homePoints > 100 || awayPoints > 100 ||
        homePoints <= awayPoints) {
      throw new Error('INVALID_TOURNAMENT_RESULT_SCORE');
    }

    const db = getAdminDb();
    const tournamentRef = db.collection(FOUNDATION_COLLECTIONS.tournaments).doc(tournamentId);
    const matchRef = db.collection(FOUNDATION_COLLECTIONS.tournamentMatches).doc(matchId);
    const result = await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const [tournament, match] = await Promise.all([t.get(tournamentRef), t.get(matchRef)]);
      if (!tournament.exists) throw new Error('TOURNAMENT_NOT_FOUND');
      if (!match.exists) throw new Error('TOURNAMENT_MATCH_NOT_FOUND');
      const data = tournament.data() || {};
      if (data.status !== 'active') throw new Error('TOURNAMENT_NOT_ACTIVE');
      const participants = normalizeTournamentParticipantIds(data.participants);
      if (!participants.includes(winnerId) || !participants.includes(loserId)) {
        throw new Error('RESULT_PARTICIPANTS_NOT_IN_TOURNAMENT');
      }
      const fixture = match.data() || {};
      if (String(fixture.tournamentId || '') !== tournamentId) throw new Error('TOURNAMENT_MATCH_MISMATCH');
      if (fixture.status === 'bye' || fixture.homeId === 'BYE' || fixture.awayId === 'BYE' ||
          ![fixture.homeId, fixture.awayId].includes(winnerId) ||
          ![fixture.homeId, fixture.awayId].includes(loserId)) {
        throw new Error('RESULT_PARTICIPANTS_MISMATCH');
      }
      if (uid !== winnerId && uid !== loserId && data.createdBy !== uid) {
        throw new Error('MATCH_RESULT_ACCESS_DENIED');
      }
      const participantGenerations = normalizeTournamentParticipantGenerationMap(data.participantClubCreatedAtMs, participants);
      const generationCheckIds = new Set([winnerId, loserId]);
      if (data.createdBy === uid) generationCheckIds.add(uid);
      const generationIds = [...generationCheckIds];
      const generationProfiles = await Promise.all(generationIds.map(id => t.get(getFoundationManagerRef(db, id))));
      for (let index = 0; index < generationIds.length; index += 1) {
        const profile = generationProfiles[index];
        if (!profile.exists) throw new Error('TOURNAMENT_PARTICIPANT_NOT_FOUND');
        assertFoundationTournamentGeneration(participantGenerations[generationIds[index]], profile.data() || {});
      }
      if (fixture.status === 'finished' || fixture.resolvedAt) {
        if (fixture.winnerId === winnerId && fixture.loserId === loserId &&
            Number(fixture.winnerPoints) === homePoints && Number(fixture.loserPoints) === awayPoints) {
          return { alreadyResolved: true };
        }
        throw new Error('TOURNAMENT_MATCH_ALREADY_RESOLVED');
      }
      if (fixture.status !== 'scheduled') throw new Error('TOURNAMENT_MATCH_NOT_SCHEDULED');
      t.update(matchRef, {
        winnerId,
        loserId,
        winnerPoints: homePoints,
        loserPoints: awayPoints,
        status: 'finished',
        resolvedBy: uid,
        resolvedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      t.update(tournamentRef, { lastMatchId: matchId, updatedAt: FieldValue.serverTimestamp() });
      return { alreadyResolved: false };
    });
    return { success: true, ...result };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function joinAssociationFoundationAction(idToken: string, associationId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = getFoundationManagerRef(db, uid);
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      if (!validateSingleAssociation(data.associationId, associationId)) throw new Error('ALREADY_IN_ASSOCIATION');
      const associationRef = db.collection(FOUNDATION_COLLECTIONS.associations).doc(associationId);
      const assoc = await t.get(associationRef);
      if (!assoc.exists) throw new Error('ASSOCIATION_NOT_FOUND');
      const a = assoc.data() || {};
      const members = Array.isArray(a.memberIds) ? a.memberIds : [];
      if (!members.includes(uid)) members.push(uid);
      t.update(ref, { associationId, updatedAt: FieldValue.serverTimestamp() });
      t.update(associationRef, { memberIds: members, updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true, experienceGain: associationExperienceGain(false, false) };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

/** Server-authoritative role assignment. It never changes the player's base OVR. */
const FOUNDATION_ROLES = new Set<FoundationRole>(['Carry', 'Midlaner', 'Tank', 'Jungler', 'Support']);
const STARTER_SLOT_ROLES: Record<string, FoundationRole> = {
  carry: 'Carry',
  mid: 'Midlaner',
  offlane: 'Tank',
  support: 'Jungler',
  full_support: 'Support',
};

function parseFoundationRole(value: unknown): FoundationRole {
  if (typeof value !== 'string' || !FOUNDATION_ROLES.has(value as FoundationRole)) {
    throw new Error('INVALID_ROLE');
  }
  return value as FoundationRole;
}

export async function changePlayerRoleAction(idToken: string, playerId: string, roleValue: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const role = parseFoundationRole(roleValue);
    const db = getAdminDb();
    const ref = getFoundationManagerRef(db, uid);
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      const players = [...readFoundationRoster(data.ownedPlayers)];
      const idx = players.findIndex((p: any) => String(p.id) === String(playerId));
      if (idx < 0) throw new Error('UNIT_NOT_OWNED');
      const lineup = { ...(data.lineup || {}) };
      const starterSlots = Object.keys(STARTER_SLOT_ROLES);
      const duplicate = starterSlots.some(slot =>
        lineup[slot] === playerId && STARTER_SLOT_ROLES[slot] === role
      );
      if (!duplicate) {
        const occupied = starterSlots.some(slot =>
          lineup[slot] &&
          String(lineup[slot]) !== String(playerId) &&
          players.find((p: any) => String(p.id) === String(lineup[slot]))?.currentRole === role
        );
        if (occupied) throw new Error('ROLE_ALREADY_ASSIGNED');
      }
      players[idx] = { ...players[idx], currentRole: role };
      t.update(ref, { ownedPlayers: players, updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true, role };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function getFoundationDailyEventAction(idToken: string) {
  const period = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Moscow',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection(FOUNDATION_COLLECTIONS.events).doc(`${uid}_${period}`);
    const managerRef = getFoundationManagerRef(db, uid);
    return await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const [snap, managerSnap] = await Promise.all([t.get(ref), t.get(managerRef)]);
      if (snap.exists) {
        const event = assertFoundationDailyEventRecord(snap.data() || {}, uid, period);
        return { success: true, date: period, event };
      }
      if (!managerSnap.exists) return { success: true, date: period, event: null };
      const data = managerSnap.data() || {};
      const event = deterministicDailyEvent({ ...data, id: uid } as any, period);
      if (!event) return { success: true, date: period, event: null };
      const record = { userId: uid, date: period, event, applied: false, resolvedAt: null };
      t.create(ref, { ...record, createdAt: FieldValue.serverTimestamp() });
      return { success: true, date: period, event: record };
    });
  } catch (e) { return { success: false, date: period, event: null, error: errorOf(e) }; }
}

export async function getFoundationPlayerStatsAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const snap = await getFoundationManagerRef(db, uid).get();
    if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
    const players = readFoundationRoster(snap.data()?.ownedPlayers);
    return { success: true, players: players.map((p:any) => ({
      id: String(p.id), name: p.name, role: p.currentRole || p.role, overallRating: Number(p.overallRating || 0),
      matches: Number(p.seasonStats?.matches ?? p.totalMatchesPlayed ?? 0), wins: Number(p.seasonStats?.wins ?? 0),
      successfulActions: Number(p.seasonStats?.successfulActions ?? p.successfulActions ?? 0),
      warnings: Number(p.seasonStats?.warnings ?? p.warningCount ?? 0), disqualifications: Number(p.seasonStats?.disqualifications ?? 0),
      kills: Number(p.seasonStats?.kills ?? 0), deaths: Number(p.seasonStats?.deaths ?? 0), assists: Number(p.seasonStats?.assists ?? 0),
      postMatchRating: Number(p.seasonStats?.postMatchRating ?? 0), chemistryMatches: Number(p.chemistryMatches ?? 0),
    })) };
  } catch (e) { return { success: false, error: errorOf(e) }; }
}

export async function getFoundationFansAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const snap = await getFoundationManagerRef(db, uid).get();
    if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
    return { success: true, fans: snap.data()?.fans || { mood:50, communitySize:1000, attendanceLast3:[], attendance:0 } };
  } catch (e) { return { success:false, error:errorOf(e) }; }
}

export async function associationTreasuryPaymentAction(idToken: string, amount: number) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const managerRef = getFoundationManagerRef(db, uid);
    await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(managerRef);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      const associationId = data.associationId;
      if (!associationId) throw new Error('NO_ASSOCIATION');
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) throw new Error('INVALID_AMOUNT');
      const payment = amount;
      const balance = readFoundationNonNegativeInteger(data.credits, 'INVALID_BALANCE');
      if (balance < payment) throw new Error('INSUFFICIENT_FUNDS');
      const assocRef = db.collection(FOUNDATION_COLLECTIONS.associations).doc(associationId);
      const assocSnap = await t.get(assocRef);
      if (!assocSnap.exists) throw new Error('ASSOCIATION_NOT_FOUND');
      const assoc = assocSnap.data() || {};
      const treasuryBefore = readFoundationNonNegativeInteger(assoc.treasury, 'INVALID_TREASURY_BALANCE');
      const treasuryAfter = treasuryBefore + payment;
      if (!Number.isSafeInteger(treasuryAfter)) throw new Error('INVALID_TREASURY_BALANCE');
      t.update(managerRef, { credits: balance-payment, updatedAt: FieldValue.serverTimestamp() });
      t.update(assocRef, { treasury: treasuryAfter, updatedAt: FieldValue.serverTimestamp() });
      t.set(db.collection(FOUNDATION_COLLECTIONS.economy).doc(), {
        userId: uid,
        associationId,
        amount: -payment,
        currency: 'credits',
        type: 'ASSOCIATION_PAYMENT',
        balanceBefore: balance,
        balanceAfter: balance - payment,
        timestamp: FieldValue.serverTimestamp(),
      });
    });
    return { success:true, amount };
  } catch(e) { return { success:false, error:errorOf(e) }; }
}

export async function listFoundationAssociationTournamentsAction(idToken: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const manager = await getFoundationManagerRef(db, uid).get();
    const associationId = manager.data()?.associationId;
    if (!associationId) throw new Error('NO_ASSOCIATION');

    const snap = await db.collection(FOUNDATION_COLLECTIONS.tournaments)
      .where('associationId', '==', associationId)
      .limit(50)
      .get();

    const toIso = (value: any): string | null => {
      if (!value) return null;
      const date = value instanceof Date ? value
        : typeof value?.toDate === 'function' ? value.toDate()
        : new Date(value);
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    };

    const tournaments = await Promise.all(snap.docs.map(async (tournamentDoc) => {
      const data = tournamentDoc.data() || {};
      const matchesSnap = await db.collection(FOUNDATION_COLLECTIONS.tournamentMatches)
        .where('tournamentId', '==', tournamentDoc.id)
        .limit(100)
        .get();
      const matches = matchesSnap.docs.map((matchDoc) => {
        const match = matchDoc.data() || {};
        return {
          id: matchDoc.id,
          round: Number.isSafeInteger(Number(match.round)) ? Number(match.round) : 0,
          homeId: typeof match.homeId === 'string' ? match.homeId : '',
          awayId: typeof match.awayId === 'string' ? match.awayId : '',
          winnerId: typeof match.winnerId === 'string' ? match.winnerId : '',
          loserId: typeof match.loserId === 'string' ? match.loserId : '',
          winnerPoints: Number.isFinite(Number(match.winnerPoints)) ? Number(match.winnerPoints) : null,
          loserPoints: Number.isFinite(Number(match.loserPoints)) ? Number(match.loserPoints) : null,
          status: typeof match.status === 'string' ? match.status : 'scheduled',
          resolvedAt: toIso(match.resolvedAt),
        };
      });
      return {
        id: tournamentDoc.id,
        name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : 'Association tournament',
        ruleId: typeof data.ruleId === 'string' ? data.ruleId : '',
        status: typeof data.status === 'string' ? data.status : 'unknown',
        participants: Array.isArray(data.participants) ? data.participants.filter((id: unknown) => typeof id === 'string') : [],
        round: Number.isSafeInteger(Number(data.round)) ? Number(data.round) : 0,
        createdAt: toIso(data.createdAt),
        startedAt: toIso(data.startedAt),
        matches,
      };
    }));

    tournaments.sort((a, b) => (Date.parse(b.startedAt || b.createdAt || '') || 0) - (Date.parse(a.startedAt || a.createdAt || '') || 0));
    return { success: true, tournaments };
  } catch (e) {
    return { success: false, error: errorOf(e) };
  }
}

export async function startFoundationTournamentAction(idToken: string, tournamentId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection(FOUNDATION_COLLECTIONS.tournaments).doc(tournamentId);
    const result = await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error('TOURNAMENT_NOT_FOUND');
      const data = snap.data() || {};
      if (data.createdBy !== uid) throw new Error('TOURNAMENT_OWNER_ONLY');
      if (data.status !== 'registration') throw new Error('TOURNAMENT_NOT_OPEN');
      const participants = normalizeTournamentParticipantIds(data.participants);
      const rule = getTournamentRuleSet(data.ruleId);
      if (data.rule !== undefined && data.rule !== null &&
          (!data.rule || typeof data.rule !== 'object' || Array.isArray(data.rule) || data.rule.id !== rule.id)) {
        throw new Error('TOURNAMENT_RULE_SNAPSHOT_INVALID');
      }
      const participantGenerations = normalizeTournamentParticipantGenerationMap(data.participantClubCreatedAtMs, participants);
      const participantProfiles = await Promise.all(participants.map(participantId => t.get(getFoundationManagerRef(db, participantId))));
      for (let index = 0; index < participants.length; index += 1) {
        const profile = participantProfiles[index];
        if (!profile.exists) throw new Error('TOURNAMENT_PARTICIPANT_NOT_FOUND');
        assertFoundationTournamentGeneration(participantGenerations[participants[index]], profile.data() || {});
      }
      if (!canStartTournament(rule, participants.length)) throw new Error('TOURNAMENT_MIN_PARTICIPANTS');
      const pairs = buildOlympicPairs(participants, 1);
      const matchRefs = pairs.map((pair:any) => db.collection(FOUNDATION_COLLECTIONS.tournamentMatches).doc());
      pairs.forEach((pair:any,i:number)=>t.set(matchRefs[i],{tournamentId,round:1,...pair,status:pair.bye?'bye':'scheduled',createdAt:FieldValue.serverTimestamp()}));
      t.update(ref,{status:'active',startedAt:FieldValue.serverTimestamp(),round:1,pairCount:pairs.length,updatedAt:FieldValue.serverTimestamp()});
      return {pairs:pairs.length};
    });
    return {success:true,...result};
  } catch(e){return {success:false,error:errorOf(e)};}
}
