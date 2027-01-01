import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deleteApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true';
process.env.GCLOUD_PROJECT = 'demo-forge-rivals-reset-test';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const uid = 'RESETTHUMANUID';
const secondUid = 'RESETTHUMANUID2';
const CUP_ID = 'cup_s1_lALPHA';

test('fresh Season 1 reset rebuilds league and Pyramid Cup while preserving Firebase Auth and unrelated fixtures', {
  skip: !emulatorHost,
}, async t => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const [{ getAdminDb }, { buildBotClub }, { createFreshSeasonOneHumanClubProfile }, { executeFreshSeasonOneReset }] = await Promise.all([
    import('../src/lib/firebase-admin.ts'),
    import('../src/app/actions/bot-roster.ts'),
    import('../src/app/actions/fresh-season-one-player-reset.ts'),
    import('../src/app/actions/fresh-season-one-reset-executor.ts'),
  ]);
  const db = getAdminDb();
  const { buildMatchFixtureKey } = await import('../src/app/lib/match-fixture-identity.ts');
  const app = getApps()[0];
  const auth = getAuth(app);
  const collections = [
    'system_v1', 'match_id_registry_v1', 'league_tables_v2', 'league_slots_v1', 'players_v14', 'matches_v2',
    'cup_pyramid_v1', 'cup_matches', 'cup_participant_snapshots_v1',
    'league_season_archives_v1', 'league_season_rollovers_v1', 'league_season_history_v1',
    'league_slot_history_v1', 'match_player_effects_v1', 'economy_transactions',
    'match_consequence_receipts', 'market_v7', 'staging_season_one_reset_archives_v1',
  ];
  const clearCollection = async (name) => {
    const snap = await db.collection(name).get();
    for (let offset = 0; offset < snap.docs.length; offset += 400) {
      const batch = db.batch();
      snap.docs.slice(offset, offset + 400).forEach(doc => batch.delete(doc.ref));
      await batch.commit();
    }
  };

  await auth.createUser({ uid, email: 'reset-test@example.invalid', password: 'emulator-only-password' });
  await auth.createUser({ uid: secondUid, email: 'reset-test-2@example.invalid', password: 'emulator-only-password' });
  t.after(async () => {
    const nestedSnapshots = await db.collection('cup_participant_snapshots_v1').doc(CUP_ID).collection('teams').get().catch(() => null);
    if (nestedSnapshots) for (let offset = 0; offset < nestedSnapshots.docs.length; offset += 400) {
      const batch = db.batch();
      nestedSnapshots.docs.slice(offset, offset + 400).forEach(doc => batch.delete(doc.ref));
      await batch.commit().catch(() => undefined);
    }
    const resetJournal = await db.collection('system_v1').doc('staging_fresh_season_one_reset_v1').get().catch(() => null);
    const resetId = resetJournal?.data()?.resetId;
    const durableArchiveDocs = resetId
      ? await db.collection('staging_season_one_reset_archives_v1').doc(resetId).collection('documents').get().catch(() => null)
      : null;
    if (durableArchiveDocs) for (let offset = 0; offset < durableArchiveDocs.docs.length; offset += 400) {
      const batch = db.batch();
      durableArchiveDocs.docs.slice(offset, offset + 400).forEach(doc => batch.delete(doc.ref));
      await batch.commit().catch(() => undefined);
    }
    const nestedArchive = await db.collection('league_season_archives_v1').doc('S1').collection('matches').get().catch(() => null);
    if (nestedArchive) for (const doc of nestedArchive.docs) await doc.ref.delete().catch(() => undefined);
    for (const name of collections) await clearCollection(name).catch(() => undefined);
    await auth.deleteUser(uid).catch(() => undefined);
    await auth.deleteUser(secondUid).catch(() => undefined);
    const defaultApp = getApps().find(candidate => candidate.name === '[DEFAULT]');
    if (defaultApp) await deleteApp(defaultApp).catch(() => undefined);
  });

  const start = new Date();
  start.setUTCHours(15, 0, 0, 0);
  if (start.getTime() <= Date.now()) start.setUTCDate(start.getUTCDate() + 1);
  const target = {
    seasonStart: start.toISOString(),
    nextSeasonStart: new Date(start.getTime() + 17 * 86400000).toISOString(),
  };
  await db.collection('system_v1').doc('season_config').set({
    activeSeasonNumber: 1, phase: 'REGULAR_SEASON', worldReady: true,
    worldGeneration: 'CLEAN_S1_V1', seasonStart: target.seasonStart,
    nextSeasonStart: target.nextSeasonStart, calendarRevision: 4,
    pyramidCupRequired: true, pyramidCupReady: true, pyramidCupReadySeasonNumber: 1,
  });
  // The global Match ID allocator must be explicitly initialized. Resetting
  // a disposable season never resets/reuses IDs from an existing registry.
  await db.collection('system_v1').doc('match_id_sequence_v1').set({
    initialized: true,
    nextId: '9002',
  });
  await db.collection('system_v1').doc('global_stats').set({ totalPlayers: 1200 });

  const tableWrites = [];
  const slotWrites = [];
  const profileWrites = [];
  const oldHumanProfiles = new Map();
  const participants = [];
  for (let level = 1; level <= 4; level++) {
    for (let group = 1; group <= 2 ** (level - 1); group++) {
      const stats = {};
      for (let rank = 1; rank <= 8; rank++) {
        const isFirstHuman = level === 2 && group === 1 && rank === 3;
        const isSecondHuman = level === 3 && group === 2 && rank === 5;
        const isHuman = isFirstHuman || isSecondHuman;
        const humanId = isFirstHuman ? uid : secondUid;
        const id = isHuman ? humanId : `BOT_ALPHA_L${level}_G${group}_R${rank}`;
        const name = isFirstHuman ? 'Old Club Name' : isSecondHuman ? 'Second Old Club' : `Bot D${level} G${group} R${rank}`;
        const team = { id, name, level, group, rank, isBot: !isHuman };
        participants.push(team);
        stats[id] = {
          id, name, rank, isBot: !isHuman,
          matchesPlayed: 14, wins: 8, draws: 2, losses: 4, points: 26, diff: 10,
        };
        const slotId = `S1_LALPHA_D${level}_G${group}_R${rank}`;
        slotWrites.push({
          ref: db.collection('league_slots_v1').doc(slotId),
          data: {
            season: 1, leagueId: 'ALPHA', division: level, group, rank,
            status: isHuman ? 'OCCUPIED' : 'FREE',
            occupantId: isHuman ? humanId : null,
            occupancyGeneration: isHuman ? 5 : 0,
          },
        });
        const profile = isHuman
          ? createFreshSeasonOneHumanClubProfile({
              id, email: isFirstHuman ? 'reset-test@example.invalid' : 'reset-test-2@example.invalid', displayName: name,
              clubName: name, numericId: isFirstHuman ? 1201 : 1202,
            }, { tier: level, group, rank }, 1, new Date('2026-11-01T15:00:00.000Z'))
          : buildBotClub(id, name);
        if (isHuman) {
          profile.clubName = name;
          profile.displayName = name;
          profile.ownedPlayers = profile.ownedPlayers.map((player, index) => ({ ...player, id: `${id}_old_player_${index}` }));
          // Preserve representative match-linked profile state in the durable archive.
          profile.lastMatchId = '9001';
          profile.lastMatchConsequences = { matchId: '9001', moraleDelta: 2, source: 'integration-test' };
          profile.matchEconomy = { '9001': { attendance: 321, ticketRevenue: 654 } };
          profile.ownedPlayers[0] = { ...profile.ownedPlayers[0], lastMatchId: '9001', lastMatchOfficial: true };
          oldHumanProfiles.set(id, profile);
        }
        else profileWrites.push({ ref: db.collection('players_v14').doc(id), data: profile });
      }
      const tableId = `table_v140_S1_LALPHA_V${level}_G${group}`;
      tableWrites.push({
        ref: db.collection('league_tables_v2').doc(tableId),
        data: {
          id: tableId, leagueId: 'ALPHA', level, group, season: 1, version: 140,
          scheduleRevision: 4, championId: 'STALE_CHAMPION', previousSeasonSummary: { points: 999 }, stats,
        },
      });
    }
  }

  const writeBatches = [...tableWrites, ...slotWrites, ...profileWrites];
  for (let offset = 0; offset < writeBatches.length; offset += 400) {
    const batch = db.batch();
    writeBatches.slice(offset, offset + 400).forEach(write => batch.set(write.ref, write.data));
    await batch.commit();
  }
  assert.equal(participants.length, 120);

  // An old-world listing with bidder escrow must be archived and removed
  // before the player profiles are regenerated.
  const legacyMarketLot = {
    id: 'legacy-s1-market-lot', sellerId: secondUid, playerId: `${secondUid}_old_player_0`,
    highestBidderId: uid, currentBid: 250, currency: 'credits', escrowCurrency: 'credits',
    escrowedAmount: 250, status: 'active', expiresAt: new Date(Date.now() + 86400000).toISOString(),
  };
  await db.collection('market_v7').doc('legacy-s1-market-lot').set(legacyMarketLot);

  // Seed a previously allocated numeric Match ID. The reset must preserve
  // its registry reservation and continue allocating strictly above it.
  const priorFixtureKey = buildMatchFixtureKey('league', [1, 'ALPHA', 4, 8, 14, 8, 1]);
  const priorRegistryId = createHash('sha256').update(priorFixtureKey).digest('hex');
  await db.collection('match_id_registry_v1').doc(priorRegistryId).set({
    fixtureKey: priorFixtureKey, matchId: '9001', createdAt: new Date().toISOString(),
  });

  // Old league fixtures and old Pyramid Cup artifacts must be removed.
  const oldMatchWrites = [{
    ref: db.collection('matches_v2').doc('9001'),
    data: {
      id: '9001', matchId: '9001', fixtureKey: priorFixtureKey,
      season: 1, version: 140, leagueId: 'ALPHA', level: 4, groupId: 8,
      tour: 14, homeRank: 8, awayRank: 1, type: 'league', status: 'scheduled',
    },
  }];
  let oldMatchNumber = 0;
  for (const team of participants.filter(item => item.level === 4)) {
    oldMatchNumber++;
    oldMatchWrites.push({
      ref: db.collection('matches_v2').doc(`old_s1_league_${oldMatchNumber}`),
      data: {
        id: `old_s1_league_${oldMatchNumber}`, season: 1, version: 140, leagueId: 'ALPHA',
        level: team.level, groupId: team.group, homeId: team.id, awayId: 'BOT_ALPHA_L4_G8_R1',
        homeRank: team.rank, awayRank: 1, type: 'league', status: 'scheduled',
      },
    });
  }
  for (let index = 0; index < 56; index++) {
    oldMatchWrites.push({
      ref: db.collection('cup_matches').doc(`cup_S1_R1_M${String(index + 1).padStart(2, '0')}`),
      data: { id: `cup_S1_R1_M${String(index + 1).padStart(2, '0')}`, cupId: CUP_ID, season: 1, cupRound: 1 },
    });
  }
  oldMatchWrites.push({
    ref: db.collection('matches_v2').doc('old_s1_legacy_cup'),
    data: { id: 'old_s1_legacy_cup', season: 1, version: 140, leagueId: 'ALPHA', cupId: CUP_ID, type: 'cup' },
  });
  // These independent fixtures are outside the reset's exact S1 league/Cup scope.
  oldMatchWrites.push({
    ref: db.collection('matches_v2').doc('unrelated_tournament_fixture'),
    data: { id: 'unrelated_tournament_fixture', season: 1, version: 141, leagueId: 'BETA', tournamentId: 'TOURNAMENT_KEEP', type: 'tournament' },
  });
  oldMatchWrites.push({
    ref: db.collection('matches_v2').doc('unrelated_friendly_fixture'),
    data: { id: 'unrelated_friendly_fixture', season: 1, version: 141, leagueId: 'FRIENDLY', isFriendly: true, type: 'friendly' },
  });
  oldMatchWrites.push({
    ref: db.collection('matches_v2').doc('unrelated_trial_fixture'),
    data: { id: 'unrelated_trial_fixture', season: 1, version: 141, leagueId: 'TRIAL', isTrial: true, type: 'trial' },
  });
  oldMatchWrites.push({
    ref: db.collection('matches_v2').doc('unrelated_scrimmage_fixture'),
    data: { id: 'unrelated_scrimmage_fixture', season: 1, version: 141, leagueId: 'SCRIMMAGE', isScrimmage: true, type: 'scrimmage' },
  });
  for (let offset = 0; offset < oldMatchWrites.length; offset += 400) {
    const batch = db.batch();
    oldMatchWrites.slice(offset, offset + 400).forEach(write => batch.set(write.ref, write.data));
    await batch.commit();
  }

  const cupParticipants = participants.map((team, index) => ({
    id: team.id, name: team.name, level: team.level, group: team.group, rank: team.rank,
    seed: index + 1, isBot: team.isBot,
  }));
  await db.collection('cup_pyramid_v1').doc(CUP_ID).set({
    id: CUP_ID, season: 1, leagueId: 'ALPHA', name: 'Кубок Пирамиды',
    totalParticipants: 120, totalMatches: 119, formatVersion: 4, format: 'D1_REST_OPENING_ROUND',
    participants: cupParticipants, rounds: { r1: Array.from({ length: 56 }, (_, i) => ({ id: `r1_m${i + 1}` })) },
  });
  const snapshotBatch = db.batch();
  participants.forEach(team => snapshotBatch.set(
    db.collection('cup_participant_snapshots_v1').doc(CUP_ID).collection('teams').doc(team.id),
    { cupId: CUP_ID, season: 1, teamId: team.id, matchSnapshot: { players: [] } },
  ));
  await snapshotBatch.commit();

  await Promise.all([
    db.collection('league_season_archives_v1').doc('S1').set({ season: 1 }),
    db.collection('league_season_archives_v1').doc('S1').collection('matches').doc('old').set({ season: 1 }),
    db.collection('league_season_rollovers_v1').doc('S2').set({ sourceSeason: 1, targetSeason: 2 }),
    db.collection('league_season_history_v1').doc('S1').set({ season: 1 }),
    db.collection('league_slot_history_v1').doc('S1_LALPHA_D2_G1_R3_G5').set({
      slotId: 'S1_LALPHA_D2_G1_R3', season: 1, leagueId: 'ALPHA', generation: 5,
    }),
    db.collection('match_player_effects_v1').doc('old-effect').set({ matchId: 'match_v140_S1_LALPHA_OLD' }),
    db.collection('match_player_effects_v1').doc('old-numeric-effect').set({ matchId: '9001', playerId: 'old-player', generation: 1 }),
    db.collection('economy_transactions').doc('old-numeric-revenue').set({ referenceId: '9001', type: 'MATCH_REVENUE', amount: 100 }),
    db.collection('match_consequence_receipts').doc('old-numeric-consequence').set({ matchId: '9001', consequence: 'old-result' }),
    db.collection('economy_transactions').doc('old-league-revenue').set({ referenceId: 'match_v140_S1_LALPHA_OLD', type: 'MATCH_REVENUE' }),
    db.collection('economy_transactions').doc('old-cup-revenue').set({ referenceId: 'cup_S1_R1_M01', type: 'MATCH_REVENUE' }),
    db.collection('economy_transactions').doc('old-season-reward').set({ referenceId: 'S1', type: 'LEAGUE_SEASON_REWARD' }),
    db.collection('economy_transactions').doc('old-cup-reward').set({ referenceId: CUP_ID, type: 'PYRAMID_CUP_CHAMPION_REWARD' }),
    db.collection('match_consequence_receipts').doc('old-consequence').set({ matchId: 'match_v140_S1_LALPHA_OLD' }),
    // Lowercase suffixes exercise the full Unicode prefix upper-bound behavior.
    db.collection('match_player_effects_v1').doc('old-effect-lowercase').set({ matchId: 'match_v140_S1_LALPHA_z_tail' }),
    db.collection('match_player_effects_v1').doc('old-cup-effect-lowercase').set({ matchId: 'cup_S1_z_tail' }),
    db.collection('economy_transactions').doc('old-league-revenue-lowercase').set({ referenceId: 'match_v140_S1_LALPHA_z_tail', type: 'MATCH_REVENUE' }),
    db.collection('economy_transactions').doc('old-cup-revenue-lowercase').set({ referenceId: 'cup_S1_z_tail', type: 'MATCH_REVENUE' }),
    db.collection('match_consequence_receipts').doc('old-consequence-lowercase').set({ matchId: 'match_v140_S1_LALPHA_z_tail' }),
    db.collection('match_consequence_receipts').doc('old-cup-consequence-lowercase').set({ matchId: 'cup_S1_z_tail' }),
  ]);

  // A missing source profile must stop before deletion; the archive cannot be marked complete.
  await assert.rejects(executeFreshSeasonOneReset(db, target), /SEASON_ONE_ARCHIVE_CORE_WORLD_INCOMPLETE/);
  const failedJournal = (await db.collection('system_v1').doc('staging_fresh_season_one_reset_v1').get()).data();
  assert.equal(failedJournal.status, 'FAILED');
  assert.equal(failedJournal.stepIndex, 0);
  const frozenConfig = (await db.collection('system_v1').doc('season_config').get()).data();
  assert.equal(frozenConfig.worldReady, false);
  assert.equal(frozenConfig.stagingSeasonOneResetInProgress, true);
  assert.equal((await db.collection('matches_v2').doc('old_s1_league_1').get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('9001').get()).data().fixtureKey, priorFixtureKey);
  assert.equal((await db.collection('match_player_effects_v1').doc('old-numeric-effect').get()).data().matchId, '9001');
  assert.equal((await db.collection('economy_transactions').doc('old-numeric-revenue').get()).data().referenceId, '9001');
  assert.equal((await db.collection('match_consequence_receipts').doc('old-numeric-consequence').get()).data().matchId, '9001');
  for (const [collection, document] of [
    ['match_player_effects_v1', 'current-world-effect'],
    ['economy_transactions', 'current-world-revenue'],
    ['match_consequence_receipts', 'current-world-consequence'],
  ]) {
    assert.equal((await db.collection(collection).doc(document).get()).exists, false,
      `current-world numeric side effect ${document} must be removed before archive restore`);
  }
  assert.equal((await db.collection('staging_season_one_reset_archives_v1').doc(failedJournal.resetId).get()).exists, false);
  for (const [humanId, profile] of oldHumanProfiles) {
    await db.collection('players_v14').doc(humanId).set(profile);
  }

  // Force a mid-archive interruption after the first 350-document batch,
  // then resume the same reset archive deterministically before deletion.
  const { createOrVerifyDurableSeasonOneArchive, restoreSeasonOneFromDurableArchive } = await import('../src/app/actions/staging-season-one-reset-durable-archive.ts');
  let ownershipChecks = 0;
  await assert.rejects(
    createOrVerifyDurableSeasonOneArchive(db, failedJournal.resetId, failedJournal.sourceConfig, async () => {
      ownershipChecks++;
      if (ownershipChecks === 3) throw new Error('SIMULATED_ARCHIVE_INTERRUPTION');
    }),
    /SIMULATED_ARCHIVE_INTERRUPTION/,
  );
  const interruptedArchiveRef = db.collection('staging_season_one_reset_archives_v1').doc(failedJournal.resetId);
  const interruptedManifest = (await interruptedArchiveRef.get()).data();
  assert.equal(interruptedManifest.status, 'WRITING');
  assert.equal(interruptedManifest.persistedCount, 350);
  assert.equal((await interruptedArchiveRef.collection('documents').get()).size, 350);
  const resumedArchive = await createOrVerifyDurableSeasonOneArchive(db, failedJournal.resetId, failedJournal.sourceConfig);
  assert.equal(resumedArchive.archiveStatus, 'COMPLETE');
  assert.ok(resumedArchive.archiveDocuments > 350);

  const result = await executeFreshSeasonOneReset(db, target);
  assert.equal(result.success, true);
  assert.equal(result.verification.tables, 15);
  assert.equal(result.verification.slots, 120);
  assert.equal(result.verification.leagueMatches, 840);
  assert.equal(result.verification.cupParticipants, 120);
  assert.equal(result.verification.cupMatches, 56);
  assert.equal(result.verification.globallyRegisteredNumericMatchIds, 896);
  assert.equal(result.verification.cupParticipantSnapshots, 120);
  const globalRegistry = await db.collection('match_id_registry_v1').get();
  const registryPublicIds = globalRegistry.docs.map(doc => String(doc.data()?.matchId || ''));
  assert.equal(globalRegistry.size, 897, 'the prior reservation plus all 896 new fixtures must remain registered');
  assert.ok(registryPublicIds.every(id => /^[0-9]+$/.test(id)));
  assert.equal(new Set(registryPublicIds).size, 897, 'global public Match IDs must be unique');
  assert.ok(registryPublicIds.includes('9001'), 'the pre-reset numeric ID reservation must survive');
  assert.ok(registryPublicIds.filter(id => id !== '9001').every(id => BigInt(id) > 9001n),
    'new Season 1 fixtures must allocate above every pre-reset Match ID');
  const matchSequence = (await db.collection('system_v1').doc('match_id_sequence_v1').get()).data();
  assert.equal(matchSequence.initialized, true);
  assert.equal(matchSequence.nextId, '9898', 'allocator must advance beyond the preserved ID and 896 new fixtures');
  assert.equal(result.verification.humanClubs, 2);
  assert.equal(result.verification.botClubs, 118);
  assert.equal((await db.collection('market_v7').doc('legacy-s1-market-lot').get()).exists, false,
    'old-world auction lots must not survive regenerated club/player identities');
  for (const [collection, document] of [
    ['match_player_effects_v1', 'old-numeric-effect'],
    ['economy_transactions', 'old-numeric-revenue'],
    ['match_consequence_receipts', 'old-numeric-consequence'],
  ]) {
    assert.equal((await db.collection(collection).doc(document).get()).exists, false,
      `numeric Match ID side effect ${document} must be removed during reset`);
  }
  assert.equal((await db.collection('match_id_registry_v1').doc(priorRegistryId).get()).data().matchId, '9001');

  // Both human Firebase Auth accounts and their UIDs must survive the reset,
  // while their club identities and starter rosters are regenerated.
  const freshHumanProfile = (await db.collection('players_v14').doc(uid).get()).data();
  const freshSecondHumanProfile = (await db.collection('players_v14').doc(secondUid).get()).data();
  assert.match(freshHumanProfile.clubName, /^New Club [A-Z0-9]{1,6}$/);
  assert.match(freshSecondHumanProfile.clubName, /^New Club [A-Z0-9]{1,6}$/);
  assert.notEqual(freshHumanProfile.clubName, freshSecondHumanProfile.clubName);
  for (const profile of [freshHumanProfile, freshSecondHumanProfile]) {
    assert.equal(profile.credits, 1_000_000);
    assert.equal(profile.crystals, 50);
    assert.equal(profile.managerLevel, 1);
    assert.equal(profile.ownedPlayers.length, 10);
  }
  assert.notDeepEqual(
    freshHumanProfile.ownedPlayers.map(player => player.id),
    oldHumanProfiles.get(uid).ownedPlayers.map(player => player.id),
  );
  assert.notDeepEqual(
    freshSecondHumanProfile.ownedPlayers.map(player => player.id),
    oldHumanProfiles.get(secondUid).ownedPlayers.map(player => player.id),
  );
  assert.equal((await auth.getUser(uid)).email, 'reset-test@example.invalid');
  assert.equal((await auth.getUser(secondUid)).email, 'reset-test-2@example.invalid');
  const durableArchiveRef = db.collection('staging_season_one_reset_archives_v1').doc(result.resetId);
  const durableArchive = (await durableArchiveRef.get()).data();
  assert.equal(durableArchive.status, 'COMPLETE');
  assert.equal(durableArchive.sourceCount, durableArchive.persistedCount);
  assert.ok(durableArchive.sourceCount >= 300);
  const archivedDocs = await durableArchiveRef.collection('documents').get();
  assert.equal(archivedDocs.size, durableArchive.sourceCount);
  assert.ok(archivedDocs.docs.some(doc => doc.data().sourcePath === 'system_v1/season_config'));
  const archivedMarketLot = archivedDocs.docs.find(doc => doc.data().sourcePath === 'market_v7/legacy-s1-market-lot');
  assert.ok(archivedMarketLot, 'old market lot must be included in the durable archive');
  assert.deepEqual(archivedMarketLot.data().data, legacyMarketLot);
  assert.ok(archivedDocs.docs.some(doc => doc.data().sourcePath === 'league_slot_history_v1/S1_LALPHA_D2_G1_R3_G5'));
  for (const sourcePath of [
    'matches_v2/9001',
    'match_player_effects_v1/old-numeric-effect',
    'economy_transactions/old-numeric-revenue',
    'match_consequence_receipts/old-numeric-consequence',
    'match_player_effects_v1/old-effect-lowercase',
    'match_player_effects_v1/old-cup-effect-lowercase',
    'economy_transactions/old-league-revenue-lowercase',
    'economy_transactions/old-cup-revenue-lowercase',
    'match_consequence_receipts/old-consequence-lowercase',
    'match_consequence_receipts/old-cup-consequence-lowercase',
  ]) {
    assert.ok(archivedDocs.docs.some(doc => doc.data().sourcePath === sourcePath), `archive missing ${sourcePath}`);
  }
  const resetJournalData = (await db.collection('system_v1').doc('staging_fresh_season_one_reset_v1').get()).data();
  const reusedArchive = await createOrVerifyDurableSeasonOneArchive(db, result.resetId, resetJournalData.sourceConfig);
  assert.equal(reusedArchive.reusedCompletedArchive, true);
  assert.equal(reusedArchive.archiveDocuments, durableArchive.sourceCount);

  await assert.rejects(
    restoreSeasonOneFromDurableArchive(db, result.resetId, 'WRONG_CONFIRMATION'),
    /SEASON_ONE_ARCHIVE_RESTORE_CONFIRMATION_REQUIRED/,
  );
  const configArchiveDoc = archivedDocs.docs.find(doc => doc.data().sourcePath === 'system_v1/season_config');
  assert.ok(configArchiveDoc);
  const originalArchivedConfig = configArchiveDoc.data();
  await configArchiveDoc.ref.set({
    ...originalArchivedConfig,
    data: { ...originalArchivedConfig.data, worldReady: false },
  });
  await assert.rejects(
    restoreSeasonOneFromDurableArchive(db, result.resetId, 'RESTORE_BETA_SEASON_ONE_ARCHIVE'),
    /SEASON_ONE_ARCHIVE_RESTORE_CHECKSUM_INVALID/,
  );
  assert.equal((await db.collection('system_v1').doc('season_config').get()).data().worldReady, true);
  await configArchiveDoc.ref.set(originalArchivedConfig);

  const currentLeagueMatches = await db.collection('matches_v2').where('season', '==', 1).get();
  const currentNumericMatchId = currentLeagueMatches.docs.find(doc => /^[1-9][0-9]*$/.test(doc.id))?.id;
  assert.ok(currentNumericMatchId, 'fresh league fixtures must use numeric public Match IDs');
  const currentCupMatches = await db.collection('cup_matches').where('cupId', '==', CUP_ID).get();
  const currentNumericCupMatchId = currentCupMatches.docs.find(doc => /^[1-9][0-9]*$/.test(doc.id))?.id;
  assert.ok(currentNumericCupMatchId, 'fresh Cup fixtures must use numeric public Match IDs');
  await Promise.all([
    db.collection('match_player_effects_v1').doc('current-world-effect').set({ matchId: currentNumericMatchId }),
    db.collection('economy_transactions').doc('current-world-revenue').set({ referenceId: currentNumericMatchId, type: 'MATCH_REVENUE' }),
    db.collection('match_consequence_receipts').doc('current-world-consequence').set({ matchId: currentNumericMatchId }),
    db.collection('match_player_effects_v1').doc('current-cup-effect').set({ matchId: currentNumericCupMatchId }),
    db.collection('economy_transactions').doc('current-cup-revenue').set({ referenceId: currentNumericCupMatchId, type: 'MATCH_REVENUE' }),
    db.collection('match_consequence_receipts').doc('current-cup-consequence').set({ matchId: currentNumericCupMatchId }),
  ]);

  let restoreOwnershipChecks = 0;
  await assert.rejects(
    restoreSeasonOneFromDurableArchive(
      db,
      result.resetId,
      'RESTORE_BETA_SEASON_ONE_ARCHIVE',
      async () => {
        restoreOwnershipChecks++;
        if (restoreOwnershipChecks === 3) throw new Error('SIMULATED_RESTORE_LEASE_LOSS');
      },
    ),
    /SIMULATED_RESTORE_LEASE_LOSS/,
  );
  assert.equal(restoreOwnershipChecks, 3);
  assert.equal(
    (await db.collection('matches_v2').where('season', '==', 1).get()).size,
    494,
    'restore must stop after the first 350-document delete batch when its lease is lost; four unrelated fixtures remain',
  );

  const restoredWorld = await restoreSeasonOneFromDurableArchive(
    db, result.resetId, 'RESTORE_BETA_SEASON_ONE_ARCHIVE',
  );
  assert.equal(restoredWorld.success, true);
  assert.equal(restoredWorld.restoredDocuments, durableArchive.sourceCount);
  for (const [collection, id] of [
    ['match_player_effects_v1', 'current-cup-effect'],
    ['economy_transactions', 'current-cup-revenue'],
    ['match_consequence_receipts', 'current-cup-consequence'],
  ]) {
    assert.equal((await db.collection(collection).doc(id).get()).exists, false,
      'restore must remove side effects linked to current numeric Cup Match IDs before restoring the archive');
  }
  const restoredConfig = (await db.collection('system_v1').doc('season_config').get()).data();
  assert.equal(restoredConfig.worldReady, true);
  assert.notEqual(restoredConfig.stagingSeasonOneResetInProgress, true);
  assert.equal((await db.collection('league_tables_v2').doc('table_v140_S1_LALPHA_V2_G1').get()).data().championId, 'STALE_CHAMPION');
  assert.equal((await db.collection('league_slots_v1').doc('S1_LALPHA_D2_G1_R3').get()).data().occupantId, uid);
  assert.equal((await db.collection('league_slots_v1').doc('S1_LALPHA_D3_G2_R5').get()).data().occupantId, secondUid);
  const restoredFirstProfile = (await db.collection('players_v14').doc(uid).get()).data();
  const restoredSecondProfile = (await db.collection('players_v14').doc(secondUid).get()).data();
  assert.equal(restoredFirstProfile.clubName, 'Old Club Name');
  assert.equal(restoredSecondProfile.clubName, 'Second Old Club');
  assert.equal(restoredFirstProfile.lastMatchId, '9001');
  assert.deepEqual(restoredFirstProfile.lastMatchConsequences, { matchId: '9001', moraleDelta: 2, source: 'integration-test' });
  assert.deepEqual(restoredFirstProfile.matchEconomy['9001'], { attendance: 321, ticketRevenue: 654 });
  assert.equal(restoredFirstProfile.ownedPlayers[0].lastMatchId, '9001');
  assert.equal(restoredFirstProfile.ownedPlayers[0].lastMatchOfficial, true);
  const restoredMarketLot = await db.collection('market_v7').doc('legacy-s1-market-lot').get();
  assert.equal(restoredMarketLot.exists, true);
  assert.deepEqual(restoredMarketLot.data(), legacyMarketLot);
  assert.equal((await db.collection('matches_v2').doc('old_s1_league_1').get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('unrelated_tournament_fixture').get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('unrelated_friendly_fixture').get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('unrelated_trial_fixture').get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('unrelated_scrimmage_fixture').get()).exists, true);
  assert.equal((await db.collection('cup_pyramid_v1').doc(CUP_ID).get()).exists, true);
  assert.equal((await db.collection('league_season_archives_v1').doc('S1').collection('matches').doc('old').get()).exists, true);

  const authUser = await auth.getUser(uid);
  assert.equal(authUser.email, 'reset-test@example.invalid');
  const secondAuthUser = await auth.getUser(secondUid);
  assert.equal(secondAuthUser.email, 'reset-test-2@example.invalid');
  const humanProfile = (await db.collection('players_v14').doc(uid).get()).data();
  assert.equal(humanProfile.clubName, 'Old Club Name');
  assert.equal(humanProfile.displayName, 'Old Club Name');
  assert.equal(humanProfile.ownedPlayers.length, 10);
  assert.ok(humanProfile.ownedPlayers.every((player) => player.id.startsWith(`${uid}_old_player_`)));
  const secondHumanProfile = (await db.collection('players_v14').doc(secondUid).get()).data();
  assert.equal(secondHumanProfile.clubName, 'Second Old Club');
  assert.equal(secondHumanProfile.displayName, 'Second Old Club');
  assert.equal(secondHumanProfile.ownedPlayers.length, 10);
  assert.ok(secondHumanProfile.ownedPlayers.every((player) => player.id.startsWith(`${secondUid}_old_player_`)));

  const slot = (await db.collection('league_slots_v1').doc('S1_LALPHA_D2_G1_R3').get()).data();
  assert.equal(slot.status, 'OCCUPIED');
  assert.equal(slot.occupantId, uid);
  assert.equal(slot.occupancyGeneration, 5);
  const secondSlot = (await db.collection('league_slots_v1').doc('S1_LALPHA_D3_G2_R5').get()).data();
  assert.equal(secondSlot.status, 'OCCUPIED');
  assert.equal(secondSlot.occupantId, secondUid);
  assert.equal(secondSlot.occupancyGeneration, 5);
  assert.equal((await db.collection('league_slot_history_v1').get()).size, 1);
  assert.equal((await db.collection('cup_pyramid_v1').doc(CUP_ID).get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('unrelated_tournament_fixture').get()).exists, true);
  assert.equal((await db.collection('matches_v2').doc('unrelated_friendly_fixture').get()).exists, true);

  const repeated = await executeFreshSeasonOneReset(db, target);
  assert.equal(repeated.alreadyCompleted, true);
});
