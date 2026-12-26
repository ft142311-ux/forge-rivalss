import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClubNotifications } from '../src/app/lib/notifications-feed.ts';

const NOW = Date.parse('2026-11-29T12:00:00.000Z');

test('club notifications include unclaimed gifts and exclude already claimed gifts', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    lastRewardClaimDate: '2026-11-29',
    nowMs: NOW,
    gifts: [
      { id: 'gift-1', label: 'Талон архитектора', senderName: 'Manager A', createdAt: '2026-11-29T10:00:00.000Z', claimed: false },
      { id: 'gift-2', label: 'Grant', claimed: true },
      { id: '', label: 'Invalid' },
    ],
  });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'gift:gift-1');
  assert.equal(notifications[0].href, '/profile');
});

test('club notifications include academy departures and daily reward availability', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    nowMs: NOW,
    lastRewardClaimDate: '2026-11-28',
    rewardDay: 4,
    youthDepartures: [
      { id: 'youth-1', name: 'Young Carry', age: 19, date: '2026-11-28T08:00:00.000Z' },
    ],
  });
  assert.ok(notifications.some(item => item.id === 'youth-departure:youth-1' && item.href === '/youth-academy/squad'));
  assert.ok(notifications.some(item => item.id === 'daily-reward:2026-11-29' && item.href === '/'));
});

test('daily reward notification is not repeated after the reward is claimed today', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    nowMs: NOW,
    lastRewardClaimDate: '2026-11-29',
  });
  assert.equal(notifications.length, 0);
});

test('next match reminder uses scheduled fixture timestamps and a direct match link', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    lastRewardClaimDate: '2026-11-29',
    nowMs: NOW,
    nextMatch: {
      id: 'fixture_123',
      opponentName: 'North Stars',
      scheduledStartAt: '2026-11-29T14:00:00.000Z',
    },
  });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'next-match:fixture_123');
  assert.equal(notifications[0].href, '/match?id=fixture_123');
  assert.match(notifications[0].description, /North Stars/);
});

test('server notifications are included, sanitized, deduplicated and routed internally', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    lastRewardClaimDate: '2026-11-29',
    nowMs: NOW,
    serverNotifications: [
      { id: 'market-1', type: 'market', title: 'Bid outbid', description: 'Your bid was replaced', createdAt: NOW },
      { id: 'market-1', type: 'market', title: 'Duplicate', description: 'Should collapse', createdAt: NOW + 1000 },
      { id: 'external', type: 'system', title: 'External', description: 'No external redirect', href: 'https://example.com' },
      { id: 'invalid', type: 'system', title: '', description: 'Missing title' },
    ],
  });
  assert.equal(notifications.filter(item => item.id === 'server:market-1').length, 1);
  assert.equal(notifications.find(item => item.id === 'server:market-1')?.href, '/transfers');
  assert.equal(notifications.find(item => item.id === 'server:external')?.href, '/notifications');
  assert.equal(notifications.some(item => item.id === 'server:invalid'), false);
});


test('club notifications respect the selected English language', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    lastRewardClaimDate: '2026-11-29',
    language: 'en',
    nowMs: NOW,
    gifts: [{ id: 'gift-en', label: 'Architect Token', senderName: 'Manager B' }],
  });
  assert.equal(notifications[0].title, 'New club gift');
  assert.match(notifications[0].description, /Manager B sent you/);
});

test('invalid and past reminders are ignored; duplicate IDs collapse to one item', () => {
  const notifications = buildClubNotifications({
    today: '2026-11-29',
    lastRewardClaimDate: '2026-11-29',
    nowMs: NOW,
    gifts: [
      { id: 'same', createdAt: '2026-11-29T10:00:00.000Z' },
      { id: 'same', createdAt: '2026-11-29T11:00:00.000Z', senderName: 'Latest sender' },
    ],
    nextMatch: { id: 'past', startTime: '2026-11-29T09:00:00.000Z' },
  });
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, 'gift:same');
  assert.match(notifications[0].description, /Latest sender/);
});

test('notifications page is driven by club events, not the match report queue', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../src/app/notifications/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /buildClubNotifications\(/);
  assert.match(page, /receivedGifts/);
  assert.match(page, /notifications_v7/);
  assert.match(page, /where\('userId', '==', user\.uid\)/);
  assert.match(page, /youthAcademyDepartureHistory/);
  assert.match(page, /markAllRead/);
  assert.match(page, /clearAll/);
  assert.match(page, /savedStateKey === storageKey/);
  assert.match(page, /!isCurrentAccountState/);
  assert.match(page, /accountReadIds/);
  assert.match(page, /accountDismissedIds/);
  assert.doesNotMatch(page, /matchHistory\.map/);
});

test('notification read state is shared with the top bar counter', async () => {
  const { readFile } = await import('node:fs/promises');
  const page = await readFile(new URL('../src/app/notifications/page.tsx', import.meta.url), 'utf8');
  const topBar = await readFile(new URL('../src/components/game/TopBar.tsx', import.meta.url), 'utf8');
  assert.match(page, /NOTIFICATIONS_UPDATED_EVENT/);
  assert.match(topBar, /readSavedNotificationState/);
  assert.match(topBar, /server:\$\{item\?\.id\}/);
  assert.match(topBar, /dismissed/);
});
