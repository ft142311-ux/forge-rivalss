import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { initializeApp as initializeClientApp, deleteApp as deleteClientApp } from 'firebase/app';
import { getAuth as getClientAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore as getClientFirestore, connectFirestoreEmulator, doc, getDoc } from 'firebase/firestore';

const require = createRequire(import.meta.url);
const {
  buildBotClub,
  isValidBotClub,
  recoverCancelledRetirement,
  retireInactiveClub,
  runClubInactivitySweep,
} = require('../functions/club-inactivity-sweep.js');
const { recordUserActivityUnlessRetiring } = require('../functions/club-activity-fence.js');
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT || 'demo-forge-rivals';

test('bot club validator accepts the canonical five-player roster and rejects corruption', () => {
  const botId = 'BOT_ALPHA_L2_G1_R3';
  const bot = buildBotClub(botId, 'Test Bot');
  assert.equal(isValidBotClub(bot, botId), true);

  const missingLineup = structuredClone(bot);
  delete missingLineup.lineup.support;
  assert.equal(isValidBotClub(missingLineup, botId), false);

  const duplicatePlayer = structuredClone(bot);
  duplicatePlayer.ownedPlayers[4].id = duplicatePlayer.ownedPlayers[0].id;
  assert.equal(isValidBotClub(duplicatePlayer, botId), false);

  const invalidRating = structuredClone(bot);
  invalidRating.ownedPlayers[0].overallRating = 0;
  assert.equal(isValidBotClub(invalidRating, botId), false);

  assert.equal(isValidBotClub({ ...bot, id: 'BOT_OTHER' }, botId), false);
});

test('Firestore rules deny a retired account access to its active club data', {
  skip: !emulatorHost || !process.env.FIREBASE_AUTH_EMULATOR_HOST,
}, async (t) => {
  const firestoreHost = emulatorHost.split(':')[0];
  const firestorePort = Number(emulatorHost.split(':')[1]);
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const testProjectId = process.env.GCLOUD_PROJECT || 'demo-forge-rivals';
  const adminApp = initializeApp({ projectId: testProjectId }, `retired-rules-admin-${randomUUID()}`);
  const adminDb = getFirestore(adminApp);
  const adminAuth = getAuth(adminApp);
  const email = `retired-rules-${randomUUID()}@example.test`;
  const password = 'TestPassword123!';
  const authUser = await adminAuth.createUser({ email, password });
  const uid = authUser.uid;
  const playerRef = adminDb.collection('players_v14').doc(uid);
  const pendingRef = adminDb.collection('inactive_club_retirements_v1').doc(uid);
  const retiredRef = adminDb.collection('inactive_clubs_v1').doc(uid);

  const clientApp = initializeClientApp({
    apiKey: 'fake-api-key',
    authDomain: 'localhost',
    projectId: testProjectId,
  }, `retired-rules-client-${randomUUID()}`);
  const clientAuth = getClientAuth(clientApp);
  const clientDb = getClientFirestore(clientApp);
  connectAuthEmulator(clientAuth, `http://${authHost}`, { disableWarnings: true });
  connectFirestoreEmulator(clientDb, firestoreHost, firestorePort);

  t.after(async () => {
    await signOut(clientAuth).catch(() => undefined);
    await playerRef.delete().catch(() => undefined);
    await pendingRef.delete().catch(() => undefined);
    await retiredRef.delete().catch(() => undefined);
    await adminAuth.deleteUser(uid).catch(() => undefined);
    await deleteClientApp(clientApp);
    await deleteApp(adminApp);
  });

  await playerRef.set({ id: uid, clubName: 'Rules Test Club' });
  await signInWithEmailAndPassword(clientAuth, email, password);
  const playerDoc = doc(clientDb, 'players_v14', uid);
  assert.equal((await getDoc(playerDoc)).exists(), true);

  await pendingRef.set({ uid, phase: 'PENDING_AUTH_DISABLE' });
  await assert.rejects(
    getDoc(playerDoc),
    (error) => error && error.code === 'permission-denied',
  );

  await pendingRef.set({ uid, phase: 'CANCELLED' });
  await assert.rejects(
    getDoc(playerDoc),
    (error) => error && error.code === 'permission-denied',
  );

  await pendingRef.delete();
  await retiredRef.set({ uid, retiredAt: new Date() });
  await assert.rejects(
    getDoc(playerDoc),
    (error) => error && error.code === 'permission-denied',
  );

  // Even an authenticated client cannot read the private retirement archive
  // through the client Firestore SDK; archive access remains server-only.
  const retiredArchiveDoc = doc(clientDb, 'inactive_clubs_v1', uid);
  await assert.rejects(
    getDoc(retiredArchiveDoc),
    (error) => error && error.code === 'permission-denied',
  );
});

test('login activity handshake is blocked once retirement has been claimed', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const testProjectId = process.env.GCLOUD_PROJECT || 'demo-forge-rivals';
  const app = initializeApp({ projectId: testProjectId }, `activity-fence-test-${randomUUID()}`);
  const db = getFirestore(app);
  const auth = getAuth(app);
  const email = `activity-fence-${randomUUID()}@example.test`;
  const password = 'TestPassword123!';
  const authUser = await auth.createUser({ email, password });
  const uid = authUser.uid;

  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.ok(authHost, 'Auth Emulator must be enabled for this integration test');
  const signInUrl = `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`;
  const initialLogin = await fetch(signInUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(initialLogin.status, 200, 'password login works before account retirement');
  const initialTokens = await initialLogin.json();
  assert.ok(initialTokens.idToken, 'initial login returns an ID token');
  assert.ok(initialTokens.refreshToken, 'initial login returns a refresh token');

  const refreshUrl = `http://${authHost}/securetoken.googleapis.com/v1/token?key=fake-api-key`;
  const refreshSession = async (refreshToken) => fetch(refreshUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
  const refreshBeforeRevocation = await refreshSession(initialTokens.refreshToken);
  assert.equal(refreshBeforeRevocation.status, 200, 'refresh token works before retirement');

  await auth.updateUser(uid, { disabled: true });
  const disabledLogin = await fetch(signInUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  assert.equal(disabledLogin.status, 400, 'password login is rejected for disabled accounts');
  const disabledLoginBody = await disabledLogin.json();
  assert.match(String(disabledLoginBody.error?.message || ''), /USER_DISABLED/);

  await auth.revokeRefreshTokens(uid);
  const revokedRefresh = await refreshSession(initialTokens.refreshToken);
  assert.equal(revokedRefresh.status, 400, 'previous refresh token is rejected after revocation');
  const revokedRefreshBody = await revokedRefresh.json();
  assert.ok(
    /TOKEN_EXPIRED|INVALID_GRANT|USER_DISABLED|TOKEN_REVOKED/i.test(
      String(revokedRefreshBody.error?.message || revokedRefreshBody.error || ''),
    ),
    `expected a revoked/expired refresh-token error, received: ${JSON.stringify(revokedRefreshBody)}`,
  );

  await auth.updateUser(uid, { disabled: false });
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const retiredRef = db.collection('inactive_clubs_v1').doc(uid);
  const activityRef = db.collection('user_activity_v1').doc(uid);

  t.after(async () => {
    await pendingRef.delete().catch(() => undefined);
    await retiredRef.delete().catch(() => undefined);
    await activityRef.delete().catch(() => undefined);
    await auth.deleteUser(uid).catch(() => undefined);
    await deleteApp(app);
  });

  await activityRef.set({
    uid,
    lastActiveAt: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000),
  });
  const first = await recordUserActivityUnlessRetiring(db, uid);
  assert.deepEqual(first, { success: true });
  const before = await activityRef.get();
  assert.equal(before.exists, true);
  const beforeMillis = before.get('lastActiveAt')?.toMillis?.();
  assert.ok(Number.isFinite(beforeMillis));

  const now = new Date();
  const staleAuthRecord = {
    ...authUser,
    disabled: false,
    metadata: {
      ...authUser.metadata,
      lastSignInTime: new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000).toISOString(),
    },
  };
  const authWithStaleMetadata = {
    getUser: async () => staleAuthRecord,
    updateUser: (...args) => auth.updateUser(...args),
    revokeRefreshTokens: (...args) => auth.revokeRefreshTokens(...args),
  };
  const retirementAttempt = await retireInactiveClub({
    db,
    auth: authWithStaleMetadata,
    userRecord: staleAuthRecord,
    now,
  });
  assert.equal(retirementAttempt.action, 'SKIPPED_NOT_INACTIVE');
  assert.equal((await auth.getUser(uid)).disabled, false);

  await pendingRef.set({ uid, phase: 'PENDING_AUTH_DISABLE', requestedAt: new Date() });
  const blocked = await recordUserActivityUnlessRetiring(db, uid);
  assert.deepEqual(blocked, { success: false, error: 'ACCOUNT_RETIRING' });

  const conflictingWorker = await retireInactiveClub({
    db,
    auth: authWithStaleMetadata,
    userRecord: staleAuthRecord,
    now,
  });
  assert.equal(conflictingWorker.action, 'CANCELLED_PENDING_CLEANUP');
  assert.equal((await pendingRef.get()).exists, false);

  await pendingRef.set({ uid, phase: 'REVIEW_REQUIRED', requestedAt: new Date() });
  const skippedReview = await retireInactiveClub({
    db,
    auth: authWithStaleMetadata,
    userRecord: staleAuthRecord,
    now,
  });
  assert.equal(skippedReview.action, 'SKIPPED_REVIEW_REQUIRED');

  const after = await activityRef.get();
  assert.equal(after.get('lastActiveAt')?.toMillis?.(), beforeMillis);

  await pendingRef.delete();
  await retiredRef.set({ uid, retiredAt: new Date() });
  const permanentlyBlocked = await recordUserActivityUnlessRetiring(db, uid);
  assert.deepEqual(permanentlyBlocked, { success: false, error: 'ACCOUNT_RETIRED' });

  await retiredRef.delete();
  await pendingRef.set({ uid, phase: 'CANCELLED', cancellationReason: 'DEFERRED_MATCH_PROCESSING' });
  await auth.updateUser(uid, { disabled: true });
  const cancelledFence = await recordUserActivityUnlessRetiring(db, uid);
  assert.deepEqual(cancelledFence, { success: false, error: 'ACCOUNT_RETIRING' });
  assert.equal((await pendingRef.get()).get('phase'), 'CANCELLED');

  let recoveryClock = now.getTime();
  const recoveryClockNow = () => recoveryClock;
  const authRecoveryFailure = {
    getUser: (...args) => auth.getUser(...args),
    updateUser: async () => { throw new Error('SIMULATED_AUTH_REENABLE_FAILURE'); },
  };
  await assert.rejects(
    retireInactiveClub({
      db,
      auth: authRecoveryFailure,
      userRecord: { ...authUser, disabled: true, metadata: authUser.metadata },
      now,
      clock: recoveryClockNow,
    }),
    /SIMULATED_AUTH_REENABLE_FAILURE/,
  );
  assert.equal((await pendingRef.get()).get('phase'), 'CANCELLED');
  const stillFenced = await recordUserActivityUnlessRetiring(db, uid);
  assert.deepEqual(stillFenced, { success: false, error: 'ACCOUNT_RETIRING' });

  recoveryClock += 11 * 60 * 1000;
  const cancelledRecovery = await retireInactiveClub({
    db,
    auth,
    userRecord: { ...authUser, disabled: true, metadata: authUser.metadata },
    now: new Date(recoveryClock),
    clock: recoveryClockNow,
  });
  assert.equal(cancelledRecovery.action, 'CANCELLED_PENDING_CLEANUP');
  assert.equal((await auth.getUser(uid)).disabled, false);
  assert.equal((await pendingRef.get()).exists, false);

  // A pending claim must be resumed even when the Auth sign-in timestamp is
  // recent; otherwise a crash during race cancellation could leave the login
  // fence in place forever because the account is not a 90-day candidate.
  await pendingRef.set({
    uid,
    phase: 'PENDING_AUTH_DISABLE',
    leaseOwner: 'crashed-worker',
    leaseUntil: new Date(Date.now() - 60 * 1000),
    attempts: 1,
  });
  const sweepAuth = {
    getUser: (...args) => auth.getUser(...args),
    listUsers: async (_pageSize, pageToken) => ({
      users: pageToken ? [] : [await auth.getUser(uid)],
      pageToken: undefined,
    }),
  };
  const sweep = await runClubInactivitySweep({ db, auth: sweepAuth, now: new Date() });
  assert.equal(sweep.pendingOperationsScanned, 1);
  assert.equal(sweep.recoveredCancellations, 1);
  assert.equal((await pendingRef.get()).exists, false);
  assert.equal((await auth.getUser(uid)).disabled, false);
});

test('inactive club replacement is atomic and preserves completed match results', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  assert.equal(projectId, 'demo-forge-rivals');

  const testProjectId = `demo-inact-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-club-test-${randomUUID()}`);
  const db = getFirestore(app);
  const uid = `inactive-test-${randomUUID()}`;
  const season = 99;
  const division = 2;
  const group = 1;
  const rank = 3;
  const botId = `BOT_ALPHA_L${division}_G${group}_R${rank}`;
  const now = new Date('2026-11-13T12:00:00.000Z');
  const lastSignInTime = new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000).toISOString();
  const playerRef = db.collection('players_v14').doc(uid);
  const slotRef = db.collection('league_slots_v1').doc(`test_${uid}`);
  const historyRef = db.collection('league_slot_history_v1').doc(`${slotRef.id}_G1`);
  const tableRef = db.collection('league_tables_v2').doc(`table_v140_S${season}_LALPHA_V${division}_G${group}`);
  const archiveRef = db.collection('inactive_clubs_v1').doc(uid);
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const configRef = db.collection('system_v1').doc('season_config');
  const matchRefs = [];
  const botRef = db.collection('players_v14').doc(botId);
  const marketRef = db.collection('market_v7').doc(`active_bid_${uid}`);
  const sellerMarketRef = db.collection('market_v7').doc(`active_seller_${uid}`);
  const legacyBidMarketRef = db.collection('market_v7').doc(`active_legacy_bid_${uid}`);

  t.after(async () => {
    await playerRef.delete().catch(() => undefined);
    await slotRef.delete().catch(() => undefined);
    await historyRef.delete().catch(() => undefined);
    await tableRef.delete().catch(() => undefined);
    await archiveRef.delete().catch(() => undefined);
    await pendingRef.delete().catch(() => undefined);
    await botRef.delete().catch(() => undefined);
    await marketRef.delete().catch(() => undefined);
    await sellerMarketRef.delete().catch(() => undefined);
    await legacyBidMarketRef.delete().catch(() => undefined);
    await configRef.delete().catch(() => undefined);
    for (const ref of matchRefs) await ref.delete().catch(() => undefined);
    await deleteApp(app);
  });

  const player = {
    id: uid, clubName: 'Inactive Test Club', selectedLeagueId: 'ALPHA',
    lastProcessedSeason: season - 1, leagueLevel: division, groupId: group, rank,
    ownedPlayers: [{ id: 'test-player' }],
  };
  await configRef.set({
    activeSeasonNumber: season,
    phase: 'REGULAR_SEASON',
    worldReady: true,
  });
  await playerRef.set(player);
  await slotRef.set({
    season, leagueId: 'ALPHA', division, group, rank,
    status: 'OCCUPIED', occupantId: uid,
  });
  await tableRef.set({
    season, leagueId: 'ALPHA', level: division, group,
    stats: {
      [uid]: {
        id: uid, name: player.clubName, rank,
        matchesPlayed: 4, wins: 3, draws: 0, losses: 1, points: 9, diff: 5, isBot: false,
      },
    },
  });

  for (let i = 0; i < 56; i++) {
    const ref = db.collection('matches_v2').doc(`inactive_${uid}_${i}`);
    matchRefs.push(ref);
    await ref.set({
      season, leagueId: 'ALPHA', level: division, groupId: group,
      version: 140, type: 'league',
      homeId: i === 0 || i === 2 ? uid : `opponent_${i}`,
      homeName: i === 0 || i === 2 ? player.clubName : `Opponent ${i}`,
      awayId: i === 1 ? uid : `away_${i}`,
      awayName: i === 1 ? player.clubName : `Away ${i}`,
      homeLogo: i === 2 ? 'old-club-home-logo' : null,
      awayLogo: i === 1 ? 'old-club-away-logo' : null,
      homeRank: i === 0 ? rank : 1,
      awayRank: i === 1 ? rank : 2,
      // A due fixture for unrelated teams must not block this user's retirement.
      startTime: i === 3
        ? new Date(now.getTime() - 60 * 60 * 1000).toISOString()
        : new Date(now.getTime() + (i + 1) * 60 * 60 * 1000).toISOString(),
      isFinished: i === 0,
      status: i === 0 ? 'finished' : 'scheduled',
      isProcessing: false,
      scoreA: i === 0 ? 2 : 0,
      scoreB: i === 0 ? 1 : 0,
    });
  }

  let disabled = false;
  let revokedTokenCalls = 0;
  const auth = {
    getUser: async () => ({ uid, disabled, metadata: { lastSignInTime } }),
    updateUser: async (_uid, patch) => { disabled = patch.disabled; return { uid, disabled }; },
    revokeRefreshTokens: async () => { revokedTokenCalls++; },
  };
  const userRecord = { uid, disabled: false, metadata: { lastSignInTime } };

  await pendingRef.set({
    uid,
    phase: 'PENDING_AUTH_DISABLE',
    leaseOwner: 'other-worker',
    leaseUntil: new Date(now.getTime() + 5 * 60 * 1000),
    attempts: 1,
  });
  const concurrentAttempt = await retireInactiveClub({ db, auth, userRecord, now });
  assert.equal(concurrentAttempt.action, 'SKIPPED_RETIREMENT_IN_PROGRESS');
  assert.equal(disabled, false);
  await pendingRef.set({
    uid,
    phase: 'UNRECOGNIZED_PHASE',
    leaseOwner: 'old-worker',
    leaseUntil: new Date(now.getTime() - 60 * 1000),
    attempts: 1,
  });
  const unknownPhase = await retireInactiveClub({ db, auth, userRecord, now });
  assert.equal(unknownPhase.action, 'SKIPPED_REVIEW_REQUIRED');
  assert.equal((await pendingRef.get()).get('phase'), 'REVIEW_REQUIRED');
  assert.equal(disabled, false);
  await pendingRef.delete();

  let authReads = 0;
  const recentSignInTime = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const loginRaceAuth = {
    ...auth,
    getUser: async () => {
      authReads++;
      return {
        uid,
        disabled,
        metadata: { lastSignInTime: authReads === 1 ? lastSignInTime : recentSignInTime },
      };
    },
  };
  const loginRace = await retireInactiveClub({ db, auth: loginRaceAuth, userRecord, now });
  assert.equal(loginRace.action, 'SKIPPED_ACTIVITY_RACE');
  assert.equal(disabled, false);
  assert.equal((await pendingRef.get()).exists, false);

  await pendingRef.set({
    uid,
    phase: 'PENDING_AUTH_DISABLE',
    leaseOwner: 'expired-worker',
    leaseUntil: new Date(now.getTime() - 60 * 1000),
    attempts: 1,
  });

  const authDisableFailure = {
    ...auth,
    updateUser: async () => { throw new Error('SIMULATED_AUTH_DISABLE_FAILURE'); },
  };
  await assert.rejects(
    retireInactiveClub({ db, auth: authDisableFailure, userRecord, now }),
    /SIMULATED_AUTH_DISABLE_FAILURE/,
  );
  assert.equal(disabled, false);
  assert.equal((await pendingRef.get()).get('phase'), 'PENDING_AUTH_DISABLE');

  const afterDisableFailure = new Date(now.getTime() + 11 * 60 * 1000);
  const tokenRevokeFailure = {
    ...auth,
    revokeRefreshTokens: async () => { throw new Error('SIMULATED_TOKEN_REVOCATION_FAILURE'); },
  };
  await assert.rejects(
    retireInactiveClub({ db, auth: tokenRevokeFailure, userRecord, now: afterDisableFailure }),
    /SIMULATED_TOKEN_REVOCATION_FAILURE/,
  );
  assert.equal(disabled, true);
  assert.equal((await pendingRef.get()).get('phase'), 'PENDING_AUTH_DISABLE');

  const recoveryNow = new Date(now.getTime() + 22 * 60 * 1000);
  await marketRef.set({
    status: 'active',
    sellerId: 'seller-test-account',
    highestBidderId: uid,
    currentBid: 500,
    currency: 'credits',
    escrowCurrency: 'credits',
    escrowedAmount: 500,
    expiresAt: new Date(recoveryNow.getTime() + 60 * 60 * 1000),
  });
  const deferredByMarket = await retireInactiveClub({ db, auth, userRecord, now: recoveryNow });
  assert.equal(deferredByMarket.action, 'DEFERRED_MARKET_ACTIVITY');
  assert.equal(deferredByMarket.activeMarketLotCount, 1);
  assert.equal(disabled, false);
  assert.equal((await playerRef.get()).exists, true);
  assert.equal((await slotRef.get()).get('status'), 'OCCUPIED');
  assert.equal((await marketRef.get()).exists, true);
  assert.equal((await pendingRef.get()).exists, false);

  await sellerMarketRef.set({ status: 'active', sellerId: uid, highestBidderId: null });
  await legacyBidMarketRef.set({ status: 'active', sellerId: 'another-seller', highestBidderUid: uid, escrowedAmount: 250 });
  const deferredByAllMarketRoles = await retireInactiveClub({
    db, auth, userRecord, now: new Date(recoveryNow.getTime() + 30 * 1000),
  });
  assert.equal(deferredByAllMarketRoles.action, 'DEFERRED_MARKET_ACTIVITY');
  assert.equal(deferredByAllMarketRoles.activeMarketLotCount, 3);
  assert.equal(disabled, false);
  assert.equal((await playerRef.get()).exists, true);

  // Once all active lots are settled/removed, the next inactivity sweep may
  // safely retire the account without losing a seller listing or bidder escrow.
  await marketRef.delete();
  await sellerMarketRef.delete();
  await legacyBidMarketRef.delete();
  const result = await retireInactiveClub({ db, auth, userRecord, now: new Date(recoveryNow.getTime() + 60 * 1000) });
  assert.equal(result.action, 'RETIRED_AND_REPLACED');
  assert.equal(disabled, true);
  // Each of the two market-deferral attempts and the final retirement attempt
  // revokes refresh tokens after claiming the Auth fence; deferred attempts
  // then restore account access without changing club ownership.
  assert.equal(revokedTokenCalls, 3);
  assert.equal((await playerRef.get()).exists, false);
  assert.equal((await pendingRef.get()).exists, false);
  const archivedClub = (await archiveRef.get()).data();
  assert.equal(archivedClub.replacedByBotId, botId);
  assert.equal(archivedClub.lastSignInAt, lastSignInTime);
  assert.ok(Number.isFinite(Date.parse(archivedClub.lastActiveAt)));
  const releasedSlot = await slotRef.get();
  assert.equal(releasedSlot.get('status'), 'FREE');
  assert.equal(releasedSlot.get('occupantId'), null);
  assert.equal(releasedSlot.get('occupancyGeneration'), 1);
  assert.equal(releasedSlot.get('lastOccupantId'), uid);
  const history = await historyRef.get();
  assert.equal(history.exists, true);
  assert.equal(history.get('reason'), 'INACTIVITY_RETIREMENT');
  assert.equal(history.get('previousOccupantId'), uid);
  assert.equal(history.get('newOccupantId'), botId);
  assert.equal(history.get('generation'), 1);

  const table = (await tableRef.get()).data();
  assert.equal(table.stats[botId].isBot, true);
  assert.equal(table.stats[botId].points, 9);
  assert.equal(table.stats[uid], undefined);

  const bot = (await botRef.get()).data();
  assert.equal(bot.isBot, true);
  assert.equal(bot.ownedPlayers.length, 5);

  const completed = (await matchRefs[0].get()).data();
  assert.equal(completed.homeId, uid);
  assert.equal(completed.homeName, player.clubName);
  assert.equal(completed.scoreA, 2);
  const future = (await matchRefs[2].get()).data();
  assert.equal(future.homeId, botId);
  assert.equal(future.homeName, 'Bot01200103');
  const futureAway = (await matchRefs[1].get()).data();
  assert.equal(futureAway.awayId, botId);
  assert.equal(futureAway.awayName, 'Bot01200103');

  // A later daily sweep must not attempt a second retirement or mutate the
  // already archived club, released slot, bot row, or preserved match result.
  const repeatedRetirement = await retireInactiveClub({
    db, auth, userRecord, now: new Date(recoveryNow.getTime() + 24 * 60 * 60 * 1000),
  });
  assert.equal(repeatedRetirement.action, 'SKIPPED_PREVIOUSLY_DISABLED');
  assert.equal((await archiveRef.get()).get('replacedByBotId'), botId);
  assert.equal((await slotRef.get()).get('occupancyGeneration'), 1);
  assert.equal((await historyRef.get()).exists, true);
  assert.equal((await matchRefs[0].get()).get('scoreA'), 2);
});






test('inconsistent expired retirement preflight is routed to review while active leases remain untouched', {
  skip: !emulatorHost,
}, async (t) => {
  const testProjectId = `demo-preflight-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-preflight-test-${randomUUID()}`);
  const db = getFirestore(app);
  const now = new Date('2026-11-14T12:00:00.000Z');
  const oldSignIn = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000).toISOString();
  const expiredUid = `expired-preflight-${randomUUID()}`;
  const activeUid = `active-preflight-${randomUUID()}`;
  const expiredRef = db.collection('inactive_club_retirements_v1').doc(expiredUid);
  const activeRef = db.collection('inactive_club_retirements_v1').doc(activeUid);

  t.after(async () => {
    await expiredRef.delete().catch(() => undefined);
    await activeRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  await expiredRef.set({
    uid: expiredUid,
    phase: 'PENDING_AUTH_DISABLE',
    leaseOwner: 'crashed-worker',
    leaseUntil: new Date(now.getTime() - 60 * 1000),
    attempts: 1,
  });
  const auth = {
    getUser: async (uid) => ({ uid, disabled: true, metadata: { lastSignInTime: oldSignIn } }),
    updateUser: async (uid, patch) => ({ uid, ...patch }),
    revokeRefreshTokens: async () => undefined,
  };
  const expired = await retireInactiveClub({
    db, auth,
    userRecord: { uid: expiredUid, disabled: true, metadata: { lastSignInTime: oldSignIn } },
    now,
  });
  assert.equal(expired.action, 'SKIPPED_REVIEW_REQUIRED');
  assert.equal((await expiredRef.get()).get('phase'), 'REVIEW_REQUIRED');
  assert.equal((await expiredRef.get()).get('lastErrorCode'), 'PREFLIGHT_PLAYER_MISSING');

  await activeRef.set({
    uid: activeUid,
    phase: 'PENDING_AUTH_DISABLE',
    leaseOwner: 'live-worker',
    leaseUntil: new Date(now.getTime() + 5 * 60 * 1000),
    attempts: 1,
  });
  const active = await retireInactiveClub({
    db, auth,
    userRecord: { uid: activeUid, disabled: true, metadata: { lastSignInTime: oldSignIn } },
    now,
  });
  assert.equal(active.action, 'SKIPPED_RETIREMENT_IN_PROGRESS');
  assert.equal((await activeRef.get()).get('phase'), 'PENDING_AUTH_DISABLE');
  assert.equal((await activeRef.get()).get('leaseOwner'), 'live-worker');
});

test('a stale cancellation worker cannot re-enable Auth after a newer cleanup completes', {
  skip: !emulatorHost,
}, async (t) => {
  const testProjectId = `demo-cleanup-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `cancel-cleanup-test-${randomUUID()}`);
  const db = getFirestore(app);
  const uid = `cancel-cleanup-${randomUUID()}`;
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const now = new Date('2026-11-14T12:00:00.000Z');
  let disabled = true;

  t.after(async () => {
    await pendingRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  await pendingRef.set({ uid, phase: 'CANCELLED', cancellationReason: 'FIRST_ATTEMPT' });

  let releaseFirst;
  let signalFirstStarted;
  const firstStarted = new Promise((resolve) => { signalFirstStarted = resolve; });
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  let authUpdates = 0;
  let revokeCalls = 0;
  const auth = {
    getUser: async () => ({ uid, disabled }),
    updateUser: async (_uid, patch) => {
      authUpdates++;
      if (authUpdates === 1 && patch.disabled === false) {
        // The first worker has passed its ownership check but its external
        // Auth update is delayed until a newer worker completes.
        signalFirstStarted();
        await firstGate;
      }
      disabled = patch.disabled;
      return { uid, disabled };
    },
    revokeRefreshTokens: async () => { revokeCalls++; },
  };

  const delayedRecovery = recoverCancelledRetirement({
    db, auth, uid, pendingRef, now, clock: () => now.getTime(),
  });
  await firstStarted;

  const takeoverNow = new Date(now.getTime() + 11 * 60 * 1000);
  const completedRecovery = await recoverCancelledRetirement({
    db, auth, uid, pendingRef, now: takeoverNow, clock: () => takeoverNow.getTime(),
  });
  assert.equal(completedRecovery, true);
  assert.equal((await pendingRef.get()).exists, false);
  assert.equal(disabled, false);

  releaseFirst();
  const staleRecovery = await delayedRecovery;

  assert.equal(staleRecovery, false);
  assert.equal(disabled, true, 'stale worker must fail closed after its delayed Auth update');
  assert.equal(revokeCalls, 1, 'stale worker must revoke tokens after re-disabling Auth');
  const remaining = await pendingRef.get();
  assert.equal(remaining.exists, true);
  assert.equal(remaining.get('phase'), 'REVIEW_REQUIRED');
  assert.equal(remaining.get('lastErrorCode'), 'STALE_CANCELLED_CLEANUP_LOST_FENCE');
});

test('a pending retirement with recent activity is safely cancelled and Auth access restored', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const testProjectId = `demo-recov-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-recovery-test-${randomUUID()}`);
  const db = getFirestore(app);
  const uid = `inactive-recovery-${randomUUID()}`;
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const activityRef = db.collection('user_activity_v1').doc(uid);
  const now = new Date('2026-11-14T12:00:00.000Z');
  const lastSignInTime = new Date(now.getTime() - 120 * 24 * 60 * 60 * 1000).toISOString();

  t.after(async () => {
    await pendingRef.delete().catch(() => undefined);
    await activityRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  await pendingRef.set({
    uid,
    phase: 'PENDING_AUTH_DISABLE',
    leaseOwner: 'active-retirement-worker',
    leaseUntil: new Date(now.getTime() + 5 * 60 * 1000),
    requestedAt: now,
  });
  await activityRef.set({
    uid,
    lastActiveAt: new Date(now.getTime() - 24 * 60 * 60 * 1000),
  });

  let disabled = true;
  const auth = {
    getUser: async () => ({ uid, disabled, metadata: { lastSignInTime } }),
    updateUser: async (_uid, patch) => { disabled = patch.disabled; return { uid, disabled }; },
    revokeRefreshTokens: async () => undefined,
  };

  const userRecord = { uid, disabled: true, metadata: { lastSignInTime } };
  const activeLease = await retireInactiveClub({ db, auth, userRecord, now });
  assert.equal(activeLease.action, 'SKIPPED_RETIREMENT_IN_PROGRESS');
  assert.equal(disabled, true);
  assert.equal((await pendingRef.get()).get('phase'), 'PENDING_AUTH_DISABLE');

  const result = await retireInactiveClub({
    db,
    auth,
    userRecord,
    now: new Date(now.getTime() + 6 * 60 * 1000),
  });

  assert.equal(result.action, 'CANCELLED_PENDING_CLEANUP');
  assert.equal(disabled, false);
  assert.equal((await pendingRef.get()).exists, false);

  await pendingRef.set({ uid, phase: 'UNRECOGNIZED_PHASE', requestedAt: now });
  const unknownPhase = await retireInactiveClub({
    db,
    auth,
    userRecord,
    now: new Date(now.getTime() + 7 * 60 * 1000),
  });
  assert.equal(unknownPhase.action, 'SKIPPED_REVIEW_REQUIRED');
  assert.equal((await pendingRef.get()).get('phase'), 'REVIEW_REQUIRED');
});

test('retirement defers when one of the retiring club fixtures is processing and restores login access', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const testProjectId = `demo-defer-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-defer-test-${randomUUID()}`);
  const db = getFirestore(app);
  const uid = `inactive-defer-${randomUUID()}`;
  const season = 98;
  const division = 2;
  const group = 1;
  const rank = 4;
  const now = new Date('2026-11-14T12:00:00.000Z');
  const lastSignInTime = new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000).toISOString();
  const playerRef = db.collection('players_v14').doc(uid);
  const slotRef = db.collection('league_slots_v1').doc(`defer_${uid}`);
  const tableRef = db.collection('league_tables_v2').doc(`table_v140_S${season}_LALPHA_V${division}_G${group}`);
  const configRef = db.collection('system_v1').doc('season_config');
  const cupRef = db.collection('cup_pyramid_v1').doc(`cup_s${season}_lALPHA`);
  const preparedCupRef = db.collection('cup_pyramid_v1').doc(`cup_s${season + 1}_lALPHA`);
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const matchRefs = [];

  t.after(async () => {
    await playerRef.delete().catch(() => undefined);
    await slotRef.delete().catch(() => undefined);
    await tableRef.delete().catch(() => undefined);
    await configRef.delete().catch(() => undefined);
    await cupRef.delete().catch(() => undefined);
    await preparedCupRef.delete().catch(() => undefined);
    await pendingRef.delete().catch(() => undefined);
    for (const matchRef of matchRefs) await matchRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  await db.collection('system_v1').doc('season_config').set({
    activeSeasonNumber: season,
    phase: 'REGULAR_SEASON',
    worldReady: true,
    preparedSeasonNumber: season + 1,
    preparedWorldReady: true,
    preparedPublished: false,
  });
  await playerRef.set({
    id: uid, clubName: 'Processing Fixture Club', selectedLeagueId: 'ALPHA',
    leagueLevel: division, groupId: group, rank,
  });
  await slotRef.set({
    season, leagueId: 'ALPHA', division, group, rank,
    status: 'OCCUPIED', occupantId: uid, occupancyGeneration: 0,
  });
  await tableRef.set({
    season, leagueId: 'ALPHA', level: division, group,
    stats: {
      [uid]: { id: uid, name: 'Processing Fixture Club', rank, points: 6, isBot: false },
    },
  });
  await cupRef.set({
    id: cupRef.id, season, status: 'active', participants: [{ id: uid, isBot: false }],
  });

  for (let i = 0; i < 56; i++) {
    const matchRef = db.collection('matches_v2').doc(`defer_${uid}_${i}`);
    matchRefs.push(matchRef);
    const involvesUser = i === 0;
    await matchRef.set({
      season, leagueId: 'ALPHA', level: division, groupId: group, version: 140,
      homeId: involvesUser ? uid : `home_${i}`,
      awayId: `away_${i}`,
      homeName: involvesUser ? 'Processing Fixture Club' : `Home ${i}`,
      awayName: `Away ${i}`,
      startTime: new Date(now.getTime() + (i + 1) * 60 * 60 * 1000).toISOString(),
      isFinished: false,
      status: involvesUser ? 'processing' : 'scheduled',
      isProcessing: involvesUser,
    });
  }

  let disabled = false;
  const auth = {
    getUser: async () => ({ uid, disabled, metadata: { lastSignInTime } }),
    updateUser: async (_uid, patch) => { disabled = patch.disabled; return { uid, disabled }; },
    revokeRefreshTokens: async () => undefined,
  };
  const cupDeferred = await retireInactiveClub({
    db, auth, userRecord: { uid, disabled: false, metadata: { lastSignInTime } }, now,
  });

  assert.equal(cupDeferred.action, 'DEFERRED_CUP_ACTIVE');
  assert.equal(disabled, false, 'Auth access must be restored while an active Cup protects the participant');
  assert.equal((await playerRef.get()).exists, true);
  assert.equal((await pendingRef.get()).exists, false);
  await cupRef.update({ status: 'completed' });

  await preparedCupRef.set({
    id: preparedCupRef.id,
    season: season + 1,
    status: 'active',
    participants: [{ id: uid, isBot: false }],
  });
  await configRef.set({ preparedPublished: true }, { merge: true });
  const preparedCupDeferred = await retireInactiveClub({
    db, auth, userRecord: { uid, disabled: false, metadata: { lastSignInTime } }, now,
  });
  assert.equal(preparedCupDeferred.action, 'DEFERRED_CUP_ACTIVE', JSON.stringify(preparedCupDeferred));
  assert.equal(disabled, false, 'Auth access must be restored while the prepared next-season Cup protects the participant');
  assert.equal((await playerRef.get()).exists, true);
  assert.equal((await slotRef.get()).get('occupantId'), uid);

  await preparedCupRef.delete();
  const missingPreparedCup = await retireInactiveClub({
    db, auth, userRecord: { uid, disabled: false, metadata: { lastSignInTime } }, now,
  });
  assert.equal(missingPreparedCup.action, 'DEFERRED_CUP_STATE_UNKNOWN');
  assert.equal(missingPreparedCup.reason, 'PREPARED_CUP_STATE_UNKNOWN');
  assert.equal(disabled, false);

  await configRef.set({ preparedPublished: false }, { merge: true });
  const result = await retireInactiveClub({
    db, auth, userRecord: { uid, disabled: false, metadata: { lastSignInTime } }, now,
  });

  assert.equal(result.action, 'DEFERRED_MATCH_PROCESSING');
  assert.equal(disabled, false, 'Auth access must be restored when an active league fixture defers retirement');
  assert.equal((await playerRef.get()).exists, true, 'the human club must remain intact');
  assert.equal((await pendingRef.get()).exists, false, 'the temporary retirement fence must be cleaned up');
  assert.equal((await slotRef.get()).get('occupantId'), uid, 'the active slot must remain owned by the user');
  assert.equal((await tableRef.get()).get(`stats.${uid}.isBot`), false);
  const processingFixture = (await matchRefs[0].get()).data();
  assert.equal(processingFixture.homeId, uid);
  assert.equal(processingFixture.isProcessing, true);
});

test('concurrent inactivity workers serialize on the durable lease and only one replaces the club', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const testProjectId = `demo-race-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-race-test-${randomUUID()}`);
  const db = getFirestore(app);
  const uid = `inactive-race-${randomUUID()}`;
  const season = 97;
  const division = 2;
  const group = 1;
  const rank = 5;
  const now = new Date('2026-11-14T12:00:00.000Z');
  const lastSignInTime = new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000).toISOString();
  const playerRef = db.collection('players_v14').doc(uid);
  const slotRef = db.collection('league_slots_v1').doc(`race_${uid}`);
  const tableRef = db.collection('league_tables_v2').doc(`table_v140_S${season}_LALPHA_V${division}_G${group}`);
  const configRef = db.collection('system_v1').doc('season_config');
  const archiveRef = db.collection('inactive_clubs_v1').doc(uid);
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const historyRef = db.collection('league_slot_history_v1').doc(`${slotRef.id}_G1`);
  const botId = `BOT_ALPHA_L${division}_G${group}_R${rank}`;
  const botRef = db.collection('players_v14').doc(botId);
  const matchRefs = [];

  t.after(async () => {
    await playerRef.delete().catch(() => undefined);
    await slotRef.delete().catch(() => undefined);
    await tableRef.delete().catch(() => undefined);
    await configRef.delete().catch(() => undefined);
    await archiveRef.delete().catch(() => undefined);
    await pendingRef.delete().catch(() => undefined);
    await historyRef.delete().catch(() => undefined);
    await botRef.delete().catch(() => undefined);
    for (const matchRef of matchRefs) await matchRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  await configRef.set({
    activeSeasonNumber: season, phase: 'REGULAR_SEASON', worldReady: true,
  });
  await playerRef.set({
    id: uid, clubName: 'Concurrent Retirement Club', selectedLeagueId: 'ALPHA',
    leagueLevel: division, groupId: group, rank,
  });
  await slotRef.set({
    season, leagueId: 'ALPHA', division, group, rank,
    status: 'OCCUPIED', occupantId: uid, occupancyGeneration: 0,
  });
  await tableRef.set({
    season, leagueId: 'ALPHA', level: division, group,
    stats: {
      [uid]: {
        id: uid, name: 'Concurrent Retirement Club', rank,
        matchesPlayed: 2, wins: 2, draws: 0, losses: 0, points: 6, diff: 3, isBot: false,
      },
    },
  });
  for (let i = 0; i < 56; i++) {
    const matchRef = db.collection('matches_v2').doc(`race_${uid}_${i}`);
    matchRefs.push(matchRef);
    const involvesUser = i === 0;
    await matchRef.set({
      season, leagueId: 'ALPHA', level: division, groupId: group, version: 140,
      homeId: involvesUser ? uid : `race_home_${i}`,
      awayId: `race_away_${i}`,
      homeName: involvesUser ? 'Concurrent Retirement Club' : `Home ${i}`,
      awayName: `Away ${i}`,
      startTime: new Date(now.getTime() + (i + 1) * 60 * 60 * 1000).toISOString(),
      isFinished: false, status: 'scheduled', isProcessing: false,
    });
  }

  let disabled = false;
  let disableCalls = 0;
  let revokeCalls = 0;
  let signalDisableStarted;
  let releaseDisable;
  const disableStarted = new Promise((resolve) => { signalDisableStarted = resolve; });
  const disableGate = new Promise((resolve) => { releaseDisable = resolve; });
  const auth = {
    getUser: async () => ({ uid, disabled, metadata: { lastSignInTime } }),
    updateUser: async (_uid, patch) => {
      if (patch.disabled === true) {
        disableCalls++;
        if (disableCalls === 1) {
          signalDisableStarted();
          await disableGate;
        }
      }
      disabled = patch.disabled;
      return { uid, disabled };
    },
    revokeRefreshTokens: async () => { revokeCalls++; },
  };
  const userRecord = { uid, disabled: false, metadata: { lastSignInTime } };

  const firstWorker = retireInactiveClub({ db, auth, userRecord, now });
  await disableStarted;
  const secondWorker = await retireInactiveClub({ db, auth, userRecord, now });

  assert.equal(secondWorker.action, 'SKIPPED_RETIREMENT_IN_PROGRESS');
  assert.equal(disableCalls, 1, 'the second worker must not disable Auth again');
  assert.equal(revokeCalls, 0, 'the second worker must not revoke tokens');

  releaseDisable();
  const firstResult = await firstWorker;
  assert.equal(firstResult.action, 'RETIRED_AND_REPLACED');
  assert.equal(disabled, true);
  assert.equal(disableCalls, 1);
  assert.equal(revokeCalls, 1);
  assert.equal((await playerRef.get()).exists, false);
  assert.equal((await archiveRef.get()).get('replacedByBotId'), botId);
  assert.equal((await slotRef.get()).get('occupancyGeneration'), 1);
  assert.equal((await historyRef.get()).exists, true);
  assert.equal((await botRef.get()).get('isBot'), true);
  assert.equal((await pendingRef.get()).exists, false);
  assert.equal((await matchRefs[0].get()).get('homeId'), botId);
});

test('inactivity sweep paginates pending recoveries and Auth users without rescanning UIDs', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const testProjectId = `demo-pages-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-pages-test-${randomUUID()}`);
  const db = getFirestore(app);
  const pendingUids = [
    `pending-a-${randomUUID()}`,
    `pending-b-${randomUUID()}`,
    `pending-c-${randomUUID()}`,
  ];
  const now = new Date('2026-11-14T12:00:00.000Z');
  const activeUsers = [
    { uid: `active-a-${randomUUID()}`, metadata: { lastSignInTime: now.toISOString() } },
    { uid: pendingUids[1], metadata: { lastSignInTime: now.toISOString() } },
    { uid: `active-c-${randomUUID()}`, metadata: { lastSignInTime: now.toISOString() } },
  ];
  const pendingRefs = pendingUids.map((uid) => db.collection('inactive_club_retirements_v1').doc(uid));
  t.after(async () => {
    for (const pendingRef of pendingRefs) await pendingRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  for (const pendingRef of pendingRefs) {
    await pendingRef.set({ uid: pendingRef.id, phase: 'REVIEW_REQUIRED' });
  }

  const listUserCalls = [];
  const auth = {
    listUsers: async (requestedPageSize, pageToken) => {
      listUserCalls.push({ requestedPageSize, pageToken: pageToken || null });
      if (!pageToken) {
        return { users: activeUsers.slice(0, 2), pageToken: 'auth-page-2' };
      }
      assert.equal(pageToken, 'auth-page-2');
      return { users: activeUsers.slice(2), pageToken: undefined };
    },
  };

  await assert.rejects(
    runClubInactivitySweep({ db, auth, now, pageSize: 0 }),
    (error) => error instanceof RangeError,
  );
  await assert.rejects(
    runClubInactivitySweep({ db, auth, now, pageSize: 1001 }),
    (error) => error instanceof RangeError,
  );

  const summary = await runClubInactivitySweep({ db, auth, now, pageSize: 2 });
  assert.equal(summary.pendingOperationsScanned, 3);
  assert.equal(summary.reviewRequired, 3);
  assert.equal(summary.scannedAuthUsers, 3);
  assert.equal(summary.inactiveCandidates, 0);
  assert.deepEqual(listUserCalls, [
    { requestedPageSize: 2, pageToken: null },
    { requestedPageSize: 2, pageToken: 'auth-page-2' },
  ]);
});

test('expired lease recovers a worker crash after Auth disable and token revocation but before Firestore commit', {
  skip: !emulatorHost,
}, async (t) => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const testProjectId = `demo-crash-${randomUUID().slice(0, 8)}`;
  const app = initializeApp({ projectId: testProjectId }, `inactive-crash-test-${randomUUID()}`);
  const db = getFirestore(app);
  const uid = `inactive-crash-${randomUUID()}`;
  const season = 96;
  const division = 2;
  const group = 1;
  const rank = 6;
  const now = new Date('2026-11-14T12:00:00.000Z');
  const lastSignInTime = new Date(now.getTime() - 91 * 24 * 60 * 60 * 1000).toISOString();
  const playerRef = db.collection('players_v14').doc(uid);
  const slotRef = db.collection('league_slots_v1').doc(`crash_${uid}`);
  const tableRef = db.collection('league_tables_v2').doc(`table_v140_S${season}_LALPHA_V${division}_G${group}`);
  const configRef = db.collection('system_v1').doc('season_config');
  const pendingRef = db.collection('inactive_club_retirements_v1').doc(uid);
  const archiveRef = db.collection('inactive_clubs_v1').doc(uid);
  const historyRef = db.collection('league_slot_history_v1').doc(`${slotRef.id}_G1`);
  const botId = `BOT_ALPHA_L${division}_G${group}_R${rank}`;
  const botRef = db.collection('players_v14').doc(botId);
  const matchRefs = [];

  t.after(async () => {
    await playerRef.delete().catch(() => undefined);
    await slotRef.delete().catch(() => undefined);
    await tableRef.delete().catch(() => undefined);
    await configRef.delete().catch(() => undefined);
    await pendingRef.delete().catch(() => undefined);
    await archiveRef.delete().catch(() => undefined);
    await historyRef.delete().catch(() => undefined);
    await botRef.delete().catch(() => undefined);
    for (const matchRef of matchRefs) await matchRef.delete().catch(() => undefined);
    await deleteApp(app);
  });

  await configRef.set({ activeSeasonNumber: season, phase: 'REGULAR_SEASON', worldReady: true });
  await playerRef.set({
    id: uid, clubName: 'Crash Recovery Club', selectedLeagueId: 'ALPHA',
    leagueLevel: division, groupId: group, rank,
  });
  await slotRef.set({
    season, leagueId: 'ALPHA', division, group, rank,
    status: 'OCCUPIED', occupantId: uid, occupancyGeneration: 0,
  });
  await tableRef.set({
    season, leagueId: 'ALPHA', level: division, group,
    stats: {
      [uid]: {
        id: uid, name: 'Crash Recovery Club', rank,
        matchesPlayed: 0, wins: 0, draws: 0, losses: 0, points: 0, diff: 0, isBot: false,
      },
    },
  });
  for (let i = 0; i < 56; i++) {
    const matchRef = db.collection('matches_v2').doc(`crash_${uid}_${i}`);
    matchRefs.push(matchRef);
    await matchRef.set({
      season, leagueId: 'ALPHA', level: division, groupId: group, version: 140,
      homeId: i === 0 ? uid : `crash_home_${i}`,
      awayId: `crash_away_${i}`,
      homeName: i === 0 ? 'Crash Recovery Club' : `Home ${i}`,
      awayName: `Away ${i}`,
      startTime: new Date(now.getTime() + (i + 1) * 60 * 60 * 1000).toISOString(),
      isFinished: false, status: 'scheduled', isProcessing: false,
    });
  }

  let disabled = false;
  let disableCalls = 0;
  let revokeCalls = 0;
  const auth = {
    getUser: async () => ({ uid, disabled, metadata: { lastSignInTime } }),
    updateUser: async (_uid, patch) => {
      disabled = patch.disabled;
      if (patch.disabled === true) disableCalls++;
      return { uid, disabled };
    },
    revokeRefreshTokens: async () => { revokeCalls++; },
  };

  let transactionCalls = 0;
  const crashingDb = {
    collection: db.collection.bind(db),
    runTransaction: async (...args) => {
      transactionCalls++;
      if (transactionCalls === 2) {
        throw new Error('SIMULATED_WORKER_CRASH_BEFORE_FIRESTORE_COMMIT');
      }
      return db.runTransaction(...args);
    },
  };

  await assert.rejects(
    retireInactiveClub({
      db: crashingDb, auth,
      userRecord: { uid, disabled: false, metadata: { lastSignInTime } },
      now,
    }),
    /SIMULATED_WORKER_CRASH_BEFORE_FIRESTORE_COMMIT/,
  );

  assert.equal(transactionCalls, 2);
  assert.equal(disabled, true, 'Auth must already be disabled at the simulated crash point');
  assert.equal(disableCalls, 1);
  assert.equal(revokeCalls, 1);
  assert.equal((await playerRef.get()).exists, true, 'Firestore club ownership must remain unchanged before commit');
  assert.equal((await slotRef.get()).get('occupantId'), uid);
  assert.equal((await pendingRef.get()).get('phase'), 'PENDING_AUTH_DISABLE');
  assert.ok((await pendingRef.get()).get('leaseUntil').toDate() > now);

  const recoveryNow = new Date(now.getTime() + 11 * 60 * 1000);
  const recovered = await retireInactiveClub({
    db, auth,
    userRecord: { uid, disabled: true, metadata: { lastSignInTime } },
    now: recoveryNow,
  });

  assert.equal(recovered.action, 'RETIRED_AND_REPLACED');
  assert.equal(disabled, true);
  assert.equal((await playerRef.get()).exists, false);
  assert.equal((await archiveRef.get()).get('replacedByBotId'), botId);
  assert.equal((await slotRef.get()).get('status'), 'FREE');
  assert.equal((await slotRef.get()).get('occupancyGeneration'), 1);
  assert.equal((await historyRef.get()).exists, true);
  assert.equal((await botRef.get()).get('isBot'), true);
  assert.equal((await pendingRef.get()).exists, false);
  assert.equal((await matchRefs[0].get()).get('homeId'), botId);
  assert.equal(revokeCalls, 2, 'recovery safely repeats token revocation before completing the retirement');
});
