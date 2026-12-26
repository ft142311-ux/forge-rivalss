export type ClubNotification = {
  id: string;
  kind: 'gift' | 'youth_departure' | 'daily_reward' | 'next_match' | 'server';
  title: string;
  description: string;
  createdAt: number;
  href: string;
};

function timestamp(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (value && typeof value === 'object') {
    const candidate = value as Record<string, unknown>;
    if (typeof candidate.toMillis === 'function') {
      try {
        const parsed = Number((candidate.toMillis as () => unknown)());
        return Number.isFinite(parsed) ? parsed : 0;
      } catch { return 0; }
    }
    if (typeof candidate.toDate === 'function') {
      try {
        const date = (candidate.toDate as () => unknown)();
        if (date instanceof Date && Number.isFinite(date.getTime())) return date.getTime();
      } catch { return 0; }
    }
    const seconds = Number(candidate.seconds ?? candidate._seconds);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  }
  return 0;
}

export function buildClubNotifications(input: {
  gifts?: unknown;
  youthDepartures?: unknown;
  lastRewardClaimDate?: unknown;
  today: string;
  language?: string;
  rewardDay?: number;
  nextMatch?: unknown;
  serverNotifications?: unknown;
  nowMs?: number;
}): ClubNotification[] {
  const now = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  const items: ClubNotification[] = [];
  const ru = input.language !== 'en';

  const serverNotifications = Array.isArray(input.serverNotifications) ? input.serverNotifications : [];
  for (const value of serverNotifications) {
    if (!value || typeof value !== 'object') continue;
    const notification = value as Record<string, any>;
    const id = String(notification.id ?? '').trim();
    if (!id) continue;
    const title = String(notification.title ?? '').trim().slice(0, 160);
    const description = String(notification.description ?? '').trim().slice(0, 500);
    if (!title || !description) continue;
    const type = String(notification.type ?? '').trim().toLowerCase();
    const hrefByType: Record<string, string> = {
      gift: '/profile',
      market: '/transfers',
      social: '/managers',
      match: '/reports',
      report: '/reports',
    };
    const requestedHref = typeof notification.href === 'string' && notification.href.startsWith('/')
      ? notification.href.slice(0, 200)
      : '';
    items.push({
      id: `server:${id}`,
      kind: 'server',
      title,
      description,
      createdAt: timestamp(notification.createdAt) || now,
      href: requestedHref || hrefByType[type] || '/notifications',
    });
  }

  const gifts = Array.isArray(input.gifts) ? input.gifts : [];
  for (const value of gifts) {
    if (!value || typeof value !== 'object') continue;
    const gift = value as Record<string, any>;
    const id = String(gift.id ?? '').trim();
    if (!id || gift.claimed === true) continue;
    const sender = String(gift.senderName || '').trim();
    const label = String(gift.label || gift.type || 'Gift').trim();
    items.push({
      id: `gift:${id}`,
      kind: 'gift',
      title: ru ? 'Новое послание клуба' : 'New club gift',
      description: sender
        ? (ru ? `${sender} отправил вам: ${label}` : `${sender} sent you: ${label}`)
        : (ru ? `Вам отправлено: ${label}` : `You received: ${label}`),
      createdAt: timestamp(gift.createdAt) || now,
      href: '/profile',
    });
  }

  const departures = Array.isArray(input.youthDepartures) ? input.youthDepartures : [];
  for (const value of departures) {
    if (!value || typeof value !== 'object') continue;
    const departure = value as Record<string, any>;
    const id = String(departure.id ?? '').trim();
    if (!id) continue;
    const name = String(departure.name || 'Игрок академии');
    items.push({
      id: `youth-departure:${id}`,
      kind: 'youth_departure',
      title: ru ? 'Изменения в академии' : 'Academy update',
      description: ru ? `${name} завершил карьеру в академии` : `${name} has left the academy`,
      createdAt: timestamp(departure.date) || now,
      href: '/youth-academy/squad',
    });
  }

  const lastClaim = String(input.lastRewardClaimDate ?? '').trim();
  if (input.today && lastClaim !== input.today) {
    items.push({
      id: `daily-reward:${input.today}`,
      kind: 'daily_reward',
      title: ru ? 'Ежедневная награда доступна' : 'Daily reward available',
      description: ru
        ? `Можно получить награду за день ${Math.max(1, Number(input.rewardDay) || 1)}`
        : `Your day ${Math.max(1, Number(input.rewardDay) || 1)} reward is ready to claim`,
      createdAt: now,
      href: '/',
    });
  }

  if (input.nextMatch && typeof input.nextMatch === 'object') {
    const match = input.nextMatch as Record<string, any>;
    const matchAt = timestamp(match.startTime ?? match.scheduledStartAt ?? match.scheduledAt ?? match.date ?? match.matchDate);
    if (matchAt > now) {
      const id = String(match.id ?? match.matchId ?? matchAt);
      const opponent = String(match.opponentName || match.opponent || match.awayName || match.homeName || (ru ? 'Следующий соперник' : 'your next opponent'));
      items.push({
        id: `next-match:${id}`,
        kind: 'next_match',
        title: ru ? 'Приближается матч' : 'Upcoming match',
        description: ru ? `Следующая игра: ${opponent}` : `Next fixture: ${opponent}`,
        createdAt: matchAt,
        href: match.id || match.matchId ? `/match?id=${encodeURIComponent(id)}` : '/events',
      });
    }
  }

  const unique = new Map<string, ClubNotification>();
  for (const item of items) unique.set(item.id, item);
  return [...unique.values()].sort((a, b) => b.createdAt - a.createdAt);
}
