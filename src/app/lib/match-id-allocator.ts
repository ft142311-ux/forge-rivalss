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
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    throw new Error('MATCH_ID_SEQUENCE_INVALID');
  }
  const parsed = BigInt(value);
  if (parsed < 1n) throw new Error('MATCH_ID_SEQUENCE_INVALID');
  return parsed;
}

export function assertNumericMatchId(matchId: unknown): asserts matchId is string {
  if (typeof matchId !== 'string' || !/^[0-9]+$/.test(matchId)) {
    throw new Error('INVALID_NUMERIC_MATCH_ID');
  }
}

/** Verify an existing public ID is already bound to this fixture without reserving a new ID. */
export async function assertNumericMatchIdReservation(
  db: any,
  fixtureKey: string,
  expectedMatchId: string,
): Promise<void> {
  if (typeof fixtureKey !== 'string' || !fixtureKey.trim() || fixtureKey.length > 500) {
    throw new Error('MATCH_FIXTURE_KEY_INVALID');
  }
  assertNumericMatchId(expectedMatchId);
  const registryRef = db.collection(REGISTRY_COLLECTION).doc(registryDocumentId(fixtureKey));
  const registrySnap = await registryRef.get();
  if (!registrySnap.exists) throw new Error('MATCH_ID_REGISTRY_ENTRY_MISSING');
  const data = registrySnap.data() || {};
  if (data.fixtureKey !== fixtureKey) throw new Error('MATCH_ID_REGISTRY_HASH_COLLISION');
  assertNumericMatchId(data.matchId);
  if (data.matchId !== expectedMatchId) throw new Error('MATCH_ID_REGISTRY_MAPPING_CONFLICT');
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
