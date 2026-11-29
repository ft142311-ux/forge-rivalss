export type ClubEntitlements = {
  licenseTier: 1 | 2 | 3 | 4;
  licenseName: 'S-Tier' | 'A-Tier' | 'B-Tier' | 'Standard';
  isVip: boolean;
  vipUntil: string | null;
  managerXpMultiplier: number;
  squadLimit: number;
  maxBidMultiplier: number;
  dailyCrystalBonus: number;
  canJoinAssociation: boolean;
  canCreateAssociation: boolean;
};

function timestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === 'object') {
    const candidate = value as { toMillis?: () => number; toDate?: () => Date; seconds?: number; _seconds?: number };
    try {
      if (typeof candidate.toMillis === 'function') return candidate.toMillis();
      if (typeof candidate.toDate === 'function') return candidate.toDate().getTime();
    } catch {
      return 0;
    }
    const seconds = Number(candidate.seconds ?? candidate._seconds);
    if (Number.isFinite(seconds)) return seconds * 1000;
  }
  return 0;
}

/** Resolve all license and time-limited VIP benefits from server-authoritative profile fields. */
export function resolveClubEntitlements(profile: unknown, now = Date.now()): ClubEntitlements {
  const data = profile && typeof profile === 'object' ? profile as Record<string, unknown> : {};
  const rawTier = Number(data.activeLicenseTier ?? 4);
  const licenseTier: 1 | 2 | 3 | 4 = rawTier === 1 || rawTier === 2 || rawTier === 3 ? rawTier : 4;
  const untilMs = timestampMs(data.premiumUntil);
  const isVip = data.isPremium === true && untilMs > now;
  const vipUntil = isVip ? new Date(untilMs).toISOString() : null;

  const license = {
    1: { name: 'S-Tier' as const, xp: 4, squad: 12, bid: 3, daily: 10 },
    2: { name: 'A-Tier' as const, xp: 3, squad: 10, bid: 2, daily: 0 },
    3: { name: 'B-Tier' as const, xp: 2, squad: 8, bid: 1.3, daily: 0 },
    4: { name: 'Standard' as const, xp: 1, squad: 7, bid: 1.1, daily: 0 },
  }[licenseTier];

  return {
    licenseTier,
    licenseName: license.name,
    isVip,
    vipUntil,
    managerXpMultiplier: isVip ? 5 : license.xp,
    squadLimit: isVip ? 15 : license.squad,
    maxBidMultiplier: isVip ? 5 : license.bid,
    dailyCrystalBonus: license.daily + (isVip ? 50 : 0),
    canJoinAssociation: isVip || licenseTier <= 3,
    canCreateAssociation: isVip || licenseTier === 1,
  };
}
