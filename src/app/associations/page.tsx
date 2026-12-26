
'use client';

import { useState, useMemo, useEffect } from 'react';
import { useGameState } from '../lib/store';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { 
  ChevronLeft, ChevronRight, Shield, Globe, 
  PlusCircle, History, Users, Trophy, Building2, 
  ShieldCheck, Loader2, UserPlus, Check, X,
  LogOut, Newspaper, Crown, User, Mail, AlertTriangle,
  Clock, Info, ShieldX, UserMinus, Trash2, Lock
} from 'lucide-react';
import { cn } from '@/lib/utils';
import Link from 'next/link';
import { LoadingScreen } from '@/components/game/LoadingScreen';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { useUser, useFirestore, useCollection, useMemoFirebase, useDoc } from '@/firebase';
import { collection, query, doc } from 'firebase/firestore';
import {
  createAssociationAction, requestAssociationMembershipAction, cancelAssociationRequestAction,
  processAssociationRequestAction, leaveAssociationAction, kickAssociationMemberAction,
  setAssociationDeputyAction, disbandAssociationAction, getAssociationRosterAction,
} from '@/app/actions/associations';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { useRouter } from 'next/navigation';
import { resolveClubEntitlements } from '@/app/lib/club-entitlements';
import { listFoundationAssociationTournamentsAction } from '@/app/actions/foundation-management';

type AssocTab = 'menu' | 'all' | 'create' | 'my_assoc' | 'roster' | 'cup' | 'requests' | 'history' | 'news';

interface AssocMember {
  uid: string;
  name: string;
  joinedAt: string;
  role: 'owner' | 'deputy' | 'member';
}

interface AssocNews {
  type: 'join' | 'leave' | 'appoint_deputy' | 'remove_deputy' | 'kick';
  userName: string;
  timestamp: string;
}

/** Normalize legacy association request fields before using array operations.
 * Firestore data can contain either the expected array or an older object map.
 */
function getAssocRequests(assoc: any): any[] {
  const requests = assoc?.requests;
  if (Array.isArray(requests)) return requests.filter((request: any) => request && typeof request === 'object');
  if (!requests || typeof requests !== 'object') return [];

  return Object.entries(requests).flatMap(([key, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const request = value as Record<string, any>;
    return [{ ...request, uid: typeof request.uid === 'string' && request.uid ? request.uid : key }];
  });
}

export default function AssociationPage() {
  const { language, isLoaded, crystals, activeLicenseTier, isPremium } = useGameState();
  const { user, isUserLoading } = useUser();
  const db = useFirestore();
  const router = useRouter();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<AssocTab>('menu');
  const [isProcessing, setIsProcessing] = useState(false);
  const [assocName, setAssocName] = useState('');
  const [assocDesc, setAssocDesc] = useState('');
  const [selectedPlayer, setSelectedUser] = useState<{id: string, name: string} | null>(null);
  const [viewingAssocId, setViewingAssocId] = useState<string | null>(null);
  const [showDisbandDialog, setShowDisbandDialog] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [tournamentHistory, setTournamentHistory] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [associationRoster, setAssociationRoster] = useState<any[]>([]);
  const [rosterLoading, setRosterLoading] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (activeTab !== 'history' || !user) return;
    let active = true;
    setHistoryLoading(true);
    setHistoryError(null);
    (async () => {
      try {
        const result = await listFoundationAssociationTournamentsAction(await user.getIdToken(true));
        if (!active) return;
        if (!result.success) {
          setTournamentHistory([]);
          setHistoryError(result.error || 'ASSOCIATION_HISTORY_UNAVAILABLE');
        } else {
          setTournamentHistory(result.tournaments || []);
        }
      } catch (error: any) {
        if (active) {
          setTournamentHistory([]);
          setHistoryError(error?.message || 'ASSOCIATION_HISTORY_UNAVAILABLE');
        }
      } finally {
        if (active) setHistoryLoading(false);
      }
    })();
    return () => { active = false; };
  }, [activeTab, user]);

  const userRef = useMemoFirebase(() => {
    if (!db || !user) return null;
    return doc(db, 'players_v14', user.uid);
  }, [db, user]);
  
  const { data: profile, isLoading: isProfileLoading } = useDoc(userRef);

  const allAssocsQuery = useMemoFirebase(() => {
    if (!db) return null;
    return query(collection(db, 'associations_v4'));
  }, [db]);
  
  const { data: allAssocs, isLoading: isAllAssocsLoading } = useCollection(allAssocsQuery);

  const currentAssocId = useMemo(() => {
    if (profile?.associationId) return profile.associationId;
    if (!user || !allAssocs) return null;
    const found = allAssocs.find(a => a.members?.includes(user.uid));
    return found?.id || null;
  }, [profile?.associationId, allAssocs, user]);

  useEffect(() => {
    if (activeTab !== 'roster' || !user || !currentAssocId) return;
    let active = true;
    setRosterLoading(true);
    setRosterError(null);
    (async () => {
      try {
        const result = await getAssociationRosterAction(await user.getIdToken(true), currentAssocId);
        if (!active) return;
        if (!result.success) {
          setAssociationRoster([]);
          setRosterError(result.error || 'ASSOCIATION_ROSTER_UNAVAILABLE');
        } else {
          setAssociationRoster(result.roster || []);
        }
      } catch (error: any) {
        if (active) {
          setAssociationRoster([]);
          setRosterError(error?.message || 'ASSOCIATION_ROSTER_UNAVAILABLE');
        }
      } finally {
        if (active) setRosterLoading(false);
      }
    })();
    return () => { active = false; };
  }, [activeTab, currentAssocId, user]);

  const myAssoc = useMemo(() => {
    if (!currentAssocId || !allAssocs) return null;
    return allAssocs.find(a => a.id === currentAssocId) || null;
  }, [currentAssocId, allAssocs]);

  const userPendingAssoc = useMemo(() => {
    if (!user || !allAssocs) return null;
    return allAssocs.find(a => getAssocRequests(a).some((r: any) => r.uid === user.uid)) || null;
  }, [allAssocs, user]);

  const browsedAssoc = useMemo(() => {
    if (!viewingAssocId || !allAssocs) return null;
    return allAssocs.find(a => a.id === viewingAssocId) || null;
  }, [viewingAssocId, allAssocs]);

  const isOwner = myAssoc?.ownerId === user?.uid;
  const isDeputy = myAssoc?.deputyId === user?.uid;
  const canManage = isOwner || isDeputy;

  const entitlements = useMemo(() => resolveClubEntitlements({ activeLicenseTier, isPremium, premiumUntil: profile?.premiumUntil }), [activeLicenseTier, isPremium, profile?.premiumUntil]);
  const canJoin = entitlements.canJoinAssociation;
  const canCreate = entitlements.canCreateAssociation;

  const getDisplayMembers = (assoc: any): AssocMember[] => {
    if (!assoc) return [];
    let list: AssocMember[] = [];
    
    if (assoc.membersData && Array.isArray(assoc.membersData) && assoc.membersData.length > 0) {
      list = assoc.membersData;
    } else if (assoc.members && Array.isArray(assoc.members)) {
      list = assoc.members.map((uid: string, i: number) => ({
        uid,
        name: assoc.memberNames?.[i] || "Manager",
        joinedAt: assoc.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
        role: uid === assoc.ownerId ? 'owner' : (uid === assoc.deputyId ? 'deputy' : 'member')
      }));
    }
    
    const seen = new Set();
    return list.filter(m => {
      if (!m || !m.uid || seen.has(m.uid)) return false;
      seen.add(m.uid);
      return true;
    });
  };

  const myMemberInfo = useMemo(() => {
    if (!myAssoc || !user) return null;
    return getDisplayMembers(myAssoc).find(m => m.uid === user.uid);
  }, [myAssoc, user]);

  const cooldownMs = 14 * 24 * 60 * 60 * 1000;
  
  const joinedAtTime = myMemberInfo ? new Date(myMemberInfo.joinedAt).getTime() : 0;
  const canLeave = now > joinedAtTime + cooldownMs;
  const leaveTimeLeftMs = Math.max(0, (joinedAtTime + cooldownMs) - now);

  const lastJoinTime = profile?.lastJoinedAssocAt ? new Date(profile.lastJoinedAssocAt).getTime() : 0;
  const canJoinNew = now > lastJoinTime + cooldownMs;
  const joinTimeLeftMs = Math.max(0, (lastJoinTime + cooldownMs) - now);

  const formatCountdown = (ms: number) => {
    const days = Math.floor(ms / (24 * 60 * 60 * 1000));
    const hours = Math.floor((ms % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
    const mins = Math.floor((ms % (60 * 60 * 1000)) / (1000 * 60));
    return `${days}д ${hours}ч ${mins}м`;
  };

  const t = {
    en: {
      title: "CLUB ASSOCIATION", subtitle: "Alliance Hub & Strategic Coalitions", back: "Back", insufficient: "Insufficient crystals",
      createTitle: "Create Association", namePlaceholder: "Association Name...", descPlaceholder: "Describe your alliance goals...", costLabel: "Cost: 500 💎",
      confirmCreate: "ESTABLISH ALLIANCE", noAssocs: "No associations found.", join: "Send Request", pending: "Request Sent", cancelRequest: "Cancel Request",
      members: "Members", owner: "Founder", deputy: "Deputy", requests: "Requests", leave: "Leave Association", cooldown: "Cooldown", joinCooldown: "Join Cooldown",
      newsFeed: "News Feed", userMenuDesc: "Direct command options for", appointDeputy: "Appoint Deputy", appointDeputyDesc: "Grants request management rights",
      removeDeputy: "Remove from Position", removeDeputyDesc: "Demotes deputy back to regular member", kickPlayer: "Kick from Association", kickDesc: "Removes player from alliance immediately",
      disband: "Disband Association", disbandDesc: "Complete alliance liquidation", disbandConfirmTitle: "DESTRUCTIVE PROTOCOL", disbandConfirmDesc: "This action will permanently delete the association and remove all members. This cannot be undone.", disbandBtn: "DISBAND ALLIANCE", alreadyMember: "You are already a member of an association",
      lockedJoin: "B-Tier License Required", lockedCreate: "S-Tier License Required",
      offline: "OFFLINE: Alliance terminal restricted.",
      tabs: {
        my_assoc: { label: "My Association", desc: "Association overview", icon: ShieldCheck, color: "text-primary" },
        roster: { label: "Club Roster", desc: "All clubs in your association", icon: Building2, color: "text-cyan-400" },
        cup: { label: "Association Cup", desc: "Nine-round inter-association cup", icon: Trophy, color: "text-yellow-400" },
        news: { label: "News Feed", desc: "Recent alliance events", icon: Newspaper, color: "text-accent" },
        all: { label: "All Associations", desc: "Browse all available alliances", icon: Globe, color: "text-blue-400" },
        create: { label: "Create Association", desc: "Found your own alliance network", icon: PlusCircle, color: "text-green-400" },
        requests: { label: "Requests", desc: "Pending membership applications", icon: UserPlus, color: "text-orange-400" },
        history: { label: "War Archive", desc: "Tournament history and logs", icon: History, color: "text-slate-400" }
      }
    },
    ru: {
      title: "АССОЦИАЦИЯ КЛУБОВ", subtitle: "Центр альянсов и стратегических союзов", back: "Назад", insufficient: "Недостаточно кристаллов",
      createTitle: "Создать ассоциацию", namePlaceholder: "Название ассоциации...", descPlaceholder: "Опишите цели вашего альянса...", costLabel: "Стоимость: 500 💎",
      confirmCreate: "ОСНОВАТЬ АЛЬЯНС", noAssocs: "Ассоциации не найдены.", join: "Вступить", pending: "Заявка подана", cancelRequest: "Отменить заявку",
      members: "Участники", owner: "Основатель", deputy: "Заместитель", requests: "Заявки", leave: "Покинуть ассоциацию", cooldown: "Кулдаун", joinCooldown: "Кулдаун вступления",
      newsFeed: "Лента новостей", userMenuDesc: "Команды взаимодействия с", appointDeputy: "Назначить заместителем", appointDeputyDesc: "Дает права управления заявками",
      removeDeputy: "Снять с должности", removeDeputyDesc: "Понижает заместителя до обычного участника", kickPlayer: "Исключить из ассоциации", kickDesc: "Немедленно удаляет игрока из альянса",
      disband: "Распустить ассоциацию", disbandDesc: "Полное удаление альянса", disbandConfirmTitle: "ПРОТОКОЛ ЛИКВИДАЦИИ", disbandConfirmDesc: "Это действие навсегда удалит ассоциацию и исключит всех участников. Это действие нельзя отменить.", disbandBtn: "ЛИКВИДИРОВАТЬ АЛЬЯНС", alreadyMember: "Вы уже состоите в ассоциации",
      lockedJoin: "Нужна Лицензия B-Tier", lockedCreate: "Нужна Лицензия S-Tier",
      offline: "ОФЛАЙН: Терминал ассоциаций недоступен.",
      tabs: {
        my_assoc: { label: "Обзор ассоциации", desc: "Информация и управление альянсом", icon: ShieldCheck, color: "text-primary" },
        roster: { label: "Состав клубов", desc: "Все клубы вашей ассоциации", icon: Building2, color: "text-cyan-400" },
        cup: { label: "Кубок ассоциаций", desc: "Межассоциационный турнир из девяти раундов", icon: Trophy, color: "text-yellow-400" },
        news: { label: "Лента новостей", desc: "Последние события альянса", icon: Newspaper, color: "text-accent" },
        all: { label: "Все ассоциации", desc: "Список всех доступных альянсов", icon: Globe, color: "text-blue-400" },
        create: { label: "Создать ассоциацию", desc: "Основать собственную сеть альянса", icon: PlusCircle, color: "text-green-400" },
        requests: { label: "Заявки", desc: "Ожидающие заявки на вступление", icon: UserPlus, color: "text-orange-400" },
        history: { label: "Архив войн", desc: "История турниров и логов", icon: History, color: "text-slate-400" }
      }
    }
  }[language as 'en' | 'ru'];

  if (!db) {
    return (
      <div className="max-w-md mx-auto px-4 pt-8 text-center">
        <header className="mb-8 flex items-center gap-4">
          <Link href="/"><Button variant="ghost" size="icon" className="rounded-full"><ChevronLeft className="w-6 h-6" /></Button></Link>
          <div><h1 className="text-2xl font-headline font-bold uppercase">{t.title}</h1></div>
        </header>
        <div className="py-20 opacity-40 flex flex-col items-center gap-6">
           <Lock className="w-16 h-16" />
           <p className="text-xs font-black uppercase tracking-widest">{t.offline}</p>
        </div>
      </div>
    );
  }

  const withAssociationAction = async (action: () => Promise<{ success: boolean; error?: string }>, successTitle: string) => {
    if (isProcessing) return false;
    setIsProcessing(true);
    try {
      const result = await action();
      if (!result.success) throw new Error(result.error || 'ASSOCIATION_ACTION_FAILED');
      toast({ title: successTitle });
      return true;
    } catch (error: any) {
      const code = String(error?.message || 'ASSOCIATION_ACTION_FAILED');
      const localized: Record<string, string> = {
        INSUFFICIENT_CRYSTALS: language === 'ru' ? 'Недостаточно кристаллов' : 'Insufficient crystals',
        INSUFFICIENT_FUNDS: language === 'ru' ? 'Недостаточно средств' : 'Insufficient funds',
        ASSOCIATION_JOIN_COOLDOWN: language === 'ru' ? 'Действует ограничение на вступление' : 'Join cooldown is active',
        ASSOCIATION_LEAVE_COOLDOWN: language === 'ru' ? 'Пока нельзя покинуть ассоциацию' : 'Leave cooldown is active',
        CREATE_LICENSE_REQUIRED: language === 'ru' ? 'Требуется лицензия S или Premium' : 'S-tier license or Premium required',
        JOIN_LICENSE_REQUIRED: language === 'ru' ? 'Требуется лицензия B или Premium' : 'B-tier license or Premium required',
      };
      toast({ title: language === 'ru' ? 'Операция не выполнена' : 'Action failed', description: localized[code] || code, variant: 'destructive' });
      return false;
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCreateAssoc = async () => {
    if (!canCreate || !user || !profile || currentAssocId || userPendingAssoc || !canJoinNew || assocName.trim().length < 3) return;
    const ok = await withAssociationAction(
      async () => createAssociationAction(await user.getIdToken(), assocName, assocDesc),
      language === 'ru' ? 'Ассоциация создана!' : 'Association Established!',
    );
    if (ok) setActiveTab('my_assoc');
  };

  const handleJoinRequest = async (assoc: any) => {
    if (!canJoin || !user || !profile || currentAssocId || userPendingAssoc || !canJoinNew) return;
    await withAssociationAction(
      async () => requestAssociationMembershipAction(await user.getIdToken(), assoc.id, profile.displayName || 'Manager'),
      language === 'ru' ? 'Заявка отправлена' : 'Request Sent',
    );
  };

  const handleCancelRequest = async (assoc: any) => {
    if (!user) return;
    await withAssociationAction(
      async () => cancelAssociationRequestAction(await user.getIdToken(), assoc.id),
      language === 'ru' ? 'Заявка отменена' : 'Request Cancelled',
    );
  };

  const handleProcessRequest = async (applicant: any, accept: boolean) => {
    if (!myAssoc || !canManage || !user) return;
    const ok = await withAssociationAction(
      async () => processAssociationRequestAction(await user.getIdToken(), myAssoc.id, applicant.uid, accept),
      accept ? `${applicant.name} accepted` : `${applicant.name} rejected`,
    );
    if (ok && selectedPlayer?.id === applicant.uid) setSelectedUser(null);
  };

  const handleLeave = async () => {
    if (!myAssoc || !myMemberInfo || !canLeave || !user) return;
    const ok = await withAssociationAction(
      async () => leaveAssociationAction(await user.getIdToken(), myAssoc.id),
      language === 'ru' ? 'Вы покинули ассоциацию' : 'Left Association',
    );
    if (ok) setActiveTab('menu');
  };

  const handleKick = async () => {
    if (!myAssoc || !canManage || !selectedPlayer || !user) return;
    const ok = await withAssociationAction(
      async () => kickAssociationMemberAction(await user.getIdToken(), myAssoc.id, selectedPlayer.id),
      language === 'ru' ? 'Игрок исключён' : 'Player Kicked',
    );
    if (ok) setSelectedUser(null);
  };

  const handleAppointDeputy = async () => {
    if (!myAssoc || !isOwner || !selectedPlayer || !user) return;
    const ok = await withAssociationAction(
      async () => setAssociationDeputyAction(await user.getIdToken(), myAssoc.id, selectedPlayer.id),
      language === 'ru' ? 'Заместитель назначен' : 'Deputy Appointed',
    );
    if (ok) setSelectedUser(null);
  };

  const handleRemoveDeputy = async () => {
    if (!myAssoc || !isOwner || !selectedPlayer || !user) return;
    const ok = await withAssociationAction(
      async () => setAssociationDeputyAction(await user.getIdToken(), myAssoc.id, null),
      language === 'ru' ? 'Заместитель снят с должности' : 'Deputy Removed',
    );
    if (ok) setSelectedUser(null);
  };

  const handleDisbandAssoc = async () => {
    if (!myAssoc || !isOwner || !user) return;
    const ok = await withAssociationAction(
      async () => disbandAssociationAction(await user.getIdToken(), myAssoc.id),
      language === 'ru' ? 'Ассоциация распущена' : 'Association Disbanded',
    );
    if (ok) {
      setShowDisbandDialog(false);
      setActiveTab('menu');
    }
  };

  if (!isLoaded || isUserLoading || isProfileLoading) return <LoadingScreen />;

  const renderAssocDetails = (assoc: any, isCurrentMyAssoc: boolean) => {
    if (!assoc && currentAssocId) return <div className="py-20 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" /><p className="text-[10px] uppercase font-bold text-muted-foreground mt-4">Synchronizing Alliance...</p></div>;
    
    const isPending = getAssocRequests(assoc).some((r: any) => r.uid === user?.uid);
    const displayMembers = getDisplayMembers(assoc);
    const userAlreadyInAssoc = !!currentAssocId;
    const hasAnyPending = !!userPendingAssoc;

    return (
      <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 pb-6">
        <Card className={cn( "glass-card border-primary/30 overflow-hidden", isCurrentMyAssoc ? "bg-primary/5" : "bg-secondary/10" )}>
           <CardContent className="p-8 text-center flex flex-col items-center">
              <div className="w-20 h-20 rounded-full bg-secondary/50 flex items-center justify-center mb-4 shadow-xl">
                <Shield className="w-10 h-10 text-primary" />
              </div>
              <h2 className="text-2xl font-headline font-bold text-white uppercase italic">{assoc?.name}</h2>
              <Badge className="bg-primary/20 text-primary text-[10px] uppercase font-black tracking-widest mt-2 px-3">Ур {assoc?.level || 1}</Badge>
               <p className="text-xs text-muted-foreground italic mt-4 px-6">&ldquo;{assoc?.description}&rdquo;</p>
              <div className="mt-8 w-full flex flex-col gap-2">
                {isCurrentMyAssoc && !isOwner && (
                  <div className="space-y-2">
                    <Button variant="destructive" className={cn("w-full h-10 text-[10px] font-black uppercase", !canLeave && "opacity-50")} onClick={handleLeave} disabled={!canLeave || isProcessing}>
                      <LogOut className="w-4 h-4 mr-2" /> {t.leave}
                    </Button>
                    {!canLeave && (
                      <div className="flex items-center justify-center gap-1 text-[8px] font-black text-red-400 uppercase tracking-widest">
                        <Clock className="w-3 h-3" /> {t.cooldown}: {formatCountdown(leaveTimeLeftMs)}
                      </div>
                    )}
                  </div>
                )}
                {!isCurrentMyAssoc && !userAlreadyInAssoc && (
                  <div className="space-y-2">
                    {!canJoin ? (
                      <div className="p-4 bg-red-500/10 border border-red-500/20 rounded-xl flex items-center justify-center gap-3">
                        <Lock className="w-4 h-4 text-red-400" />
                        <p className="text-[10px] font-black uppercase text-red-400">{t.lockedJoin}</p>
                      </div>
                    ) : !canJoinNew ? (
                       <div className="flex flex-col items-center gap-2 p-4 bg-orange-500/10 border border-orange-500/20 rounded-xl">
                         <div className="flex items-center gap-1 text-[8px] font-black text-orange-400 uppercase tracking-widest"><Clock className="w-3 h-3" /> {t.joinCooldown}</div>
                         <p className="text-lg font-headline font-bold text-orange-400">{formatCountdown(joinTimeLeftMs)}</p>
                       </div>
                    ) : isPending ? (
                      <Button variant="outline" className="w-full h-12 border-orange-500/30 text-orange-400 font-black text-xs uppercase" onClick={() => handleCancelRequest(assoc)} disabled={isProcessing}><X className="w-4 h-4 mr-2" /> {t.cancelRequest}</Button>
                    ) : !hasAnyPending ? (
                      <Button className="w-full h-12 hero-gradient font-black text-xs uppercase" onClick={() => handleJoinRequest(assoc)} disabled={isProcessing}>{t.join}</Button>
                    ) : null}
                  </div>
                )}
              </div>
           </CardContent>
        </Card>

        <div className="space-y-3">
          <h3 className="text-[10px] font-black uppercase tracking-widest text-muted-foreground px-1">{t.members} ({assoc?.members?.length || 0})</h3>
          <div className="grid gap-2">
            {displayMembers.map((m: AssocMember, idx: number) => (
              <div key={`${m.uid}-${idx}`} onClick={() => setSelectedUser({ id: m.uid, name: m.name })} className="bg-secondary/20 p-3 rounded-xl border border-white/5 flex items-center justify-between cursor-pointer hover:bg-white/5 transition-all">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-background flex items-center justify-center border border-white/10">
                    {m.uid === assoc?.ownerId ? <Crown className="w-4 h-4 text-yellow-500" /> : <Users className="w-4 h-4 text-muted-foreground" />}
                  </div>
                  <span className="text-xs font-bold uppercase">{m.name}</span>
                  {m.uid === user?.uid && <Badge className="text-[7px] bg-primary text-primary-foreground">YOU</Badge>}
                </div>
                <div className="flex gap-1">
                  {m.uid === assoc?.ownerId && <Badge variant="outline" className="text-[7px] border-yellow-500/50 text-yellow-500 uppercase">{t.owner}</Badge>}
                  {m.uid === assoc?.deputyId && <Badge variant="outline" className="text-[7px] border-blue-500/50 text-blue-500 uppercase">{t.deputy}</Badge>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'all':
        if (viewingAssocId && browsedAssoc) {
          return (
            <div className="space-y-6 pb-6">
              <Button variant="ghost" size="sm" onClick={() => setViewingAssocId(null)} className="h-8 text-[10px] font-bold uppercase text-primary">
                <ChevronLeft className="w-4 h-4 mr-1" /> {language === 'ru' ? 'К списку ассоциаций' : 'Back to List'}
              </Button>
              {renderAssocDetails(browsedAssoc, browsedAssoc.id === currentAssocId)}
            </div>
          );
        }
        return (
          <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 pb-6">
            {allAssocs && allAssocs.length > 0 ? allAssocs.map(assoc => {
              const isMember = assoc.members?.includes(user?.uid);
              const isPending = getAssocRequests(assoc).some((r: any) => r.uid === user?.uid);
              return (
                <Card key={assoc.id} className="glass-card border-white/5 bg-secondary/10 overflow-hidden cursor-pointer hover:bg-white/5 transition-all" onClick={() => setViewingAssocId(assoc.id)}>
                  <CardContent className="p-4 flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <div className="p-2 rounded-xl bg-primary/20"><Shield className="w-5 h-5 text-primary" /></div>
                      <div>
                        <h3 className="text-sm font-bold uppercase">{assoc.name}</h3>
                        <p className="text-[10px] text-muted-foreground">{assoc.members?.length || 1} / 20 {t.members}</p>
                      </div>
                    </div>
                    {isMember ? <Badge className="bg-green-500/20 text-green-400 text-[8px] uppercase">MEMBER</Badge> : isPending ? <Badge variant="outline" className="text-[8px] uppercase border-orange-500/50 text-orange-400">{t.pending}</Badge> : <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                  </CardContent>
                </Card>
              );
            }) : <div className="py-20 text-center opacity-30 text-xs font-bold uppercase tracking-widest">{t.noAssocs}</div>}
          </div>
        );

      case 'create':
        if (currentAssocId) return null;
        if (!canCreate) {
          return (
            <div className="py-20 text-center animate-in fade-in duration-500">
               <div className="w-20 h-20 rounded-full bg-red-500/10 border-2 border-dashed border-red-500/30 flex items-center justify-center mx-auto mb-6">
                 <Lock className="w-10 h-10 text-red-400/50" />
               </div>
               <h2 className="text-xl font-headline font-bold uppercase text-white">{t.lockedCreate}</h2>
                <p className="text-xs text-muted-foreground mt-4 px-10 italic">&ldquo;Only S-Tier commanders have the authority to establish global alliance networks.&rdquo;</p>
            </div>
          );
        }
        return (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-2 pb-6">
            {!canJoinNew && (
              <div className="p-4 bg-orange-500/10 border border-orange-500/20 rounded-xl flex gap-3 items-center text-orange-400">
                <Clock className="w-5 h-5" />
                <p className="text-[10px] font-black uppercase tracking-widest">{t.joinCooldown}: {formatCountdown(joinTimeLeftMs)}</p>
              </div>
            )}
            <Card className="glass-card border-green-500/20 bg-green-500/5">
              <CardContent className="p-6 space-y-4">
                <div className="space-y-2"><label className="text-[10px] font-black uppercase text-muted-foreground ml-1">{language === 'ru' ? 'НАЗВАНИЕ' : 'NAME'}</label><Input value={assocName} onChange={e => setAssocName(e.target.value)} placeholder={t.namePlaceholder} className="bg-background/50 border-white/10 h-12" disabled={!canJoinNew} /></div>
                <div className="space-y-2"><label className="text-[10px] font-black uppercase text-muted-foreground ml-1">{language === 'ru' ? 'ОПИСАНИЕ' : 'DESCRIPTION'}</label><Textarea value={assocDesc} onChange={e => setAssocDesc(e.target.value)} placeholder={t.descPlaceholder} className="bg-background/50 border-white/10 min-h-[100px]" disabled={!canJoinNew} /></div>
                <div className="pt-4 text-center"><p className="text-[10px] font-black text-yellow-500 uppercase tracking-widest mb-4">{t.costLabel}</p><Button className="w-full h-14 hero-gradient font-black text-xs tracking-widest shadow-xl" onClick={handleCreateAssoc} disabled={isProcessing || assocName.trim().length < 3 || !canJoinNew}>{isProcessing ? <Loader2 className="w-5 h-5 animate-spin" /> : t.confirmCreate}</Button></div>
              </CardContent>
            </Card>
          </div>
        );

      case 'my_assoc':
        if (currentAssocId && !myAssoc) {
          return <div className="py-20 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" /><p className="text-[10px] uppercase font-bold text-muted-foreground mt-4">Retrieving Alliance Intelligence...</p></div>;
        }
        if (!myAssoc) return null;
        return renderAssocDetails(myAssoc, true);

      case 'roster': {
        if (!myAssoc) return null;
        if (rosterLoading) return <div className="py-16 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" /><p className="text-[9px] uppercase tracking-widest text-muted-foreground mt-3">{language === 'ru' ? 'Загружаем состав клубов...' : 'Loading club roster...'}</p></div>;
        if (rosterError) return <div className="py-16 text-center space-y-2"><AlertTriangle className="w-8 h-8 mx-auto text-destructive" /><p className="text-xs font-bold uppercase">{language === 'ru' ? 'Не удалось загрузить состав' : 'Could not load roster'}</p><p className="text-[10px] text-muted-foreground">{rosterError}</p></div>;
        return (
          <div className="space-y-4 pb-6">
            <Card className="glass-card border-primary/20 bg-primary/5">
              <CardContent className="p-4 flex items-center justify-between">
                <div><p className="text-[9px] uppercase tracking-widest text-muted-foreground">{language === 'ru' ? 'Клубов в ассоциации' : 'Clubs in association'}</p><p className="text-2xl font-black">{associationRoster.length}</p></div>
                <Users className="w-8 h-8 text-primary" />
              </CardContent>
            </Card>
            <div className="space-y-2">
              {associationRoster.map((club: any, index: number) => (
                <Card key={club.uid} className="glass-card border-white/5 bg-secondary/10">
                  <CardContent className="p-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-background flex items-center justify-center text-[10px] font-black text-muted-foreground">{index + 1}</div>
                      <div className="min-w-0"><p className="text-xs font-bold uppercase truncate">{club.clubName}</p><p className="text-[8px] text-muted-foreground truncate">{club.managerName} · {club.role === 'owner' ? (language === 'ru' ? 'Основатель' : 'Founder') : club.role === 'deputy' ? (language === 'ru' ? 'Заместитель' : 'Deputy') : (language === 'ru' ? 'Участник' : 'Member')}</p></div>
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0"><Badge variant="outline" className="text-[8px]">{club.licenseTier === 1 ? 'S-Tier' : club.licenseTier === 2 ? 'A-Tier' : club.licenseTier === 3 ? 'B-Tier' : 'Standard'}</Badge>{club.isVip && <Badge className="text-[7px] bg-yellow-500/15 text-yellow-400 border-yellow-500/30">VIP</Badge>}</div>
                  </CardContent>
                </Card>
              ))}
              {!associationRoster.length && <div className="py-12 text-center text-xs text-muted-foreground">{language === 'ru' ? 'Клубы пока не найдены' : 'No clubs found yet'}</div>}
            </div>
          </div>
        );
      }

      case 'cup':
        if (!myAssoc) return null;
        return (
          <div className="space-y-4 pb-6">
            <Card className="glass-card border-yellow-500/20 bg-yellow-500/5">
              <CardContent className="p-5 space-y-3">
                <div className="flex items-center gap-3"><Trophy className="w-7 h-7 text-yellow-400" /><div><h2 className="text-sm font-black uppercase">{language === 'ru' ? 'Кубок ассоциаций' : 'Association Cup'}</h2><p className="text-[9px] text-muted-foreground uppercase tracking-widest">{language === 'ru' ? 'Отдельный межсезонный турнир' : 'Separate cross-season tournament'}</p></div></div>
                <p className="text-xs text-muted-foreground">{language === 'ru' ? 'Ассоциация автоматически получает право участия при наличии 45 доступных клубов. Для каждого раунда лидер выбирает пять клубов.' : 'An association qualifies automatically when it has 45 available clubs. The leader selects five clubs for each round.'}</p>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-lg bg-background/50 p-3"><p className="text-xl font-black">9</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Раундов' : 'Rounds'}</p></div>
                  <div className="rounded-lg bg-background/50 p-3"><p className="text-xl font-black">5 × 5</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Клубных пар за раунд' : 'Club pairings per round'}</p></div>
                  <div className="rounded-lg bg-background/50 p-3"><p className="text-xl font-black">BO3</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Формат каждой пары' : 'Each club matchup'}</p></div>
                  <div className="rounded-lg bg-background/50 p-3"><p className="text-xl font-black">45</p><p className="text-[8px] uppercase text-muted-foreground">{language === 'ru' ? 'Уникальных клубов на турнир' : 'Unique clubs per tournament'}</p></div>
                </div>
                <div className="rounded-lg border border-white/5 p-3 space-y-2">
                  <p className="text-[9px] font-black uppercase tracking-widest">{language === 'ru' ? 'Время раундов' : 'Round schedule'}</p>
                  <div className="grid grid-cols-3 gap-2 text-[10px] font-mono">{['07:30','09:30','11:30','13:30','15:30','17:30','19:30','21:30','23:30'].map((time, index) => <div key={time} className="rounded bg-background/50 p-2 text-center"><span className="text-muted-foreground">R{index + 1}</span><br />{time}</div>)}</div>
                </div>
                <div className="flex items-start gap-2 text-[10px] text-muted-foreground"><Info className="w-4 h-4 shrink-0 mt-0.5" /><p>{language === 'ru' ? 'Пятёрки клубов не повторяются в следующих раундах. Если лидер не выставит состав, клубные матчи раунда будут засчитаны как технические поражения. Управление составом будет доступно только лидеру ассоциации.' : 'Clubs cannot be reused in later rounds. If the leader submits no lineup, the round is forfeited. Only the association leader will manage the lineup.'}</p></div>
                <Badge variant="outline" className="text-[8px] uppercase border-yellow-500/30 text-yellow-400">{language === 'ru' ? 'Подготовка турнирного модуля' : 'Tournament module in preparation'}</Badge>
              </CardContent>
            </Card>
          </div>
        );

      case 'requests':
        if (!canManage || !myAssoc) return null;
        return (
          <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 pb-6">
            {getAssocRequests(myAssoc).length > 0 ? getAssocRequests(myAssoc).map((req: any) => (
              <Card key={req.uid} className="glass-card border-orange-500/20 bg-orange-500/5">
                <CardContent className="p-4 flex items-center justify-between">
                   <div className="flex items-center gap-3"><div className="w-10 h-10 rounded-full bg-background flex items-center justify-center border border-orange-500/30"><UserPlus className="w-5 h-5 text-orange-400" /></div><span className="text-sm font-bold uppercase">{req.name}</span></div>
                   <div className="flex gap-2">
                     <Button size="icon" className="h-8 w-8 bg-green-600" onClick={() => handleProcessRequest(req, true)} disabled={isProcessing}><Check className="w-4 h-4" /></Button>
                     <Button size="icon" variant="destructive" className="h-8 w-8" onClick={() => handleProcessRequest(req, false)} disabled={isProcessing}><X className="w-4 h-4" /></Button>
                   </div>
                </CardContent>
              </Card>
            )) : <div className="py-20 text-center opacity-30 text-xs font-bold uppercase tracking-widest">No pending applications.</div>}
          </div>
        );

      case 'history':
        if (historyLoading) {
          return <div className="py-20 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" /><p className="text-[10px] uppercase font-bold text-muted-foreground mt-4">{language === 'ru' ? 'Загружаем архив турниров...' : 'Loading tournament archive...'}</p></div>;
        }
        if (historyError) {
          const noAssociation = historyError === 'NO_ASSOCIATION';
          return <div className="py-16 px-6 text-center space-y-3"><History className="w-10 h-10 mx-auto text-muted-foreground" /><h3 className="text-sm font-black uppercase">{noAssociation ? (language === 'ru' ? 'Сначала вступите в ассоциацию' : 'Join an association first') : (language === 'ru' ? 'Архив пока недоступен' : 'Archive unavailable')}</h3><p className="text-xs text-muted-foreground">{noAssociation ? (language === 'ru' ? 'История турниров доступна участникам ассоциации.' : 'Tournament history is available to association members.') : historyError}</p></div>;
        }
        return <div className="space-y-4 pb-6">
          {tournamentHistory.length ? tournamentHistory.map((tournament) => {
            const matches = Array.isArray(tournament.matches) ? tournament.matches : [];
            const finished = matches.filter((match: any) => match.status === 'finished');
            return <Card key={tournament.id} className="glass-card border-white/5 bg-secondary/10"><CardContent className="p-4 space-y-3">
              <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h3 className="text-xs font-black uppercase truncate">{tournament.name}</h3><p className="text-[8px] text-muted-foreground uppercase mt-1">{tournament.ruleId || 'Association tournament'} · {tournament.participants.length} {language === 'ru' ? 'участников' : 'participants'}</p></div><Badge variant="outline" className="text-[8px] uppercase shrink-0">{tournament.status}</Badge></div>
              <div className="grid grid-cols-3 gap-2 text-center"><div className="rounded-lg bg-background/40 p-2"><p className="text-lg font-black">{tournament.round || '—'}</p><p className="text-[7px] text-muted-foreground uppercase">{language === 'ru' ? 'Раунд' : 'Round'}</p></div><div className="rounded-lg bg-background/40 p-2"><p className="text-lg font-black">{matches.length}</p><p className="text-[7px] text-muted-foreground uppercase">{language === 'ru' ? 'Матчи' : 'Matches'}</p></div><div className="rounded-lg bg-background/40 p-2"><p className="text-lg font-black text-green-400">{finished.length}</p><p className="text-[7px] text-muted-foreground uppercase">{language === 'ru' ? 'Завершено' : 'Finished'}</p></div></div>
              {matches.length > 0 && <div className="space-y-2 border-t border-white/5 pt-3"><p className="text-[8px] font-black uppercase tracking-widest text-muted-foreground">{language === 'ru' ? 'Журнал матчей' : 'Match log'}</p>{[...matches].sort((a: any, b: any) => b.round - a.round).slice(0, 12).map((match: any) => <div key={match.id} className="flex items-center justify-between gap-2 text-[9px]"><span className="text-muted-foreground shrink-0">R{match.round || '—'}</span><span className="truncate flex-1">{match.homeId ? match.homeId.slice(0, 8) : '—'} vs {match.awayId ? match.awayId.slice(0, 8) : '—'}</span><span className={match.status === 'finished' ? 'text-green-400 font-bold' : 'text-muted-foreground'}>{match.status === 'finished' ? String(match.winnerPoints) + '-' + String(match.loserPoints) : match.status}</span></div>)}</div>}
              <p className="text-[8px] text-muted-foreground">{tournament.startedAt ? new Date(tournament.startedAt).toLocaleString() : tournament.createdAt ? new Date(tournament.createdAt).toLocaleString() : ''}</p>
            </CardContent></Card>;
          }) : <div className="py-20 text-center opacity-40 text-xs font-bold uppercase tracking-widest">{language === 'ru' ? 'Турниров пока нет' : 'No tournaments yet'}</div>}
        </div>;
      case 'news':
        if (currentAssocId && !myAssoc) {
          return <div className="py-20 text-center"><Loader2 className="w-8 h-8 animate-spin mx-auto text-primary" /><p className="text-[10px] uppercase font-bold text-muted-foreground mt-4">Decrypting News Feed...</p></div>;
        }
        return (
          <div className="space-y-3 animate-in fade-in slide-in-from-bottom-2 duration-500 pb-6">
            {myAssoc?.news && myAssoc.news.length > 0 ? [...myAssoc.news].reverse().map((n: AssocNews, i: number) => {
              const config = {
                join: { icon: UserPlus, color: "text-green-400", text: language === 'ru' ? 'вступил в альянс' : 'joined alliance' },
                leave: { icon: LogOut, color: "text-red-400", text: language === 'ru' ? 'покинул альянс' : 'left alliance' },
                kick: { icon: UserMinus, color: "text-destructive", text: language === 'ru' ? 'исключен из альянса' : 'kicked from alliance' },
                appoint_deputy: { icon: Crown, color: "text-yellow-500", text: language === 'ru' ? 'назначен заместителем' : 'appointed as deputy' },
                remove_deputy: { icon: ShieldX, color: "text-orange-400", text: language === 'ru' ? 'снят с должности заместителя' : 'removed from deputy position' },
              }[n.type] || { icon: Info, color: "text-blue-400", text: 'event' };
              return (
                <Card key={i} className="glass-card border-white/5 bg-secondary/10">
                  <CardContent className="p-4 flex items-center gap-4">
                    <div className={cn("p-2 rounded-lg bg-secondary/50", config.color)}><config.icon className="w-4 h-4" /></div>
                    <div className="flex-1 min-w-0"><p className="text-xs font-bold uppercase truncate"><span className="text-white">{n.userName}</span> {config.text}</p><p className="text-[8px] text-muted-foreground font-mono uppercase mt-1">{new Date(n.timestamp).toLocaleString()}</p></div>
                  </CardContent>
                </Card>
              );
            }) : <div className="py-20 text-center opacity-30 text-xs font-bold uppercase tracking-widest">No history detected.</div>}
          </div>
        );

      default: return null;
    }
  };

  if (activeTab === 'menu') {
    const hasAssoc = !!currentAssocId;
    const menuItems = [
      ...(hasAssoc ? [
        { id: 'my_assoc', ...t.tabs.my_assoc },
        { id: 'roster', ...t.tabs.roster },
        { id: 'cup', ...t.tabs.cup },
        { id: 'news', ...t.tabs.news }
      ] : [{ id: 'create', ...t.tabs.create }]),
      { id: 'all', ...t.tabs.all },
      ...(canManage ? [{ id: 'requests', ...t.tabs.requests, badge: getAssocRequests(myAssoc).length }] : []),
      { id: 'history', ...t.tabs.history },
      ...(isOwner ? [{ id: 'disband', label: t.disband, desc: t.disbandDesc, icon: ShieldX, color: "text-red-500" }] : [])
    ];

    return (
      <div className="max-w-md mx-auto px-4 pt-8 pb-4">
        <header className="mb-8 flex items-center gap-4">
          <Link href="/"><Button variant="ghost" size="icon" className="rounded-full"><ChevronLeft className="w-6 h-6" /></Button></Link>
          <div><h1 className="text-2xl font-headline font-bold uppercase tracking-tighter flex items-center gap-2"><Shield className="w-6 h-6 text-primary" /> {t.title}</h1><p className="text-muted-foreground text-[10px] uppercase tracking-widest">{t.subtitle}</p></div>
        </header>

        <div className="space-y-2">
          {menuItems.map((item) => (
            <Card key={item.id} className="glass-card border-white/5 hover:bg-white/5 transition-all cursor-pointer group" onClick={() => { if (item.id === 'disband') setShowDisbandDialog(true); else setActiveTab(item.id as AssocTab); }}>
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className={cn("p-2.5 rounded-xl bg-secondary/50", item.color)}><item.icon className="w-5 h-5" /></div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold uppercase group-hover:text-white transition-colors">{item.label}</h3>
                      {'badge' in item && Number(item.badge ?? 0) > 0 && <div className="w-4 h-4 rounded-full bg-primary flex items-center justify-center animate-pulse"><span className="text-[8px] font-black text-primary-foreground">{Number(item.badge ?? 0)}</span></div>}
                    </div>
                    <p className="text-[10px] text-muted-foreground leading-tight">{item.desc}</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-colors" />
              </CardContent>
            </Card>
          ))}
        </div>

        <Dialog open={showDisbandDialog} onOpenChange={setShowDisbandDialog}>
          <DialogContent className="max-w-xs bg-card border-white/10 p-6">
            <DialogHeader><div className="mx-auto w-16 h-16 rounded-full bg-red-500/10 flex items-center justify-center mb-4 border border-red-500/20"><ShieldX className="w-8 h-8 text-red-500 animate-pulse" /></div><DialogTitle className="text-center font-headline font-bold uppercase text-red-500">{t.disbandConfirmTitle}</DialogTitle><DialogDescription className="text-center text-xs text-muted-foreground mt-2">{t.disbandConfirmDesc}</DialogDescription></DialogHeader>
            <div className="flex flex-col gap-2 mt-6"><Button variant="destructive" className="h-12 font-black uppercase text-[10px]" onClick={handleDisbandAssoc} disabled={isProcessing}>{isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4 mr-2" />} {t.disbandBtn}</Button><Button variant="outline" className="h-12 font-bold uppercase text-[10px]" onClick={() => setShowDisbandDialog(false)} disabled={isProcessing}>{language === 'ru' ? 'ОТМЕНА' : 'CANCEL'}</Button></div>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  const isSelectedUserInMyAssoc = myAssoc?.members?.includes(selectedPlayer?.id);
  const isSelectedUserDeputy = selectedPlayer?.id === myAssoc?.deputyId;

  const dossierActions = [
    { label: t.appointDeputy, desc: t.appointDeputyDesc, icon: Crown, action: handleAppointDeputy, hidden: !isOwner || selectedPlayer?.id === user?.uid || isSelectedUserDeputy || !isSelectedUserInMyAssoc },
    { label: t.removeDeputy, desc: t.removeDeputyDesc, icon: ShieldX, action: handleRemoveDeputy, hidden: !isOwner || !isSelectedUserDeputy, color: 'text-red-400' },
    { label: t.kickPlayer, desc: t.kickDesc, icon: UserMinus, action: handleKick, hidden: !canManage || !isSelectedUserInMyAssoc || selectedPlayer?.id === user?.uid || (isDeputy && selectedPlayer?.id === myAssoc?.ownerId) || (isDeputy && isSelectedUserDeputy), color: 'text-destructive' },
    { label: language === 'ru' ? 'Личные сообщения' : 'Private Messages', desc: 'Direct encrypted transmission', icon: Mail, action: () => router.push(`/chats/private?uid=${selectedPlayer?.id}&name=${encodeURIComponent(selectedPlayer?.name || '')}`) },
    { label: language === 'ru' ? 'Страница игрока' : 'Player Page', desc: 'Detailed statistics', icon: User, disabled: true },
  ];

  return (
    <div className="max-w-md mx-auto px-4 pt-8 pb-4">
      <header className="mb-8 flex items-center gap-4">
        <Button variant="ghost" size="icon" className="rounded-full" onClick={() => { setViewingAssocId(null); setActiveTab('menu'); }}><ChevronLeft className="w-6 h-6" /></Button>
        <div><h1 className="text-xl font-headline font-bold uppercase">{(t.tabs as any)[activeTab]?.label || 'ALLIANCE'}</h1><p className="text-muted-foreground text-[10px] uppercase tracking-widest">{t.back}</p></div>
      </header>
      {renderContent()}
      <Dialog open={!!selectedPlayer} onOpenChange={() => setSelectedUser(null)}>
        <DialogContent className="max-w-md bg-background border-white/10 p-0 overflow-hidden">
          <DialogHeader className="p-6 bg-gradient-to-br from-primary/10 to-transparent border-b border-white/5"><div className="flex items-center gap-4"><div className="w-12 h-12 rounded-full bg-secondary/50 flex items-center justify-center border border-white/10"><User className="w-6 h-6 text-primary" /></div><div><DialogTitle className="text-xl font-headline font-bold uppercase tracking-tight text-primary">{selectedPlayer?.name}</DialogTitle><DialogDescription className="text-[10px] uppercase font-bold text-muted-foreground tracking-widest">{t.userMenuDesc} {selectedPlayer?.name}</DialogDescription></div></div></DialogHeader>
          <div className="p-4 space-y-2">{dossierActions.map((item, idx) => !item.hidden && (<Card key={idx} className={cn("glass-card border-white/5 transition-all", item.disabled ? "opacity-50 cursor-not-allowed" : "hover:bg-white/5 cursor-pointer")} onClick={() => !item.disabled && item.action && item.action()}><CardContent className="p-3 flex items-center justify-between"><div className="flex items-center gap-4"><div className="p-2 rounded-lg bg-secondary/50">{isProcessing && (idx < 3) ? <Loader2 className="w-5 h-5 animate-spin text-primary" /> : <item.icon className={cn("w-5 h-5", item.color || "text-primary")} />}</div><div><h3 className={cn("text-xs font-bold uppercase", item.color)}>{item.label}</h3><p className="text-[9px] text-muted-foreground leading-tight">{item.desc}</p></div></div>{!item.disabled && <ChevronRight className="w-4 h-4 text-muted-foreground" />}</CardContent></Card>))}</div>
          <div className="p-4 bg-secondary/20 border-t border-white/5"><Button variant="outline" className="w-full h-10 text-[10px] font-bold uppercase border-white/10" onClick={() => setSelectedUser(null)}>{language === 'ru' ? 'ЗАКРЫТЬ' : 'CLOSE'}</Button></div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
