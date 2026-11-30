function timestampMillis(value: unknown): number | null {
  let candidate: unknown = value;

  if (candidate instanceof Date) {
    candidate = candidate.getTime();
  } else if (candidate !== null && typeof candidate === 'object') {
    const timestamp = candidate as { toMillis?: () => number; toDate?: () => Date };
    try {
      if (typeof timestamp.toMillis === 'function') {
        candidate = timestamp.toMillis();
      } else if (typeof timestamp.toDate === 'function') {
        candidate = timestamp.toDate().getTime();
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    const numeric = Number(trimmed);
    candidate = Number.isSafeInteger(numeric) ? numeric : Date.parse(trimmed);
  }

  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0
    ? candidate
    : null;
}

/** Resolve the immutable creation timestamp used to identify a club lifetime. */
export function getTournamentClubGeneration(value: unknown): number | null {
  return timestampMillis(value);
}

/** Normalize the per-UID generation snapshot persisted by tournament registration. */
export function normalizeTournamentClubGenerations(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, number> = {};
  for (const [rawId, rawGeneration] of Object.entries(value as Record<string, unknown>)) {
    const id = rawId.trim();
    const generation = timestampMillis(rawGeneration);
    if (!id || id === '__proto__' || generation === null) continue;
    result[id] = generation;
  }
  return result;
}

/** Require both snapshots to identify the same non-empty club lifetime. */
export function isTournamentClubGenerationCurrent(expected: unknown, actual: unknown): boolean {
  const expectedMs = timestampMillis(expected);
  const actualMs = timestampMillis(actual);
  return expectedMs !== null && actualMs !== null && expectedMs === actualMs;
}
