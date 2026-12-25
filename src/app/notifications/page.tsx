'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useGameState } from '../lib/store';
import { buildClubNotifications } from '@/app/lib/notifications-feed';
import { getMoscowDateString } from '@/app/lib/time-utils';
import { useUser, useFirestore, useCollection, useMemoFirebase } from '@/firebase';
import { collection, limit, query, where } from 'firebase/firestore';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Bell, ChevronLeft, Trash2, CheckCircle2, Gift, UserMinus, Zap, Clock,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { LoadingScreen } from '@/components/game/LoadingScreen';
import {
  getNotificationStorageKey,
  NOTIFICATIONS_UPDATED_EVENT,
  readSavedNotificationState,
} from '@/app/lib/notification-state';

export default function NotificationsPage() {
  const { user } = useUser();
  const db = useFirestore();
  const {
    id, language, isLoaded, receivedGifts, youthAcademyDepartureHistory,
    lastRewardClaimDate, rewardDay, nextMatch,
  } = useGameState();
  const serverNotificationsQuery = useMemoFirebase(() => {
    if (!db || !user?.uid) return null;
    return query(collection(db, 'notifications_v7'), where('userId', '==', user.uid), limit(100));
  }, [db, user?.uid]);
  const { data: serverNotifications } = useCollection(serverNotificationsQuery);
  const [now, setNow] = useState<number | null>(null);
  const [readIds, setReadIds] = useState<string[]>([]);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [savedStateLoaded, setSavedStateLoaded] = useState(false);
  const [savedStateKey, setSavedStateKey] = useState('');
  const storageKey = getNotificationStorageKey(id || '');
  const ru = language === 'ru';

  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    setSavedStateLoaded(false);
    const saved = readSavedNotificationState(storageKey);
    setReadIds(saved.read);
    setDismissedIds(saved.dismissed);
    setSavedStateKey(storageKey);
    setSavedStateLoaded(true);
  }, [isLoaded, storageKey]);

  const isCurrentAccountState = savedStateKey === storageKey;
  const accountReadIds = isCurrentAccountState ? readIds : [];
  const accountDismissedIds = isCurrentAccountState ? dismissedIds : [];

  const notifications = useMemo(() => {
    if (!isLoaded || now === null) return [];
    return buildClubNotifications({
      gifts: receivedGifts,
      youthDepartures: youthAcademyDepartureHistory,
      lastRewardClaimDate,
      today: getMoscowDateString(new Date(now)),
      language,
      rewardDay,
      nextMatch,
      serverNotifications,
      nowMs: now,
    });
  }, [isLoaded, now, receivedGifts, youthAcademyDepartureHistory, lastRewardClaimDate, language, rewardDay, nextMatch, serverNotifications]);

  const visible = useMemo(
    () => notifications.filter(item => !accountDismissedIds.includes(item.id)),
    [notifications, accountDismissedIds],
  );
  const unreadCount = visible.filter(item => !accountReadIds.includes(item.id)).length;

  const persist = (nextRead: string[], nextDismissed: string[]) => {
    setReadIds(nextRead);
    setDismissedIds(nextDismissed);
    setSavedStateKey(storageKey);
    setSavedStateLoaded(true);
    try {
      localStorage.setItem(storageKey, JSON.stringify({ read: nextRead.slice(-500), dismissed: nextDismissed.slice(-500) }));
      window.dispatchEvent(new Event(NOTIFICATIONS_UPDATED_EVENT));
    } catch {
      // The notification screen remains usable if local storage is unavailable.
    }
  };

  const markAllRead = () => persist([...new Set([...accountReadIds, ...visible.map(item => item.id)])], accountDismissedIds);
  const clearAll = () => persist(accountReadIds, [...new Set([...accountDismissedIds, ...visible.map(item => item.id)])]);

  if (!isLoaded || now === null || !savedStateLoaded || !isCurrentAccountState) return <LoadingScreen />;

  const copy: Record<string, string> = {
    title: ru ? 'УВЕДОМЛЕНИЯ' : 'NOTIFICATIONS',
    subtitle: ru ? 'События вашего клуба' : 'Club activity and reminders',
    readAll: ru ? 'Прочитать всё' : 'Mark all read',
    clear: ru ? 'Очистить' : 'Clear',
    unread: ru ? 'Новых' : 'Unread',
    empty: ru ? 'Новых событий пока нет' : 'No club notifications yet',
    emptyDesc: ru ? 'Здесь появятся подарки, изменения академии и напоминания.' : 'Gifts, academy changes and reminders will appear here.',
    read: ru ? 'Прочитано' : 'Read',
    gift: ru ? 'Подарок' : 'Gift',
    youth_departure: ru ? 'Академия' : 'Academy',
    daily_reward: ru ? 'Награда' : 'Daily reward',
    next_match: ru ? 'Матч' : 'Match',
  };

  const iconFor = (kind: string) => {
    if (kind === 'gift') return Gift;
    if (kind === 'youth_departure') return UserMinus;
    if (kind === 'daily_reward') return Zap;
    if (kind === 'server') return Bell;
    return Clock;
  };

  return (
    <div className="max-w-md mx-auto px-4 pt-8 pb-28">
      <header className="mb-6 flex items-center justify-between gap-3">
        <div className="flex items-center gap-4 min-w-0">
          <Link href="/">
            <Button variant="ghost" size="icon" className="rounded-full"><ChevronLeft className="w-6 h-6" /></Button>
          </Link>
          <div className="min-w-0">
            <h1 className="text-2xl font-headline font-bold uppercase tracking-tighter flex items-center gap-2 text-white">
              <Bell className="w-6 h-6 text-primary" /> {copy.title}
            </h1>
            <p className="text-muted-foreground text-[10px] uppercase tracking-widest">{copy.subtitle}</p>
          </div>
        </div>
        {unreadCount > 0 && <span className="rounded-full bg-primary/15 text-primary px-3 py-1 text-[9px] font-black uppercase whitespace-nowrap">{copy.unread}: {unreadCount}</span>}
      </header>

      {visible.length > 0 && (
        <div className="flex gap-2 mb-4">
          <Button variant="outline" size="sm" className="flex-1 text-[9px] font-black uppercase" onClick={markAllRead} disabled={unreadCount === 0}>
            <CheckCircle2 className="w-3.5 h-3.5 mr-2" /> {copy.readAll}
          </Button>
          <Button variant="ghost" size="sm" className="text-[9px] font-black uppercase text-muted-foreground" onClick={clearAll}>
            <Trash2 className="w-3.5 h-3.5 mr-2" /> {copy.clear}
          </Button>
        </div>
      )}

      <div className="space-y-2">
        {visible.length > 0 ? visible.map(item => {
          const isRead = accountReadIds.includes(item.id);
          const Icon = iconFor(item.kind);
          return (
            <Link
              key={item.id}
              href={item.href}
              onClick={() => {
                if (!isRead) persist([...readIds, item.id], dismissedIds);
              }}
            >
              <Card className={cn(
                'glass-card border-white/5 transition-all overflow-hidden relative mb-2',
                !isRead && 'border-primary/20 bg-primary/5',
                isRead && 'opacity-65',
              )}>
                <CardContent className="p-4">
                  <div className="flex items-start gap-4">
                    <div className="p-2.5 rounded-xl bg-secondary/50 shrink-0 text-primary"><Icon className="w-5 h-5" /></div>
                    <div className="flex-1 min-w-0">
                      <div className="flex justify-between items-center gap-2 mb-1">
                        <span className="text-[8px] font-black uppercase tracking-widest text-primary">{copy[item.kind] || (ru ? 'ВАЖНО' : 'IMPORTANT')}</span>
                        <span className="text-[8px] text-muted-foreground font-mono">{new Date(item.createdAt).toLocaleString(ru ? 'ru-RU' : 'en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                      </div>
                      <h3 className="text-sm font-bold text-white leading-tight mb-1">{item.title}</h3>
                      <p className="text-[10px] text-muted-foreground leading-relaxed">{item.description}</p>
                      {isRead && <span className="inline-block mt-2 text-[7px] uppercase font-black tracking-widest text-muted-foreground">{copy.read}</span>}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
          );
        }) : (
          <div className="py-20 flex flex-col items-center justify-center text-center opacity-40">
            <Bell className="w-12 h-12 text-muted-foreground mb-4" />
            <h2 className="text-xl font-headline font-bold uppercase text-white tracking-tight">{copy.empty}</h2>
            <p className="text-xs text-muted-foreground mt-2 max-w-[240px] leading-relaxed">{copy.emptyDesc}</p>
          </div>
        )}
      </div>
    </div>
  );
}
