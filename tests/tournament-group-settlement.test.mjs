'use server';

import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { assertCronSecret } from '@/lib/server-cron-auth';
import { getMoscowDateString } from '@/app/lib/time-utils';
import { hash32 } from '@/app/lib/hash-utils';
import { buildMatchTeamSnapshot, createDeterministicBotSquad } from '@/app/lib/match-simulation';
import { runMatchEngine } from '@/app/lib/match-engine';
import { MATCH_COLLECTIONS } from '@/app/lib/match-storage';
import { isTournamentMatchLeaseExpired, TOURNAMENT_MATCH_LEASE_MS } from '@/app/lib/tournament-match-lease';
import { TOURNAMENT_MATCH_MAX_ATTEMPTS, TOURNAMENT_MATCH_RETRY_EXHAUSTED } from '@/app/lib/tournament-match-health';
import { reconcileTournamentOperationalHealth } from '@/app/lib/tournament-cycle-health-firestore';
import { mergeTournamentCatalogEntries } from '@/app/lib/tournament-catalog';
import { getTournamentClubGeneration, isTournamentClubGenerationCurrent, normalizeTournamentClubGenerations } from '@/app/lib/tournament-club-generation';
import { resolveTournamentRegistrationContract } from '@/app/lib/tournament-registration-contract';
import { syncCompletedTournamentHistory } from '@/app/lib/tournament-history-sync-firestore';
import { isTournamentStageMatchSetComplete, resolveTournamentGroupOutcome } from '@/app/lib/tournament-stage-utils';
import { getTournamentRegistrationCapacity, getTournamentRegistrationWindow, normalizeTournamentRegisteredIds } from '@/app/lib/tournament-registration-window';
import { isTournamentStageFixtureCompatible } from '@/app/lib/tournament-stage-transition';
import { tryCreateManagerXpAward, getManagerMatchXp, isEligibleManagerProfile } from '@/app/lib/manager-progression';
import { getInfrastructureEffects } from '@/app/lib/infrastructure-effects';


const TOURNAMENTS = [
  { id: 'iron-kettle', name: 'Чугунный чайник', type: 'Тов', maxParticipants: 16, start: '10:00' },
  { id: 'bronze-cup', name: 'Бронзовая чаша', type: 'Тов', maxParticipants: 32, start: '12:00' },
  { id: 'bronze-bull', name: 'Бронзовый бык', type: 'Тов', maxParticipants: 32, start: '14:00' },
  { id: 'iron-salad', name: 'Чугунная салатница', type: 'Тов', maxParticipants: 32, start: '16:00' },
  { id: 'iron-brick', name: 'Чугунный кирпич', type: 'Тов', maxParticipants: 32, start: '18:00' },
  { id: 'gold-kettle', name: 'Золотой чайник', type: 'Тов', maxParticipants: 32, start: '20:00' },
  { id: 'iron-globe', name: 'Чугунный глобус', type: 'Тов', maxParticipants: 32, start: '21:00' },
  { id: 'gold-globe', name: 'Золотой глобус', type: 'Тов', maxParticipants: 32, start: '22:00' },
] as const;

const GROUP_ROUND_MINUTES = 10;
const PLAYOFF_ROUND_MINUTES = 10;
const REGISTRATION_CLOSE_MINUTES = 5;
const POINTS_WIN = 3;
const POINTS_DRAW = 1;

type Stage = 'registration' | 'groups' | 'round_of_16' | 'quarterfinal' | 'semifinal' | 'final' | 'completed';

type Team = {
  id: string;
  name: string;
  isBot: boolean;
  players?: any[];
  lineup?: any;
  clubName?: string;
  clubCreatedAtMs?: number | null;
};

function moscowDateAt(dateString: string, hhmm: string) {
  const [y, m, d] = dateString.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh - 3, mm, 0, 0);
}

function addMinutes(ms: number, minutes: number) { return ms + minutes * 60_000; }

function toSerializable<T>(value: T): any {
  if (value == null) return value;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.getTime();
  if (Array.isArray(value)) return value.map(toSerializable);
  if (typeof value === 'object') {
    const candidate = value as any;
    if (typeof candidate.toMillis === 'function') return candidate.toMillis();
    if (typeof candidate.toDate === 'function') return candidate.toDate().getTime();
    const out: Record<string, any> = {};
    for (const [key, child] of Object.entries(candidate)) {
      out[key] = toSerializable(child);
    }
    return out;
  }
  return value;
}

function shuffle<T>(items: T[], seed: string): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = hash32(`${seed}:${i}`) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function stageForParticipants(maxParticipants: number): Exclude<Stage, 'registration' | 'groups' | 'completed'> {
  return maxParticipants === 16 ? 'quarterfinal' : 'round_of_16';
}

function stageStartOffset(maxParticipants: number, stage: Stage) {
  if (maxParticipants === 16) {
    return stage === 'quarterfinal' ? 30 : stage === 'semifinal' ? 40 : 50;
  }
  return stage === 'round_of_16' ? 30 : stage === 'quarterfinal' ? 40 : stage === 'semifinal' ? 50 : 60;
}

function groupCount(maxParticipants: number) { return maxParticipants / 4; }

function groupRoundPairs(groupTeams: string[], round: number) {
  const rounds = [
    [[0, 1], [2, 3]],
    [[0, 2], [1, 3]],
    [[0, 3], [1, 2]],
  ] as const;
  return rounds[round]!.map(([a, b]) => [groupTeams[a], groupTeams[b]] as const);
}

function drawKnockoutPairs(winners: Team[], runnersUp: Team[], seed: string) {
  const shuffledWinners = shuffle(winners, `${seed}:winners`);
  const shuffledRunners = shuffle(runnersUp, `${seed}:runners`);

  const result: Array<[Team, Team]> = [];
  const used = new Set<string>();

  function backtrack(index: number): boolean {
    if (index >= shuffledWinners.length) return true;
    const winner = shuffledWinners[index];
    const candidates = shuffledRunners
      .filter(r => !used.has(r.id) && r.id !== winner.id)
      .sort((a, b) => hash32(`${seed}:${winner.id}:${a.id}`) - hash32(`${seed}:${winner.id}:${b.id}`));

    for (const runner of candidates) {
      used.add(runner.id);
      result[index] = [winner, runner];
      if (backtrack(index + 1)) return true;
      used.delete(runner.id);
    }
    return false;
  }

  if (!backtrack(0)) throw new Error('KNOCKOUT_SEED_FAILED');
  return result;
}

async function readManager(db: any, id: string): Promise<Team | null> {
  const snap = await db.collection('players_v14').doc(id).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  return {
    id,
    name: String(data.clubName || data.displayName || `Manager ${id.slice(0, 6)}`),
    isBot: false,
    players: Array.isArray(data.ownedPlayers) ? data.ownedPlayers : [],
    lineup: data.lineup || {},
    clubName: data.clubName || data.displayName,
    clubCreatedAtMs: getTournamentClubGeneration(data.createdAt),
  };
}

function botTeam(tournamentId: string, index: number): Team {
  const id = `bot_${tournamentId}_${index + 1}`;
  return {
    id,
    name: `bot${String(hash32(id) % 9000 + 1000)}`,
    isBot: true,
    players: createDeterministicBotSquad(id, 25),
    lineup: {},
  };
}

async function generateDailyTournamentsInternal() {
  const db = getAdminDb();
  const date = getMoscowDateString();
  const entries = TOURNAMENTS.map(template => {
    const id = `${date}_${template.id}`;
    const startAt = moscowDateAt(date, template.start);
    const data = {
      id,
      date,
      templateId: template.id,
      name: template.name,
      type: template.type,
      prize: template.name,
      maxParticipants: template.maxParticipants,
      groupCount: groupCount(template.maxParticipants),
      groupSize: 4,
      format: 'GROUPS_BO2',
      status: 'registration',
      stage: 'registration' as Stage,
      registrationOpenAt: addMinutes(startAt, -120),
      registrationCloseAt: addMinutes(startAt, -REGISTRATION_CLOSE_MINUTES),
      startAt,
      registeredIds: [],
      registrationGenerationVersion: 1,
      registeredClubGenerations: {},
      participantCount: 0,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      version: 1,
    };
    return { id, ref: db.collection('tournaments_v1').doc(id), data };
  });
  const configRef = db.collection('system_v1').doc('season_config');

  // Read the reset marker and every deterministic tournament ID before the
  // first write. This makes the entire daily set atomic and closes the direct
  // ensureDailyTournamentsAction path as well as the cron path.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const created = await db.runTransaction(async (tx: any) => {
        const resetConfigSnap = await tx.get(configRef);
        const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
        if (resetState.stagingSeasonOneResetInProgress === true ||
            resetState.stagingFreshSeasonOneReset === true) {
          throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
        }

        const snapshots = await Promise.all(entries.map(entry => tx.get(entry.ref)));
        const createdIds: string[] = [];
        entries.forEach((entry, index) => {
          if (snapshots[index].exists) return;
          tx.create(entry.ref, entry.data);
          createdIds.push(entry.id);
        });
        return createdIds;
      });
      return { date, created };
    } catch (error: any) {
      // A competing worker can win a deterministic-ID create between the
      // read and commit. Retry the whole atomic set so any still-missing IDs
      // are created, while unrelated errors remain visible to the caller.
      const code = error?.code;
      const deterministicIdCollision = code === 6 ||
        code === 'already-exists' ||
        code === 'ALREADY_EXISTS';
      if (deterministicIdCollision && attempt < 2) continue;
      throw error;
    }
  }

  throw new Error('TOURNAMENT_GENERATION_RETRY_EXHAUSTED');
}

export async function generateDailyTournaments(cronToken: string) {
  try {
    assertCronSecret(cronToken);
  } catch {
    return { success: false, error: 'UNAUTHORIZED' };
  }
  try {
    return await generateDailyTournamentsInternal();
  } catch (error: any) {
    if (error?.message === 'STAGING_SEASON_ONE_RESET_IN_PROGRESS') {
      return { success: true, skipped: true, reason: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS', writesStarted: false };
    }
    throw error;
  }
}
export async function ensureDailyTournamentsAction(idToken: string) {
  try {
    await requireServerActor(idToken);
    return { success: true, ...(await generateDailyTournamentsInternal()) };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TOURNAMENT_GENERATION_FAILED' };
  }
}

export async function registerForTournamentAction(idToken: string, tournamentId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection('tournaments_v1').doc(tournamentId);
    const profileRef = db.collection('players_v14').doc(uid);

    // Read the live club and tournament in the same transaction. A profile
    // reset between a preflight read and registration must not attach the
    // replacement club to an older registration.
    const manager = await db.runTransaction(async (t: any) => {
      const [resetConfigSnap, profileSnap, snap] = await Promise.all([
        t.get(db.collection('system_v1').doc('season_config')),
        t.get(profileRef),
        t.get(ref),
      ]);
      const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
      if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
        throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
      }
      if (!profileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
      if (!snap.exists) throw new Error('TOURNAMENT_NOT_FOUND');

      const profile = profileSnap.data() || {};
      const data = snap.data() || {};
      const registrationContract = resolveTournamentRegistrationContract(data);
      if (registrationContract === 'unsupported') throw new Error('TOURNAMENT_REGISTRATION_VERSION_UNSUPPORTED');
      const generationAware = registrationContract === 'generation_v1';
      const clubCreatedAtMs = getTournamentClubGeneration(profile.createdAt);
      if (generationAware && clubCreatedAtMs === null) {
        throw new Error('TOURNAMENT_CLUB_GENERATION_MISSING');
      }

      const now = Date.now();
      const registrationWindow = getTournamentRegistrationWindow(data);
      const capacity = getTournamentRegistrationCapacity(data.maxParticipants);
      const ids = normalizeTournamentRegisteredIds(data.registeredIds);
      if (data.status !== 'registration') throw new Error('REGISTRATION_CLOSED');
      if (!registrationWindow) throw new Error('REGISTRATION_WINDOW_INVALID');
      if (!capacity) throw new Error('INVALID_TOURNAMENT_CAPACITY');
      if (now < registrationWindow.opensAt) throw new Error('REGISTRATION_NOT_OPEN');
      if (now >= registrationWindow.closesAt) throw new Error('REGISTRATION_CLOSED');
      if (ids.includes(uid)) throw new Error('ALREADY_REGISTERED');
      if (ids.length >= capacity) throw new Error('TOURNAMENT_FULL');

      const patch: Record<string, any> = {
        registeredIds: [...ids, uid],
        participantCount: ids.length + 1,
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (generationAware && clubCreatedAtMs !== null) {
        const generations = normalizeTournamentClubGenerations(data.registeredClubGenerations);
        patch.registeredClubGenerations = { ...generations, [uid]: clubCreatedAtMs };
      }
      t.update(ref, patch);
      return {
        id: uid,
        name: String(profile.clubName || profile.displayName || `Manager ${uid.slice(0, 6)}`),
      };
    });

    return { success: true, team: manager };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TOURNAMENT_REGISTER_FAILED' };
  }
}

export async function unregisterFromTournamentAction(idToken: string, tournamentId: string) {
  try {
    const { uid } = await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection('tournaments_v1').doc(tournamentId);
    const profileRef = db.collection('players_v14').doc(uid);
    await db.runTransaction(async (t: any) => {
      const [resetConfigSnap, snap, profileSnap] = await Promise.all([
        t.get(db.collection('system_v1').doc('season_config')), t.get(ref), t.get(profileRef),
      ]);
      const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
      if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
        throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
      }
      if (!snap.exists) throw new Error('TOURNAMENT_NOT_FOUND');
      const data = snap.data() || {};
      const contract = resolveTournamentRegistrationContract(data);
      if (contract === 'unsupported') throw new Error('TOURNAMENT_REGISTRATION_VERSION_UNSUPPORTED');
      if (data.status !== 'registration') throw new Error('REGISTRATION_CLOSED');
      const registrationWindow = getTournamentRegistrationWindow(data);
      if (!registrationWindow) throw new Error('REGISTRATION_WINDOW_INVALID');
      if (Date.now() >= registrationWindow.closesAt) throw new Error('REGISTRATION_CLOSED');
      const ids = normalizeTournamentRegisteredIds(data.registeredIds);
      if (!ids.includes(uid)) throw new Error('NOT_REGISTERED');

      if (contract === 'generation_v1') {
        const profile = profileSnap.exists ? profileSnap.data() || {} : {};
        const generations = normalizeTournamentClubGenerations(data.registeredClubGenerations);
        if (!profileSnap.exists ||
            !isTournamentClubGenerationCurrent(generations[uid], getTournamentClubGeneration(profile.createdAt))) {
          throw new Error('TOURNAMENT_CLUB_GENERATION_CHANGED');
        }
        delete generations[uid];
        t.update(ref, {
          registeredIds: ids.filter(id => id !== uid),
          participantCount: ids.length - 1,
          registeredClubGenerations: generations,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return;
      }
      t.update(ref, {
        registeredIds: ids.filter(id => id !== uid),
        participantCount: ids.length - 1,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return { success: true };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TOURNAMENT_UNREGISTER_FAILED' };
  }
}

async function initializeTournament(db: any, tournamentId: string, now: number) {
  const ref = db.collection('tournaments_v1').doc(tournamentId);
  const initializationToken = randomUUID();

  // A fresh initialization lease is exclusive. If its owner crashed, a later
  // cron cycle may reclaim it after the bounded lease expires.
  const tournament = await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    const snap = await t.get(ref);
    if (!snap.exists) return null;
    const data = snap.data() || {};
    const registrationContract = resolveTournamentRegistrationContract(data);
    if (registrationContract === 'unsupported') {
      const errorCode = 'TOURNAMENT_REGISTRATION_VERSION_UNSUPPORTED';
      const changed = data.registrationOperationalStatus !== 'attention_required' ||
        data.registrationOperationalErrorCode !== errorCode || data.operationalStatus !== 'attention_required';
      if (changed) {
        t.update(ref, {
          status: 'registration',
          stage: 'registration',
          initializationToken: FieldValue.delete(),
          initializingAt: FieldValue.delete(),
          initializationError: errorCode,
          registrationOperationalStatus: 'attention_required',
          registrationOperationalErrorCode: errorCode,
          operationalStatus: 'attention_required',
          operationalErrorCode: errorCode,
          operationalUpdatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return { _blocked: true };
    }
    const isRegistrationDue = data.status === 'registration' && now >= Number(data.startAt);
    // Legacy initializing records created before tokenized leases have no
    // active owner to fence, so they are safe to reclaim immediately.
    const hasInitializationOwner = typeof data.initializationToken === 'string' &&
      data.initializationToken.trim().length > 0;
    const isExpiredInitialization = data.status === 'initializing' &&
      (!hasInitializationOwner ||
        isTournamentMatchLeaseExpired(data.initializingAt, now, TOURNAMENT_MATCH_LEASE_MS));
    if (!isRegistrationDue && !isExpiredInitialization) return null;

    t.update(ref, {
      status: 'initializing',
      stage: 'initializing',
      initializingAt: FieldValue.serverTimestamp(),
      initializationToken,
      updatedAt: FieldValue.serverTimestamp(),
      initializationError: FieldValue.delete(),
    });
    return { id: snap.id, ...data, initializationToken, registrationContract };
  });
  if (!tournament || tournament._blocked) return false;

  try {
    const maxParticipants = getTournamentRegistrationCapacity(tournament.maxParticipants);
    if (!maxParticipants) throw new Error('INVALID_TOURNAMENT_CAPACITY');

    // Normalize legacy/malformed registration data, but never silently drop
    // valid managers when the persisted roster exceeds the tournament limit.
    const registeredIds = normalizeTournamentRegisteredIds(tournament.registeredIds);
    if (registeredIds.length > maxParticipants) {
      throw new Error('TOURNAMENT_PARTICIPANT_INTEGRITY_FAILED');
    }
    const generationAwareRegistration = tournament.registrationContract === 'generation_v1';
    const registeredClubGenerations = normalizeTournamentClubGenerations(tournament.registeredClubGenerations);
    if (generationAwareRegistration && registeredIds.some(id => !Number.isSafeInteger(registeredClubGenerations[id]))) {
      throw new Error('TOURNAMENT_CLUB_GENERATION_MISSING');
    }
    const managerResults = await Promise.all(registeredIds.map(id => readManager(db, id)));
    const realTeams = managerResults.filter((team, index): team is Team => {
      if (!team) return false;
      if (!generationAwareRegistration) return true;
      return isTournamentClubGenerationCurrent(registeredClubGenerations[registeredIds[index]], team.clubCreatedAtMs);
    });
    const uniqueRealTeams = Array.from(new Map(realTeams.map(team => [team.id, team])).values());
    const activeRegisteredIds = uniqueRealTeams.map(team => team.id);
    const activeRegisteredGenerations = generationAwareRegistration
      ? Object.fromEntries(activeRegisteredIds.map(id => [id, registeredClubGenerations[id]]))
      : undefined;
    const teams: Team[] = [...uniqueRealTeams];
    for (let i = teams.length; i < maxParticipants; i++) {
      teams.push(botTeam(tournamentId, i));
    }
    if (teams.length !== maxParticipants || new Set(teams.map(team => team.id)).size !== maxParticipants) {
      throw new Error('TOURNAMENT_PARTICIPANT_INTEGRITY_FAILED');
    }

    const shuffled = shuffle(teams, tournamentId);
    const groups = groupCount(maxParticipants);
    const participantWrites: Array<{ id: string; data: Record<string, any> }> = [];
    const groupWrites: Array<{ id: string; data: Record<string, any> }> = [];
    const matchWrites: Array<{ id: string; data: Record<string, any> }> = [];

    for (let i = 0; i < shuffled.length; i++) {
      const groupIndex = Math.floor(i / 4);
      const groupId = String.fromCharCode(65 + groupIndex);
      const team = shuffled[i];
      participantWrites.push({
        id: team.id,
        data: { ...team, groupId, seed: i + 1, tournamentId, createdAt: FieldValue.serverTimestamp() },
      });
    }

    for (let g = 0; g < groups; g++) {
      const groupId = String.fromCharCode(65 + g);
      const groupTeams = shuffled.slice(g * 4, g * 4 + 4);
      const standings = groupTeams.map(team => ({
        id: team.id, name: team.name, isBot: team.isBot, played: 0, wins: 0,
        draws: 0, losses: 0, for: 0, against: 0, diff: 0, points: 0,
      }));
      groupWrites.push({
        id: groupId,
        data: { groupId, teams: standings, status: 'active', updatedAt: FieldValue.serverTimestamp() },
      });
      for (let round = 0; round < 3; round++) {
        const pairs = groupRoundPairs(groupTeams.map(team => team.id), round);
        for (let pairIndex = 0; pairIndex < pairs.length; pairIndex++) {
          const [homeId, awayId] = pairs[pairIndex];
          const matchId = `groups_${groupId}_${round + 1}_${pairIndex + 1}`;
          matchWrites.push({
            id: matchId,
            data: {
              id: matchId, tournamentId, stage: 'groups', groupId,
              round: round + 1, index: pairIndex + 1, homeId, awayId,
              homeName: groupTeams.find(team => team.id === homeId)?.name || homeId,
              awayName: groupTeams.find(team => team.id === awayId)?.name || awayId,
              bestOf: 2,
              scheduledAt: addMinutes(Number(tournament.startAt), round * GROUP_ROUND_MINUTES),
              status: 'scheduled', attemptCount: 0, createdAt: FieldValue.serverTimestamp(),
            },
          });
        }
      }
    }

    // All participant, group, fixture and stage writes commit atomically after
    // the initialization token is revalidated. A reclaimed worker is fenced.
    await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
      const fresh = await t.get(ref);
      const current = fresh.data() || {};
      if (!fresh.exists || current.status !== 'initializing' ||
          current.initializationToken !== initializationToken) {
        throw new Error('TOURNAMENT_INITIALIZATION_LEASE_LOST');
      }
      if (resolveTournamentRegistrationContract(current) !== tournament.registrationContract) {
        throw new Error('TOURNAMENT_REGISTRATION_VERSION_CHANGED');
      }

      if (generationAwareRegistration) {
        if (resolveTournamentRegistrationContract(current) !== 'generation_v1') {
          throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_CHANGED');
        }
        const currentGenerations = normalizeTournamentClubGenerations(current.registeredClubGenerations);
        const profileSnaps = await Promise.all(uniqueRealTeams.map(team =>
          t.get(db.collection('players_v14').doc(team.id))
        ));
        for (let index = 0; index < uniqueRealTeams.length; index += 1) {
          const team = uniqueRealTeams[index];
          const profileSnap = profileSnaps[index];
          const profileData = profileSnap.exists ? profileSnap.data() || {} : {};
          if (!profileSnap.exists ||
              !isTournamentClubGenerationCurrent(registeredClubGenerations[team.id], currentGenerations[team.id]) ||
              !isTournamentClubGenerationCurrent(team.clubCreatedAtMs, getTournamentClubGeneration(profileData.createdAt))) {
            throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_CHANGED');
          }
        }
      }

      participantWrites.forEach(item => t.create(ref.collection('participants').doc(item.id), item.data));
      groupWrites.forEach(item => t.create(ref.collection('groups').doc(item.id), item.data));
      matchWrites.forEach(item => t.create(ref.collection('matches').doc(item.id), item.data));
      t.update(ref, {
        status: 'groups',
        stage: 'groups',
        registeredIds: activeRegisteredIds,
        ...(generationAwareRegistration ? { registeredClubGenerations: activeRegisteredGenerations } : {}),
        participantCount: teams.length,
        realParticipantCount: uniqueRealTeams.length,
        botParticipantCount: teams.length - uniqueRealTeams.length,
        initializedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        initializationToken: FieldValue.delete(),
        initializingAt: FieldValue.delete(),
        initializationError: FieldValue.delete(),
        registrationOperationalStatus: 'healthy',
        registrationOperationalErrorCode: FieldValue.delete(),
      });
    });
    return true;
  } catch (error: any) {
    // A stale worker must not reset a newer worker's initialization lease.
    await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
      const fresh = await t.get(ref);
      const current = fresh.data() || {};
      if (!fresh.exists || current.status !== 'initializing' ||
          current.initializationToken !== initializationToken) return;
      const errorCode = String(error?.message || error || 'TOURNAMENT_INITIALIZATION_FAILED');
      const versionError = errorCode === 'TOURNAMENT_REGISTRATION_VERSION_CHANGED' ||
        errorCode === 'TOURNAMENT_REGISTRATION_VERSION_UNSUPPORTED' ||
        errorCode === 'TOURNAMENT_CLUB_GENERATION_MISSING';
      t.update(ref, {
        status: 'registration',
        stage: 'registration',
        initializationToken: FieldValue.delete(),
        initializingAt: FieldValue.delete(),
        initializationError: errorCode,
        ...(versionError ? {
          registrationOperationalStatus: 'attention_required',
          registrationOperationalErrorCode: errorCode,
          operationalStatus: 'attention_required',
          operationalErrorCode: errorCode,
          operationalUpdatedAt: FieldValue.serverTimestamp(),
        } : {}),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }).catch(() => undefined);
    throw error;
  }
}

async function participantSnapshot(db: any, tournamentRef: any, id: string) {
  const snap = await tournamentRef.collection('participants').doc(id).get();
  return snap.exists ? snap.data() : null;
}

async function resolveTournamentMatch(db: any, tournamentId: string, matchId: string, now: number) {
  const tournamentRef = db.collection('tournaments_v1').doc(tournamentId);
  const matchRef = tournamentRef.collection('matches').doc(matchId);
  const processingToken = randomUUID();
  const claim = await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    const snap = await t.get(matchRef);
    if (!snap.exists) return false;
    const m = snap.data() || {};
    const status = String(m.status || '');
    const attempts = Number(m.attemptCount || 0);
    const staleProcessing = status === 'processing' &&
      isTournamentMatchLeaseExpired(m.processingAt, now, TOURNAMENT_MATCH_LEASE_MS);

    if (status === 'processing' && !staleProcessing) return false;
    if (!['scheduled', 'error', 'processing'].includes(status) || Number(m.scheduledAt) > now) return false;

    // A crashed third attempt is made visibly retry-exhausted instead of
    // remaining in processing forever and blocking tournament progression.
    if (attempts >= TOURNAMENT_MATCH_MAX_ATTEMPTS) {
      // A normal failed third attempt is already in "error" state; a crashed
      // third attempt remains "processing" until its lease expires. Both must
      // become explicitly retry-exhausted, while an active worker stays fenced.
      if (status !== 'processing' || staleProcessing) {
        t.update(matchRef, {
          status: 'error',
          processingToken: FieldValue.delete(),
          lastError: TOURNAMENT_MATCH_RETRY_EXHAUSTED,
          failedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return false;
    }

    t.update(matchRef, {
      status: 'processing',
      attemptCount: attempts + 1,
      processingAt: FieldValue.serverTimestamp(),
      processingToken,
      lastError: FieldValue.delete(),
    });
    return true;
  });
  if (!claim) return false;

  try {
    const matchSnap = await matchRef.get();
    const m = matchSnap.data() || {};
    const home = await participantSnapshot(db, tournamentRef, m.homeId);
    const away = await participantSnapshot(db, tournamentRef, m.awayId);
    if (!home || !away) throw new Error('TOURNAMENT_PARTICIPANT_NOT_FOUND');

    const simulation = runMatchEngine({
      mode: 'tournament',
      matchId: `${tournamentId}:${matchId}`,
      teamA: buildMatchTeamSnapshot(home, home.name, home.id),
      teamB: buildMatchTeamSnapshot(away, away.name, away.id),
      bestOf: 2,
    });

    let winnerId: string | null = simulation.winnerSide === 'home' ? home.id : simulation.winnerSide === 'away' ? away.id : null;
    if (!winnerId && m.stage !== 'groups') {
      winnerId = home.id === away.id ? home.id : (simulation.homeStrength >= simulation.awayStrength ? home.id : away.id);
    }
    const groupOutcome = m.stage === 'groups'
      ? resolveTournamentGroupOutcome(simulation.winnerSide, home.id, away.id)
      : null;
    if (m.stage === 'groups' && !groupOutcome) {
      throw new Error('TOURNAMENT_GROUP_OUTCOME_INVALID');
    }
    const resolvedWinnerSide = winnerId === home.id ? 'home' : winnerId === away.id ? 'away' : 'draw';

    const homeScore = simulation.games.reduce((s, g) => s + g.homeScore, 0);
    const awayScore = simulation.games.reduce((s, g) => s + g.awayScore, 0);

    const finalized = await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
      const fresh = await t.get(matchRef);
      const freshData = fresh.data() || {};
      if (!fresh.exists || freshData.status !== 'processing' || freshData.processingToken !== processingToken) return false;
      const groupRef = m.stage === 'groups' ? tournamentRef.collection('groups').doc(m.groupId) : null;
      const groupSnap = groupRef ? await t.get(groupRef) : null;
      const groupRows = groupSnap?.exists && Array.isArray(groupSnap.data()?.teams)
        ? [...groupSnap.data().teams]
        : [];
      const homeRow = groupRows.find((row: any) => row.id === home.id);
      const awayRow = groupRows.find((row: any) => row.id === away.id);
      if (m.stage === 'groups' && (
        !groupSnap?.exists ||
        groupRows.length !== 4 ||
        new Set(groupRows.map((row: any) => row.id)).size !== 4 ||
        !homeRow ||
        !awayRow ||
        home.id === away.id
      )) {
        throw new Error('TOURNAMENT_GROUP_STANDINGS_INTEGRITY_FAILED');
      }

      // Read human manager profiles before the first write so XP and the match result commit atomically.
      const humanTeams = [home, away].filter(team => !team.isBot && isEligibleManagerProfile(team.id, team));
      const humanProfileSnaps = await Promise.all(humanTeams.map(team => t.get(db.collection('players_v14').doc(team.id))));
      const managerXpSkipped: Array<{ userId: string; reason: string }> = [];
      const managerXpPlans = humanTeams.flatMap((team, index) => {
        const profileSnap = humanProfileSnaps[index];
        if (!profileSnap.exists) return [];
        const profileData = profileSnap.data() || {};
        if (!isEligibleManagerProfile(team.id, profileData)) return [];
        if (team.clubCreatedAtMs !== undefined && team.clubCreatedAtMs !== null &&
            !isTournamentClubGenerationCurrent(team.clubCreatedAtMs, getTournamentClubGeneration(profileData.createdAt))) {
          managerXpSkipped.push({ userId: team.id, reason: 'CLUB_GENERATION_CHANGED' });
          return [];
        }
        const attempt = tryCreateManagerXpAward(profileData, Math.round(getManagerMatchXp('tournament', winnerId === team.id) * getInfrastructureEffects(profileData).managerXpMultiplier), 'tournament_match');
        if (!attempt.award) {
          if (attempt.skippedReason) managerXpSkipped.push({ userId: team.id, reason: attempt.skippedReason });
          return [];
        }
        return [{
          team,
          profileRef: profileSnap.ref,
          award: attempt.award,
        }];
      });
      const managerXpAwards = managerXpPlans.map(({ team, award }) => ({ userId: team.id, ...award.receipt }));

      const finishedAt = FieldValue.serverTimestamp();
      const winnerName = winnerId === home.id ? home.name : winnerId === away.id ? away.name : null;
      t.update(matchRef, {
        status: 'finished',
        finishedAt,
        result: simulation,
        winnerId,
        winnerName,
        winnerSide: resolvedWinnerSide,
        seriesScore: simulation.seriesScore,
        homeScore,
        awayScore,
        managerXpAwards,
        managerXpSkipped,
      });
      managerXpPlans.forEach(({ profileRef, award }) => {
        t.update(profileRef, { ...award.profilePatch, updatedAt: FieldValue.serverTimestamp() });
      });

      // Tournament reports are stored separately from league and cup matches.
      // Use a stable ID so retries cannot create duplicate reports for a fixture.
      const reportId = `tournament_${tournamentId}_${matchId}`;
      t.set(db.collection(MATCH_COLLECTIONS.tournament).doc(reportId), {
        id: reportId,
          matchType: 'tournament',
        tournamentId,
        tournamentMatchId: matchId,
        tournamentName: String(m.tournamentName || tournamentId),
        stage: String(m.stage || ''),
        homeId: home.id,
        awayId: away.id,
        homeName: home.name,
        awayName: away.name,
        homeLogo: home.clubLogo || home.logo || null,
        awayLogo: away.clubLogo || away.logo || null,
        homeScore,
        awayScore,
        scoreA: homeScore,
        scoreB: awayScore,
        seriesScore: simulation.seriesScore,
        winnerId,
        winnerSide: resolvedWinnerSide,
        winner: winnerName,
        managerXpAwards,
        managerXpSkipped,
        simulation,
        games: simulation.games,
        isFinished: true,
        seen: false,
        reportStatus: 'new',
        playedAt: finishedAt,
        resolvedAt: finishedAt,
        finishedAt,
        createdAt: FieldValue.serverTimestamp(),
      }, { merge: true });

      if (m.stage === 'groups' && groupRef && groupSnap) {
        homeRow.played = Number(homeRow.played || 0) + 1;
        awayRow.played = Number(awayRow.played || 0) + 1;
        homeRow.for = Number(homeRow.for || 0) + homeScore;
        homeRow.against = Number(homeRow.against || 0) + awayScore;
        awayRow.for = Number(awayRow.for || 0) + awayScore;
        awayRow.against = Number(awayRow.against || 0) + homeScore;
        homeRow.diff = homeRow.for - homeRow.against;
        awayRow.diff = awayRow.for - awayRow.against;
        if (!groupOutcome) throw new Error('TOURNAMENT_GROUP_OUTCOME_INVALID');
        if (groupOutcome === 'draw') {
          homeRow.draws = Number(homeRow.draws || 0) + 1;
          awayRow.draws = Number(awayRow.draws || 0) + 1;
          homeRow.points = Number(homeRow.points || 0) + POINTS_DRAW;
          awayRow.points = Number(awayRow.points || 0) + POINTS_DRAW;
        } else if (groupOutcome === 'home_win') {
          homeRow.wins = Number(homeRow.wins || 0) + 1;
          homeRow.points = Number(homeRow.points || 0) + POINTS_WIN;
          awayRow.losses = Number(awayRow.losses || 0) + 1;
        } else if (groupOutcome === 'away_win') {
          awayRow.wins = Number(awayRow.wins || 0) + 1;
          awayRow.points = Number(awayRow.points || 0) + POINTS_WIN;
          homeRow.losses = Number(homeRow.losses || 0) + 1;
        } else {
          throw new Error('TOURNAMENT_GROUP_OUTCOME_INVALID');
        }
        groupRows.sort((a: any, b: any) => b.points - a.points || b.diff - a.diff || b.wins - a.wins || a.name.localeCompare(b.name));
        t.update(groupRef, { teams: groupRows, updatedAt: FieldValue.serverTimestamp() });
      }
      return true;
    });
    return finalized === true;
  } catch (error) {
    const message = String((error as any)?.message || error || 'TOURNAMENT_MATCH_FAILED').slice(0, 300);
    // A worker whose lease was reclaimed must never overwrite the newer
    // worker's state or publish a stale result.
    await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
      const fresh = await t.get(matchRef);
      const data = fresh.data() || {};
      if (!fresh.exists || data.status !== 'processing' || data.processingToken !== processingToken) return;
      t.update(matchRef, {
        status: 'error',
        processingToken: FieldValue.delete(),
        error: message,
        lastError: Number(data.attemptCount || 0) >= TOURNAMENT_MATCH_MAX_ATTEMPTS
          ? TOURNAMENT_MATCH_RETRY_EXHAUSTED
          : message,
        failedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }).catch(() => undefined);
    return false;
  }
}

async function stageMatchesDone(tournamentRef: any, stage: string, expectedCount: number, maxParticipants: number) {
  const snap = await tournamentRef.collection('matches').where('stage', '==', stage).get();
  // Count alone is insufficient: a malformed set can contain the right number
  // of unique but out-of-range fixtures. Require the exact canonical matrix.
  if (snap.docs.length !== expectedCount) return false;

  let groupTeamsById: Record<string, string[]> | undefined;
  if (stage === 'groups') {
    const groupsSnap = await tournamentRef.collection('groups').get();
    const expectedGroupCount = maxParticipants / 4;
    if (!Number.isInteger(expectedGroupCount) || groupsSnap.docs.length !== expectedGroupCount) return false;

    const expectedGroupIds = new Set(
      Array.from({ length: expectedGroupCount }, (_, index) => String.fromCharCode(65 + index)),
    );
    const allTeamIds = new Set<string>();
    groupTeamsById = {};

    for (const groupDoc of groupsSnap.docs) {
      if (!expectedGroupIds.delete(groupDoc.id)) return false;
      const groupData = groupDoc.data() || {};
      if (String(groupData.groupId || groupDoc.id) !== groupDoc.id) return false;
      const rows = Array.isArray(groupData.teams) ? groupData.teams : [];
      if (rows.length !== 4 || rows.some((row: any) => !row?.id)) return false;

      const teamIds = rows.map((row: any) => String(row.id).trim());
      if (teamIds.some((id: string) => !id) || new Set(teamIds).size !== 4) return false;
      for (const id of teamIds) {
        if (allTeamIds.has(id)) return false;
        allTeamIds.add(id);
      }
      groupTeamsById[groupDoc.id] = teamIds;
    }

    if (expectedGroupIds.size !== 0 || allTeamIds.size !== maxParticipants) return false;
  }

  return isTournamentStageMatchSetComplete(
    snap.docs.map((doc: any) => ({ id: doc.id, data: doc.data() || {} })),
    stage,
    maxParticipants,
    groupTeamsById,
  );
}
function expectedStageMatchCount(maxParticipants: number, stage: string) {
  if (stage === 'groups') return (maxParticipants / 4) * 6;
  if (stage === 'round_of_16') return maxParticipants === 32 ? 8 : 0;
  if (stage === 'quarterfinal') return 4;
  if (stage === 'semifinal') return 2;
  if (stage === 'final') return 1;
  return 0;
}

/**
 * Final tournament results and participant history are separate documents.
 * Keep a durable pending marker until every human profile receives its
 * idempotent arrayUnion entry, so an interrupted cron run can resume.
 */
/**
 * Commit stage advancement only while the tournament remains on the expected
 * source stage. Deterministic IDs make retries safe; stale workers cannot
 * overwrite fixtures after a newer stage has already advanced.
 */
async function commitTournamentStageTransition(
  db: any, tournamentId: string, expectedStage: string, nextStage: string,
  fixtures: Array<Record<string, any>>,
) {
  const tournamentRef = db.collection('tournaments_v1').doc(tournamentId);
  return db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
    const tournamentSnap = await t.get(tournamentRef);
    if (!tournamentSnap.exists) return false;
    const current = tournamentSnap.data() || {};
    if (current.stage !== expectedStage || !['groups', 'active'].includes(String(current.status))) return false;
    const fixtureRefs = fixtures.map(fixture => tournamentRef.collection('matches').doc(String(fixture.id)));
    const existingSnaps = await Promise.all(fixtureRefs.map((ref: any) => t.get(ref)));
    for (let index = 0; index < fixtures.length; index++) {
      const fixture = fixtures[index];
      const existing = existingSnaps[index];
      if (!existing.exists) continue;
      const data = existing.data() || {};
      if (!isTournamentStageFixtureCompatible(data, fixture)) {
        throw new Error('TOURNAMENT_STAGE_FIXTURE_CONFLICT');
      }
    }
    fixtures.forEach((fixture, index) => {
      if (!existingSnaps[index].exists) t.create(fixtureRefs[index], { ...fixture, createdAt: FieldValue.serverTimestamp() });
    });
    t.update(tournamentRef, { stage: nextStage, status: 'active', updatedAt: FieldValue.serverTimestamp() });
    return true;
  });
}
async function advanceTournament(db: any, tournament: any, now: number) {
  const ref = db.collection('tournaments_v1').doc(tournament.id);
  const stage = tournament.stage as Stage;
  if (stage === 'groups') {
    if (!(await stageMatchesDone(ref, 'groups', expectedStageMatchCount(Number(tournament.maxParticipants), 'groups'), Number(tournament.maxParticipants)))) return false;
    const groupsSnap = await ref.collection('groups').get();
    const expectedGroups = Number(tournament.maxParticipants) / 4;
    if (groupsSnap.docs.length !== expectedGroups) return false;
    const winners: Team[] = [];
    const runners: Team[] = [];
    const groupIds = new Set<string>();
    groupsSnap.docs.sort((a: any, b: any) => a.id.localeCompare(b.id)).forEach((d: any) => {
      if (groupIds.has(d.id)) throw new Error('DUPLICATE_TOURNAMENT_GROUP');
      groupIds.add(d.id);
      const rows = Array.isArray(d.data()?.teams) ? d.data().teams : [];
      if (rows.length !== 4 || rows.some((row: any) => !row?.id)) throw new Error(`INVALID_GROUP_STANDINGS:${d.id}`);
      if (new Set(rows.map((row: any) => row.id)).size !== 4) throw new Error(`DUPLICATE_GROUP_TEAM:${d.id}`);
      winners.push({ id: rows[0].id, name: rows[0].name, isBot: !!rows[0].isBot });
      runners.push({ id: rows[1].id, name: rows[1].name, isBot: !!rows[1].isBot });
    });
    if (winners.length !== expectedGroups || runners.length !== expectedGroups) return false;
    if (new Set([...winners, ...runners].map(team => team.id)).size !== expectedGroups * 2) {
      throw new Error('DUPLICATE_KNOCKOUT_QUALIFIER');
    }
    const pairs = drawKnockoutPairs(winners, runners, tournament.id);
    if (pairs.length !== expectedGroups || new Set(pairs.flatMap(pair => pair.map(team => team.id))).size !== expectedGroups * 2) {
      throw new Error('INVALID_KNOCKOUT_PAIRING');
    }
    const nextStage = stageForParticipants(Number(tournament.maxParticipants));
    const fixtures = pairs.map(([home, away], index) => {
      const matchId = `${nextStage}_${index + 1}`;
      return {
        id: matchId, tournamentId: tournament.id, stage: nextStage, round: 1, index: index + 1,
        homeId: home.id, awayId: away.id, homeName: home.name, awayName: away.name,
        bestOf: 2, scheduledAt: addMinutes(Number(tournament.startAt), stageStartOffset(Number(tournament.maxParticipants), nextStage)), status: 'scheduled',
      };
    });
    return commitTournamentStageTransition(db, tournament.id, stage, nextStage, fixtures);
  }

  if (['round_of_16', 'quarterfinal', 'semifinal'].includes(stage)) {
    if (!(await stageMatchesDone(ref, stage, expectedStageMatchCount(Number(tournament.maxParticipants), stage), Number(tournament.maxParticipants)))) return false;
    const matches = await ref.collection('matches').where('stage', '==', stage).get();
    const ordered = matches.docs.sort((a: any, b: any) => Number(a.data()?.index || 0) - Number(b.data()?.index || 0));
    const stageExpected = expectedStageMatchCount(Number(tournament.maxParticipants), stage);
    if (ordered.length !== stageExpected) return false;
    const winners = ordered.map((d: any) => d.data()).map((m: any) => ({ id: m.winnerId, name: m.winnerName })).filter((x: any) => x.id);
    const nextStage: Stage = stage === 'round_of_16' ? 'quarterfinal' : stage === 'quarterfinal' ? 'semifinal' : 'final';
    if (winners.length !== stageExpected || new Set(winners.map((team: any) => team.id)).size !== winners.length || winners.length < 2 || winners.length % 2 !== 0) return false;
    const fixtures = [];
    for (let i = 0; i < winners.length; i += 2) {
      const home = winners[i], away = winners[i + 1];
      const matchId = `${nextStage}_${i / 2 + 1}`;
      fixtures.push({
        id: matchId, tournamentId: tournament.id, stage: nextStage, round: 1, index: i / 2 + 1,
        homeId: home.id, awayId: away.id, homeName: home.name, awayName: away.name,
        bestOf: 2, scheduledAt: addMinutes(Number(tournament.startAt), stageStartOffset(Number(tournament.maxParticipants), nextStage)), status: 'scheduled',
      });
    }
    return commitTournamentStageTransition(db, tournament.id, stage, nextStage, fixtures);
  }

  if (stage === 'final') {
    if (!(await stageMatchesDone(ref, 'final', 1, Number(tournament.maxParticipants)))) return false;
    const finalSnap = await ref.collection('matches').where('stage', '==', 'final').limit(1).get();
    const finalMatch = finalSnap.docs[0]?.data();
    if (!finalMatch?.winnerId) return false;
    const completedTournament = await db.runTransaction(async (t: any) => {
    const resetConfigSnap = await t.get(db.collection('system_v1').doc('season_config'));
    const resetState = resetConfigSnap.exists ? resetConfigSnap.data() || {} : {};
    if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
      throw new Error('STAGING_SEASON_ONE_RESET_IN_PROGRESS');
    }
      const fresh = await t.get(ref);
      if (!fresh.exists) return null;
      const current = fresh.data() || {};

      // If another cron invocation already committed the final result, reuse
      // its stable timestamp and only resume the pending profile sync.
      if (current.status === 'completed') {
        if (current.historySyncStatus !== 'pending') return null;
        return { id: tournament.id, ...current };
      }
      if (current.stage !== 'final' || current.status === 'completed') return null;

      const finishedAt = Date.now();
      const completed = {
        ...current,
        id: tournament.id,
        status: 'completed',
        stage: 'completed',
        winnerId: finalMatch.winnerId,
        winnerName: finalMatch.winnerName,
        finishedAt,
        historySyncStatus: 'pending',
      };
      t.update(ref, {
        stage: 'completed',
        status: 'completed',
        winnerId: finalMatch.winnerId,
        winnerName: finalMatch.winnerName,
        finishedAt,
        historySyncStatus: 'pending',
        updatedAt: FieldValue.serverTimestamp(),
      });
      return completed;
    });
    if (!completedTournament) return false;

    await syncCompletedTournamentHistory(db, completedTournament);
    return true;
  }

  return false;
}

export async function runTournamentCycle(cronToken: string) {
  try {
    assertCronSecret(cronToken);
  } catch {
    return { success: false, error: 'UNAUTHORIZED' };
  }
  const db = getAdminDb();
  const resetConfig = await db.collection('system_v1').doc('season_config').get();
  const resetState = resetConfig.exists ? resetConfig.data() || {} : {};
  if (resetState.stagingSeasonOneResetInProgress === true || resetState.stagingFreshSeasonOneReset === true) {
    return { success: true, skipped: true, reason: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS' };
  }
  let generated: { date: string; created: string[] };
  try {
    generated = await generateDailyTournamentsInternal();
  } catch (error: any) {
    if (error?.message === 'STAGING_SEASON_ONE_RESET_IN_PROGRESS') {
      return { success: true, skipped: true, reason: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS', writesStarted: false };
    }
    throw error;
  }

  const now = Date.now();
  let historiesSynced = 0;
  const attentionTournamentIds = new Set<string>();
  const pendingHistorySnap = await db.collection('tournaments_v1').where('historySyncStatus', '==', 'pending').get();
  for (const pendingDoc of pendingHistorySnap.docs) {
    const pendingTournament = { id: pendingDoc.id, ...pendingDoc.data() } as any;
    if (pendingTournament.status !== 'completed') continue;
    try {
      if (await syncCompletedTournamentHistory(db, pendingTournament)) historiesSynced++;
    } catch (error) {
      console.error('[TOURNAMENT HISTORY SYNC] retry pending:', pendingDoc.id, error);
    }
    try {
      const health = await reconcileTournamentOperationalHealth(db, pendingDoc.ref);
      if (health.operationalStatus === 'attention_required') attentionTournamentIds.add(pendingDoc.id);
    } catch (error) {
      console.error('[TOURNAMENT HISTORY HEALTH] reconcile pending:', pendingDoc.id, error);
    }
  }

  const snap = await db.collection('tournaments_v1')
    .where('status', 'in', ['registration', 'initializing', 'groups', 'active']).get();
  let initialized = 0;
  let resolved = 0;
  let advanced = 0;
  let retryExhaustedMatches = 0;
  let unsupportedRegistrationTournaments = 0;

  for (const doc of snap.docs) {
    const tournament = { id: doc.id, ...doc.data() } as any;
    if ((tournament.status === 'registration' && now >= Number(tournament.startAt)) ||
        tournament.status === 'initializing') {
      if (await initializeTournament(db, tournament.id, now)) {
        initialized++;
      } else {
        const latest = await doc.ref.get();
        const latestData = latest.exists ? latest.data() || {} : {};
        if (latestData.registrationOperationalStatus === 'attention_required') {
          unsupportedRegistrationTournaments++;
          attentionTournamentIds.add(doc.id);
        }
      }
      continue;
    }

    const matchesSnap = await doc.ref.collection('matches')
      .where('status', 'in', ['scheduled', 'error', 'processing']).get();
    for (const matchDoc of matchesSnap.docs) {
      const match = matchDoc.data() || {};
      if (Number(match.scheduledAt) <= now) {
        if (await resolveTournamentMatch(db, tournament.id, matchDoc.id, now)) resolved++;
      }
    }

    const fresh = (await doc.ref.get()).data();
    if (fresh && fresh.status !== 'completed') {
      if (await advanceTournament(db, { id: doc.id, ...fresh }, now)) {
        advanced++;
        const afterAdvance = await doc.ref.get();
        const afterData = afterAdvance.exists ? afterAdvance.data() || {} : {};
        if (afterData.status === 'completed' && afterData.historySyncStatus === 'completed') historiesSynced++;
      }
    }

    const health = await reconcileTournamentOperationalHealth(db, doc.ref);
    retryExhaustedMatches += health.retryExhaustedMatchCount;
    if (health.operationalStatus === 'attention_required') attentionTournamentIds.add(doc.id);
  }

  const finalPendingHistorySnap = await db.collection('tournaments_v1').where('historySyncStatus', '==', 'pending').get();
  let historiesPending = 0;
  let historiesAttentionRequired = 0;
  for (const pendingDoc of finalPendingHistorySnap.docs) {
    const pending = pendingDoc.data() || {};
    if (pending.status !== 'completed') continue;
    historiesPending++;
    if (pending.historySyncOperationalStatus === 'attention_required') {
      historiesAttentionRequired++;
      attentionTournamentIds.add(pendingDoc.id);
    }
  }

  const success = retryExhaustedMatches === 0 && historiesPending === 0 && unsupportedRegistrationTournaments === 0;
  const error = retryExhaustedMatches > 0
    ? TOURNAMENT_MATCH_RETRY_EXHAUSTED
    : unsupportedRegistrationTournaments > 0
      ? 'TOURNAMENT_REGISTRATION_VERSION_UNSUPPORTED'
      : historiesPending > 0 ? 'TOURNAMENT_HISTORY_SYNC_PENDING' : undefined;

  return {
    success,
    ...(error ? { error } : {}),
    generated,
    initialized,
    resolved,
    advanced,
    historiesSynced,
    historiesPending,
    historiesAttentionRequired,
    unsupportedRegistrationTournaments,
    retryExhaustedMatches,
    tournamentsRequiringAttention: attentionTournamentIds.size,
  };
}

export async function getTournamentCatalogAction(idToken: string) {
  try {
    await requireServerActor(idToken);
    const db = getAdminDb();
    const date = getMoscowDateString();
    const tournamentsRef = db.collection('tournaments_v1');
    // Keep a tournament discoverable until it finishes, even if delayed matches
    // carry it past Moscow midnight. Registration remains scoped to today's set.
    const [todaySnap, activeSnap] = await Promise.all([
      tournamentsRef.where('date', '==', date).get(),
      tournamentsRef.where('status', 'in', ['initializing', 'groups', 'active']).get(),
    ]);
    return {
      success: true,
      tournaments: toSerializable(mergeTournamentCatalogEntries(
        todaySnap.docs.map((doc: any) => ({ ...doc.data(), id: doc.id })),
        activeSnap.docs.map((doc: any) => ({ ...doc.data(), id: doc.id })),
      )),
    };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TOURNAMENT_LIST_FAILED', tournaments: [] };
  }
}

export async function getTournamentDetailsAction(idToken: string, tournamentId: string) {
  try {
    await requireServerActor(idToken);
    const db = getAdminDb();
    const ref = db.collection('tournaments_v1').doc(tournamentId);
    const snap = await ref.get();
    if (!snap.exists) throw new Error('TOURNAMENT_NOT_FOUND');
    const [participantsSnap, groupsSnap, matchesSnap] = await Promise.all([
      ref.collection('participants').get(),
      ref.collection('groups').get(),
      ref.collection('matches').get(),
    ]);
    return toSerializable({
      success: true,
      tournament: { id: snap.id, ...snap.data() },
      participants: participantsSnap.docs.map((d: any) => ({ id: d.id, ...d.data() })),
      groups: groupsSnap.docs.map((d: any) => ({ id: d.id, ...d.data() })),
      matches: matchesSnap.docs.map((d: any) => ({ id: d.id, ...d.data() })),
    });
  } catch (e: any) {
    return { success: false, error: e?.message || 'TOURNAMENT_DETAILS_FAILED' };
  }
}

export async function getTournamentHistoryAction(idToken: string) {
  try {
    await requireServerActor(idToken);
    const db = getAdminDb();
    const snap = await db.collection('tournaments_v1').where('status', '==', 'completed').get();
    return { success: true, tournaments: toSerializable(snap.docs.map((d: any) => ({ id: d.id, ...d.data() }))) };
  } catch (e: any) {
    return { success: false, error: e?.message || 'TOURNAMENT_HISTORY_FAILED', tournaments: [] };
  }
}


test('tournament settlement rejects a fixture whose identity changed after simulation', () => {
  const simulated = {
    id: 'groups_A_1_1', tournamentId: 'daily-cup', stage: 'groups', groupId: 'A',
    round: 1, index: 1, homeId: 'team-a', awayId: 'team-b', bestOf: 2, scheduledAt: 1_800_000_000_000,
  };
  assert.equal(isTournamentMatchSettlementIdentityCurrent(simulated, { ...simulated, status: 'processing' }), true);

  for (const patch of [
    { id: 'another-match' },
    { tournamentId: 'another-cup' },
    { stage: 'semifinal' },
    { groupId: 'B' },
    { round: 2 },
    { index: 2 },
    { homeId: 'team-c' },
    { awayId: 'team-c' },
    { bestOf: 3 },
    { scheduledAt: simulated.scheduledAt + 60_000 },
  ]) {
    assert.equal(isTournamentMatchSettlementIdentityCurrent(simulated, { ...simulated, ...patch }), false);
  }
  assert.equal(isTournamentMatchSettlementIdentityCurrent(simulated, null), false);
});

test('tournament match finalization checks the simulated fixture identity before publishing results', () => {
  const start = source.indexOf('async function resolveTournamentMatch');
  const end = source.indexOf('async function stageMatchesDone', start);
  const resolver = source.slice(start, end);
  const identityGuard = resolver.indexOf('isTournamentMatchSettlementIdentityCurrent(m, freshData)');
  const resultWrite = resolver.indexOf("t.update(matchRef, {\n        status: 'finished'");
  assert.ok(identityGuard >= 0 && resultWrite > identityGuard);
  assert.match(resolver, /TOURNAMENT_MATCH_IDENTITY_CHANGED_DURING_SETTLEMENT/);
});
