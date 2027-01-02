'use client';

import { useGameState } from './lib/store';
import { 
  Users, MessageSquare, ShoppingCart, 
  CalendarDays, Medal, ArrowRightLeft, 
  Shield, Construction, Briefcase, 
  LineChart, Heart, Newspaper, Settings, Search, Tv, User as UserIcon, UserCheck,
  Radar, LayoutList, Swords, Timer, Activity
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useUser, useFirestore, useCollection, useMemoFirebase, useDoc } from '@/firebase';
import { LoadingScreen } from '@/components/game/LoadingScreen';
import { Badge } from '@/components/ui/badge';
import { useState, useEffect, useMemo } from 'react';
import { getMoscowTime, getGlobalSeasonInfo, isMatchLive } from './lib/time-utils';
import { collection, query, where, doc } from 'firebase/firestore';
import { getBotName, LEAGUES } from './lib/leagues-data';
import { isMatchReportFinished } from './lib/match-report-utils';
import { getManagerProgressDisplay } from './lib/manager-progression';
import { PlaceHolderImages } from './lib/placeholder-images';

export default function Home() {
  const { user, isUserLoading } = useUser();
  const db = useFirestore();
  const { 
    language, isLoaded, isDataReady, matchHistory, 
    allSeasonMatches, lastSeenMatchDay, rank, selectedLeagueId,
    leagueLevel, groupId, clubLogo: myClubLogo, numericId, managerLevel, experiencePoints
  } = useGameState();

  const [now, setNow] = useState(getMoscowTime());
  const managerXpProgress = getManagerProgressDisplay(managerLevel, experiencePoints);

  useEffect(() => {
    const timer = setInterval(() => setNow(getMoscowTime()), 1000);
    return () => clearInterval(timer);
  }, []);

  const groupPlayersQuery = useMemoFirebase(() => {
    if (!db || !selectedLeagueId) return null;
    return query(collection(db, 'players_v14'), 
      where('selectedLeagueId', '==', selectedLeagueId),
      where('leagueLevel', '==', leagueLevel),
      where('groupId', '==', groupId)
    );
  }, [db, selectedLeagueId, leagueLevel, groupId]);

  const { data: groupPlayers } = useCollection(groupPlayersQuery);

  const userProfileRef = useMemoFirebase(() => {
    if (!db || !user?.uid) return null;
    return doc(db, 'players_v14', user.uid);
  }, [db, user?.uid]);

  const { data: profile } = useDoc(userProfileRef);

  const seasonConfigRef = useMemoFirebase(() => {
    if (!db) return null;
    return doc(db, 'system_v1', 'season_config');
  }, [db]);
  const { data: seasonConfig } = useDoc(seasonConfigRef);

  const nameMap = useMemo(() => {
    const names: Record<number, string> = {};
    const logos: Record<number, string> = {};
    if (groupPlayers) {
      groupPlayers.forEach(p => {
        names[p.rank] = p.clubName || p.displayName;
        logos[p.rank] = p.clubLogo;
      });
    }
    return { names, logos };
  }, [groupPlayers]);

  const resolvedNextMatch = useMemo(() => {
    if (!allSeasonMatches || !rank) return null;
    const myMatches = allSeasonMatches
      .filter(m => (Number(m.homeRank) === rank || Number(m.awayRank) === rank) && !m.isFinished)
      .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
    const nowMs = now.getTime();
    // The card is for the NEXT opponent, so prefer the next future match.
    // A currently started match is shown as LIVE only when there is no future match.
    const myNext = myMatches.find(m => new Date(m.startTime).getTime() > nowMs) || myMatches[0];
    if (!myNext) return null;
    const isHome = Number(myNext.homeRank) === rank;
    const oppRank = isHome ? Number(myNext.awayRank) : Number(myNext.homeRank);
    return {
      match: myNext,
      opponentName: nameMap.names[oppRank] || getBotName(leagueLevel, groupId, oppRank),
      opponentLogo: nameMap.logos[oppRank] || null
    };
  }, [allSeasonMatches, rank, nameMap, leagueLevel, groupId]);

  const toMillis = (value: any): number => {
    if (value == null) return Number.NaN;
    if (typeof value === 'number') return value;
    if (value instanceof Date) return value.getTime();
    if (typeof value?.toMillis === 'function') return value.toMillis();
    const seconds = value?.seconds ?? value?._seconds;
    if (typeof seconds === 'number') {
      const nanos = value?.nanoseconds ?? value?._nanoseconds ?? 0;
      return seconds * 1000 + Math.floor(nanos / 1_000_000);
    }
    if (typeof value === 'string') return new Date(value).getTime();
    return Number.NaN;
  };

  const getCountdown = (targetTimeIso: any) => {
    const targetMs = toMillis(targetTimeIso);
    if (!Number.isFinite(targetMs)) return '--:--:--';
    const diff = targetMs - now.getTime();
    if (diff > 0) {
      const hh = Math.floor(diff / 3600000);
      const mm = Math.floor((diff % 3600000) / 60000);
      const ss = Math.floor((diff % 60000) / 1000);
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    }
    return 'LIVE';
  };

  const totalUnreadCount = useMemo(() => {
    if (!profile || !user || !rank) return 0;
    
    const regTime = profile.createdAt?.toMillis ? profile.createdAt.toMillis() : (profile.createdAt ? new Date(profile.createdAt).getTime() : 0);

    let locallyViewed = new Set<string>();
    if (typeof window !== 'undefined') {
      try {
        const raw = JSON.parse(localStorage.getItem('lote_game_state_v245:viewed-match-ids') || '[]');
        if (Array.isArray(raw)) locallyViewed = new Set(raw.map(String));
      } catch {}
    }

    const isLocallyViewed = (m: any) => m?.id ? locallyViewed.has(String(m.id)) : false;

    const unreadLeague = (allSeasonMatches || []).filter(m => {
      const isMyMatch = Number(m.homeRank) === rank || Number(m.awayRank) === rank;
      const resolvedTime = m.resolvedAt?.toMillis ? m.resolvedAt.toMillis() : (m.resolvedAt ? new Date(m.resolvedAt).getTime() : 0);
      const isUnread = m.isFinished && m.seen !== true && m.reportStatus !== 'viewed' && !isLocallyViewed(m);
      return isMyMatch && isUnread && resolvedTime > regTime;
    });

    const unreadHistory = (matchHistory || []).filter(m => m?.isFinished !== false && m.seen !== true && m.reportStatus !== 'viewed' && !isLocallyViewed(m));

    // Один и тот же отчет может одновременно присутствовать в local history
    // и в allSeasonMatches. Считаем его только один раз.
    const uniqueUnreadIds = new Set<string>();
    [...unreadLeague, ...unreadHistory].forEach((m: any) => {
      if (m?.id) uniqueUnreadIds.add(String(m.id));
    });

    return uniqueUnreadIds.size;
  }, [allSeasonMatches, matchHistory, lastSeenMatchDay, rank, user, profile]);

  const mapCardBg = PlaceHolderImages.find(img => img.id === 'tactical-map-card')?.imageUrl;
  const systemIconUrl = PlaceHolderImages.find(img => img.id === 'ui-system-icon')?.imageUrl;

  if (isUserLoading || !isLoaded || !isDataReady) return <LoadingScreen />;

  const menuItems = [
    { id: 'reports', label: language === 'ru' ? 'ОБЗОР МАТЧА' : 'MATCH REVIEW', href: '/reports', icon: Tv, color: 'text-primary', badge: totalUnreadCount > 0 ? totalUnreadCount : null },
    { id: 'squad', label: language === 'ru' ? 'СОСТАВ КОМАНДЫ' : 'SQUAD', href: '/roster', icon: Users, color: 'text-blue-400' },
    { id: 'transfers', label: language === 'ru' ? 'ТРАНСФЕРЫ' : 'TRANSFERS', href: '/transfers', icon: ArrowRightLeft, color: 'text-yellow-500' },
    { id: 'training', label: language === 'ru' ? 'РАЗВИТИЕ' : 'INFRA', href: '/training', icon: Construction, color: 'text-orange-400' },
    { id: 'staff', label: language === 'ru' ? 'ПЕРСОНАЛ' : 'STAFF', href: '/staff', icon: Briefcase, color: 'text-amber-500' },
    { id: 'scouting', label: language === 'ru' ? 'ПОИСК ТАЛАНТОВ' : 'SCOUTING', href: '/youth-academy', icon: Radar, color: 'text-purple-400' },
    { id: 'rankings', label: language === 'ru' ? 'ТАБЛИЦЫ' : 'RANKINGS', href: '/rankings', icon: LayoutList, color: 'text-green-400' },
    { id: 'matches', label: language === 'ru' ? 'РАСПИСАНИЕ' : 'SCHEDULE', href: '/matches', icon: CalendarDays, color: 'text-red-400' },
    { id: 'finances', label: language === 'ru' ? 'ФИНАНСЫ' : 'FINANCES', href: '/finances', icon: LineChart, color: 'text-emerald-400' },
    { id: 'tournaments', label: language === 'ru' ? 'ТУРНИРЫ' : 'TOURNAMENTS', href: '/tournaments', icon: Swords, color: 'text-yellow-400' },
    { id: 'fanclub', label: language === 'ru' ? 'ФАН БАЗА' : 'FANBASE', href: '/fanclub', icon: Heart, color: 'text-pink-400' },
    { id: 'chats', label: language === 'ru' ? 'ЧАТЫ' : 'CHATS', href: '/chats', icon: MessageSquare, color: 'text-cyan-400' },
    { id: 'friends', label: language === 'ru' ? 'ДРУЗЬЯ' : 'FRIENDS', href: '/managers', icon: UserCheck, color: 'text-indigo-400' },
    { id: 'profile', label: language === 'ru' ? 'О СЕБЕ' : 'PROFILE', href: '/profile', icon: UserIcon, color: 'text-rose-400' },
    { id: 'associations', label: language === 'ru' ? 'АССОЦИАЦИИ' : 'ALLIANCE', href: '/associations', icon: Shield, color: 'text-sky-400' },
    { id: 'fans', label: language === 'ru' ? 'ФАН-БАЗА' : 'FAN BASE', href: '/fans', icon: Heart, color: 'text-pink-400' },
    { id: 'shop', label: language === 'ru' ? 'МАГАЗИН' : 'SHOP', href: '/shop', icon: ShoppingCart, color: 'text-lime-400' },
    { id: 'news', label: language === 'ru' ? 'НОВОСТИ' : 'NEWS', href: '/news', icon: Newspaper, color: 'text-slate-400' },
    { id: 'system', label: language === 'ru' ? 'НАСТРОЙКИ' : 'SYSTEM', href: '/system', icon: Settings, color: 'text-primary', isSystem: true },
    { id: 'search', label: language === 'ru' ? 'ПОИСК' : 'SEARCH', href: '/search', icon: Search, color: 'text-blue-500' },
  ];

  const currentNextMatch = resolvedNextMatch?.match;
  const seasonInfo = getGlobalSeasonInfo();
  const configSeasonStartMs = toMillis((seasonConfig as any)?.seasonStart);
  const configNextSeasonStartMs = toMillis((seasonConfig as any)?.nextSeasonStart);
  const seasonStartMs = Number.isFinite(configSeasonStartMs) && configSeasonStartMs > 0
    ? configSeasonStartMs
    : seasonInfo.currentSeasonStart.getTime();
  const nextSeasonStartMs = Number.isFinite(configNextSeasonStartMs) && configNextSeasonStartMs > 0
    ? configNextSeasonStartMs
    : seasonInfo.nextSeasonStart.getTime();
  const nowMs = now.getTime();
  const isWithinCurrentSeasonWindow = nowMs >= seasonStartMs && nowMs < nextSeasonStartMs;
  const effectiveSeasonWindowIsActive = isWithinCurrentSeasonWindow || (!Number.isFinite(configSeasonStartMs) && !Number.isFinite(configNextSeasonStartMs));
  // Season starts at 18:00 MSK; the next cycle's preparation boundary is
  // Day 15 at 16:00 MSK, i.e. 14 days minus two hours after seasonStart.
  const offseasonTargetMs = seasonStartMs + 14 * 24 * 60 * 60 * 1000 - 2 * 60 * 60 * 1000;
  const myCurrentSeasonMatches = (allSeasonMatches || []).filter((m: any) => {
    const mine = Number(m.homeRank) === Number(rank) || Number(m.awayRank) === Number(rank);
    const tour = Number(m.tour);
    const mode = String(m.type || m.matchType || 'league').toLowerCase();
    return mine && mode === 'league' && Number.isFinite(tour) && tour >= 1 && tour <= 14;
  });
  const playedSeasonMatches = myCurrentSeasonMatches.filter((match: any) => isMatchReportFinished(match));
  const remainingSeasonMatches = Math.max(0, 14 - playedSeasonMatches.length);
  const seasonProgress = Math.min(100, Math.round((playedSeasonMatches.length / 14) * 100));
  const seasonRecord = playedSeasonMatches.reduce((record: { wins: number; draws: number; losses: number }, match: any) => {
    const isHome = Number(match.homeRank) === Number(rank);
    const ownScore = Number(isHome
      ? (match.scoreA ?? match.homeScore ?? match.score?.home)
      : (match.scoreB ?? match.awayScore ?? match.score?.away));
    const opponentScore = Number(isHome
      ? (match.scoreB ?? match.awayScore ?? match.score?.away)
      : (match.scoreA ?? match.homeScore ?? match.score?.home));
    if (!Number.isFinite(ownScore) || !Number.isFinite(opponentScore)) return record;
    if (ownScore > opponentScore) record.wins += 1;
    else if (ownScore < opponentScore) record.losses += 1;
    else record.draws += 1;
    return record;
  }, { wins: 0, draws: 0, losses: 0 });
  const configuredSeason = Number((seasonConfig as any)?.activeSeasonNumber || 1);
  const effectiveSeason = Number.isSafeInteger(configuredSeason) && configuredSeason > 0 ? configuredSeason : 1;
  const effectiveLeagueId = selectedLeagueId || 'ALPHA';
  const regularSeasonFinished = myCurrentSeasonMatches.length > 0 && myCurrentSeasonMatches.every((m: any) => m.isFinished === true);
  const configPhase = String((seasonConfig as any)?.phase || '').toUpperCase();
  const offseasonPhases = ['FINALIZING','GENERATING_NEXT','OFFSEASON','PREPARING_NEXT_SEASON','PREPARATION','WORLD_BUILDING'];
  const seasonTransitionPending = Boolean(seasonConfig) && (
    (seasonConfig as any).worldReady === false || offseasonPhases.includes(configPhase)
  );
  const shouldTreatAsOffseason = !effectiveSeasonWindowIsActive && (
    seasonTransitionPending || seasonInfo.dayOfCycle >= 14 || seasonInfo.isOffseason ||
    (regularSeasonFinished && !currentNextMatch) ||
    (nowMs < offseasonTargetMs && offseasonPhases.includes(configPhase))
  );
  const showOffseason = shouldTreatAsOffseason;
  const cardCountdown = showOffseason
    ? (seasonTransitionPending || nowMs >= offseasonTargetMs
        ? (language === 'ru' ? 'ПОДГОТОВКА' : 'PREPARING')
        : getCountdown(offseasonTargetMs))
    : currentNextMatch ? getCountdown(currentNextMatch.startTime) : '--:--:--';
  const cardTitle = showOffseason ? (language === 'ru' ? 'МЕЖСЕЗОНЬЕ' : 'OFFSEASON') : (language === 'ru' ? 'СЛЕДУЮЩИЙ СОПЕРНИК' : 'NEXT OPPONENT');

  return (
    <div className="relative min-h-[calc(100dvh-4rem-3.5rem)] h-[calc(100dvh-4rem-3.5rem)] flex flex-col overflow-hidden">
      <div className="flex-1 w-full max-w-md mx-auto px-4 pt-4 flex flex-col z-10 overflow-hidden">
        
        {/* NEXT MATCH TACTICAL CARD */}
        <Card className="relative overflow-hidden mb-4 border-white/20 bg-[#1a2b45] rounded-2xl shadow-[0_10px_30px_rgba(0,0,0,0.5)] shrink-0 min-h-[110px]">
          {/* Background Map Image */}
          {mapCardBg && (
            <div className="absolute inset-0 z-0 opacity-60">
               <img 
                  src={mapCardBg} 
                  alt="" 
                  className="w-full h-full object-cover object-center"
               />
            </div>
          )}
          
          {/* Dark Gradient Overlay for readability */}
          <div className="absolute inset-0 bg-gradient-to-r from-[#1a2b45]/90 via-transparent to-transparent z-[1]" />
          
          <CardContent className="p-4 flex items-center justify-between relative z-10 h-full min-h-[110px]">
            <div className="flex items-center gap-4">
              {/* Opponent Logo */}
              <div className="w-14 h-14 flex items-center justify-center shrink-0">
                {!showOffseason && resolvedNextMatch?.opponentLogo ? (
                  <img 
                    src={resolvedNextMatch.opponentLogo} 
                    alt="Opponent Logo" 
                    className="w-full h-full object-contain drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]" 
                  />
                ) : (
                  <img 
                    src="https://i.ibb.co/tpcQnnj1/1000078926-no-bg-preview-carve-photos.png"
                    alt="Bot Logo"
                    className="w-full h-full object-contain drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]"
                  />
                )}
              </div>
              <div>
                <div className="flex items-center gap-2 mb-0.5">
                  <p className="text-[8px] font-black text-primary uppercase tracking-widest drop-shadow-[0_2px_3px_rgba(0,0,0,0.8)]">{cardTitle}</p>
                </div>
                <h2 className="text-base font-headline font-bold text-white uppercase tracking-tight truncate max-w-[130px] drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]">{showOffseason ? (language === 'ru' ? 'НОВЫЙ СЕЗОН' : 'NEW SEASON') : (resolvedNextMatch?.opponentName || (language === 'ru' ? 'ОЖИДАНИЕ СОПЕРНИКА...' : 'WAITING FOR OPPONENT...'))}</h2>
                <p className="text-[8px] font-bold text-white/80 uppercase drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]">{showOffseason ? (language === 'ru' ? 'ПОДГОТОВКА К НОВОМУ СЕЗОНУ' : 'NEW SEASON PREPARATION') : `${language === 'ru' ? 'ТУР' : 'TOUR'} ${currentNextMatch?.tour || '--'}`}</p>
              </div>
            </div>
            <div className="text-right flex flex-col items-end">
              <p className="text-[7px] font-black text-white uppercase tracking-widest mb-1 drop-shadow-[0_2px_3px_rgba(0,0,0,1)] flex items-center gap-1">
                <Timer className="w-2.5 h-2.5" />
                {language === 'ru' ? 'ДО МАТЧА' : 'UNTIL MATCH'}
              </p>
              <p className="text-xl font-headline font-black text-primary italic text-glow-blue tabular-nums leading-none drop-shadow-[0_2px_5px_rgba(0,0,0,1)]">
                {cardCountdown}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card className="glass-card mb-3 shrink-0 border-white/10" data-league={effectiveLeagueId}>
          <CardContent className="p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[9px] font-black uppercase tracking-widest text-primary">
                {language === 'ru' ? `СЕЗОН ${effectiveSeason} · ЧЕМПИОНАТ` : `SEASON ${effectiveSeason} · LEAGUE`}
              </p>
              <span className="text-[9px] font-bold text-muted-foreground">{seasonProgress}%</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-[8px] text-muted-foreground">
              <span>{language === 'ru' ? `УРОВЕНЬ МЕНЕДЖЕРА ${managerLevel}` : `MANAGER LEVEL ${managerLevel}`}</span>
              <span className="tabular-nums">{Math.round(managerXpProgress.percent)}% XP</span>
            </div>
            <div className="h-1 rounded-full bg-secondary overflow-hidden"><div className="h-full rounded-full bg-sky-400" style={{ width: `${managerXpProgress.percent}%` }} /></div>
            <p className="text-[8px] uppercase tracking-wider text-muted-foreground">
              {language === 'ru' ? `ДИВИЗИОН ${leagueLevel} · ГРУППА ${groupId}` : `DIVISION ${leagueLevel} · GROUP ${groupId}`}
            </p>
            <div className="h-1.5 rounded-full bg-secondary overflow-hidden">
              <div className="h-full rounded-full bg-primary" style={{ width: `${seasonProgress}%` }} />
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div><p className="text-sm font-black tabular-nums">{seasonRecord.wins}</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Победы' : 'Wins'}</p></div>
              <div><p className="text-sm font-black tabular-nums">{seasonRecord.draws}</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Ничьи' : 'Draws'}</p></div>
              <div><p className="text-sm font-black tabular-nums">{seasonRecord.losses}</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Поражения' : 'Losses'}</p></div>
              <div><p className="text-sm font-black tabular-nums">{remainingSeasonMatches}</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Осталось' : 'Remaining'}</p></div>
            </div>
            <p className="text-[8px] text-muted-foreground">
              {language === 'ru' ? 'Кубковые и товарищеские игры не влияют на статистику чемпионата.' : 'Cup and friendly matches are excluded from league statistics.'}
            </p>
          </CardContent>
        </Card>

        {/* MAIN MENU GRID */}
        <div className="grid grid-cols-4 gap-2 flex-1 mb-2">
          {menuItems.map((item) => (
            <a key={item.id} href={item.href} className="block">
              <Card className="aspect-square glass-card border-white/5 hover:border-primary/40 hover:bg-primary/5 transition-all group flex flex-col items-center justify-center p-1 relative rounded-[1.25rem] overflow-hidden">
                {item.isSystem ? (
                  <div className="relative w-12 h-12 transition-transform duration-300 group-hover:scale-110">
                     <img 
                        src={systemIconUrl || "https://i.ibb.co/07QQCFT/1787830105436.png"} 
                        alt="System" 
                        className="w-full h-full object-contain"
                     />
                  </div>
                ) : (
                  <>
                    <div className={cn("transition-transform duration-300 group-hover:scale-110", item.color)}>
                      <item.icon className="w-7 h-7" />
                    </div>
                    <span className="text-[7px] font-black uppercase text-center text-muted-foreground group-hover:text-white mt-1.5 leading-none tracking-tighter">
                      {item.label}
                    </span>
                  </>
                )}
                
                {item.badge && (
                  <div className="absolute top-1.5 right-1.5">
                    <Badge className="bg-red-500 text-white text-[7px] h-3.5 min-w-[14px] px-1 font-black animate-pulse border-none shadow-lg">
                      {item.badge}
                    </Badge>
                  </div>
                )}
              </Card>
            </a>
          ))}
        </div>

      </div>
    </div>
  );
}
