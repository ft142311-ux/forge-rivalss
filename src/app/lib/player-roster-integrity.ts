import { readFoundationRoster } from '@/game/foundation/guards';

function readRoster(value: unknown, errorCode: string): any[] {
  try {
    return readFoundationRoster(value ?? []);
  } catch {
    throw new Error(errorCode);
  }
}

/**
 * Read both persisted player rosters as one ownership boundary.
 * A malformed roster or a player duplicated across senior/youth storage
 * must stop every operation that could rewrite either roster.
 */
export function readManagerPlayerRosters(profile: Record<string, any> | null | undefined): {
  ownedPlayers: any[];
  youthAcademyPlayers: any[];
} {
  const source = profile && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
  const ownedPlayers = readRoster(source.ownedPlayers, 'PLAYER_ROSTER_INVALID');
  const youthAcademyPlayers = readRoster(source.youthAcademyPlayers, 'YOUTH_ROSTER_INVALID');
  const ownedIds = new Set(ownedPlayers.map(player => player.id));
  if (youthAcademyPlayers.some(player => ownedIds.has(player.id))) {
    throw new Error('PLAYER_OWNERSHIP_AMBIGUOUS');
  }
  return { ownedPlayers, youthAcademyPlayers };
}
