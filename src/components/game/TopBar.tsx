'use client';

import { useGameState } from '@/app/lib/store';
import { useUser, useFirestore, useCollection, useMemoFirebase } from '@/firebase';
import { collection, limit, query, where } from 'firebase/firestore';
import { Gem, Mail, Home, Bell, Rocket } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { cn, formatCurrency } from '@/lib/utils';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { getMyUnreadMatchReportsCountAction } from '@/app/actions/match-report';
import { getReportUnreadCutoff } from '@/app/lib/report-unread-cutoff';
import { getManagerProgressDisplay } from '@/app/lib/manager-progression';
import {
  getNotificationStorageKey,
  NOTIFICATIONS_UPDATED_EVENT,
  readSavedNotificationState,
} from '@/app/lib/notification-state';

export function TopBar() {
  const pathname = usePathname();
  const { user } = useUser();
  const db = useFirestore();
  const { credits, crystals, language, isPremium, clubName, displayName, clubLogo, rank, managerLevel, experiencePoints } = useGameState();
  const notificationQuery = useMemoFirebase(() => {
    if (!db || !user?.uid) return null;
    return query(collection(db, 'notifications_v7'), where('userId', '==', user.uid), limit(100));
  }, [db, user?.uid]);
  const { data: serverNotifications } = useCollection(notificationQuery);
  const notificationStorageKey = getNotificationStorageKey(user?.uid || '');
  const [localNotificationState, setLocalNotificationState] = useState({ read: [] as string[], dismissed: [] as string[] });
  const [unreadReportsCount, setUnreadReportsCount] = useState(0);
  const managerXpProgress = getManagerProgressDisplay(managerLevel, experiencePoints);

  useEffect(() => {
    if (!user || !rank) {
      setUnreadReportsCount(0);
      return;
    }
    let active = true;
    const refreshUnreadReports = async () => {
      try {
        let viewedIds: string[] = [];
        try {
          const saved = JSON.parse(localStorage.getItem('lote_game_state_v245:viewed-match-ids') || '[]');
          if (Array.isArray(saved)) viewedIds = saved.map(String).slice(-2000);
        } catch { /* Local storage is optional; the server remains authoritative. */ }
        const unreadCutoff = getReportUnreadCutoff(user.uid);
        const result = await getMyUnreadMatchReportsCountAction(await user.getIdToken(), viewedIds, unreadCutoff);
        if (active && result.success) setUnreadReportsCount(Number(result.count) || 0);
      } catch {
        if (active) setUnreadReportsCount(0);
      }
    };
    void refreshUnreadReports();
    return () => { active = false; };
  }, [user, rank]);

  useEffect(() => {
    const syncLocalNotificationState = () => {
      setLocalNotificationState(readSavedNotificationState(notificationStorageKey));
    };
    syncLocalNotificationState();
    const handleNotificationUpdate = () => syncLocalNotificationState();
    const handleStorage = (event: StorageEvent) => {
      if (event.key === notificationStorageKey) syncLocalNotificationState();
    };
    window.addEventListener(NOTIFICATIONS_UPDATED_EVENT, handleNotificationUpdate);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(NOTIFICATIONS_UPDATED_EVENT, handleNotificationUpdate);
      window.removeEventListener('storage', handleStorage);
    };
  }, [notificationStorageKey]);

  const locallyHandledNotificationIds = new Set([
    ...localNotificationState.read,
    ...localNotificationState.dismissed,
  ]);
  const unreadServerNotifications = (serverNotifications || []).filter((item: any) => (
    item?.read !== true && !locallyHandledNotificationIds.has(`server:${item?.id}`)
  )).length;

  const navBtnClass = "w-9 h-9 rounded-full flex items-center justify-center bg-secondary/40 border border-white/5 hover:bg-white/10 transition-all shadow-lg";

  return (
    <header className="fixed top-0 left-0 right-0 z-50 bg-[#0a0d14]/60 backdrop-blur-md h-16 flex items-center border-b border-white/5">
      <div className="w-full max-w-md mx-auto px-4 flex items-center justify-between">
        
        {/* LEFT: COMMANDER BOX */}
        <div className="flex items-center gap-2">
          <div className="h-10 px-2.5 flex items-center gap-2 rounded-lg bg-secondary/30 border border-primary/20 shadow-[inset_0_0_10px_rgba(56,189,248,0.1)]">
            {clubLogo ? (
              <div className="w-6 h-6 rounded bg-black/20 p-0.5 border border-white/5 flex items-center justify-center overflow-hidden">
                <img src={clubLogo} alt="" className="w-full h-full object-contain" />
              </div>
            ) : (
              <Rocket className="w-4 h-4 text-primary" />
            )}
            <div className="min-w-0 flex flex-col gap-0.5">
              <span className="text-[10px] font-black uppercase tracking-widest text-white/90 truncate max-w-[80px]">
                {clubName || displayName || 'COMMANDER'}
              </span>
              <div className="h-0.5 w-full rounded-full bg-white/10 overflow-hidden" title={`Manager XP ${experiencePoints} / ${managerXpProgress.threshold}`}>
                <div className="h-full bg-primary" style={{ width: `${managerXpProgress.percent}%` }} />
              </div>
            </div>
          </div>
        </div>

        {/* CENTER: NAV ICONS */}
        <div className="flex items-center gap-1.5">
          <Link href="/">
            <div className={cn(navBtnClass, pathname === '/' && "border-primary/40 bg-primary/10 text-primary")}>
              <Home className="w-4 h-4" />
            </div>
          </Link>
          <Link href="/reports" className="relative">
            <div className={cn(navBtnClass, pathname === '/reports' && "border-primary/40 bg-primary/10 text-primary")}>
              <Mail className="w-4 h-4 text-muted-foreground" />
            </div>
            {unreadReportsCount > 0 && (
              <span className="absolute -right-1 -top-1 min-w-4 h-4 rounded-full bg-primary px-1 text-center text-[8px] font-black leading-4 text-white shadow-lg">
                {unreadReportsCount > 99 ? '99+' : unreadReportsCount}
              </span>
            )}
          </Link>
          <Link href="/chats/private">
            <div className={navBtnClass}>
              <Mail className="w-4 h-4 text-muted-foreground" />
            </div>
          </Link>
          <Link href="/notifications" className="relative">
            <div className={navBtnClass}>
              <Bell className="w-4 h-4 text-muted-foreground" />
            </div>
            {unreadServerNotifications > 0 && (
              <span className="absolute -right-1 -top-1 min-w-4 h-4 rounded-full bg-red-500 px-1 text-center text-[8px] font-black leading-4 text-white shadow-lg">
                {unreadServerNotifications > 99 ? '99+' : unreadServerNotifications}
              </span>
            )}
          </Link>
        </div>

        {/* RIGHT: CURRENCIES */}
        <div className="flex items-center gap-1.5">
          <div className="h-8 px-2 rounded-full bg-yellow-500/10 border border-yellow-500/20 flex items-center gap-1.5 shadow-[0_0_15px_rgba(234,179,8,0.1)]">
            <div className="w-4 h-4 rounded-full bg-yellow-500/20 flex items-center justify-center">
              <span className="text-yellow-500 text-[8px] font-black italic">€</span>
            </div>
            <span className="text-[10px] font-headline font-bold text-yellow-500">{formatCurrency(credits)}</span>
          </div>
          <div className="h-8 px-2 rounded-full bg-accent/10 border border-accent/20 flex items-center gap-1.5 shadow-[0_0_15px_rgba(var(--accent),0.1)]">
            <Gem className="w-4 h-4 text-accent" />
            <span className="text-[10px] font-headline font-bold text-accent">{formatCurrency(crystals || 0)}</span>
          </div>
        </div>

      </div>
    </header>
  );
}
