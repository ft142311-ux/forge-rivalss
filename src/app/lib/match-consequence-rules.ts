/**
 * Resolve the players whose post-match consequences belong to this manager.
 *
 * The simulation snapshot is authoritative. The client list is retained for
 * compatibility and checked for forged IDs, but a partial client list must
 * never let a manager skip fatigue, form or training consequences for teammates.
 */
export function resolveMatchConsequencePlayerIds(
  roleSnapshot: unknown,
  ownedPlayerIds: ReadonlySet<string>,
  requestedPlayerIds: readonly string[],
): string[] {
  if (!Array.isArray(roleSnapshot) || roleSnapshot.length === 0) {
    throw new Error('MATCH_LINEUP_SNAPSHOT_MISSING');
  }
  if (!Array.isArray(requestedPlayerIds)) {
    throw new Error('INVALID_MATCH_PLAYER_IDS');
  }

  const actualIds: string[] = [];
  for (const role of roleSnapshot) {
    if (role === null || typeof role !== 'object' || Array.isArray(role)) continue;
    const rawId = (role as Record<string, unknown>).playerId;
    if (typeof rawId !== 'string') continue;
    const id = rawId.trim();
    if (!id || id.startsWith('BOT_') || id.startsWith('bot_')) continue;
    if (!actualIds.includes(id)) actualIds.push(id);
  }

  if (actualIds.length === 0) throw new Error('MATCH_LINEUP_SNAPSHOT_MISSING');
  if (requestedPlayerIds.some(id => !actualIds.includes(id))) {
    throw new Error('MATCH_PLAYER_NOT_USED');
  }

  const verifiedIds = actualIds.filter(id => ownedPlayerIds.has(id));
  if (verifiedIds.length === 0) throw new Error('MATCH_PLAYER_NOT_OWNED');
  return verifiedIds;
}
