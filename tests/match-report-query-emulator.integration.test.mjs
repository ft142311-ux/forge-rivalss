import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  createMatchReportParticipantFilter,
  MATCH_REPORT_PARTICIPANT_QUERY_GROUPS,
} from '../src/app/lib/match-report-query.ts';
import { countUnreadMatchReportRecords } from '../src/app/lib/unread-match-report-count.ts';
import { MATCH_REPORT_COLLECTIONS } from '../src/app/lib/match-storage.ts';
import { markMatchViewedWithDb } from '../src/app/lib/match-report-acknowledgement.ts';
import { dedupeMatchReportQueueRecords } from '../src/app/lib/match-report-queue.ts';

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

test('Firestore Emulator resolves every report identity alias with one OR query per mode', {
  skip: !emulatorAvailable,
}, async () => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `match-report-query-${process.pid}-${randomUUID()}`,
  );
  const db = getFirestore(app);
  const uid = `report-owner-${randomUUID()}`;
  const foreignUid = `foreign-owner-${randomUUID()}`;
  const prefix = `report-query-${randomUUID()}`;
  const refs = [];

  try {
    const results = await Promise.allSettled(MATCH_REPORT_PARTICIPANT_QUERY_GROUPS.map(async group => {
      const collection = db.collection(group.collectionName);
      const writes = group.fields.map(field => {
        const ref = collection.doc(`${prefix}-${field}`);
        refs.push(ref);
        return ref.set({ [field]: uid, marker: field });
      });
      const mirrorRef = collection.doc(`${prefix}-multi-field`);
      const foreignRef = collection.doc(`${prefix}-foreign`);
      const modeByCollection = {
        matches_v2: 'league',
        cup_matches: 'cup',
        friendly_matches_v1: 'friendly',
        association_matches_v1: 'association',
        tournament_matches_v1: 'tournament',
        training_matches_v1: 'trial',
      };
      const validReportRef = collection.doc(`${prefix}-valid-report`);
      const unknownModeRef = collection.doc(`${prefix}-unknown-mode-report`);
      refs.push(mirrorRef, foreignRef, validReportRef, unknownModeRef);
      writes.push(mirrorRef.set({
        [group.fields[0]]: uid,
        [group.fields[group.fields.length - 1]]: uid,
      }));
      writes.push(foreignRef.set({ [group.fields[0]]: foreignUid }));
      writes.push(validReportRef.set({
        [group.fields[0]]: uid,
        type: modeByCollection[group.collectionName],
        reportCollection: group.collectionName,
        isFinished: true,
        startTime: new Date('2026-02-01T00:00:00.000Z'),
      }));
      writes.push(unknownModeRef.set({
        [group.fields[0]]: uid,
        type: 'unrecognized-mode',
        reportCollection: group.collectionName,
        isFinished: true,
        startTime: new Date('2026-02-01T00:00:00.000Z'),
      }));
      await Promise.all(writes);

      const snapshot = await collection
        .where(createMatchReportParticipantFilter(uid, group.fields))
        .get();
      const ids = new Set(snapshot.docs.map(doc => doc.id));
      assert.equal(ids.size, group.fields.length + 3);
      assert.ok(ids.has(mirrorRef.id), 'a document matching multiple aliases is returned once');
      assert.ok(!ids.has(foreignRef.id), 'a different manager is excluded');
      assert.ok(ids.has(validReportRef.id));
      assert.ok(ids.has(unknownModeRef.id), 'the raw query finds it so the canonical identity gate can reject it');
      const unreadCount = countUnreadMatchReportRecords(
        snapshot.docs.map(doc => ({
          collectionName: group.collectionName,
          id: doc.id,
          match: doc.data(),
        })),
        uid,
        new Date('2026-01-01T00:00:00.000Z'),
        { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 },
      );
      assert.equal(unreadCount, 1, 'only the canonical mode report is counted');
      for (const field of group.fields) {
        assert.ok(ids.has(`${prefix}-${field}`), `missing identity alias ${field} in ${group.collectionName}`);
      }
      return snapshot.size;
    }));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    const resultCounts = results.map(result => result.status === 'fulfilled' ? result.value : 0);

    assert.equal(
      resultCounts.reduce((total, count) => total + count, 0),
      MATCH_REPORT_PARTICIPANT_QUERY_GROUPS.reduce((total, group) => total + group.fields.length + 3, 0),
    );
  } finally {
    await Promise.all(refs.map(ref => ref.delete()));
    await deleteApp(app);
  }
});

test('Firestore Emulator acknowledges every authorized report mirror by matchInstanceId across different document IDs', {
  skip: !emulatorAvailable,
}, async t => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `match-report-ack-${process.pid}-${randomUUID()}`,
  );
  const firestore = getFirestore(app);
  const prefix = `matchReportAck_${randomUUID().replaceAll('-', '')}_`;
  const db = {
    collection: (name) => firestore.collection(prefix + name),
    runTransaction: (callback, options) => firestore.runTransaction(callback, options),
  };
  const uid = `report-owner-${randomUUID()}`;
  const generationMs = Date.parse('2026-11-01T10:00:00.000Z');
  const opponentGenerationMs = Date.parse('2026-10-01T10:00:00.000Z');
  const instanceId = `logical-match-${randomUUID()}`;
  const profileRef = db.collection('players_v14').doc(uid);
  const refs = [];

  const track = (ref) => {
    refs.push(ref);
    return ref;
  };
  const report = (type, collectionName, overrides = {}) => ({
    type,
    reportCollection: collectionName,
    matchInstanceId: instanceId,
    homeId: uid,
    awayId: `opponent-${randomUUID()}`,
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: generationMs,
    awayClubCreatedAtMs: opponentGenerationMs,
    isFinished: true,
    status: 'finished',
    startTime: new Date(generationMs + 60_000),
    seen: false,
    ...overrides,
  });

  try {
    await profileRef.set({
      createdAt: new Date(generationMs).toISOString(),
      selectedLeagueId: 'ALPHA',
      leagueLevel: 2,
      groupId: 'G1',
      rank: 3,
    });

    const primary = track(db.collection('matches_v2').doc(`primary-${randomUUID()}`));
    const sameCollectionMirror = track(db.collection('matches_v2').doc(`mirror-${randomUUID()}`));
    const cupMirror = track(db.collection('cup_matches').doc(`cup-mirror-${randomUUID()}`));
    const foreignMirror = track(db.collection('tournament_matches_v1').doc(`foreign-${randomUUID()}`));
    const staleGenerationMirror = track(db.collection('association_matches_v1').doc(`stale-${randomUUID()}`));
    const unfinishedMirror = track(db.collection('friendly_matches_v1').doc(`unfinished-${randomUUID()}`));

    await Promise.all([
      primary.set(report('league', 'matches_v2')),
      sameCollectionMirror.set(report('league', 'matches_v2')),
      cupMirror.set(report('cup', 'cup_matches')),
      foreignMirror.set(report('tournament', 'tournament_matches_v1', {
        homeId: `foreign-owner-${randomUUID()}`,
      })),
      staleGenerationMirror.set(report('association', 'association_matches_v1', {
        homeClubCreatedAtMs: generationMs + 1,
      })),
      unfinishedMirror.set(report('friendly', 'friendly_matches_v1', {
        isFinished: false,
        status: 'scheduled',
      })),
    ]);

    const result = await markMatchViewedWithDb(db, uid, primary.id);
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.updatedCopies, 3);
    assert.deepEqual(new Set(result.documents.map(document => document.id)), new Set([primary.id, sameCollectionMirror.id, cupMirror.id]));

    const [primaryAfter, mirrorAfter, cupAfter, foreignAfter, staleAfter, unfinishedAfter] = await Promise.all([
      primary.get(),
      sameCollectionMirror.get(),
      cupMirror.get(),
      foreignMirror.get(),
      staleGenerationMirror.get(),
      unfinishedMirror.get(),
    ]);
    for (const snapshot of [primaryAfter, mirrorAfter, cupAfter]) {
      assert.equal(snapshot.get('seen'), true);
      assert.equal(snapshot.get('reportStatus'), 'viewed');
      assert.ok(snapshot.get('viewedAt'));
    }
    assert.equal(foreignAfter.get('seen'), false);
    assert.equal(staleAfter.get('seen'), false);
    assert.equal(unfinishedAfter.get('seen'), false);
  } finally {
    const collections = [
      'players_v14',
      'system_v1',
      ...MATCH_REPORT_COLLECTIONS,
    ];
    await Promise.all(collections.map(async name => {
      const snapshot = await db.collection(name).get();
      if (!snapshot.empty) {
        const batch = firestore.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }));
    await deleteApp(app);
  }
});

test('Firestore Emulator preserves collection ambiguity and acknowledges only the selected logical mirror set', {
  skip: !emulatorAvailable,
}, async t => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `match-report-ambiguous-${process.pid}-${randomUUID()}`,
  );
  const firestore = getFirestore(app);
  const prefix = `matchReportAmbiguous_${randomUUID().replaceAll('-', '')}_`;
  const db = {
    collection: (name) => firestore.collection(prefix + name),
    runTransaction: (callback, options) => firestore.runTransaction(callback, options),
  };
  const uid = `report-owner-${randomUUID()}`;
  const generationMs = Date.parse('2026-11-01T10:00:00.000Z');
  const profileRef = db.collection('players_v14').doc(uid);
  const refs = [];
  const track = ref => (refs.push(ref), ref);
  const makeReport = (type, collectionName, matchInstanceId) => ({
    type,
    reportCollection: collectionName,
    matchInstanceId,
    homeId: uid,
    awayId: `opponent-${randomUUID()}`,
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: generationMs,
    awayClubCreatedAtMs: Date.parse('2026-10-01T00:00:00.000Z'),
    isFinished: true,
    status: 'finished',
    startTime: new Date(generationMs + 60_000),
    seen: false,
  });

  try {
    await profileRef.set({ createdAt: new Date(generationMs).toISOString() });
    const sharedId = `ambiguous-${randomUUID()}`;
    const leagueInstance = `league-instance-${randomUUID()}`;
    const cupInstance = `cup-instance-${randomUUID()}`;
    const leagueAnchor = track(db.collection('matches_v2').doc(sharedId));
    const leagueMirror = track(db.collection('matches_v2').doc(`league-mirror-${randomUUID()}`));
    const cupAnchor = track(db.collection('cup_matches').doc(sharedId));

    await Promise.all([
      leagueAnchor.set(makeReport('league', 'matches_v2', leagueInstance)),
      leagueMirror.set(makeReport('league', 'matches_v2', leagueInstance)),
      cupAnchor.set(makeReport('cup', 'cup_matches', cupInstance)),
    ]);

    const ambiguous = await markMatchViewedWithDb(db, uid, sharedId);
    assert.equal(ambiguous.success, false);
    assert.equal(ambiguous.error, 'MATCH_COLLECTION_REQUIRED');
    assert.equal((await leagueAnchor.get()).get('seen'), false);
    assert.equal((await leagueMirror.get()).get('seen'), false);
    assert.equal((await cupAnchor.get()).get('seen'), false);

    const selected = await markMatchViewedWithDb(db, uid, sharedId, 'matches_v2');
    assert.equal(selected.success, true, JSON.stringify(selected));
    assert.equal(selected.updatedCopies, 2);
    assert.deepEqual(new Set(selected.documents.map(document => document.id)), new Set([leagueAnchor.id, leagueMirror.id]));
    assert.equal((await leagueAnchor.get()).get('seen'), true);
    assert.equal((await leagueMirror.get()).get('seen'), true);
    assert.equal((await cupAnchor.get()).get('seen'), false);
  } finally {
    await Promise.all(['players_v14', 'system_v1', ...MATCH_REPORT_COLLECTIONS].map(async name => {
      const snapshot = await db.collection(name).get();
      if (!snapshot.empty) {
        const batch = firestore.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }));
    await deleteApp(app);
  }
});

test('Firestore Emulator keeps legacy acknowledgement scoped to the requested document ID when matchInstanceId is absent', {
  skip: !emulatorAvailable,
}, async t => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `match-report-legacy-${process.pid}-${randomUUID()}`,
  );
  const firestore = getFirestore(app);
  const prefix = `matchReportLegacy_${randomUUID().replaceAll('-', '')}_`;
  const db = {
    collection: (name) => firestore.collection(prefix + name),
    runTransaction: (callback, options) => firestore.runTransaction(callback, options),
  };
  const uid = `report-owner-${randomUUID()}`;
  const generationMs = Date.parse('2026-11-01T10:00:00.000Z');
  const profileRef = db.collection('players_v14').doc(uid);
  try {
    await profileRef.set({ createdAt: new Date(generationMs).toISOString() });
    const primary = db.collection('matches_v2').doc(`legacy-primary-${randomUUID()}`);
    const unrelated = db.collection('matches_v2').doc(`legacy-unrelated-${randomUUID()}`);
    const base = {
      type: 'league',
      reportCollection: 'matches_v2',
      homeId: uid,
      awayId: `opponent-${randomUUID()}`,
      participantGenerationVersion: 1,
      homeClubCreatedAtMs: generationMs,
      awayClubCreatedAtMs: Date.parse('2026-10-01T00:00:00.000Z'),
      isFinished: true,
      status: 'finished',
      startTime: new Date(generationMs + 60_000),
      seen: false,
    };
    await Promise.all([primary.set(base), unrelated.set(base)]);
    const result = await markMatchViewedWithDb(db, uid, primary.id, 'matches_v2');
    assert.equal(result.success, true, JSON.stringify(result));
    assert.equal(result.updatedCopies, 1);
    assert.equal((await primary.get()).get('seen'), true);
    assert.equal((await unrelated.get()).get('seen'), false);
  } finally {
    await Promise.all(['players_v14', 'system_v1', ...MATCH_REPORT_COLLECTIONS].map(async name => {
      const snapshot = await db.collection(name).get();
      if (!snapshot.empty) {
        const batch = firestore.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }));
    await deleteApp(app);
  }
});

test('Firestore Emulator league queue deduplicates mirrored documents and matches the unread badge count', {
  skip: !emulatorAvailable,
}, async () => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `match-report-queue-dedupe-${process.pid}-${randomUUID()}`,
  );
  const db = getFirestore(app);
  const uid = `queue-owner-${randomUUID()}`;
  const generationMs = Date.parse('2026-11-01T10:00:00.000Z');
  const collection = db.collection(`matchReportQueue_${randomUUID().replaceAll('-', '')}`);
  const refs = [];
  const track = ref => (refs.push(ref), ref);
  const makeReport = (matchInstanceId, overrides = {}) => ({
    type: 'league',
    reportCollection: MATCH_REPORT_COLLECTIONS[0],
    matchInstanceId,
    homeId: uid,
    awayId: `opponent-${randomUUID()}`,
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: generationMs,
    awayClubCreatedAtMs: Date.parse('2026-10-01T00:00:00.000Z'),
    isFinished: true,
    status: 'finished',
    startTime: new Date(generationMs + 60_000),
    seen: false,
    ...overrides,
  });

  try {
    const sparseMirror = track(collection.doc('mirror-sparse'));
    const completeMirror = track(collection.doc('mirror-complete'));
    const alreadyViewedMirror = track(collection.doc('mirror-viewed'));
    const separateMatch = track(collection.doc('separate-match'));
    await Promise.all([
      sparseMirror.set(makeReport('logical-match-1')),
      completeMirror.set(makeReport('logical-match-1', {
        simulation: { games: [{ homeScore: 2, awayScore: 1 }] },
        games: [{ homeScore: 2, awayScore: 1 }],
        seriesScore: '1-0',
        winner: uid,
        timeline: [{ minute: 12, text: 'First objective' }],
      })),
      alreadyViewedMirror.set(makeReport('logical-match-1', { seen: true })),
      separateMatch.set(makeReport('logical-match-2')),
    ]);

    const snapshot = await collection
      .where(createMatchReportParticipantFilter(uid, MATCH_REPORT_PARTICIPANT_QUERY_GROUPS[0].fields))
      .get();
    const records = snapshot.docs.map(doc => ({
      id: doc.id,
      collectionName: MATCH_REPORT_COLLECTIONS[0],
      match: doc.data() || {},
    }));
    const unreadCandidates = records.filter(record =>
      record.match.seen !== true && record.match.reportStatus !== 'viewed',
    );
    const queue = dedupeMatchReportQueueRecords(unreadCandidates);
    const unreadCount = countUnreadMatchReportRecords(
      records,
      uid,
      new Date(generationMs),
      { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 },
    );

    assert.equal(queue.length, 2);
    assert.equal(unreadCount, 2);
    assert.equal(queue.length, unreadCount);
    assert.equal(
      queue.find(record => record.match.matchInstanceId === 'logical-match-1')?.id,
      completeMirror.id,
    );
    assert.equal(queue.some(record => record.id === alreadyViewedMirror.id), false);
  } finally {
    await Promise.all(refs.map(ref => ref.delete()));
    await deleteApp(app);
  }
});

test('Firestore Emulator falls back from malformed kickoff timestamps for unread count and acknowledgement', {
  skip: !emulatorAvailable,
}, async () => {
  const app = initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || 'demo-forge-rivals' },
    `match-report-malformed-time-${process.pid}-${randomUUID()}`,
  );
  const firestore = getFirestore(app);
  const prefix = `matchReportMalformedTime_${randomUUID().replaceAll('-', '')}_`;
  const db = {
    collection: (name) => firestore.collection(prefix + name),
    runTransaction: (callback, options) => firestore.runTransaction(callback, options),
  };
  const uid = `report-owner-${randomUUID()}`;
  const generationMs = Date.parse('2026-11-01T10:00:00.000Z');
  const profileRef = db.collection('players_v14').doc(uid);
  const matchId = `malformed-kickoff-${randomUUID()}`;
  const matchRef = db.collection('matches_v2').doc(matchId);

  try {
    await profileRef.set({ createdAt: new Date(generationMs).toISOString() });
    await matchRef.set({
      type: 'league',
      reportCollection: 'matches_v2',
      homeId: uid,
      awayId: `opponent-${randomUUID()}`,
      participantGenerationVersion: 1,
      homeClubCreatedAtMs: generationMs,
      awayClubCreatedAtMs: generationMs - 86_400_000,
      isFinished: true,
      status: 'finished',
      startTime: { seconds: 'invalid' },
      playedAt: new Date(generationMs + 60_000),
      seen: false,
    });

    const before = await matchRef.get();
    const record = {
      id: matchId,
      collectionName: 'matches_v2',
      match: before.data() || {},
    };
    const league = { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 };
    assert.equal(countUnreadMatchReportRecords([record], uid, new Date(generationMs), league), 1);

    const acknowledgement = await markMatchViewedWithDb(db, uid, matchId, 'matches_v2');
    assert.equal(acknowledgement.success, true, JSON.stringify(acknowledgement));
    assert.equal(acknowledgement.updatedCopies, 1);

    const after = await matchRef.get();
    assert.equal(after.get('seen'), true);
    assert.equal(after.get('reportStatus'), 'viewed');
    assert.equal(countUnreadMatchReportRecords([{
      id: matchId,
      collectionName: 'matches_v2',
      match: after.data() || {},
    }], uid, new Date(generationMs), league), 0);
  } finally {
    await Promise.all(['players_v14', 'system_v1', 'matches_v2', 'cup_matches', 'friendly_matches_v1', 'association_matches_v1', 'tournament_matches_v1', 'training_matches_v1'].map(async name => {
      const snapshot = await db.collection(name).get();
      if (!snapshot.empty) {
        const batch = firestore.batch();
        snapshot.docs.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
      }
    }));
    await deleteApp(app);
  }
});
