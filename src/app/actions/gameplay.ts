
'use server';

import { FieldValue, type DocumentReference } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { z } from 'zod';
import { Player } from '@/app/lib/moba-data';
import { requireServerActor } from '@/lib/server-auth';
import { hash32 } from '@/app/lib/hash-utils';
import { MATCH_REPORT_COLLECTIONS } from '@/app/lib/match-storage';
import { isMatchReportFinished } from '@/app/lib/match-report-utils';
import { placeStandardMarketBidWithDb } from '@/app/lib/auction-bid';
import { createStandardMarketListingWithDb } from '@/app/lib/market-listing';
import { assertStagingSeasonOneResetNotInProgress } from '@/app/lib/staging-season-one-write-fence';
import { startDailyTrainingWithDb } from '@/app/lib/youth-academy';
import { getInfrastructureEffects } from '@/app/lib/infrastructure-effects';
import { isFoundationSkill } from '@/game/foundation/skills';
import { readFoundationRoster } from '@/game/foundation/guards';
import { readManagerPlayerRosters } from '@/app/lib/player-roster-integrity';
import { resolveMatchConsequencePlayerIds } from '@/app/lib/match-consequence-rules';
import { isPlayerInjuredAt, resolveMatchInjury } from '@/app/lib/player-injury-rules';

/**
 * @fileOverview Защищенный слой игровых действий.
 * Обрабатывает тренировки, состав и трансферы.
 */

const LineupSlotSchema = z.enum([
  'carry', 'mid', 'offlane', 'support', 'full_support',
  'sub_carry', 'sub_mid', 'sub_offlane', 'sub_support', 'sub_full_support',
  'res1', 'res2', 'res3', 'res4', 'res5', 'res6', 'res7', 'res8'
]);

// Validate the complete client payload before opening a Firestore transaction.
// A caller must not be able to send unbounded keys/values or silently smuggle
// unsupported tactical fields into the persisted manager document.
const LineupUpdatesSchema = z.record(z.string(), z.string().nullable()).superRefine((value, ctx) => {
  const entries = Object.entries(value);
  if (entries.length > 18) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'TOO_MANY_LINEUP_SLOTS' });
  }
  for (const [slot, playerId] of entries) {
    if (!LineupSlotSchema.safeParse(slot).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'INVALID_LINEUP_SLOT' });
    }
    if (playerId !== null && (typeof playerId !== 'string' || playerId.length < 1 || playerId.length > 128)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'INVALID_PLAYER_ID' });
    }
  }
});

const TacticalProfileSchema = z.object({
  direction: z.enum(['easy', 'mid', 'hard']),
  style: z.enum(['offense', 'control', 'aggressive']),
  pressing: z.enum(['low', 'medium', 'high']),
  rigidity: z.enum(['low', 'medium', 'high']),
  tempo: z.enum(['slow', 'medium', 'fast', 'careful', 'balanced']),
  risk: z.enum(['cautious', 'balanced', 'aggressive']),
  range: z.enum(['close', 'medium', 'long']),
  aggression: z.enum(['low', 'medium', 'high']).optional(),
  // Draft preferences are manager-owned settings consumed by the canonical match core.
  // Keep validation bounded so this remains safe to persist from a client action.
  draftPreferences: z.object({
    preferredHeroes: z.array(z.string().trim().min(1).max(64)).max(5).optional(),
    bannedHeroes: z.array(z.string().trim().min(1).max(64)).max(2).optional(),
    rolePreferences: z.record(z.string(), z.array(z.string().trim().min(1).max(64)).max(20)).optional(),
  }).strict().optional(),
}).strict();

/**
 * Смена состава.
 */
export async function updateLineupAction(idToken: string, updates: Record<string, string | null>) {
  const { uid: userId } = await requireServerActor(idToken);
  const parsedUpdates = LineupUpdatesSchema.safeParse(updates);
  if (!parsedUpdates.success) return { success: false, error: parsedUpdates.error.issues[0]?.message || 'INVALID_LINEUP' };
  updates = parsedUpdates.data;
  const db = getAdminDb();
  const playerRef = db.collection('players_v14').doc(userId);

  try {
    await db.runTransaction(async t => {
      const [pSnap] = await Promise.all([
        t.get(playerRef),
        assertStagingSeasonOneResetNotInProgress(t, db),
      ]);
      if (!pSnap.exists) throw new Error("PLAYER_NOT_FOUND");
      
      const pData = pSnap.data()!;
      const currentLineup = pData.lineup || {};
      // Treat senior and youth rosters as one ownership boundary before
      // writing lineup state; malformed or cross-roster duplicate IDs fail closed.
      const { ownedPlayers: validatedOwnedPlayers } = readManagerPlayerRosters(pData);
      const ownedPlayers: Player[] = [...validatedOwnedPlayers];
      const ownedIds = new Set(ownedPlayers.map(p => p.id));

      const newLineup = { ...currentLineup };
      const activeSlots = ['carry', 'mid', 'offlane', 'support', 'full_support'];
      
      for (const [slot, playerId] of Object.entries(updates)) {
        if (!LineupSlotSchema.safeParse(slot).success) continue;
        if (playerId && !ownedIds.has(playerId)) throw new Error("UNIT_NOT_OWNED");
        if (playerId && activeSlots.includes(slot)) {
          const selectedPlayer = ownedPlayers.find(player => player.id === playerId);
          if (selectedPlayer && isPlayerInjuredAt(selectedPlayer, Date.now())) throw new Error('PLAYER_INJURED');
        }
        newLineup[slot] = playerId;
      }

      const activeIds = activeSlots.map(slot => newLineup[slot]).filter(Boolean) as string[];
      if (new Set(activeIds).size !== activeIds.length) throw new Error("DUPLICATE_STARTER");
      const activePlayers = activeIds.map(id => ownedPlayers.find(p => p.id === id)).filter(Boolean) as Player[];
      if (activePlayers.length === 5) {
        const activeRoles = activeSlots.map(slot => ({
          slot,
          playerId: newLineup[slot],
          role: slot === 'carry' ? 'Carry' : slot === 'mid' ? 'Midlaner' : slot === 'offlane' ? 'Tank' : slot === 'support' ? 'Jungler' : 'Support'
        }));
        const roleSet = new Set(activeRoles.map(x => x.role));
        if (roleSet.size !== 5) throw new Error("DUPLICATE_ROLE");
        activeRoles.forEach(({playerId, role}) => {
          const idx = ownedPlayers.findIndex(p => p.id === playerId);
          if (idx >= 0) ownedPlayers[idx] = { ...ownedPlayers[idx], currentRole: role as any };
        });
      }

      t.update(playerRef, {
        lineup: newLineup,
        ownedPlayers,
        lineupUpdatedAt: new Date().toISOString(),
        updatedAt: FieldValue.serverTimestamp()
      });
    });

    return { success: true };
  } catch (e: any) {
    return { success: false, error: e.message };
  }
}


/** Persist the expanded pre-match tactical profile. */
export async function updateTacticsAction(idToken: string, strategy: string, tactics: Record<string, any>) {
  const { uid: userId } = await requireServerActor(idToken);
  const parsedTactics = TacticalProfileSchema.safeParse(tactics);
  const safeStrategy = typeof strategy === 'string' ? strategy.trim() : '';
  if (!parsedTactics.success) return { success: false, error: 'INVALID_TACTICS' };
  if (!safeStrategy || safeStrategy.length > 64 || /[\u0000-\u001f\u007f]/.test(safeStrategy)) {
    return { success: false, error: 'INVALID_STRATEGY' };
  }
  const safeTactics = parsedTactics.data;
  const db = getAdminDb();
  try {
    const playerRef = db.collection('players_v14').doc(userId);
    await db.runTransaction(async (t) => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      t.update(playerRef, {
        strategy: safeStrategy,
        tactics: safeTactics,
        tacticalSettings: safeTactics,
        updatedAt: FieldValue.serverTimestamp()
      });
    });
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TACTICS_UPDATE_FAILED' };
  }
}

/** Persist the player's long-term training focus. */
export async function setTrainingFocusAction(idToken: string, playerId: string, focus: string | null) {
  const { uid: userId } = await requireServerActor(idToken);
  try {
    const safePlayerId = typeof playerId === 'string' ? playerId.trim() : '';
    if (!safePlayerId || safePlayerId.length > 128) throw new Error('INVALID_PLAYER_ID');
    if (focus !== null && !isFoundationSkill(focus)) throw new Error('TRAINING_FOCUS_INVALID');

    const db = getAdminDb();
    await db.runTransaction(async t => {
      const ref = db.collection('players_v14').doc(userId);
      const [snap] = await Promise.all([
        t.get(ref),
        assertStagingSeasonOneResetNotInProgress(t, db),
      ]);
      if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
      const data = snap.data() || {};
      const players = [...readFoundationRoster(data.ownedPlayers ?? [])];
      const idx = players.findIndex(p => p.id === safePlayerId);
      if (idx < 0) throw new Error('UNIT_NOT_FOUND');
      const p: any = players[idx];
      players[idx] = {
        ...p,
        trainingFocus: focus,
        dailyTrainingFocus: focus,
        trainingProgress: p.trainingProgress || {},
        skillCaps: p.skillCaps || {},
        skillInclinations: p.skillInclinations || {},
      };
      t.update(ref, { ownedPlayers: players, updatedAt: FieldValue.serverTimestamp() });
    });
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TRAINING_FOCUS_FAILED' };
  }
}

/**
 * Тренировка игрока.
 */
export async function startDailyTrainingAction(idToken: string, playerId: string, focus: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    return await startDailyTrainingWithDb(getAdminDb(), uid, playerId, focus);
  } catch (error: any) {
    return { success: false, error: error?.message || 'TRAINING_START_FAILED' };
  }
}

/**
 * Инициализация выставления на трансфер.
 */
export async function listPlayerOnMarketAction(idToken: string, playerId: string) {
  const { uid: userId } = await requireServerActor(idToken);
  try {
    return await createStandardMarketListingWithDb(getAdminDb(), userId, playerId);
  } catch (error: any) {
    return { success: false, error: error?.message || 'MARKET_LISTING_FAILED' };
  }
}

/**
 * Place a bid on an active transfer-market lot.
 *
 * Kept deliberately compatible with the existing quick-search UI: the action
 * accepts (idToken, marketId, amount). All validation is performed in one
 * Firestore transaction so two managers cannot both become the leading bidder
 * against the same previous price.
 */
export async function placePlayerBidAction(idToken: string, marketId: string, amount: number) {
  const { uid: userId } = await requireServerActor(idToken);
  try {
    return await placeStandardMarketBidWithDb(getAdminDb(), userId, marketId, amount);
  } catch (e: any) {
    return { success: false, error: e?.message || 'BID_FAILED' };
  }
}

/**
 * Apply persistent consequences after an authoritative match.
 * Training is based on minutes played; fatigue/form/tilt are part of the
 * player's state, while talent only influences the growth rate toward a cap.
 */
export async function applyMatchConsequencesAction(
  idToken: string,
  matchId: string,
  matchType: string,
  playerIds: string[],
  _minutesPlayed: number
) {
  const { uid: userId } = await requireServerActor(idToken);
  const db = getAdminDb();
  try {
    const safeMatchId = typeof matchId === 'string' ? matchId.trim() : '';
    const safeMatchType = typeof matchType === 'string' ? matchType.trim().toLowerCase() : '';
    if (!safeMatchId || safeMatchId.length > 180 || !/^[A-Za-z0-9_-]+$/.test(safeMatchId)) {
      throw new Error('INVALID_MATCH_ID');
    }
    if (!safeMatchType) throw new Error('INVALID_MATCH_TYPE');
    if (!Array.isArray(playerIds) || playerIds.length > 10 ||
        playerIds.some(id => typeof id !== 'string' || !id.trim())) {
      throw new Error('INVALID_MATCH_PLAYER_IDS');
    }
    const requestedIds = [...new Set(playerIds.map(id => id.trim()))];
    if (requestedIds.length !== playerIds.length) throw new Error('DUPLICATE_MATCH_PLAYER_IDS');

    const matchCandidates = MATCH_REPORT_COLLECTIONS.map(collectionName => ({
      ref: db.collection(collectionName).doc(safeMatchId),
    }));
    const matchSnapshots = await Promise.all(
      matchCandidates.map(({ ref }) => ref.get()),
    );
    // findIndex preserves MATCH_REPORT_COLLECTIONS priority if legacy duplicate
    // reports exist, while all candidate reads complete in parallel.
    const matchIndex = matchSnapshots.findIndex(snapshot => snapshot.exists);
    const matchRef: DocumentReference | null = matchIndex >= 0
      ? matchCandidates[matchIndex].ref
      : null;
    if (!matchRef) throw new Error('MATCH_NOT_FOUND');
    const resolvedMatchRef = matchRef;

    const receiptRef = db.collection('match_consequence_receipts').doc(`${userId}_${safeMatchId}`);
    const transactionResult = await db.runTransaction(async t => {
      await assertStagingSeasonOneResetNotInProgress(t, db);
      const profileRef = db.collection('players_v14').doc(userId);
      const [matchSnap, profileSnap, receiptSnap] = await Promise.all([
        t.get(resolvedMatchRef),
        t.get(profileRef),
        t.get(receiptRef),
      ]);
      if (receiptSnap.exists) return { duplicate: true, newlyInjuredPlayerIds: [] as string[] };
      if (!matchSnap.exists) throw new Error('MATCH_NOT_FOUND');
      if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
      const match: any = matchSnap.data() || {};
      const storedMatchType = String(match.matchType || match.type || 'league').toLowerCase();
      if (storedMatchType !== safeMatchType) throw new Error('MATCH_TYPE_MISMATCH');
      if (!isMatchReportFinished(match)) {
        throw new Error('MATCH_NOT_FINISHED');
      }

      const homeId = String(match.homeId ?? match.hostId ?? match.teamAId ?? '');
      const awayId = String(match.awayId ?? match.challengerId ?? match.teamBId ?? '');
      const isHome = homeId === userId;
      const isAway = awayId === userId;
      if (!isHome && !isAway) throw new Error('MATCH_ACCESS_DENIED');

      const simulation = match.simulation || {};
      const actualRoles = isHome ? simulation.homeRoles : simulation.awayRoles;
      if (!Array.isArray(actualRoles) || actualRoles.length === 0) {
        throw new Error('MATCH_LINEUP_SNAPSHOT_MISSING');
      }
      const games = Array.isArray(match.games) ? match.games : Array.isArray(simulation.games) ? simulation.games : [];
      const minutesPlayed = games.reduce((total: number, game: any) => {
        const duration = String(game?.duration || '');
        const parsed = duration.match(/^(\d{1,3}):(\d{2})$/);
        return parsed ? total + Number(parsed[1]) + Number(parsed[2]) / 60 : total;
      }, 0);
      if (!Number.isFinite(minutesPlayed) || minutesPlayed <= 0) {
        throw new Error('MATCH_MINUTES_UNAVAILABLE');
      }
      const verifiedMinutesPlayed = Math.min(120, Math.round(minutesPlayed));

      const data = profileSnap.data() || {};
      const infrastructure = getInfrastructureEffects(data);
      const isUnofficialMatch = ['friendly', 'trial', 'training'].includes(safeMatchType);
      const trainingMultiplier = infrastructure.seniorTrainingMultiplier * (isUnofficialMatch ? infrastructure.unofficialTrainingMultiplier : 1);
      const players = readFoundationRoster(data.ownedPlayers ?? []) as unknown as Player[];
      const ownedIds = new Set(players.map(player => String(player.id)));
      // The persisted simulation is authoritative. The legacy client list is
      // checked for forged IDs, but cannot omit teammates to avoid fatigue or training.
      const verifiedPlayerIds = resolveMatchConsequencePlayerIds(actualRoles, ownedIds, requestedIds);
      const ids = new Set(verifiedPlayerIds);
      const now = Date.now();
      const hash = (value: string) => hash32(value) / 4294967296;

      const newlyInjuredPlayerIds: string[] = [];
      const updated = players.map(player => {
        if (!ids.has(player.id)) return player;
        const focus = player.trainingFocus || player.dailyTrainingFocus;
        const progress = { ...(player.trainingProgress || {}) };
        const caps = { ...(player.skillCaps || {}) };
        const inclinations = { ...(player.skillInclinations || {}) };
        const stats = { ...(player.proStats || {}) } as Record<string, number>;
        const talents = { ...(player.proTalents || {}) } as Record<string, number>;
        const fatigueCost = ['league', 'cup', 'association'].includes(safeMatchType) ? 16 : 9;
        const nextFatigue = Math.min(100, Math.max(0, Number(player.fatigue ?? 100) - fatigueCost + infrastructure.postMatchFatigueRecovery));
        const nextForm = Math.max(35, Math.min(100, Number(player.form ?? 100) + (verifiedMinutesPlayed >= 45 ? 1 : -1)));
        let tilt = Math.max(0, Number(player.tilt || 0));

        if (focus && Object.prototype.hasOwnProperty.call(stats, focus)) {
          const current = Math.max(0, Number(stats[focus] || 0));
          const talent = Math.max(0, Number(talents[focus] || 40));
          const cap = Math.max(current + 1, Number(caps[focus] || Math.min(100, 45 + talent * 0.55)));
          caps[focus] = cap;
          const currentProgress = Number(progress[focus] || 0);
          const age = Number(player.age || player.baseAge || 20);
          const ageFactor = age < 22 ? 1.22 : age < 25 ? 1.08 : age < 29 ? 0.94 : 0.78;
          const talentFactor = 0.70 + talent / 100;
          const ceilingFactor = current >= cap * 0.90 ? 0.25 : current >= cap * 0.80 ? 0.55 : 1;
          const minutesFactor = Math.max(0, Math.min(1.25, verifiedMinutesPlayed / 90));
          const gain = 0.35 * ageFactor * talentFactor * ceilingFactor * minutesFactor * trainingMultiplier;
          const nextProgress = currentProgress + gain;
          if (nextProgress >= 1 && current < cap) {
            stats[focus] = Math.min(cap, current + Math.max(1, Math.floor(nextProgress)));
            progress[focus] = nextProgress - Math.floor(nextProgress);
          } else {
            progress[focus] = nextProgress;
          }
        }

        const tactics = data.tactics || {};
        const risk = (tactics.aggression === 'high' ? 0.045 : 0.015) + (tactics.pressing === 'high' ? 0.02 : 0);
        const resistance = Math.max(0, Math.min(100, Number(player.proStats?.tiltResistance || 0)));
        const eventRoll = hash(`${safeMatchId}:${player.id}:discipline`);
        if (eventRoll < risk * (1 - resistance / 180)) {
          tilt = Math.min(100, tilt + 15);
          if (['league', 'cup', 'association'].includes(safeMatchType) && eventRoll < risk * 0.22) {
            const days = 1 + Math.floor(hash(`${safeMatchId}:${player.id}:ban`) * 3);
            player = { ...player, suspensionUntil: new Date(now + days * 86400000).toISOString(), warningCount: Number(player.warningCount || 0) + 1 };
          }
        } else if (tilt > 0 && nextForm > 70) {
          tilt = Math.max(0, tilt - 6);
        }

        const injury = resolveMatchInjury(player, {
          matchId: safeMatchId,
          matchType: safeMatchType,
          minutesPlayed: verifiedMinutesPlayed,
          injuryRiskMultiplier: infrastructure.injuryRiskMultiplier,
          healingSpeedMultiplier: infrastructure.healingSpeedMultiplier,
          tactics: data.tactics || data.tacticalSettings || {},
          nowMs: now,
        });
        if (injury) newlyInjuredPlayerIds.push(String(player.id));

        return { ...player, ...(injury || {}), proStats: stats, trainingProgress: progress, skillCaps: caps, skillInclinations: inclinations, fatigue: nextFatigue, form: nextForm, tilt };
      });
      t.update(profileRef, {
        ownedPlayers: updated,
        updatedAt: FieldValue.serverTimestamp(),
        lastMatchConsequences: { matchId: safeMatchId, matchType: safeMatchType, minutesPlayed: verifiedMinutesPlayed, trainingMultiplier, fatigueRecoveryBonus: infrastructure.postMatchFatigueRecovery, newlyInjuredPlayerIds, injuryCount: newlyInjuredPlayerIds.length },
      });
      t.create(receiptRef, {
        userId,
        matchId: safeMatchId,
        matchType: safeMatchType,
        playerIds: [...ids],
        injuredPlayerIds: newlyInjuredPlayerIds,
        minutesPlayed: verifiedMinutesPlayed,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { duplicate: false, newlyInjuredPlayerIds };
    });
    return { success: true, duplicate: transactionResult.duplicate, newlyInjuredPlayerIds: transactionResult.newlyInjuredPlayerIds || [] };
  } catch (e: any) {
    return { success: false, error: e?.message || 'MATCH_CONSEQUENCES_FAILED' };
  }
}
