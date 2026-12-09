import { resolveClubGeneration, isClubGenerationCurrent } from './club-generation';

/** Backwards-compatible tournament name for the shared club-generation resolver. */
export function getTournamentClubGeneration(value: unknown): number | null {
  return resolveClubGeneration(value);
}

/** Normalize the per-UID generation snapshot persisted by tournament registration. */
export function normalizeTournamentClubGenerations(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, number> = {};
  for (const [rawId, rawGeneration] of Object.entries(value as Record<string, unknown>)) {
    const id = rawId.trim();
    const generation = resolveClubGeneration(rawGeneration);
    if (!id || id === '__proto__' || generation === null) continue;
    result[id] = generation;
  }
  return result;
}

/** Require both snapshots to identify the same non-empty club lifetime. */
export function isTournamentClubGenerationCurrent(expected: unknown, actual: unknown): boolean {
  return isClubGenerationCurrent(expected, actual);
}
