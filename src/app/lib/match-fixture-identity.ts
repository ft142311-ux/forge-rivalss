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

  // JSON array encoding avoids delimiter ambiguity. Prefix versions the format.
  const key = `fixture:v1:${JSON.stringify([namespace.trim(), ...parts])}`;
  if (key.length > 500) throw new Error('MATCH_FIXTURE_KEY_TOO_LONG');
  return key;
}
