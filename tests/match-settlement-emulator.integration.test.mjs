import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const DAY_MS = 24 * 60 * 60 * 1000;

function buildRoundRobinFixtures(level, group, season, teams, nowMs, Timestamp, targetMatchId, homeCreatedAtMs, awayCreatedAtMs) {
  const firstLeg = [];
  let rotation = [...teams];
  for (let round = 1; round <= 7; round++) {
    for (let index = 0; index < 4; index++) {
      firstLeg.push({ tour: round, home: rotation[index], away: rotation[7 - index] });
    }
    rotation = [rotation[0], rotation[7], ...rotation.slice(1, 7)];
  }

  const secondLeg = firstLeg.map(fixture => ({
    tour: fixture.tour + 7,
    home: fixture.away,
    away: fixture.home,
  }));

  return [...firstLeg, ...secondLeg].map((fixture, index) => {
    const matchId = `S${season}_D${level}_G${group}_M${String(index + 1).padStart(2, '0')}`;
    const isTarget = matchId === targetMatchId;
    const data = {
      matchId,
      season,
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
      status: 'scheduled',
      isFinished: false,
      isProcessing: false,
      startTime: Timestamp.fromMillis(isTarget ? nowMs - 5 * 60 * 1000 : nowMs + 5 * DAY_MS),
    };
    if (isTarget) {
      data.participantGenerationVersion = 1;
      data.homeClubCreatedAtMs = homeCreatedAtMs;
      data.awayClubCreatedAtMs = awayCreatedAtMs;
    }
    return { matchId, data };
  });
}

function buildHumanClub(uid, name, createdAtMs, Timestamp, createDeterministicBotSquad) {
  const squad = createDeterministicBotSquad(`match-settlement:${uid}`, 45).map(player => ({
    ...player,
    seasonStats: {
      matches: 0,
      wins: 0,
      losses: 0,
      kills: 0,
      deaths: 0,
      assists: 0,
      successfulActions: 0,
      warnings: 0,
      postMatchRating: 0,
    },
  }));
  const slots = ['carry', 'mid', 'offlane', 'support', 'full_support'];
  return {
    id: uid,
    uid,
    clubName: name,
    displayName: name,
    isBot: false,
    isHuman: true,
    kind: 'human',
    createdAt: Timestamp.fromMillis(createdAtMs),
    credits: 100_000,
    managerLevel: 1,
    experiencePoints: 0,
    arena: {
      capacity: 5000,
      pressCenterLevel: 1,
      cafeLevel: 1,
      shopLevel: 1,
      screensLevel: 1,
      parkingLevel: 1,
      lightingLevel: 1,
    },
    ownedPlayers: squad,
    lineup: Object.fromEntries(slots.map((slot, index) => [slot, squad[index].id])),
    tactics: {},
    teamSynergy: 50,
  };
}

async function deleteRefs(db, refs) {
  for (let offset = 0; offset < refs.length; offset += 400) {
    const batch = db.batch();
    refs.slice(offset, offset + 400).forEach(ref => batch.delete(ref));
    await batch.commit();
  }
}

test('daily league settlement recovers a generation-quarantined fixture and atomically applies result, progression, manager XP, revenue and standings', {
  skip: !emulatorHost,
  timeout: 120_000,
}, async () => {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  const projectId = 'demo-forge-rivals-match-economy-test';
  process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true';
  process.env.GCLOUD_PROJECT = projectId;

  const [
    { getApps, deleteApp },
    { Timestamp },
    { getAdminDb },
    { resolveDailyMatches },
    { resolveUniversalMatchDocument },
    { createDeterministicBotSquad },
  ] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/firestore'),
    import('../src/lib/firebase-admin.ts'),
    import('../src/app/actions/autonomous-cycle.ts'),
    import('../src/app/actions/universal-match-resolver.ts'),
    import('../src/app/lib/match-simulation.ts'),
  ]);

  const db = getAdminDb();
  const app = getApps()[0];
  assert.ok(app, 'Firebase Admin must initialize against the Firestore Emulator');
  assert.equal(app.options.projectId, projectId);

  const suffix = randomUUID().replaceAll('-', '');
  const season = 47;
  const homeId = `MATCH_SETTLEMENT_HOME_${suffix}`;
  const awayId = `MATCH_SETTLEMENT_AWAY_${suffix}`;
  const targetMatchId = `S${season}_D1_G1_M01`;
  const homeCreatedAtMs = Date.now() - 90 * DAY_MS;
  const awayCreatedAtMs = Date.now() - 80 * DAY_MS;
  const nowMs = Date.now();
  const seasonStartMs = nowMs - DAY_MS;
  const nextSeasonStartMs = seasonStartMs + 15 * DAY_MS;

  const configRef = db.collection('system_v1').doc('season_config');
  const rolloverLockRef = db.collection('system_v1').doc('season_rollover_lock');
  const homeProfileRef = db.collection('players_v14').doc(homeId);
  const awayProfileRef = db.collection('players_v14').doc(awayId);
  const matchRef = db.collection('matches_v2').doc(targetMatchId);
  const homeEffectRef = db.collection('match_player_effects_v1').doc(`${targetMatchId}_${homeId}`);
  const awayEffectRef = db.collection('match_player_effects_v1').doc(`${targetMatchId}_${awayId}`);
  const economyReceiptRef = db.collection('economy_transactions').doc(`match_${targetMatchId}_${homeId}`);
  const createdRefs = [configRef, rolloverLockRef, homeProfileRef, awayProfileRef, homeEffectRef, awayEffectRef, economyReceiptRef];
  const fixtureRefs = [];
  const tableRefs = [];
  const slotRefs = [];

  try {
    await configRef.set({
      activeSeasonNumber: season,
      phase: 'REGULAR_SEASON',
      worldReady: true,
      seasonStart: Timestamp.fromMillis(seasonStartMs),
      nextSeasonStart: Timestamp.fromMillis(nextSeasonStartMs),
      stagingSeasonOneResetInProgress: false,
      stagingFreshSeasonOneReset: false,
    });
    await rolloverLockRef.delete();

    const homeProfile = buildHumanClub(homeId, 'Emulator Home Club', homeCreatedAtMs, Timestamp, createDeterministicBotSquad);
    const awayProfile = buildHumanClub(awayId, 'Emulator Away Club', awayCreatedAtMs + 1000, Timestamp, createDeterministicBotSquad);
    await Promise.all([homeProfileRef.set(homeProfile), awayProfileRef.set(awayProfile)]);

    const writes = [];
    for (let level = 1; level <= 4; level++) {
      for (let group = 1; group <= 2 ** (level - 1); group++) {
        const teams = Array.from({ length: 8 }, (_, index) => {
          const rank = index + 1;
          const isTargetGroup = level === 1 && group === 1;
          const id = isTargetGroup && rank === 1
            ? homeId
            : isTargetGroup && rank === 8
              ? awayId
              : `BOT_ALPHA_L${level}_G${group}_R${rank}`;
          return {
            id,
            name: id === homeId ? 'Emulator Home Club' : id === awayId ? 'Emulator Away Club' : `Bot D${level} G${group} R${rank}`,
            rank,
          };
        });

        const stats = Object.fromEntries(teams.map(team => [team.id, {
          id: team.id,
          name: team.name,
          rank: team.rank,
          isBot: team.id.startsWith('BOT_'),
          matchesPlayed: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          points: 0,
          diff: 0,
        }]));
        const tableRef = db.collection('league_tables_v2').doc(`table_v140_S${season}_LALPHA_V${level}_G${group}`);
        tableRefs.push(tableRef);
        writes.push({
          ref: tableRef,
          data: { id: tableRef.id, leagueId: 'ALPHA', level, group, season, version: 140, stats },
        });

        for (const team of teams) {
          const occupied = !team.id.startsWith('BOT_');
          const slotRef = db.collection('league_slots_v1').doc(`S${season}_LALPHA_D${level}_G${group}_R${team.rank}`);
          slotRefs.push(slotRef);
          writes.push({
            ref: slotRef,
            data: {
              season,
              leagueId: 'ALPHA',
              division: level,
              group,
              rank: team.rank,
              status: occupied ? 'OCCUPIED' : 'FREE',
              occupantId: occupied ? team.id : null,
              occupancyGeneration: occupied ? 1 : 0,
              ...(team.id === homeId ? { occupantCreatedAtMs: homeCreatedAtMs } : {}),
              ...(team.id === awayId ? { occupantCreatedAtMs: awayCreatedAtMs } : {}),
            },
          });
        }

        const fixtures = buildRoundRobinFixtures(
          level,
          group,
          season,
          teams,
          nowMs,
          Timestamp,
          targetMatchId,
          homeCreatedAtMs,
          awayCreatedAtMs,
        );
        for (const fixture of fixtures) {
          const ref = db.collection('matches_v2').doc(fixture.matchId);
          fixtureRefs.push(ref);
          writes.push({ ref, data: fixture.data });
        }
      }
    }

    assert.equal(tableRefs.length, 15);
    assert.equal(slotRefs.length, 120);
    assert.equal(fixtureRefs.length, 840);
    for (let offset = 0; offset < writes.length; offset += 400) {
      const batch = db.batch();
      writes.slice(offset, offset + 400).forEach(write => batch.set(write.ref, write.data));
      await batch.commit();
    }

    const firstAttempt = await resolveDailyMatches();
    assert.equal(firstAttempt.success, true, JSON.stringify(firstAttempt));
    assert.equal(firstAttempt.count, 0);
    const [blockedMatch, homeBeforeRecovery, awayBeforeRecovery, homeEffectBefore, awayEffectBefore, economyBefore] = await Promise.all([
      matchRef.get(),
      homeProfileRef.get(),
      awayProfileRef.get(),
      homeEffectRef.get(),
      awayEffectRef.get(),
      economyReceiptRef.get(),
    ]);
    assert.equal(blockedMatch.get('settlementBlocked'), true);
    assert.equal(blockedMatch.get('settlementBlockedReason'), 'MATCH_PARTICIPANT_GENERATION_CHANGED');
    assert.equal(blockedMatch.get('isProcessing'), false);
    assert.equal(blockedMatch.get('processingToken'), undefined);
    assert.equal(homeBeforeRecovery.get('credits'), 100_000);
    assert.equal(awayBeforeRecovery.get('credits'), 100_000);
    assert.equal(homeBeforeRecovery.get('experiencePoints'), 0);
    assert.equal(awayBeforeRecovery.get('experiencePoints'), 0);
    assert.equal(homeEffectBefore.exists, false);
    assert.equal(awayEffectBefore.exists, false);
    assert.equal(economyBefore.exists, false);

    // A second worker pass must leave the still-invalid generation quarantined.
    const quarantinedRetry = await resolveDailyMatches();
    assert.equal(quarantinedRetry.success, true, JSON.stringify(quarantinedRetry));
    assert.equal(quarantinedRetry.count, 0);
    const stillBlocked = await matchRef.get();
    assert.equal(stillBlocked.get('settlementBlocked'), true);
    assert.equal(stillBlocked.get('isProcessing'), false);
    assert.equal(stillBlocked.get('processingToken'), undefined);
    assert.equal((await homeProfileRef.get()).get('credits'), 100_000);
    assert.equal((await awayProfileRef.get()).get('credits'), 100_000);

    // Restore the original generation, then change it after the settlement transaction
    // has read the away profile. Firestore must abort/retry that transaction and quarantine
    // the match rather than committing a result against the stale profile snapshot.
    await awayProfileRef.update({ createdAt: Timestamp.fromMillis(awayCreatedAtMs) });
    const originalRunTransaction = db.runTransaction;
    let profileChangedDuringSettlement = false;
    db.runTransaction = function (updateFunction, options) {
      // The resolver now runs additional standings transactions before the
      // match settlement transaction. Target the semantic read, not a brittle
      // global transaction ordinal that changes as safe transactions are added.
      return originalRunTransaction.call(db, async tx => {
        const guardedTx = new Proxy(tx, {
          get(target, property) {
            if (property === 'get') {
              return async ref => {
                const snapshot = await target.get(ref);
                if (!profileChangedDuringSettlement && ref.path === awayProfileRef.path) {
                  profileChangedDuringSettlement = true;
                  await awayProfileRef.update({ createdAt: Timestamp.fromMillis(awayCreatedAtMs + 2000) });
                }
                return snapshot;
              };
            }
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        return updateFunction(guardedTx);
      }, options);
    };
    let racedSettlement;
    try {
      racedSettlement = await resolveDailyMatches();
    } finally {
      db.runTransaction = originalRunTransaction;
    }
    assert.equal(profileChangedDuringSettlement, true);
    assert.equal(racedSettlement.success, true, JSON.stringify(racedSettlement));
    assert.equal(racedSettlement.count, 0);
    const [raceBlockedMatch, raceHomeProfile, raceAwayProfile, raceHomeEffect, raceAwayEffect, raceEconomy] = await Promise.all([
      matchRef.get(),
      homeProfileRef.get(),
      awayProfileRef.get(),
      homeEffectRef.get(),
      awayEffectRef.get(),
      economyReceiptRef.get(),
    ]);
    assert.equal(raceBlockedMatch.get('settlementBlocked'), true);
    assert.equal(raceBlockedMatch.get('settlementBlockedReason'), 'MATCH_PARTICIPANT_GENERATION_CHANGED');
    assert.equal(raceBlockedMatch.get('isProcessing'), false);
    assert.equal(raceBlockedMatch.get('processingToken'), undefined);
    assert.equal(raceHomeProfile.get('credits'), 100_000);
    assert.equal(raceAwayProfile.get('credits'), 100_000);
    assert.equal(raceHomeProfile.get('experiencePoints'), 0);
    assert.equal(raceAwayProfile.get('experiencePoints'), 0);
    assert.equal(raceHomeEffect.exists, false);
    assert.equal(raceAwayEffect.exists, false);
    assert.equal(raceEconomy.exists, false);

    // Once the original generation is restored, the quarantined fixture can settle exactly once.
    await awayProfileRef.update({ createdAt: Timestamp.fromMillis(awayCreatedAtMs) });

    // Race the autonomous league worker against the universal resolver.
    // The universal path must fail closed for an unfinished canonical league
    // fixture; only the autonomous worker owns its progression/economy/standings.
    // A second autonomous worker also races to prove the per-match claim remains unique.
    const concurrentRecoveries = await Promise.allSettled([
      resolveDailyMatches(),
      resolveUniversalMatchDocument(targetMatchId),
      resolveDailyMatches(),
    ]);
    const autonomousResults = concurrentRecoveries
      .filter(result => result.status === 'fulfilled')
      .map(result => result.value);
    const universalResult = concurrentRecoveries.find((result, index) => index === 1);
    assert.equal(universalResult.status, 'rejected');
    assert.match(String(universalResult.reason?.message || universalResult.reason), /LEAGUE_MATCH_REQUIRES_AUTONOMOUS_SETTLEMENT/);
    assert.ok(autonomousResults.every(result => result.success === true), JSON.stringify(concurrentRecoveries));
    assert.equal(
      autonomousResults.reduce((sum, result) => sum + Number(result.count || 0), 0),
      1,
      JSON.stringify(concurrentRecoveries),
    );

    const [finishedMatch, homeAfterSettlement, awayAfterSettlement, homeEffect, awayEffect, economyReceipt, tableAfterSettlement] = await Promise.all([
      matchRef.get(),
      homeProfileRef.get(),
      awayProfileRef.get(),
      homeEffectRef.get(),
      awayEffectRef.get(),
      economyReceiptRef.get(),
      tableRefs[0].get(),
    ]);
    assert.equal(finishedMatch.get('status'), 'finished');
    assert.equal(finishedMatch.get('isFinished'), true);
    assert.equal(finishedMatch.get('settlementBlocked'), undefined);
    assert.equal(finishedMatch.get('isProcessing'), false);
    assert.equal(finishedMatch.get('processingToken'), undefined);
    assert.ok(Number.isInteger(finishedMatch.get('scoreA')));
    assert.ok(Number.isInteger(finishedMatch.get('scoreB')));
    assert.ok(finishedMatch.get('scoreA') + finishedMatch.get('scoreB') > 0);

    assert.equal(homeEffect.exists, true);
    assert.equal(awayEffect.exists, true);
    assert.equal(homeEffect.get('clubCreatedAtMs'), homeCreatedAtMs);
    assert.equal(awayEffect.get('clubCreatedAtMs'), awayCreatedAtMs);
    assert.equal(homeEffect.get('effect'), 'PLAYER_PROGRESSION');
    assert.equal(awayEffect.get('effect'), 'PLAYER_PROGRESSION');

    assert.equal(economyReceipt.exists, true);
    assert.equal(economyReceipt.get('clubCreatedAtMs'), homeCreatedAtMs);
    assert.equal(economyReceipt.get('balanceBefore'), 100_000);
    assert.equal(economyReceipt.get('balanceAfter'), homeAfterSettlement.get('credits'));
    assert.ok(homeAfterSettlement.get('credits') > 100_000);
    assert.equal(awayAfterSettlement.get('credits'), 100_000);
    assert.ok(homeAfterSettlement.get('experiencePoints') > 0);
    assert.ok(awayAfterSettlement.get('experiencePoints') > 0);
    assert.ok(homeAfterSettlement.get('ownedPlayers').every(player => player.seasonStats.matches === 1));
    assert.ok(awayAfterSettlement.get('ownedPlayers').every(player => player.seasonStats.matches === 1));
    assert.equal(tableAfterSettlement.get(`stats.${homeId}.matchesPlayed`), 1);
    assert.equal(tableAfterSettlement.get(`stats.${awayId}.matchesPlayed`), 1);

    const settledHomeCredits = homeAfterSettlement.get('credits');
    const settledHomeXp = homeAfterSettlement.get('experiencePoints');
    const settledAwayXp = awayAfterSettlement.get('experiencePoints');
    const replay = await resolveDailyMatches();
    assert.equal(replay.success, true, JSON.stringify(replay));
    assert.equal(replay.count, 0);
    const [homeAfterReplay, awayAfterReplay, replayedHomeEffect, replayedAwayEffect, replayedEconomy] = await Promise.all([
      homeProfileRef.get(),
      awayProfileRef.get(),
      homeEffectRef.get(),
      awayEffectRef.get(),
      economyReceiptRef.get(),
    ]);
    assert.equal(homeAfterReplay.get('credits'), settledHomeCredits);
    assert.equal(homeAfterReplay.get('experiencePoints'), settledHomeXp);
    assert.equal(awayAfterReplay.get('experiencePoints'), settledAwayXp);
    assert.ok(homeAfterReplay.get('ownedPlayers').every(player => player.seasonStats.matches === 1));
    assert.ok(awayAfterReplay.get('ownedPlayers').every(player => player.seasonStats.matches === 1));
    assert.equal(replayedHomeEffect.get('clubCreatedAtMs'), homeCreatedAtMs);
    assert.equal(replayedAwayEffect.get('clubCreatedAtMs'), awayCreatedAtMs);
    assert.equal(replayedEconomy.get('balanceAfter'), settledHomeCredits);
  } finally {
    await deleteRefs(db, [...createdRefs, ...fixtureRefs, ...tableRefs, ...slotRefs]);
    await deleteApp(app);
  }
});
