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

/** Resolve the immutable creation timestamp used to identify one club lifetime. */
export function resolveClubGeneration(value: unknown): number | null {
  return timestampMillis(value);
}

/** Require both snapshots to identify the same non-empty club lifetime. */
export function isClubGenerationCurrent(expected: unknown, actual: unknown): boolean {
  const expectedMs = timestampMillis(expected);
  const actualMs = timestampMillis(actual);
  return expectedMs !== null && actualMs !== null && expectedMs === actualMs;
}
