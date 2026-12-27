import 'server-only';

import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';

const SEQUENCE_PATH = ['system_v1', 'match_id_sequence_v1'] as const;
const REGISTRY_COLLECTION = 'match_id_registry_v1';
const MAX_FIXTURES_PER_ALLOCATION = 400;

export type MatchFixtureIdentity = {
  /** Stable internal identity. It is not a public match ID. */
  fixtureKey: string;
};

export type MatchIdAllocation = {
  fixtureKey: string;
  matchId: string;
};

function registryDocumentId(fixtureKey: string): string {
  return createHash('sha256').update(fixtureKey, 'utf8').digest('hex');
}

function parsePositiveIntegerString(value: unknown): bigint {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) {
    throw new Error('MATCH_ID_SEQUENCE_INVALID');
  }
  const parsed = BigInt(value);
  if (parsed < 1n) throw new Error('MATCH_ID_SEQUENCE_INVALID');
  return parsed;
}

export function assertNumericMatchId(matchId: unknown): asserts matchId is string {
  if (typeof matchId !== 'string' || !/^[1-9][0-9]*$/.test(matchId)) {
    throw new Error('INVALID_NUMERIC_MATCH_ID');
  }
}

/** Verify existing public IDs are durably reserved without consuming new sequence values. */
export async function assertNumericMatchIdReservations(
  db: any,
  fixtures: Array<{ fixtureKey: string; matchId: string }>,
): Promise<void> {
  if (!Array.isArray(fixtures) || fixtures.length < 1 || fixtures.length > MAX_FIXTURES_PER_ALLOCATION) {
    throw new Error('MATCH_ID_REGISTRY_VALIDATION_BATCH_INVALID');
  }
  if (fixtures.some((fixture) =>
    typeof fixture?.fixtureKey !== 'string' || !fixture.fixtureKey.trim() || fixture.fixtureKey.length > 500,
  )) throw new Error('MATCH_FIXTURE_KEY_INVALID');
  if (new Set(fixtures.map((fixture) => fixture.fixtureKey)).size !== fixtures.length) {
    throw new Error('MATCH_FIXTURE_KEY_DUPLICATE');
  }
  const expectedIds = fixtures.map((fixture) => fixture.matchId);
  expectedIds.forEach(assertNumericMatchId);
  if (new Set(expectedIds).size !== expectedIds.length) {
    throw new Error('MATCH_ID_REGISTRY_DUPLICATE_PUBLIC_ID');
  }

  const sequenceRef = db.collection(SEQUENCE_PATH[0]).doc(SEQUENCE_PATH[1]);
  const registryRefs = fixtures.map((fixture) =>
    db.collection(REGISTRY_COLLECTION).doc(registryDocumentId(fixture.fixtureKey)),
  );
  const [sequenceSnap, ...registrySnaps] = await Promise.all([
    sequenceRef.get(),
    ...registryRefs.map((ref) => ref.get()),
  ]);
  if (!sequenceSnap.exists) throw new Error('MATCH_ID_SEQUENCE_NOT_INITIALIZED');
  const sequence = sequenceSnap.data() || {};
  if (sequence.initialized !== true) throw new Error('MATCH_ID_SEQUENCE_NOT_INITIALIZED');
  const nextId = parsePositiveIntegerString(sequence.nextId);

  for (let index = 0; index < fixtures.length; index++) {
    const fixture = fixtures[index];
    const snap = registrySnaps[index];
    if (!snap.exists) throw new Error('MATCH_ID_REGISTRY_ENTRY_MISSING');
    const data = snap.data() || {};
    if (data.fixtureKey !== fixture.fixtureKey) throw new Error('MATCH_ID_REGISTRY_HASH_COLLISION');
    assertNumericMatchId(data.matchId);
    if (data.matchId !== fixture.matchId) throw new Error('MATCH_ID_REGISTRY_MAPPING_CONFLICT');
    if (BigInt(data.matchId) >= nextId) throw new Error('MATCH_ID_SEQUENCE_BEHIND_REGISTRY');
  }
}

/**
 * Allocates globally unique numeric-string IDs for stable fixture identities.
 *
 * The sequence and fixture registry are written in one Firestore transaction.
 * Fixture documents may be published afterward in a separate idempotent batch:
 * if publication crashes, a retry obtains the same IDs from the registry.
 *
 * The sequence must be initialized by a reviewed inventory/backfill operation.
 * This function deliberately refuses to initialize it implicitly.
 */
export async function allocateNumericMatchIds(
  db: any,
  fixtures: MatchFixtureIdentity[],
): Promise<MatchIdAllocation[]> {
  if (!Array.isArray(fixtures) || fixtures.length < 1 ||
      fixtures.length > MAX_FIXTURES_PER_ALLOCATION) {
    throw new Error('MATCH_ID_ALLOCATION_BATCH_INVALID');
  }

  const keys = fixtures.map((fixture) => fixture?.fixtureKey);
  if (keys.some((key) => typeof key !== 'string' || !key.trim() || key.length > 500)) {
    throw new Error('MATCH_FIXTURE_KEY_INVALID');
  }
  if (new Set(keys).size !== keys.length) {
    throw new Error('MATCH_FIXTURE_KEY_DUPLICATE');
  }

  const sequenceRef = db.collection(SEQUENCE_PATH[0]).doc(SEQUENCE_PATH[1]);
  const registryRefs = keys.map((key) =>
    db.collection(REGISTRY_COLLECTION).doc(registryDocumentId(key)),
  );

  return db.runTransaction(async (tx: any) => {
    const sequenceSnap = await tx.get(sequenceRef);
    if (!sequenceSnap.exists) throw new Error('MATCH_ID_SEQUENCE_NOT_INITIALIZED');

    const sequence = sequenceSnap.data() || {};
    if (sequence.initialized !== true) throw new Error('MATCH_ID_SEQUENCE_NOT_INITIALIZED');
    let nextId = parsePositiveIntegerString(sequence.nextId);

    const registrySnaps = [];
    for (const ref of registryRefs) registrySnaps.push(await tx.get(ref));

    const allocations: MatchIdAllocation[] = [];
    const newEntries: Array<{ index: number; matchId: string }> = [];
    const allocatedIds = new Set<string>();
    const initialNextId = nextId;

    for (let index = 0; index < keys.length; index++) {
      const snap = registrySnaps[index];
      if (snap.exists) {
        const data = snap.data() || {};
        if (data.fixtureKey !== keys[index]) {
          throw new Error('MATCH_ID_REGISTRY_HASH_COLLISION');
        }
        assertNumericMatchId(data.matchId);
        if (BigInt(data.matchId) >= initialNextId) {
          throw new Error('MATCH_ID_SEQUENCE_BEHIND_REGISTRY');
        }
        if (allocatedIds.has(data.matchId)) {
          throw new Error('MATCH_ID_REGISTRY_DUPLICATE_PUBLIC_ID');
        }
        allocatedIds.add(data.matchId);
        allocations.push({ fixtureKey: keys[index], matchId: data.matchId });
      } else {
        const matchId = nextId.toString(10);
        assertNumericMatchId(matchId);
        if (allocatedIds.has(matchId)) {
          throw new Error('MATCH_ID_REGISTRY_DUPLICATE_PUBLIC_ID');
        }
        allocatedIds.add(matchId);
        allocations.push({ fixtureKey: keys[index], matchId });
        newEntries.push({ index, matchId });
        nextId += 1n;
      }
    }

    for (const entry of newEntries) {
      tx.create(registryRefs[entry.index], {
        fixtureKey: keys[entry.index],
        matchId: entry.matchId,
        createdAt: FieldValue.serverTimestamp(),
      });
    }

    if (newEntries.length > 0) {
      tx.set(sequenceRef, {
        initialized: true,
        nextId: nextId.toString(10),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }

    return allocations;
  });
}
