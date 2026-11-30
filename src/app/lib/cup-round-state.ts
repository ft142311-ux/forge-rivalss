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
      return { ...next, ...current } as T;
    }
    return { ...current, ...next } as T;
  });
}
