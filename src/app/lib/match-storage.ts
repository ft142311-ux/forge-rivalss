/** Firestore storage boundaries for match modes. These collections must never be mixed. */
export const MATCH_COLLECTIONS = {
  league: 'matches_v2',
  cup: 'cup_matches',
  tournament: 'tournament_matches_v1',
  friendly: 'friendly_matches_v1',
  trial: 'training_matches_v1',
  training: 'training_matches_v1',
  association: 'association_matches_v1',
  'cw-basket': 'association_matches_v1',
} as const;

export type MatchStorageMode = keyof typeof MATCH_COLLECTIONS;

export function getMatchCollectionName(mode: MatchStorageMode): string {
  return MATCH_COLLECTIONS[mode];
}

/**
 * Resolve the canonical storage collection for a report copy.
 *
 * Explicit aliases are normalized without rewriting arbitrary characters.
 * Unknown explicit modes are deliberately not treated as league reports.
 * Only mode-less legacy records retain the historical league fallback.
 */
export function getCanonicalMatchReportCollection(match: any): string | null {
  const hasExplicitModeField =
    (match?.matchType !== undefined && match?.matchType !== null) ||
    (match?.type !== undefined && match?.type !== null);
  // A present but blank primary mode must not silently fall back to another
  // field or to the league collection. A valid declared collection may still
  // identify legacy records that carried a blank mode field.
  const rawMode = match?.matchType ?? match?.type;
  const explicitMode = String(rawMode ?? '').trim().toLowerCase();
  if (explicitMode) {
    const normalizedMode = explicitMode.replaceAll('_', '-').split(' ').filter(Boolean).join('-');
    const modeToCollection: Record<string, string> = {
      league: MATCH_COLLECTIONS.league,
      cup: MATCH_COLLECTIONS.cup,
      'pyramid-cup': MATCH_COLLECTIONS.cup,
      tournament: MATCH_COLLECTIONS.tournament,
      friendly: MATCH_COLLECTIONS.friendly,
      'friendly-match': MATCH_COLLECTIONS.friendly,
      association: MATCH_COLLECTIONS.association,
      basket: MATCH_COLLECTIONS.association,
      'cw-basket': MATCH_COLLECTIONS.association,
      trial: MATCH_COLLECTIONS.trial,
      'trial-match': MATCH_COLLECTIONS.trial,
      training: MATCH_COLLECTIONS.training,
    };
    return modeToCollection[normalizedMode] || null;
  }

  const declaredCollection = String(match?.reportCollection || '').trim();
  if ((MATCH_REPORT_COLLECTIONS as readonly string[]).includes(declaredCollection)) {
    return declaredCollection;
  }
  // Only genuinely mode-less legacy records retain the historical league fallback.
  if (hasExplicitModeField || declaredCollection) return null;
  return MATCH_COLLECTIONS.league;
}

/** Collections searched by the Match Center when opening a report by ID. */
export const MATCH_REPORT_COLLECTIONS = [
  MATCH_COLLECTIONS.league,
  MATCH_COLLECTIONS.cup,
  MATCH_COLLECTIONS.friendly,
  MATCH_COLLECTIONS.association,
  MATCH_COLLECTIONS.tournament,
  MATCH_COLLECTIONS.trial,
] as const;


/** Validate a collection supplied by a report route before using it as a storage selector. */
export function isMatchReportCollectionName(value: unknown): value is (typeof MATCH_REPORT_COLLECTIONS)[number] {
  return typeof value === 'string' && (MATCH_REPORT_COLLECTIONS as readonly string[]).includes(value);
}

/** Stable browser/local-storage key for one report document in one collection. */
export function getMatchReportScopedId(collectionName: string, id: string): string {
  return `${collectionName}/${id}`;
}

/**
 * Resolve a report-copy identity without collapsing unrelated documents that
 * happen to share a Firestore document ID in different mode collections.
 * Intentional mirrors can share matchInstanceId; legacy copies with
 * explicit mode metadata are kept only in their canonical collection.
 */
export function getMatchReportCopyKey(collectionName: string, id: string, match: any): string | null {
  const normalizedCollection = String(collectionName || '').trim();
  const normalizedId = String(id || '').trim();
  if (!normalizedId || !isMatchReportCollectionName(normalizedCollection)) return null;
  const rawMode = match?.matchType ?? match?.type;
  const hasExplicitModeField = rawMode !== undefined && rawMode !== null;
  const explicitMode = String(rawMode ?? '').trim();
  const declaredCollection = String(match?.reportCollection || '').trim();
  if (declaredCollection && !isMatchReportCollectionName(declaredCollection)) return null;
  const canonicalCollection = explicitMode
    ? getCanonicalMatchReportCollection(match)
    : isMatchReportCollectionName(declaredCollection)
      ? declaredCollection
      : hasExplicitModeField
        ? null
        : normalizedCollection;
  if (!canonicalCollection || canonicalCollection !== normalizedCollection) return null;
  if (declaredCollection && declaredCollection !== canonicalCollection) return null;
  const sharedIdentity = String(match?.matchInstanceId || '').trim();
  return sharedIdentity ? `match:${sharedIdentity}` : getMatchReportScopedId(normalizedCollection, normalizedId);
}


/**
 * Insert or replace one browser-history report by its canonical storage identity.
 * Unrelated documents with the same Firestore ID in another mode are preserved.
 * Explicit mirrors are replaced together only when they share matchInstanceId.
 */
export function upsertMatchReportHistoryEntry(
  history: any[] | null | undefined,
  report: any,
  collectionName: string,
): any[] {
  const entries = Array.isArray(history) ? history : [];
  const id = String(report?.id || '').trim();
  if (!id || !isMatchReportCollectionName(collectionName)) return entries;

  const normalizedReport = { ...report, reportCollection: collectionName };
  const incomingKey = getMatchReportCopyKey(collectionName, id, normalizedReport);
  if (!incomingKey) return [normalizedReport, ...entries];

  return [
    normalizedReport,
    ...entries.filter((existing: any) => {
      const existingId = String(existing?.id || '').trim();
      if (!existingId) return true;
      const existingCollection = String(
        existing?.reportCollection || getCanonicalMatchReportCollection(existing) || '',
      ).trim();
      if (!existingCollection) return true;
      return getMatchReportCopyKey(existingCollection, existingId, existing) !== incomingKey;
    }),
  ];
}
