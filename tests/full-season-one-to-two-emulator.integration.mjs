import test from 'node:test';
import assert from 'node:assert/strict';
import { getAdminDb } from '../src/lib/firebase-admin.ts';
import { ensureSeasonCalendar, publishPreparedSeason, activatePublishedSeason } from '../src/app/actions/season-calendar.ts';
import { buildBotClub } from '../src/app/actions/bot-roster.ts';
import { calculateGroupStandings } from '../src/app/actions/season-rollover-standings.ts';
import { getTableId } from '../src/app/lib/leagues-data.ts';
import { buildMatchFixtureKey } from '../src/app/lib/match-fixture-identity.ts';
import { allocateNumericMatchIds, assertNumericMatchIdReservations } from '../src/app/lib/match-id-allocator.ts';
import { generatePyramidCup, runPyramidCupCycle } from '../src/app/actions/cup-engine.ts';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const DAY_MS = 24 * 60 * 60 * 1000;
const HUMAN_ID = 'HUMAN_FULL_SEASON_ACCEPTANCE';

function buildFixtures(level, group) {
  const teams = Array.from({ length: 8 }, (_, index) => {
    const rank = index + 1;
    const id = level === 1 && group === 1 && rank === 1
      ? HUMAN_ID
      : `BOT_ALPHA_L${level}_G${group}_R${rank}`;
    return { id, name: id === HUMAN_ID ? 'Human Acceptance Club' : `Bot D${level} G${group} R${rank}`, rank };
  });
  const firstLeg = [];
  let rotation = [...teams];
  for (let tour = 1; tour <= 7; tour++) {
    for (let index = 0; index < 4; index++) {
      firstLeg.push({ tour, home: rotation[index], away: rotation[7 - index] });
    }
    rotation = [rotation[0], rotation[7], ...rotation.slice(1, 7)];
  }
  return [...firstLeg, ...firstLeg.map(item => ({ tour: item.tour + 7, home: item.away, away: item.home }))]
    .map((fixture, index) => {
      const lowerRankWins = fixture.home.rank < fixture.away.rank;
      const score = lowerRankWins ? { home: 2, away: 0 } : { home: 0, away: 2 };
      return {
        matchId: `pending_S1_D${level}_G${group}_M${String(index + 1).padStart(2, '0')}`,
        fixtureKey: buildMatchFixtureKey('league', [1, 'ALPHA', level, group, fixture.tour, fixture.home.rank, fixture.away.rank]),
        season: 1,
        version: 140,
        leagueId: 'ALPHA',
        type: 'league',
        matchType: 'league',
        level,
        groupId: group,
        tour: fixture.tour,
        homeRank: fixture.home.rank,
        awayRank: fixture.away.rank,
        homeId: fixture.home.id,
        homeName: fixture.home.name,
        awayId: fixture.away.id,
        awayName: fixture.away.name,
        score,
        scoreA: score.home,
        scoreB: score.away,
        status: 'finished',
        isFinished: true,
        resolvedAt: new Date(Date.now() - (15 - fixture.tour) * DAY_MS),
      };
    });
}

test('Full isolated Emulator journey: Season 1 rollover, Season 2 world and Pyramid Cup preparation, publication, activation and cleanup', {
  skip: !emulatorHost,
}, async t => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
  assert.equal(projectId, 'demo-forge-rivals-season-lifecycle-test');

  const db = getAdminDb();
  const collections = [
    'system_v1', 'match_id_registry_v1', 'league_tables_v2', 'league_slots_v1', 'players_v14', 'matches_v2',
    'cup_pyramid_v1', 'cup_matches', 'cup_participant_snapshots_v1',
    'league_season_archives_v1', 'league_season_rollovers_v1',
    'league_season_history_v1', 'league_slot_history_v1',
    'economy_transactions', 'market_v7', 'match_player_effects_v1',
    'match_consequence_receipts', 'match_report_views_v1',
  ];
  t.after(async () => {
    for (const name of collections) {
      const snapshot = await db.collection(name).get().catch(() => null);
      if (!snapshot) continue;
      for (let offset = 0; offset < snapshot.docs.length; offset += 400) {
        const batch = db.batch();
        snapshot.docs.slice(offset, offset + 400).forEach(doc => batch.delete(doc.ref));
        await batch.commit().catch(() => undefined);
      }
    }
    for (const root of ['cup_s1_lALPHA', 'cup_s2_lALPHA', 'S1', 'S2']) {
      const cupSnapshot = await db.collection('cup_participant_snapshots_v1').doc(root).collection('teams').get().catch(() => null);
      if (cupSnapshot) {
        for (let offset = 0; offset < cupSnapshot.docs.length; offset += 400) {
          const batch = db.batch();
          cupSnapshot.docs.slice(offset, offset + 400).forEach(doc => batch.delete(doc.ref));
          await batch.commit().catch(() => undefined);
        }
      }
      const archiveSnapshot = await db.collection('league_season_archives_v1').doc(root).collection('matches').get().catch(() => null);
      if (archiveSnapshot) {
        for (let offset = 0; offset < archiveSnapshot.docs.length; offset += 400) {
          const batch = db.batch();
          archiveSnapshot.docs.slice(offset, offset + 400).forEach(doc => batch.delete(doc.ref));
          await batch.commit().catch(() => undefined);
        }
      }
    }
  });

  const seasonStartMs = Date.now() - 18 * DAY_MS;
  const seasonStart = new Date(seasonStartMs);
  const seasonBoundary = new Date(seasonStartMs + 17 * DAY_MS);
  const seasonTwoNextBoundary = new Date(seasonBoundary.getTime() + 15 * DAY_MS);
  const configRef = db.collection('system_v1').doc('season_config');
  await configRef.set({
    activeSeasonNumber: 1,
    phase: 'REGULAR_SEASON',
    worldReady: true,
    worldGeneration: 'CLEAN_S1_V1',
    seasonStart: seasonStart.toISOString(),
    nextSeasonStart: seasonBoundary.toISOString(),
    calendarRevision: 4,
    pyramidCupRequired: true,
    pyramidCupReady: true,
    pyramidCupReadySeasonNumber: 1,
    historyCleanupPending: false,
  });
  const seedWrites = [];
  const totalFixtures = [];
  for (let level = 1; level <= 4; level++) {
    for (let group = 1; group <= 2 ** (level - 1); group++) {
      const fixtures = buildFixtures(level, group);
      assert.equal(fixtures.length, 56);
      const slots = Array.from({ length: 8 }, (_, index) => {
        const rank = index + 1;
        const id = level === 1 && group === 1 && rank === 1
          ? HUMAN_ID
          : `BOT_ALPHA_L${level}_G${group}_R${rank}`;
        return {
          season: 1,
          leagueId: 'ALPHA',
          division: level,
          group,
          rank,
          status: id === HUMAN_ID ? 'OCCUPIED' : 'FREE',
          occupantId: id === HUMAN_ID ? HUMAN_ID : null,
          occupancyGeneration: id === HUMAN_ID ? 11 : 0,
          id,
        };
      });
      const computed = calculateGroupStandings({}, fixtures, 8, slots);
      const stats = Object.fromEntries(computed.map(row => [row.id, { ...row, isBot: row.id.startsWith('BOT_') }]));
      const tableId = getTableId(1, 'ALPHA', level, group);
      seedWrites.push({
        ref: db.collection('league_tables_v2').doc(tableId),
        data: { id: tableId, leagueId: 'ALPHA', level, group, season: 1, version: 140, stats },
      });
      for (const slot of slots) {
        const slotId = `S1_LALPHA_D${level}_G${group}_R${slot.rank}`;
        seedWrites.push({
          ref: db.collection('league_slots_v1').doc(slotId),
          data: { ...slot, id: slotId },
        });
      }
      for (const fixture of fixtures) {
        totalFixtures.push(fixture);
      }
    }
  }
  assert.equal(totalFixtures.length, 840);

  // The full Season 1 journey uses the same global numeric allocator as
  // production scheduling. Allocate in bounded batches (400 max per call).
  await db.collection('system_v1').doc('match_id_sequence_v1').set({
    initialized: true,
    nextId: '1',
  });
  const leagueAllocations = [];
  for (let offset = 0; offset < totalFixtures.length; offset += 400) {
    const batch = totalFixtures.slice(offset, offset + 400);
    leagueAllocations.push(...await allocateNumericMatchIds(
      db,
      batch.map(fixture => ({ fixtureKey: fixture.fixtureKey })),
    ));
  }
  const allocationByKey = new Map(leagueAllocations.map(item => [item.fixtureKey, item.matchId]));
  for (const fixture of totalFixtures) {
    fixture.matchId = allocationByKey.get(fixture.fixtureKey);
    assert.match(fixture.matchId, /^[1-9][0-9]*$/);
  }
  // Replace placeholder fixture writes with the allocator-backed numeric IDs.
  for (let index = seedWrites.length - 1; index >= 0; index--) {
    if (seedWrites[index].ref.parent.id === 'matches_v2') seedWrites.splice(index, 1);
  }
  for (const fixture of totalFixtures) {
    seedWrites.push({
      ref: db.collection('matches_v2').doc(fixture.matchId),
      data: fixture,
    });
  }

  const allTeamIds = new Set();
  for (const fixture of totalFixtures) {
    allTeamIds.add(fixture.homeId);
    allTeamIds.add(fixture.awayId);
  }
  const profileWrites = [...allTeamIds].map(id => {
    const name = id === HUMAN_ID ? 'Human Acceptance Club' : id.replaceAll('_', ' ');
    const profile = buildBotClub(id, name);
    return {
      ref: db.collection('players_v14').doc(id),
      data: {
        ...profile,
        ownedPlayers: profile.ownedPlayers.map(player => ({
          ...player,
          overallRating: id === HUMAN_ID ? 100 : 25,
          ovr: id === HUMAN_ID ? 100 : 25,
          proStats: Object.fromEntries(Object.keys(player.proStats || {}).map(key => [key, id === HUMAN_ID ? 100 : 25])),
        })),
        id,
        uid: id,
        clubName: name,
        displayName: name,
        isBot: id !== HUMAN_ID,
        ...(id === HUMAN_ID ? { createdAt: '2026-11-01T00:00:00.000Z' } : {}),
        credits: id === HUMAN_ID ? 1_000_000 : 0,
        trophies: [],
        seasonAwards: {},
      },
    };
  });
  assert.equal(profileWrites.length, 120);

  const allWrites = [...seedWrites, ...profileWrites];
  for (let offset = 0; offset < allWrites.length; offset += 400) {
    const batch = db.batch();
    allWrites.slice(offset, offset + 400).forEach(write => batch.set(write.ref, write.data));
    await batch.commit();
  }

  // Generate and complete the real Season 1 Pyramid Cup before rollover.
  // The clock is accelerated only inside this disposable Emulator project.
  const cupRuntimeStart = new Date(Date.now() - 10 * DAY_MS);
  await configRef.update({
    seasonStart: cupRuntimeStart.toISOString(),
    nextSeasonStart: new Date(cupRuntimeStart.getTime() + 15 * DAY_MS).toISOString(),
    pyramidCupRequired: true,
    pyramidCupReady: true,
    pyramidCupReadySeasonNumber: 1,
  });
  const generatedCup = await generatePyramidCup(1);
  assert.equal(generatedCup.success, true, JSON.stringify(generatedCup));
  assert.equal(generatedCup.created, true);
  const cupRef = db.collection('cup_pyramid_v1').doc('cup_s1_lALPHA');
  const generatedCupState = (await cupRef.get()).data();
  assert.equal(generatedCupState.totalMatches, 119);
  assert.equal(generatedCupState.preliminaryMatches, 56);
  assert.equal(generatedCupState.openingRoundRestCount, 8);
  assert.equal(generatedCupState.byeCount, 0);

  // Move only the Cup's internal schedule clock beyond all seven round dates.
  // The active season_config clock stays at day 11 so the Cup worker remains enabled.
  const cupFastForwardStart = new Date(Date.now() - 20 * DAY_MS);
  // Keep the active-season clock inside the regular-season window so the
  // Cup worker remains enabled. Only the Cup's internal schedule clock is
  // fast-forwarded to make all its round fixtures due in this isolated test.
  await cupRef.update({ seasonStart: cupFastForwardStart.toISOString() });
  // Keep the immutable fixture schedule contract aligned with the shifted
  // Cup clock. Otherwise the worker correctly rejects the stale timestamps
  // as a fixture recovery conflict before it can resolve the round.
  const scheduledCupFixtures = [];
  for (let round = 1; round <= 7; round++) {
    const pairings = generatedCupState.rounds[`r${round}`] || [];
    const roundStart = new Date(cupFastForwardStart.getTime() + round * DAY_MS);
    roundStart.setUTCHours(4, 0, 0, 0);
    for (const pairing of pairings) {
      if (!pairing.home || !pairing.away) continue;
      scheduledCupFixtures.push(db.collection('cup_matches').doc(pairing.matchId).update({
        scheduledAt: roundStart,
        startTime: roundStart,
        scheduledStartAt: roundStart,
      }));
    }
  }
  await Promise.all(scheduledCupFixtures);

  for (let round = 1; round <= 6; round++) {
    const before = (await cupRef.get()).data();
    assert.equal(before.currentRound, round);
    const cycle = await runPyramidCupCycle();
    assert.notEqual(cycle.integrityFailed, true, JSON.stringify({ round, cycle }));
    assert.equal(cycle.advanced, 1, JSON.stringify({ round, cycle }));
    const after = (await cupRef.get()).data();
    assert.equal(after.currentRound, round + 1);
    const roundFixtures = before.rounds[`r${round}`].filter(pairing => pairing.home && pairing.away);
    const snapshots = await Promise.all(roundFixtures.map(pairing =>
      db.collection('cup_matches').doc(pairing.matchId).get()
    ));
    assert.equal(snapshots.length, roundFixtures.length);
    assert.ok(snapshots.every(snapshot =>
      snapshot.exists && snapshot.get('isFinished') === true &&
      snapshot.get('status') === 'finished' &&
      snapshot.get('simulation') && Array.isArray(snapshot.get('simulation').games)
    ), `Season 1 Cup round ${round} must resolve through Match Core`);
  }

  const finalCupBefore = (await cupRef.get()).data();
  assert.equal(finalCupBefore.currentRound, 7);
  const finalPairing = finalCupBefore.rounds.r7[0];
  const finalCycle = await runPyramidCupCycle();
  assert.equal(finalCycle.completed, true, JSON.stringify(finalCycle));
  const completedCup = (await cupRef.get()).data();
  assert.equal(completedCup.status, 'completed');
  assert.ok([finalPairing.home.id, finalPairing.away.id].includes(completedCup.winnerId));
  const sourceCupMatches = await db.collection('cup_matches').where('season', '==', 1).get();
  assert.equal(sourceCupMatches.size, 119);
  assert.ok(sourceCupMatches.docs.every(doc =>
    /^[1-9][0-9]*$/.test(doc.id) &&
    doc.get('isFinished') === true &&
    doc.get('status') === 'finished' &&
    doc.get('simulation') &&
    Array.isArray(doc.get('simulation').games)
  ));
  const seasonOneIds = [...totalFixtures.map(fixture => fixture.matchId), ...sourceCupMatches.docs.map(doc => doc.id)];
  assert.equal(new Set(seasonOneIds).size, 959, '840 league + 119 Cup Match IDs must be globally unique');
  assert.ok(seasonOneIds.every(id => /^[1-9][0-9]*$/.test(id)));
  const seasonOneReservations = [
    ...totalFixtures.map(fixture => ({ fixtureKey: fixture.fixtureKey, matchId: fixture.matchId })),
    ...sourceCupMatches.docs.map(doc => ({ fixtureKey: doc.get('fixtureKey'), matchId: doc.id })),
  ];
  for (let offset = 0; offset < seasonOneReservations.length; offset += 400) {
    await assertNumericMatchIdReservations(db, seasonOneReservations.slice(offset, offset + 400));
  }
  const seasonOneRegistry = await db.collection('match_id_registry_v1').get();
  assert.equal(seasonOneRegistry.size, 959, 'Season 1 league and Cup fixtures must all have allocator registry reservations');

  // Restore the reviewed Season 1 rollover boundary after accelerating the Cup.
  await configRef.update({
    seasonStart: seasonStart.toISOString(),
    nextSeasonStart: seasonBoundary.toISOString(),
  });


  assert.equal(sourceCupMatches.size, 119, 'Season 1 must retain all 119 authoritative completed Cup fixtures before rollover');

  // Fault-inject a process interruption after the first 400-match archive
  // chunk. The parent manifest must remain durable and the next invocation
  // must reconstruct the missing 440 children without consulting live results.
  const originalRunTransaction = db.runTransaction;
  let archivedChildWrites = 0;
  let archiveInterruptionInjected = false;
  db.runTransaction = function (updateFunction, options) {
    return originalRunTransaction.call(db, tx => {
      const guardedTx = new Proxy(tx, {
        get(target, property) {
          if (property === 'set') {
            return (ref, data, writeOptions) => {
              if (String(ref?.path || '').startsWith('league_season_archives_v1/S1/matches/')) {
                archivedChildWrites += 1;
                if (!archiveInterruptionInjected && archivedChildWrites === 401) {
                  archiveInterruptionInjected = true;
                  throw new Error('TEST_INJECTED_ARCHIVE_CHUNK_INTERRUPTION');
                }
              }
              return target.set(ref, data, writeOptions);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return updateFunction(guardedTx);
    }, options);
  };
  let interruptedPreparation;
  try {
    interruptedPreparation = await ensureSeasonCalendar(2);
  } catch (error) {
    interruptedPreparation = { success: false, error: String(error?.message || error) };
  } finally {
    db.runTransaction = originalRunTransaction;
  }
  assert.equal(archiveInterruptionInjected, true, 'the test must interrupt the second archive child chunk');
  assert.equal(interruptedPreparation.success, false, JSON.stringify(interruptedPreparation));
  const [partialArchive, partialChildren, partialPlan] = await Promise.all([
    db.collection('league_season_archives_v1').doc('S1').get(),
    db.collection('league_season_archives_v1').doc('S1').collection('matches').get(),
    db.collection('league_season_rollovers_v1').doc('S2').get(),
  ]);
  assert.equal(partialArchive.get('status'), 'preparing');
  assert.equal(partialArchive.get('matchManifest').length, 840);
  assert.equal(partialChildren.size, 400, 'exactly the first archive chunk should survive the injected interruption');
  assert.equal(partialPlan.exists, false, 'the rollover plan must not publish before archive recovery completes');

  // Resume from the immutable manifest. No live match result is re-simulated
  // and no second reward can be granted when the interrupted rollover retries.
  const prepared = await ensureSeasonCalendar(2);
  assert.equal(prepared.success, true, JSON.stringify(prepared));
  assert.equal(prepared.prepared, true);
  assert.equal(prepared.worldReady, true);
  assert.equal(prepared.seasonNumber, 2);
  assert.equal(prepared.totalExpectedMatches, 840);
  assert.equal(prepared.totalExpectedSlots, 120);

  const [preparedConfig, rolloverArchive, rolloverPlan] = await Promise.all([
    configRef.get(),
    db.collection('league_season_archives_v1').doc('S1').get(),
    db.collection('league_season_rollovers_v1').doc('S2').get(),
  ]);
  assert.equal(preparedConfig.get('activeSeasonNumber'), 1);
  assert.equal(preparedConfig.get('preparedSeasonNumber'), 2);
  assert.equal(preparedConfig.get('preparedWorldReady'), true);
  assert.equal(rolloverArchive.get('status'), 'completed');
  assert.equal(rolloverArchive.get('expectedMatches'), 840);
  assert.equal(rolloverPlan.get('ready'), true);

  const [s2Tables, s2Slots, s2Matches] = await Promise.all([
    db.collection('league_tables_v2').where('season', '==', 2).get(),
    db.collection('league_slots_v1').where('season', '==', 2).get(),
    db.collection('matches_v2').where('season', '==', 2).get(),
  ]);
  assert.equal(s2Tables.size, 15);
  assert.equal(s2Slots.size, 120);
  assert.equal(s2Matches.size, 840);
  const s2Ids = s2Matches.docs.map(doc => doc.id);
  assert.ok(s2Ids.every(id => /^[1-9][0-9]*$/.test(id)));
  assert.equal(new Set([...seasonOneIds, ...s2Ids]).size, 1799,
    'Season 1 league + Cup and Season 2 league must share one non-overlapping numeric ID namespace');
  const completeRegistry = await db.collection('match_id_registry_v1').get();
  assert.equal(completeRegistry.size, 1799);
  const sequenceAfterS2 = (await db.collection('system_v1').doc('match_id_sequence_v1').get()).data();
  assert.equal(sequenceAfterS2.initialized, true);
  assert.equal(sequenceAfterS2.nextId, '1800');
  const s2HumanSlots = s2Slots.docs.filter(doc => doc.get('occupantId') === HUMAN_ID);
  assert.equal(s2HumanSlots.length, 1);
  assert.equal(s2HumanSlots[0].get('status'), 'OCCUPIED');

  const published = await publishPreparedSeason();
  assert.equal(published.success, true, JSON.stringify(published));
  assert.equal(published.published, true);
  const [publishedConfig, seasonTwoCup] = await Promise.all([
    configRef.get(),
    db.collection('cup_pyramid_v1').doc('cup_s2_lALPHA').get(),
  ]);
  assert.equal(publishedConfig.get('phase'), 'PUBLISHED');
  assert.equal(publishedConfig.get('preparedPublished'), true);
  assert.equal(seasonTwoCup.exists, true);
  assert.equal(seasonTwoCup.get('totalParticipants'), 120);
  assert.equal(seasonTwoCup.get('totalMatches'), 119);
  assert.equal(seasonTwoCup.get('preliminaryMatches'), 56);
  assert.equal(seasonTwoCup.get('openingRoundRestCount'), 8);
  assert.equal(seasonTwoCup.get('byeCount'), 0);
  assert.equal(seasonTwoCup.get('rounds.r1').length, 56);
  const s2CupIds = seasonTwoCup.get('rounds.r1').map(pairing => pairing.matchId);
  assert.equal(s2CupIds.length, 56);
  assert.ok(s2CupIds.every(id => /^[1-9][0-9]*$/.test(id)));
  assert.equal(new Set([...seasonOneIds, ...s2Ids, ...s2CupIds]).size, 1855,
    'Season 1 league/Cup and Season 2 league/Cup opening fixtures must share one unique numeric ID namespace');
  const registryAfterS2Cup = await db.collection('match_id_registry_v1').get();
  assert.equal(registryAfterS2Cup.size, 1855);
  const sequenceAfterS2Cup = (await db.collection('system_v1').doc('match_id_sequence_v1').get()).data();
  assert.equal(sequenceAfterS2Cup.nextId, '1856');
  const seasonTwoCupSnapshots = await db.collection('cup_participant_snapshots_v1').doc('cup_s2_lALPHA').collection('teams').get();
  assert.equal(seasonTwoCupSnapshots.size, 120);

  const activated = await activatePublishedSeason();
  assert.equal(activated.success, true, JSON.stringify(activated));
  assert.equal(activated.action, 'SEASON_ACTIVATED');
  assert.equal(activated.worldReady, true);
  const [activeConfig, finalArchive, retainedRolloverPlan, humanProfile, humanLedger, archivedLeagueMatches, retainedCup, retainedCupMatches, seasonOneTables] = await Promise.all([
    configRef.get(),
    db.collection('league_season_archives_v1').doc('S1').get(),
    db.collection('league_season_rollovers_v1').doc('S2').get(),
    db.collection('players_v14').doc(HUMAN_ID).get(),
    db.collection('economy_transactions').doc(`season_1_${HUMAN_ID}`).get(),
    db.collection('league_season_archives_v1').doc('S1').collection('matches').get(),
    db.collection('cup_pyramid_v1').doc('cup_s1_lALPHA').get(),
    db.collection('cup_matches').where('season', '==', 1).get(),
    db.collection('league_tables_v2').where('season', '==', 1).get(),
  ]);
  assert.equal(activeConfig.get('activeSeasonNumber'), 2);
  assert.equal(activeConfig.get('phase'), 'REGULAR_SEASON');
  assert.equal(activeConfig.get('worldReady'), true);
  assert.equal(activeConfig.get('historyCleanupPending'), false);
  assert.equal(activeConfig.get('retainedArchiveSeason'), 1);
  assert.equal(finalArchive.get('status'), 'completed');
  assert.equal(finalArchive.get('expectedMatches'), 840);
  assert.equal(archivedLeagueMatches.size, 840, 'the completed Season 1 archive must retain every league fixture');
  assert.ok(archivedLeagueMatches.docs.every(doc =>
    /^[1-9][0-9]*$/.test(doc.id) &&
    doc.get('status') === 'finished' &&
    doc.get('isFinished') === true &&
    doc.get('score') &&
    Number.isFinite(Number(doc.get('score').home)) &&
    Number.isFinite(Number(doc.get('score').away))
  ), 'every archived Season 1 league fixture must retain a canonical finished result');
  assert.equal(retainedCup.exists, true, 'the completed Season 1 Pyramid Cup must remain available after rollover');
  assert.equal(retainedCup.get('status'), 'completed');
  assert.equal(retainedCup.get('winnerId'), completedCup.winnerId);
  assert.equal(retainedCupMatches.size, 119, 'all authoritative Season 1 Cup fixtures must remain available after rollover');
  assert.ok(retainedCupMatches.docs.every(doc =>
    /^[1-9][0-9]*$/.test(doc.id) && doc.get('isFinished') === true && doc.get('status') === 'finished'
  ));
  assert.equal(seasonOneTables.size, 15);
  assert.ok(seasonOneTables.docs.every(doc => Object.values(doc.get('stats') || {}).length === 8));
  assert.equal(retainedRolloverPlan.exists, true);
  assert.equal(humanProfile.exists, true);
  assert.equal(humanProfile.get('uid'), HUMAN_ID);
  const expectedCupReward = completedCup.winnerId === HUMAN_ID
    ? Number(completedCup.championPrize || 0)
    : completedCup.finalistId === HUMAN_ID ? Number(completedCup.finalistPrize || 0) : 0;
  assert.equal(humanProfile.get('credits'), 5_000_000 + expectedCupReward);
  assert.equal(humanProfile.get('trophies').some(trophy => trophy.id === 'pyramid-cup-season-1'), completedCup.winnerId === HUMAN_ID);
  assert.equal(humanProfile.get('trophies').some(trophy => trophy.id === 'league-cup-season-1'), true);
  assert.equal(humanLedger.get('amount'), 4_000_000);

  const [visibleArchives, visiblePlans] = await Promise.all([
    db.collection('league_season_archives_v1').get(),
    db.collection('league_season_rollovers_v1').get(),
  ]);
  assert.deepEqual(visibleArchives.docs.map(doc => doc.id), ['S1']);
  assert.deepEqual(visiblePlans.docs.map(doc => doc.id), ['S2']);
});
