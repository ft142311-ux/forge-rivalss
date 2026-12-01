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
