import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  syncPlayerLifecycleWithDb,
  syncPlayerMarketValuesWithDb,
} from '../src/app/lib/player-profile-maintenance.ts';
import { calculatePlayerMarketValue } from '../src/app/lib/moba-data.ts';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT || 'demo-forge-rivals';

async function withIsolatedFirestore(t) {
  assert.match(emulatorHost, /^(127[.]0[.]0[.]1|localhost):[0-9]+$/);
  assert.equal(projectId, 'demo-forge-rivals');
  const app = initializeApp({ projectId }, 'player-maintenance-' + randomUUID());
  const firestore = getFirestore(app);
  const prefix = 'playerMaintenance_' + randomUUID().replaceAll('-', '') + '_';
  const names = ['players_v14', 'system_v1'];
  const db = {
    collection: name => firestore.collection(prefix + name),
    runTransaction: callback => firestore.runTransaction(callback),
  };
  t.after(async () => {
    await Promise.all(names.map(async name => {
      const snapshot = await db.collection(name).get();
      if (!snapshot.empty) {
        const batch = firestore.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }));
    await deleteApp(app);
  });
  return { db };
}

function player(id, overrides = {}) {
  return {
    id,
    name: id,
    role: 'Carry',
    overallRating: 60,
    form: 80,
    fatigue: 70,
    age: 18,
    baseAge: 18,
    birthDate: '2026-01-01T00:00:00.000Z',
    ageSystemVersion: 5,
    hiredAt: '2026-01-01T00:00:00.000Z',
    lastFatigueAt: '2026-01-01T00:00:00.000Z',
    proStats: { lastHitting: 60 },
    proTalents: { lastHitting: 70 },
    ...overrides,
  };
}

test('market-value synchronization validates and updates both canonical rosters', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const ref = db.collection('players_v14').doc('valid-market-value-profile');
  const senior = player('senior-market-value');
  const youth = player('youth-market-value', { overallRating: 45, isYouth: true });
  await ref.set({ ownedPlayers: [senior], youthAcademyPlayers: [youth] });

  const result = await syncPlayerMarketValuesWithDb(db, ref.id);
  assert.deepEqual(result, { success: true });
  const updated = await ref.get();
  assert.equal(updated.get('ownedPlayers')[0].marketValue, calculatePlayerMarketValue(senior));
  assert.equal(updated.get('ownedPlayers')[0].price, calculatePlayerMarketValue(senior));
  assert.equal(updated.get('youthAcademyPlayers')[0].marketValue, calculatePlayerMarketValue(youth));
  assert.equal(updated.get('youthAcademyPlayers')[0].price, calculatePlayerMarketValue(youth));
});

test('market-value synchronization refuses malformed senior and youth rosters without replacing either', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const seniorRef = db.collection('players_v14').doc('malformed-senior-market-value');
  await seniorRef.set({ ownedPlayers: { corrupted: true }, youthAcademyPlayers: [] });
  await assert.rejects(syncPlayerMarketValuesWithDb(db, seniorRef.id), /PLAYER_ROSTER_INVALID/);
  assert.deepEqual((await seniorRef.get()).get('ownedPlayers'), { corrupted: true });

  const youthRef = db.collection('players_v14').doc('malformed-youth-market-value');
  const senior = player('preserved-senior');
  await youthRef.set({ ownedPlayers: [senior], youthAcademyPlayers: { corrupted: true } });
  await assert.rejects(syncPlayerMarketValuesWithDb(db, youthRef.id), /YOUTH_ROSTER_INVALID/);
  const after = await youthRef.get();
  assert.deepEqual(after.get('ownedPlayers'), [senior]);
  assert.deepEqual(after.get('youthAcademyPlayers'), { corrupted: true });
});

test('market-value synchronization refuses cross-roster duplicate ownership without writes', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const ref = db.collection('players_v14').doc('duplicate-market-value-profile');
  const duplicate = player('same-player-id');
  await ref.set({ ownedPlayers: [duplicate], youthAcademyPlayers: [duplicate] });

  await assert.rejects(syncPlayerMarketValuesWithDb(db, ref.id), /PLAYER_OWNERSHIP_AMBIGUOUS/);
  const after = await ref.get();
  assert.deepEqual(after.get('ownedPlayers'), [duplicate]);
  assert.deepEqual(after.get('youthAcademyPlayers'), [duplicate]);
});

test('player lifecycle refuses malformed roster data instead of silently publishing an empty squad', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const ref = db.collection('players_v14').doc('malformed-lifecycle-profile');
  await ref.set({ ownedPlayers: { corrupted: true }, youthAcademyPlayers: [] });

  await assert.rejects(
    syncPlayerLifecycleWithDb(db, ref.id, Date.parse('2026-02-01T00:00:00.000Z')),
    /PLAYER_ROSTER_INVALID/,
  );
  assert.deepEqual((await ref.get()).get('ownedPlayers'), { corrupted: true });
});

test('player lifecycle advances valid age and passive recovery through the guarded transaction', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const ref = db.collection('players_v14').doc('valid-lifecycle-profile');
  const nowMs = Date.parse('2026-02-01T00:00:00.000Z');
  const current = player('lifecycle-player', {
    birthDate: new Date(nowMs - 18 * 7 * 24 * 60 * 60 * 1000).toISOString(),
    lastFatigueAt: new Date(nowMs - 2 * 24 * 60 * 60 * 1000).toISOString(),
    fatigue: 60,
  });
  await ref.set({ ownedPlayers: [current], youthAcademyPlayers: [] });

  const result = await syncPlayerLifecycleWithDb(db, ref.id, nowMs);
  assert.equal(result.success, true);
  assert.equal(result.recovered, true);
  assert.equal(result.players[0].fatigue, 80);
  assert.equal((await ref.get()).get('ownedPlayers')[0].fatigue, 80);
});

test('market-value and lifecycle maintenance stop while the fresh Season 1 reset fence is active', {
  skip: !emulatorHost,
}, async t => {
  const { db } = await withIsolatedFirestore(t);
  const ref = db.collection('players_v14').doc('reset-fenced-maintenance-profile');
  await ref.set({ ownedPlayers: [player('reset-fenced-player')], youthAcademyPlayers: [] });
  await db.collection('system_v1').doc('season_config').set({ stagingSeasonOneResetInProgress: true });

  await assert.rejects(syncPlayerMarketValuesWithDb(db, ref.id), /STAGING_SEASON_ONE_RESET_IN_PROGRESS/);
  await assert.rejects(
    syncPlayerLifecycleWithDb(db, ref.id, Date.parse('2026-02-01T00:00:00.000Z')),
    /STAGING_SEASON_ONE_RESET_IN_PROGRESS/,
  );
  assert.equal((await ref.get()).get('ownedPlayers')[0].marketValue, undefined);
  assert.equal((await ref.get()).get('ownedPlayers')[0].fatigue, 70);
});
