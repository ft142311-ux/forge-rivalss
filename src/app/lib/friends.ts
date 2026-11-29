export type FriendConnection = { id: string; name: string };

type FriendRequestLike = {
  fromId?: unknown;
  fromName?: unknown;
  toId?: unknown;
  toName?: unknown;
};

function nonEmpty(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Merge accepted requests from both directions into one stable friend list.
 * A relationship can have legacy duplicate request documents in both directions.
 */
export function normalizeFriendConnections(
  outgoing: readonly FriendRequestLike[],
  incoming: readonly FriendRequestLike[],
  ownUid: string,
): FriendConnection[] {
  const friends = new Map<string, FriendConnection>();

  for (const request of outgoing) {
    const id = nonEmpty(request.toId);
    if (!id || id === ownUid) continue;
    const name = nonEmpty(request.toName);
    const previous = friends.get(id);
    friends.set(id, { id, name: name || previous?.name || 'Manager' });
  }

  for (const request of incoming) {
    const id = nonEmpty(request.fromId);
    if (!id || id === ownUid) continue;
    const name = nonEmpty(request.fromName);
    const previous = friends.get(id);
    friends.set(id, { id, name: name || previous?.name || 'Manager' });
  }

  return [...friends.values()].sort((a, b) => a.name.localeCompare(b.name));
}
