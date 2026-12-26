export type TournamentCatalogRecord = Record<string, unknown> & { id: string };

/**
 * Merge today's registration catalog with all still-active tournaments.
 * Active records are appended second so their current lifecycle state wins when
 * a tournament appears in both queries. Invalid records are ignored safely.
 */
export function mergeTournamentCatalogEntries(
  todayEntries: unknown,
  activeEntries: unknown,
): TournamentCatalogRecord[] {
  const merged = new Map<string, TournamentCatalogRecord>();

  const append = (entries: unknown) => {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id) continue;
      merged.set(id, { ...record, id });
    }
  };

  append(todayEntries);
  append(activeEntries);
  return Array.from(merged.values());
}
