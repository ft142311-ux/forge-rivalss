type CupRoundPairingRecord = {
  id: string;
  matchId?: string | null;
  status: 'scheduled' | 'finished';
  winnerId?: string | null;
  home: { id: string; [key: string]: unknown };
  away: { id: string; [key: string]: unknown };
  [key: string]: unknown;
};

function readPairing(value: unknown): CupRoundPairingRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('CUP_ROUND_STATE_INVALID');
  }
  const pairing = value as Record<string, unknown>;
  const id = String(pairing.id || '').trim();
  const home = pairing.home && typeof pairing.home === 'object' && !Array.isArray(pairing.home)
    ? pairing.home as Record<string, unknown>
    : null;
  const away = pairing.away && typeof pairing.away === 'object' && !Array.isArray(pairing.away)
    ? pairing.away as Record<string, unknown>
    : null;
  const homeId = String(home?.id || '').trim();
  const awayId = String(away?.id || '').trim();
  const status = String(pairing.status || '').trim().toLowerCase();
  const winnerId = String(pairing.winnerId || '').trim();

  if (!id || !homeId || !awayId || homeId === awayId ||
      !['scheduled', 'finished'].includes(status) ||
      (status === 'finished' && winnerId !== homeId && winnerId !== awayId) ||
      (status === 'scheduled' && winnerId)) {
    throw new Error('CUP_ROUND_STATE_INVALID');
  }
  const matchId = String(pairing.matchId || '').trim();
  return {
    ...pairing,
    id,
    matchId: matchId || null,
    status: status as 'scheduled' | 'finished',
    winnerId: winnerId || null,
    home: { ...home, id: homeId },
    away: { ...away, id: awayId },
  } as unknown as CupRoundPairingRecord;
}

function assertSamePairingIdentity(stored: CupRoundPairingRecord, incoming: CupRoundPairingRecord): void {
  if (stored.id !== incoming.id ||
      stored.home.id !== incoming.home.id ||
      stored.away.id !== incoming.away.id) {
    throw new Error('CUP_ROUND_PAIRING_IDENTITY_CONFLICT');
  }
  const storedMatchId = String(stored.matchId || '').trim();
  const incomingMatchId = String(incoming.matchId || '').trim();
  if (storedMatchId && incomingMatchId && storedMatchId !== incomingMatchId) {
    throw new Error('CUP_ROUND_PAIRING_IDENTITY_CONFLICT');
  }
}

/**
 * Merge concurrent cycle-worker snapshots without regressing persisted results.
 * Pairing identity is immutable; scheduled -> finished is allowed, finished ->
 * scheduled is not, and two different winners for one pairing fail closed.
 */
export function mergeCupRoundPairings<T>(persisted: unknown, incoming: T[]): T[] {
  if (!Array.isArray(persisted) || !Array.isArray(incoming) || persisted.length === 0 ||
      persisted.length !== incoming.length) {
    throw new Error('CUP_ROUND_STATE_INVALID');
  }

  const persistedById = new Map<string, CupRoundPairingRecord>();
  for (const value of persisted) {
    const pairing = readPairing(value);
    if (persistedById.has(pairing.id)) throw new Error('CUP_ROUND_STATE_INVALID');
    persistedById.set(pairing.id, pairing);
  }

  const incomingIds = new Set<string>();
  return incoming.map(value => {
    const next = readPairing(value);
    if (incomingIds.has(next.id)) throw new Error('CUP_ROUND_STATE_INVALID');
    incomingIds.add(next.id);
    const current = persistedById.get(next.id);
    if (!current) throw new Error('CUP_ROUND_PAIRING_IDENTITY_CONFLICT');
    assertSamePairingIdentity(current,next);

    if (current.status === 'finished') {
      if (next.status === 'finished' && current.winnerId !== next.winnerId) {
        throw new Error('CUP_ROUND_RESULT_CONFLICT');
      }
      // A legacy persisted pairing may have no matchId. Keep the immutable
      // result authoritative while recovering the deterministic fixture ID
      // from a newer worker snapshot.
      return {
        ...next,
        ...current,
        matchId: current.matchId || next.matchId || null,
      } as T;
    }
    // A stale incoming snapshot may omit a fixture ID that is already
    // persisted. Preserve whichever non-empty ID is available after merge.
    return {
      ...current,
      ...next,
      matchId: next.matchId || current.matchId || null,
    } as T;
  });
}


/**
 * Validate a round transition against the transaction's latest persisted state.
 * The next round must contain every persisted winner exactly once, plus only
 * explicitly supplied entrants (the D1 opening-round rest field).
 */
export function resolveCupRoundTransition<T>(
  persisted: unknown,
  incoming: T[],
  nextPairings: unknown,
  additionalAdvancingTeamIds: unknown = [],
): { mergedPairings: T[]; advancingTeamIds: string[] } {
  const mergedPairings = mergeCupRoundPairings(persisted, incoming);
  if (mergedPairings.some(value => readPairing(value).status !== 'finished')) {
    throw new Error('CUP_ROUND_TRANSITION_INCOMPLETE');
  }
  if (!Array.isArray(nextPairings) || nextPairings.length === 0 ||
      !Array.isArray(additionalAdvancingTeamIds)) {
    throw new Error('CUP_ROUND_ADVANCEMENT_CONFLICT');
  }

  const winnerIds = mergedPairings.map(value => String(readPairing(value).winnerId || '').trim());
  const additionalIds = additionalAdvancingTeamIds.map(value => typeof value === 'string' ? value.trim() : '');
  const advancingTeamIds = [...winnerIds, ...additionalIds];
  const expectedIds = new Set(advancingTeamIds);
  if (advancingTeamIds.some(id => !id) || expectedIds.size !== advancingTeamIds.length) {
    throw new Error('CUP_ROUND_ADVANCEMENT_CONFLICT');
  }

  const nextPairingIds = new Set<string>();
  const nextTeamIds = new Set<string>();
  for (const value of nextPairings) {
    const pairing = readPairing(value);
    if (pairing.status !== 'scheduled' || pairing.winnerId || nextPairingIds.has(pairing.id) ||
        nextTeamIds.has(pairing.home.id) || nextTeamIds.has(pairing.away.id)) {
      throw new Error('CUP_ROUND_ADVANCEMENT_CONFLICT');
    }
    nextPairingIds.add(pairing.id);
    nextTeamIds.add(pairing.home.id);
    nextTeamIds.add(pairing.away.id);
  }
  if (nextTeamIds.size !== expectedIds.size ||
      [...expectedIds].some(id => !nextTeamIds.has(id))) {
    throw new Error('CUP_ROUND_ADVANCEMENT_CONFLICT');
  }

  return { mergedPairings, advancingTeamIds };
}
