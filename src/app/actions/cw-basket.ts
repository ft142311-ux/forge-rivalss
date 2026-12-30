'use server';

import { randomUUID } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import { MATCH_COLLECTIONS } from '@/app/lib/match-storage';
import { allocateNumericMatchIds } from '@/app/lib/match-id-allocator';
import { buildCwBasketFixtureKey } from '@/app/lib/match-fixture-identity';
import { timestampToMillis } from '@/app/lib/timestamp-utils';

const CW_QUEUE_TTL_MS = 5 * 60 * 1000;
const CW_MATCH_DELAY_MS = 15 * 60 * 1000;
const CW_CANDIDATE_SCAN_LIMIT = 25;

type QueueEntry = {
  userId?: string;
  userName?: string;
  status?: string;
  expiresAt?: { toMillis?: () => number };
  createdAt?: { toMillis?: () => number };
  matchedWithId?: string | null;
  matchedWithName?: string | null;
  matchId?: string | null;
  queueGenerationId?: string;
};

function getQueueExpiryMs(entry: QueueEntry): number {
  const explicit = entry.expiresAt?.toMillis?.() || 0;
  if (explicit > 0) return explicit;
  const created = entry.createdAt?.toMillis?.() || 0;
  return created > 0 ? created + CW_QUEUE_TTL_MS : 0;
}

async function assertNoActiveFriendlyState(t: any, db: Firestore, uid: string, nowMs: number) {
  const lobbyRef = db.collection('friendly_lobbies_v3').doc(uid);
  const [lobbySnap, hostedSnap, challengedSnap, associationHostedSnap, associationChallengedSnap] = await Promise.all([
    t.get(lobbyRef),
    t.get(db.collection(MATCH_COLLECTIONS.friendly).where('hostId', '==', uid).limit(25)),
    t.get(db.collection(MATCH_COLLECTIONS.friendly).where('challengerId', '==', uid).limit(25)),
    t.get(db.collection(MATCH_COLLECTIONS.association).where('hostId', '==', uid).limit(25)),
    t.get(db.collection(MATCH_COLLECTIONS.association).where('challengerId', '==', uid).limit(25)),
  ]);

  if (lobbySnap.exists) {
    const lobby = lobbySnap.data() || {};
    const status = String(lobby.status || '');
    const expiryMs = lobby.expiresAt?.toMillis?.() || ((lobby.createdAt?.toMillis?.() || 0) + 5 * 60 * 1000);
    if ((status === 'searching' || status === 'challenged') && expiryMs > nowMs) {
      throw new Error('CW_USER_HAS_ACTIVE_FRIENDLY_LOBBY');
    }
  }

  const activeMatch = [...hostedSnap.docs, ...challengedSnap.docs, ...associationHostedSnap.docs, ...associationChallengedSnap.docs].some((doc: any) => {
    const status = String(doc.data()?.status || '');
    return status === 'scheduled' || status === 'starting';
  });
  if (activeMatch) throw new Error('CW_USER_HAS_ACTIVE_FRIENDLY_MATCH');
}

async function readProfileInTransaction(t: any, db: Firestore, uid: string) {
  const snap = await t.get(db.collection('players_v14').doc(uid));
  if (!snap.exists) throw new Error('PLAYER_NOT_FOUND');
  return snap.data() || {};
}

function hasActiveFriendlyStateFromSnapshots(snapshots: any[], lobbySnap: any, nowMs: number): boolean {
  const lobby = lobbySnap.data() || {};
  const lobbyStatus = String(lobby.status || '');
  const lobbyExpiry = lobby.expiresAt?.toMillis?.() || ((lobby.createdAt?.toMillis?.() || 0) + 5 * 60 * 1000);
  const activeMatch = snapshots.flatMap((snap) => snap.docs || []).some((doc: any) => {
    const status = String(doc.data()?.status || '');
    return status === 'scheduled' || status === 'starting';
  });
  return ((lobbyStatus === 'searching' || lobbyStatus === 'challenged') && lobbyExpiry > nowMs) || activeMatch;
}

/**
 * Joins the caller to CW Basket. Candidate discovery and ID reservation happen
 * outside the final pairing transaction; that transaction revalidates both
 * immutable queue generations before publishing the canonical match.
 */
export async function joinCwBasketQueueAction(idToken: string) {
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const nowMs = Date.now();
  const now = Timestamp.fromMillis(nowMs);
  const ownQueueRef = db.collection('cw_basket_v2').doc(uid);

  // Phase 1: create/recover the caller's queue generation. Retries preserve it.
  const prepared = await db.runTransaction(async (t: any) => {
    const [ownQueueSnap, ownProfile] = await Promise.all([
      t.get(ownQueueRef),
      readProfileInTransaction(t, db, uid),
    ]);
    const ownQueue = (ownQueueSnap.exists ? ownQueueSnap.data() : {}) as QueueEntry;

    if (ownQueue.status === 'matched' && ownQueue.matchId) {
      const matchRef = db.collection(MATCH_COLLECTIONS.association).doc(String(ownQueue.matchId));
      let matchSnap = await t.get(matchRef);
      if (!matchSnap.exists) {
        const legacyRef = db.collection(MATCH_COLLECTIONS.friendly).doc(String(ownQueue.matchId));
        matchSnap = await t.get(legacyRef);
      }
      const match = matchSnap.exists ? matchSnap.data() || {} : {};
      if (match.status === 'scheduled' || match.status === 'starting') {
        return {
          kind: 'matched' as const,
          result: {
            success: true as const,
            status: 'matched' as const,
            matchId: String(ownQueue.matchId),
            matchedWithId: String(ownQueue.matchedWithId || ''),
            matchedWithName: String(ownQueue.matchedWithName || 'Manager'),
            matchStartTime: match.scheduledStartAt?.toDate?.().toISOString?.() || null,
          },
        };
      }
    }

    await assertNoActiveFriendlyState(t, db, uid, nowMs);
    if (ownQueue.status === 'searching' && getQueueExpiryMs(ownQueue) > nowMs && ownQueue.queueGenerationId) {
      return {
        kind: 'searching' as const,
        generationId: ownQueue.queueGenerationId,
        expiresAtMs: getQueueExpiryMs(ownQueue),
      };
    }

    const generationId = randomUUID();
    const ownName = String(ownProfile.clubName || ownProfile.displayName || 'Manager').trim() || 'Manager';
    const expiresAt = Timestamp.fromMillis(nowMs + CW_QUEUE_TTL_MS);
    t.set(ownQueueRef, {
      userId: uid,
      userName: ownName,
      status: 'searching',
      queueGenerationId: generationId,
      matchedWithId: null,
      matchedWithName: null,
      matchId: null,
      matchStartTime: null,
      createdAt: now,
      expiresAt,
      updatedAt: now,
    });
    return { kind: 'prepared' as const, generationId, expiresAtMs: expiresAt.toMillis() };
  });

  if (prepared.kind === 'matched') return prepared.result;
  if (prepared.kind === 'searching') {
    // Existing queue generation remains eligible for matchmaking. Do not return
    // early: a caller may be retrying after an opponent became available.
  }

  const ownQueueSnap = await ownQueueRef.get();
  if (!ownQueueSnap.exists) throw new Error('CW_QUEUE_PREPARATION_LOST');
  const ownQueue = (ownQueueSnap.data() || {}) as QueueEntry;
  const ownGeneration = String(ownQueue.queueGenerationId || '');
  if (!ownGeneration || ownQueue.status !== 'searching' || getQueueExpiryMs(ownQueue) <= Date.now()) {
    throw new Error('CW_QUEUE_PREPARATION_STALE');
  }

  const ownProfileSnap = await db.collection('players_v14').doc(uid).get();
  if (!ownProfileSnap.exists) throw new Error('PLAYER_NOT_FOUND');
  const ownProfile = ownProfileSnap.data() || {};
  const ownName = String(ownProfile.clubName || ownProfile.displayName || 'Manager').trim() || 'Manager';

  // Phase 2: discover an eligible candidate. Candidates without generation
  // tokens are skipped until they re-enter through this server action.
  const candidatesSnap = await db.collection('cw_basket_v2')
    .where('status', '==', 'searching')
    .limit(CW_CANDIDATE_SCAN_LIMIT)
    .get();

  let selected: { id: string; ref: any; entry: QueueEntry; profile: Record<string, any> } | null = null;
  for (const candidateSnap of candidatesSnap.docs) {
    if (candidateSnap.id === uid) continue;
    const entry = (candidateSnap.data() || {}) as QueueEntry;
    if (entry.userId !== candidateSnap.id || entry.status !== 'searching' ||
        !entry.queueGenerationId || getQueueExpiryMs(entry) <= Date.now()) continue;

    const [profileSnap, lobbySnap, hostedSnap, challengedSnap, associationHostedSnap, associationChallengedSnap] = await Promise.all([
      db.collection('players_v14').doc(candidateSnap.id).get(),
      db.collection('friendly_lobbies_v3').doc(candidateSnap.id).get(),
      db.collection(MATCH_COLLECTIONS.friendly).where('hostId', '==', candidateSnap.id).limit(25).get(),
      db.collection(MATCH_COLLECTIONS.friendly).where('challengerId', '==', candidateSnap.id).limit(25).get(),
      db.collection(MATCH_COLLECTIONS.association).where('hostId', '==', candidateSnap.id).limit(25).get(),
      db.collection(MATCH_COLLECTIONS.association).where('challengerId', '==', candidateSnap.id).limit(25).get(),
    ]);
    if (!profileSnap.exists || hasActiveFriendlyStateFromSnapshots(
      [hostedSnap, challengedSnap, associationHostedSnap, associationChallengedSnap],
      lobbySnap,
      Date.now(),
    )) continue;

    selected = {
      id: candidateSnap.id,
      ref: candidateSnap.ref,
      entry,
      profile: profileSnap.data() || {},
    };
    break;
  }

  if (!selected) {
    return {
      success: true as const,
      status: 'searching' as const,
      expiresAtMs: getQueueExpiryMs(ownQueue),
    };
  }

  // Reserve the shared global ID outside the final Firestore transaction.
  const fixtureKey = buildCwBasketFixtureKey({
    userA: uid,
    generationA: ownGeneration,
    userB: selected.id,
    generationB: String(selected.entry.queueGenerationId),
  });
  const [allocation] = await allocateNumericMatchIds(db, [{ fixtureKey }]);
  const matchId = allocation.matchId;
  const matchRef = db.collection(MATCH_COLLECTIONS.association).doc(matchId);
  const scheduledStartAt = Timestamp.fromMillis(Date.now() + CW_MATCH_DELAY_MS);

  // Phase 3: atomic final validation + publication. If another worker won the
  // race, this transaction aborts and the reserved ID remains safely unused.
  const result = await db.runTransaction(async (t: any) => {
    const [freshOwnSnap, freshCandidateSnap, freshOwnProfile, freshCandidateProfile] = await Promise.all([
      t.get(ownQueueRef),
      t.get(selected!.ref),
      readProfileInTransaction(t, db, uid),
      readProfileInTransaction(t, db, selected!.id),
    ]);
    if (!freshOwnSnap.exists || !freshCandidateSnap.exists) throw new Error('CW_QUEUE_PAIR_CHANGED');
    const freshOwn = (freshOwnSnap.data() || {}) as QueueEntry;
    const freshCandidate = (freshCandidateSnap.data() || {}) as QueueEntry;
    if (freshOwn.status !== 'searching' || freshCandidate.status !== 'searching' ||
        freshOwn.queueGenerationId !== ownGeneration ||
        freshCandidate.queueGenerationId !== selected!.entry.queueGenerationId ||
        getQueueExpiryMs(freshOwn) <= Date.now() ||
        getQueueExpiryMs(freshCandidate) <= Date.now()) {
      throw new Error('CW_QUEUE_PAIR_CHANGED');
    }
    await assertNoActiveFriendlyState(t, db, uid, Date.now());
    await assertNoActiveFriendlyState(t, db, selected!.id, Date.now());

    const ownClubName = String(freshOwnProfile.clubName || freshOwnProfile.displayName || 'Manager').trim() || 'Manager';
    const opponentName = String(freshCandidateProfile.clubName || freshCandidateProfile.displayName || freshCandidate.userName || 'Manager').trim() || 'Manager';
    const finalStartAt = Timestamp.fromMillis(Date.now() + CW_MATCH_DELAY_MS);

    t.create(matchRef, {
      id: matchId,
      matchId,
      fixtureKey,
      matchType: 'basket',
      source: 'cw-basket',
      status: 'scheduled',
      hostId: selected!.id,
      homeClubCreatedAtMs: timestampToMillis(freshCandidateProfile.createdAt),
      awayClubCreatedAtMs: timestampToMillis(freshOwnProfile.createdAt),
      hostName: opponentName,
      hostLogo: freshCandidateProfile.clubLogo || null,
      challengerId: uid,
      challengerName: ownClubName,
      challengerLogo: freshOwnProfile.clubLogo || null,
      createdAt: Timestamp.fromMillis(Date.now()),
      scheduledStartAt: finalStartAt,
      startedAt: null,
      sourceLobbyId: `cw-basket:${selected!.id}:${uid}:${ownGeneration}:${selected!.entry.queueGenerationId}`,
    });
    t.set(selected!.ref, {
      status: 'matched',
      matchedWithId: uid,
      matchedWithName: ownClubName,
      matchId,
      matchStartTime: finalStartAt.toDate().toISOString(),
      scheduledStartAt: finalStartAt,
      updatedAt: Timestamp.fromMillis(Date.now()),
    }, { merge: true });
    t.set(ownQueueRef, {
      userId: uid,
      userName: ownClubName,
      status: 'matched',
      matchedWithId: selected!.id,
      matchedWithName: opponentName,
      matchId,
      matchStartTime: finalStartAt.toDate().toISOString(),
      scheduledStartAt: finalStartAt,
      expiresAt: null,
      updatedAt: Timestamp.fromMillis(Date.now()),
    }, { merge: true });

    return {
      success: true as const,
      status: 'matched' as const,
      matchId,
      matchedWithId: selected!.id,
      matchedWithName: opponentName,
      matchStartTime: finalStartAt.toDate().toISOString(),
    };
  });

  return result;
}

export async function cancelCwBasketQueueAction(idToken: string) {
  const { uid } = await requireServerActor(idToken);
  const db = getAdminDb();
  const queueRef = db.collection('cw_basket_v2').doc(uid);

  await db.runTransaction(async (t: any) => {
    const snap = await t.get(queueRef);
    if (!snap.exists) return;
    const entry = snap.data() || {};
    if (entry.userId !== uid) throw new Error('FORBIDDEN');
    if (entry.status === 'matched') throw new Error('CW_MATCH_ALREADY_ASSIGNED');
    if (entry.status !== 'searching') throw new Error('CW_QUEUE_NOT_ACTIVE');
    t.delete(queueRef);
  });

  return { success: true as const };
}
