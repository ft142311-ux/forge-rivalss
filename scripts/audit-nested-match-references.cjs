'use strict';

/**
 * Read-only deep inventory of canonical matches and Match ID references.
 * Explicitly targets either the local Emulator or the isolated cloud Beta project.
 *
 * Covers top-level match collections plus nested tournament fixtures and
 * league season archive snapshots. It also walks every other document to
 * find fields that reference a match ID. No writes are performed.
 */
const admin = require('firebase-admin');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { classifyMatch } = require('./match-type-classifier.cjs');

const EXPECTED_EMULATOR_HOST = '127.0.0.1:8080';
const BETA_PROJECT_ID = 'forge-rivals-beta';
const AUDIT_TARGET = process.env.FORGE_RIVALS_AUDIT_TARGET || 'emulator';
const PROJECT_ID = process.env.GCLOUD_PROJECT
  || process.env.GCP_PROJECT
  || process.env.GOOGLE_CLOUD_PROJECT
  || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID
  || (AUDIT_TARGET === 'emulator' ? 'demo-forge-rivals' : '');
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

let firebaseAppOptions = { projectId: PROJECT_ID };

if (AUDIT_TARGET === 'emulator') {
  if (process.env.FIRESTORE_EMULATOR_HOST !== EXPECTED_EMULATOR_HOST) {
    console.error(`[BLOCKED] Emulator audit requires FIRESTORE_EMULATOR_HOST=${EXPECTED_EMULATOR_HOST}; got ${process.env.FIRESTORE_EMULATOR_HOST || '(unset)'}`);
    process.exit(2);
  }
  if (PROJECT_ID !== 'demo-forge-rivals') {
    console.error('[BLOCKED] Emulator audit is restricted to demo-forge-rivals.');
    process.exit(2);
  }
} else if (AUDIT_TARGET === 'beta') {
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    console.error('[BLOCKED] Cloud Beta audit refuses any Firestore Emulator host.');
    process.exit(2);
  }
  if (PROJECT_ID !== BETA_PROJECT_ID) {
    console.error(`[BLOCKED] Cloud audit is restricted to ${BETA_PROJECT_ID}; got ${PROJECT_ID || '(unset)'}.`);
    process.exit(2);
  }

  const serviceAccountPath = process.env.FIREBASE_ADMIN_SDK_PATH;
  const serviceAccountJson = process.env.FIREBASE_ADMIN_SDK;
  if (serviceAccountPath || serviceAccountJson) {
    let serviceAccount;
    try {
      const raw = serviceAccountPath ? readFileSync(serviceAccountPath, 'utf8') : serviceAccountJson;
      serviceAccount = JSON.parse(raw);
    } catch {
      console.error('[BLOCKED] Firebase Admin service-account credentials are unreadable or invalid JSON.');
      process.exit(2);
    }
    if (serviceAccount.project_id !== BETA_PROJECT_ID) {
      console.error('[BLOCKED] Service-account project_id does not match the isolated Beta project.');
      process.exit(2);
    }
    firebaseAppOptions = {
      projectId: BETA_PROJECT_ID,
      credential: admin.credential.cert(serviceAccount),
    };
  } else if (process.env.FIREBASE_ADMIN_USE_ADC === 'true'
      || process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    // Explicit Application Default Credentials; project ID remains hard-pinned to Beta.
    firebaseAppOptions = { projectId: BETA_PROJECT_ID };
  } else {
    console.error('[BLOCKED] Cloud Beta audit requires FIREBASE_ADMIN_SDK_PATH, FIREBASE_ADMIN_SDK, or explicit ADC credentials.');
    process.exit(2);
  }
} else {
  console.error('[BLOCKED] FORGE_RIVALS_AUDIT_TARGET must be emulator or beta.');
  process.exit(2);
}

admin.initializeApp(firebaseAppOptions);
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
    value.forEach((item, index) => collectMatchReferences(item, `${path}[${index}]`, output));
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    const childPath = path ? `${path}.${key}` : key;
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
          numericPublicId: /^[1-9][0-9]*$/.test(publicId),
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
  const registrySnapshot = await db.collection('match_id_registry_v1').get();
  const registryEntries = registrySnapshot.docs.map(doc => {
    const data = doc.data() || {};
    const fixtureKey = typeof data.fixtureKey === 'string' ? data.fixtureKey : null;
    const matchId = data.matchId === undefined || data.matchId === null ? '' : String(data.matchId);
    const expectedDocumentId = fixtureKey
      ? createHash('sha256').update(fixtureKey, 'utf8').digest('hex')
      : null;
    return {
      documentId: doc.id,
      fixtureKey,
      matchId,
      numericMatchId: /^[1-9][0-9]*$/.test(matchId),
      documentHashValid: expectedDocumentId === doc.id,
    };
  });

  const registryByFixture = new Map(registryEntries.filter(entry => entry.fixtureKey)
    .map(entry => [entry.fixtureKey, entry]));
  const registryIds = new Map();
  for (const entry of registryEntries) {
    const values = registryIds.get(entry.matchId) || [];
    values.push(entry);
    registryIds.set(entry.matchId, values);
  }
  const duplicateRegistryIds = [...registryIds.entries()]
    .filter(([id, entries]) => !/^[1-9][0-9]*$/.test(id) || entries.length > 1)
    .map(([matchId, entries]) => ({ matchId, entries }));
  const matchRegistryMismatches = matches.filter(match => {
    if (!match.fixtureKey) return false;
    const registryEntry = registryByFixture.get(match.fixtureKey);
    return !registryEntry || registryEntry.matchId !== match.publicMatchId;
  }).map(match => ({
    path: match.path,
    publicMatchId: match.publicMatchId,
    fixtureKey: match.fixtureKey,
    registryMatchId: registryByFixture.get(match.fixtureKey)?.matchId ?? null,
  }));
  const registryEntriesMissingFromMatchDocuments = registryEntries.filter(entry =>
    !matches.some(match => match.fixtureKey === entry.fixtureKey),
  );

  const sequenceSnap = await db.collection('system_v1').doc('match_id_sequence_v1').get();
  const sequence = sequenceSnap.exists ? sequenceSnap.data() || {} : null;
  const registryMaxId = registryEntries.reduce((max, entry) => {
    if (!/^[1-9][0-9]*$/.test(entry.matchId)) return max;
    const value = BigInt(entry.matchId);
    return value > max ? value : max;
  }, 0n);
  const sequenceNextId = typeof sequence?.nextId === 'string' && /^[1-9][0-9]*$/.test(sequence.nextId)
    ? BigInt(sequence.nextId)
    : null;
  const sequenceNextIdValid = sequenceNextId !== null;
  const sequenceBehindRegistry = sequenceNextId !== null && sequenceNextId <= registryMaxId;
  const unmatchedReferences = references.filter(reference => !byPublicId.has(reference.value));

  console.log(JSON.stringify({
    mode: 'READ_ONLY_DEEP_MATCH_AND_REFERENCE_INVENTORY',
    target: AUDIT_TARGET,
    project: PROJECT_ID,
    emulator: AUDIT_TARGET === 'emulator' ? EXPECTED_EMULATOR_HOST : null,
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
      sequenceNextIdValid,
      sequenceNextId: sequence?.nextId ?? null,
      registryEntries: registryEntries.length,
      invalidRegistryEntries: registryEntries.filter(entry => !entry.numericMatchId || !entry.fixtureKey || !entry.documentHashValid).length,
      duplicateRegistryPublicIds: duplicateRegistryIds.length,
      matchRegistryMismatches: matchRegistryMismatches.length,
      registryEntriesMissingFromMatchDocuments: registryEntriesMissingFromMatchDocuments.length,
      sequenceBehindRegistry,
    },
    byMatchCollection: matches.reduce((result, match) => {
      result[match.collection] = (result[match.collection] || 0) + 1;
      return result;
    }, {}),
    collectionCounts,
    nonNumericSamples: nonNumeric.slice(0, 200),
    duplicatePublicIds,
    projectionGroups,
    registryIntegrity: {
      invalidEntries: registryEntries.filter(entry => !entry.numericMatchId || !entry.fixtureKey || !entry.documentHashValid).slice(0, 200),
      duplicatePublicIds: duplicateRegistryIds.slice(0, 200),
      matchRegistryMismatches: matchRegistryMismatches.slice(0, 500),
      registryEntriesMissingFromMatchDocuments: registryEntriesMissingFromMatchDocuments.slice(0, 500),
    },
    referenceSamples: references.slice(0, 500),
    policy: 'READ ONLY. No records, references, sequence documents, or registry entries were changed. Output excludes full document payloads and personal data.',
  }, null, 2));
}

main().then(() => process.exit(0)).catch(error => {
  console.error('[DEEP MATCH INVENTORY FAILED]', error?.stack || error);
  process.exit(1);
});
