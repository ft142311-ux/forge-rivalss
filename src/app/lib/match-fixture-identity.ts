/**
 * Canonical internal identity for one logical match fixture.
 *
 * This key is deliberately distinct from the public numeric Match ID. Callers
 * must include the competition generation and every fixture coordinate that
 * distinguishes a replay or rematch.
 */
export function buildMatchFixtureKey(
  namespace: string,
  identityParts: readonly (string | number)[],
  competitionGeneration?: string,
): string {
  if (typeof namespace !== 'string' || !namespace.trim()) {
    throw new Error('MATCH_FIXTURE_NAMESPACE_INVALID');
  }
  if (!Array.isArray(identityParts) || identityParts.length === 0) {
    throw new Error('MATCH_FIXTURE_IDENTITY_PARTS_INVALID');
  }

  const parts = identityParts.map((part) => {
    if (typeof part === 'number') {
      if (!Number.isSafeInteger(part) || part < 0) {
        throw new Error('MATCH_FIXTURE_IDENTITY_PART_INVALID');
      }
      return String(part);
    }
    if (typeof part !== 'string' || !part.trim()) {
      throw new Error('MATCH_FIXTURE_IDENTITY_PART_INVALID');
    }
    return part;
  });

  const generation = competitionGeneration === undefined ? null : String(competitionGeneration).trim();
  if (competitionGeneration !== undefined && (!generation || generation.length > 120)) {
    throw new Error('MATCH_FIXTURE_COMPETITION_GENERATION_INVALID');
  }
  // JSON array encoding avoids delimiter ambiguity. Prefix versions the format.
  // Legacy worlds omit the optional generation and retain their existing keys.
  const key = `fixture:v1:${JSON.stringify([namespace.trim(), ...(generation ? [`generation:${generation}`] : []), ...parts])}`;
  if (key.length > 500) throw new Error('MATCH_FIXTURE_KEY_TOO_LONG');
  return key;
}

/**
 * Stable identity for one CW Basket pairing attempt. User ordering is
 * canonicalized, while queue generations keep later rematches distinct.
 */
export function buildCwBasketFixtureKey(input: {
  userA: string;
  generationA: string;
  userB: string;
  generationB: string;
}): string {
  const values = [input?.userA, input?.generationA, input?.userB, input?.generationB];
  if (values.some((value) => typeof value !== 'string' || !value.trim())) {
    throw new Error('CW_BASKET_FIXTURE_GENERATION_INVALID');
  }
  if (input.userA === input.userB) {
    throw new Error('CW_BASKET_FIXTURE_PARTICIPANTS_INVALID');
  }

  const participants = [
    { userId: input.userA, generationId: input.generationA },
    { userId: input.userB, generationId: input.generationB },
  ].sort((left, right) => left.userId.localeCompare(right.userId));

  return buildMatchFixtureKey('cw-basket', participants.flatMap((item) => [
    item.userId,
    item.generationId,
  ]));
}
