'use strict';

/**
 * Read-only inventory of every canonical match collection in the local
 * Firestore Emulator. Never use this script against Beta or Production.
 */
const admin = require('firebase-admin');
const { classifyMatch } = require('./match-type-classifier.cjs');
const PROJECT_ID = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || 'demo-forge-rivals';
const EXPECTED_HOST = '127.0.0.1:8080';
const MATCH_COLLECTIONS = [
  'matches_v2',
  'cup_matches',
  'tournament_matches_v1',
  'friendly_matches_v1',
  'training_matches_v1',
  'association_matches_v1',
];
const RELATED_COLLECTIONS = [
  'cup_pyramid_v1',
  'tournaments_v1',
  'match_id_registry_v1',
  'season_archives_v1',
  'match_reports_v1',
];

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

async function countIfExists(name) {
  try {
    return (await db.collection(name).count().get()).data().count;
  } catch (error) {
    return { unavailable: String(error?.message || error) };
  }
}

async function main() {
  const byCollection = {};
  const globalIds = new Map();
  const nonNumericSamples = [];
  const unknownSamples = [];
  const duplicateIds = [];
  const countsByType = {
    league: 0, cup: 0, tournament: 0, friendly: 0, trial: 0, basket: 0, unknown: 0,
  };
  let total = 0;
  let numeric = 0;
  let nonNumeric = 0;

  for (const collectionName of MATCH_COLLECTIONS) {
    const snap = await db.collection(collectionName).get();
    const localTypes = {};
    let localNumeric = 0;
    let localNonNumeric = 0;
    for (const doc of snap.docs) {
      total++;
      const kind = classifyMatch(doc.id, doc.data());
      countsByType[kind] = (countsByType[kind] || 0) + 1;
      localTypes[kind] = (localTypes[kind] || 0) + 1;
      if (/^[1-9][0-9]*$/.test(doc.id)) {
        numeric++;
        localNumeric++;
      } else {
        nonNumeric++;
        localNonNumeric++;
        if (nonNumericSamples.length < 100) {
          nonNumericSamples.push({
            collection: collectionName, id: doc.id,
            type: doc.data()?.matchType ?? doc.data()?.type ?? null,
            fixtureKey: doc.data()?.fixtureKey ?? null,
          });
        }
      }
      const locations = globalIds.get(doc.id) || [];
      locations.push(collectionName);
      globalIds.set(doc.id, locations);
      if (kind === 'unknown' && unknownSamples.length < 100) {
        const data = doc.data();
        unknownSamples.push({
          collection: collectionName, id: doc.id,
          type: data.type ?? null, matchType: data.matchType ?? null,
          source: data.source ?? null, season: data.season ?? null,
        });
      }
    }
    byCollection[collectionName] = {
      total: snap.size, numericIds: localNumeric, nonNumericIds: localNonNumeric,
      countsByType: localTypes,
    };
  }

  for (const [id, collections] of globalIds.entries()) {
    if (collections.length > 1 && duplicateIds.length < 200) {
      duplicateIds.push({ id, collections });
    }
  }

  const relatedCollections = {};
  for (const name of RELATED_COLLECTIONS) {
    relatedCollections[name] = await countIfExists(name);
  }
  const sequenceSnap = await db.collection('system_v1').doc('match_id_sequence_v1').get();
  const sequence = sequenceSnap.exists ? sequenceSnap.data() || {} : null;
  const registryCount = relatedCollections.match_id_registry_v1;

  console.log(JSON.stringify({
    mode: 'READ_ONLY_GLOBAL_MATCH_ID_INVENTORY',
    project: PROJECT_ID,
    emulator: EXPECTED_HOST,
    summary: {
      totalMatchDocuments: total,
      numericOnlyDocumentIds: numeric,
      nonNumericDocumentIds: nonNumeric,
      duplicateDocumentIdsAcrossCollections: duplicateIds.length,
      duplicateIdSamples: duplicateIds,
      countsByType,
    },
    byCollection,
    relatedCollections,
    allocator: {
      sequenceExists: Boolean(sequenceSnap.exists),
      initialized: sequence?.initialized === true,
      nextId: sequence?.nextId ?? null,
      nextIdValid: typeof sequence?.nextId === 'string' && /^[1-9][0-9]*$/.test(sequence.nextId),
      registryCount,
    },
    nonNumericSamples,
    unknownSamples,
    policy: 'READ ONLY. No records, references, sequence documents, or registry entries were changed. Samples are capped; counts cover all scanned documents.',
  }, null, 2));
}

main().then(() => process.exit(0)).catch(error => {
  console.error('[READ-ONLY INVENTORY FAILED]', error?.stack || error);
  process.exit(1);
});
