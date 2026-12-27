'use strict';

/**
 * Read-only deep inventory of canonical matches and Match ID references.
 * HARD-FENCED to the local Forge Rivals Firestore Emulator.
 *
 * Covers top-level match collections plus nested tournament fixtures and
 * league season archive snapshots. It also walks every other document to
 * find fields that reference a match ID. No writes are performed.
 */
const admin = require('firebase-admin');
const { classifyMatch } = require('./match-type-classifier.cjs');

const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'demo-forge-rivals';
const EXPECTED_HOST = '127.0.0.1:8080';
const TOP_LEVEL_MATCH_COLLECTIONS = new Set([
  'matches_v2',
  'cup_matches',
  'tournament_matches_v1',
  'friendly_matches_v1',
  'training_matches_v1',
  'association_matches_v1',
]);
const NESTED_MATCH_ROOTS = new Set([
  'tournaments_v1',
  'league_season_archives_v1',
]);
const MAX_SAMPLES = 5000;

if (process.env.FIRESTORE_EMULATOR_HOST !== EXPECTED_HOST) {
  console.error(`[BLOCKED] Set FIRESTORE_EMULATOR_HOST=${EXPECTED_HOST}; got ${process.env.FIRESTORE_EMULATOR_HOST || '(unset)'}`);
  process.exit(2);
}
if (PROJECT_ID !== 'demo-forge-rivals'
  || (process.env.GCLOUD_PROJECT && process.env.GCLOUD_PROJECT !== PROJECT_ID)
  || (process.env.GCP_PROJECT && process.env.GCP_PROJECT !== PROJECT_ID)
  || (process.env.GOOGLE_CLOUD_PROJECT && process.env.GOOGLE_CLOUD_PROJECT !== PROJECT_ID)) {
  console.error('[BLOCKED] Unexpected Firebase project environment variable.');
  process.exit(2);
}

admin.initializeApp({ projectId: PROJECT_ID });
const db = admin.firestore();

function isCanonicalMatchDocument(doc) {
  const collectionName = doc.ref.parent.id;
  const rootCollection = doc.ref.path.split('/')[0];
  return TOP_LEVEL_MATCH_COLLECTIONS.has(collectionName)
    || (collectionName === 'matches' && NESTED_MATCH_ROOTS.has(rootCollection));
}

function collectMatchReferences(value, path, output) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectMatchReferences(item, \`\${path}[\${index}]\`, output));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? \`\${path}.\${key}\` : key;
    if (/(?:canonical)?match(?:_|-)?ids?$/i.test(key)) {
      const values = Array.isArray(child) ? child : [child];
      for (const item of values) {
        if ((typeof item === 'string' || typeof item === 'number') && String(item).trim()) {
          output.push({ field: childPath, value: String(item) });
          if (output.length >= MAX_SAMPLES) return;
        }
      }
    }
    if (child && typeof child === 'object') collectMatchReferences(child, childPath, output);
    if (output.length >= MAX_SAMPLES) return;
  }
}

async function main() {
  const matches = [];
  const references = [];
  const collectionCounts = {};
  let scannedDocuments = 0;

  async function walkCollection(collectionRef) {
    const snapshot = await collectionRef.get();
    collectionCounts[collectionRef.path] = snapshot.size;
    for (const doc of snapshot.docs) {
      scannedDocuments++;
      const data = doc.data() || {};

      if (isCanonicalMatchDocument(doc)) {
        const isLeagueArchiveMatch = doc.ref.parent.id === 'matches' && doc.ref.path.startsWith('league_season_archives_v1/');
        // season-calendar.ts reads archive documents and explicitly overwrites matchId with doc.id.
        // Therefore the archived document path, not a stale embedded field, is authoritative.
        const publicId = String(isLeagueArchiveMatch ? doc.id : (data.matchId ?? data.id ?? doc.id));
        const kind = doc.ref.parent.id === 'matches' && doc.ref.path.startsWith('tournaments_v1/')
          ? 'tournament'
          : classifyMatch(doc.id, data);
        matches.push({
          path: doc.ref.path,
          collection: doc.ref.parent.id,
          documentId: doc.id,
          publicMatchId: publicId,
          numericPublicId: /^[0-9]+$/.test(publicId),
          fixtureKey: typeof data.fixtureKey === 'string' ? data.fixtureKey : null,
          type: kind,
        });
      }

      const found = [];
      collectMatchReferences(data, '', found);
      for (const reference of found) {
        references.push({ documentPath: doc.ref.path, ...reference });
        if (references.length >= MAX_SAMPLES) break;
      }

      const subcollections = await doc.ref.listCollections();
      for (const subcollection of subcollections) await walkCollection(subcollection);
    }
  }

  const rootCollections = await db.listCollections();
  for (const collection of rootCollections) await walkCollection(collection);

  const byPublicId = new Map();
  for (const match of matches) {
    const entries = byPublicId.get(match.publicMatchId) || [];
    entries.push(match);
    byPublicId.set(match.publicMatchId, entries);
  }

  const duplicatePublicIds = [];
  const projectionGroups = [];
  for (const [publicMatchId, entries] of byPublicId.entries()) {
    if (entries.length < 2) continue;
    const fixtureKeys = new Set(entries.map(entry => entry.fixtureKey).filter(Boolean));
    const sameFixture = fixtureKeys.size === 1 && entries.every(entry => entry.fixtureKey);
    if (sameFixture) {
      projectionGroups.push({ publicMatchId, paths: entries.map(entry => entry.path), fixtureKey: [...fixtureKeys][0] });
    } else {
      duplicatePublicIds.push({ publicMatchId, entries });
    }
  }

  const nonNumeric = matches.filter(match => !match.numericPublicId);
  const missingFixtureKeys = matches.filter(match => !match.fixtureKey);
  const sequenceSnap = await db.collection('system_v1').doc('match_id_sequence_v1').get();
  const sequence = sequenceSnap.exists ? sequenceSnap.data() || {} : null;
  const unmatchedReferences = references.filter(reference => !byPublicId.has(reference.value));

  console.log(JSON.stringify({
    mode: 'READ_ONLY_DEEP_MATCH_AND_REFERENCE_INVENTORY',
    project: PROJECT_ID,
    emulator: EXPECTED_HOST,
    summary: {
      scannedDocuments,
      canonicalMatchDocuments: matches.length,
      nonNumericPublicMatchIds: nonNumeric.length,
      duplicatePublicIdsAcrossLogicalFixtures: duplicatePublicIds.length,
      projectionGroupsSharingFixtureKey: projectionGroups.length,
      matchesMissingFixtureKey: missingFixtureKeys.length,
      matchIdReferenceFieldsFound: references.length,
      unmatchedReferenceSamples: unmatchedReferences.slice(0, 200),
      sequenceExists: Boolean(sequenceSnap.exists),
      sequenceInitialized: sequence?.initialized === true,
      sequenceNextId: sequence?.nextId ?? null,
    },
    byMatchCollection: matches.reduce((result, match) => {
      result[match.collection] = (result[match.collection] || 0) + 1;
      return result;
    }, {}),
    collectionCounts,
    nonNumericSamples: nonNumeric.slice(0, 200),
    duplicatePublicIds,
    projectionGroups,
    referenceSamples: references.slice(0, 500),
    policy: 'READ ONLY. No records, references, sequence documents, or registry entries were changed. Output excludes full document payloads and personal data.',
  }, null, 2));
}

main().then(() => process.exit(0)).catch(error => {
  console.error('[DEEP MATCH INVENTORY FAILED]', error?.stack || error);
  process.exit(1);
});
