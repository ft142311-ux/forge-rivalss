'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useUser } from '@/firebase';
import { useGameState } from '../lib/store';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { ChevronLeft, Heart, Bus, Ticket, Mic2, Users, Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { foundationFanAction } from '@/app/actions/foundation-advanced';
import { getFoundationFansAction } from '@/app/actions/foundation-management';
import { LoadingScreen } from '@/components/game/LoadingScreen';
import { Skeleton } from '@/components/ui/skeleton';

export default function FansPage() {
  const { user, isUserLoading } = useUser();
  const { language, isLoaded } = useGameState();
  const { toast } = useToast();
  const [busy, setBusy] = useState<string|null>(null);
  const [fans, setFans] = useState({ mood:50, communitySize:1000, attendanceLast3:[] as number[], attendance:0 });
  const [isFansLoading, setIsFansLoading] = useState(true);
  const [fansLoadedForUid, setFansLoadedForUid] = useState<string | null>(null);
  const [fanLoadError, setFanLoadError] = useState<string | null>(null);
  const [fanLoadAttempt, setFanLoadAttempt] = useState(0);

  useEffect(() => {
    if (!user) return;
    let active = true;
    setIsFansLoading(true);
    setFanLoadError(null);
    const loadFans = async () => {
      try {
        const result = await getFoundationFansAction(await user.getIdToken(true));
        if (!active) return;
        if (!result.success || !('fans' in result)) throw new Error('FAN_DATA_LOAD_FAILED');
        setFans(result.fans as any);
        setFansLoadedForUid(user.uid);
      } catch (error: any) {
        if (active) {
          const message = error?.message || 'FAN_DATA_LOAD_FAILED';
          setFanLoadError(message);
          toast({ title: message, variant: 'destructive' });
        }
      } finally {
        if (active) setIsFansLoading(false);
      }
    };
    void loadFans();
    return () => { active = false; };
  }, [user, toast, fanLoadAttempt]);

  if (isUserLoading || !isLoaded || !user) return <LoadingScreen />;
  if (isFansLoading || (fansLoadedForUid !== user.uid && !fanLoadError)) {
    return (
      <div className="max-w-md mx-auto px-4 pt-8 pb-32 space-y-5" aria-busy="true" aria-label="Загрузка данных фан-базы">
        <header className="mb-7 flex items-center gap-4">
          <Skeleton className="h-10 w-10 rounded-full" />
          <div className="flex-1 space-y-2"><Skeleton className="h-6 w-40" /><Skeleton className="h-3 w-56" /></div>
        </header>
        <section className="rounded-xl border border-white/5 p-5 space-y-4">
          <div className="flex justify-between"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-12" /></div>
          <Skeleton className="h-2 w-full rounded-full" />
          <div className="flex justify-between"><Skeleton className="h-3 w-28" /><Skeleton className="h-4 w-20" /></div>
          <div className="flex justify-between"><Skeleton className="h-3 w-36" /><Skeleton className="h-4 w-16" /></div>
        </section>
        <section className="space-y-2">
          {Array.from({ length: 4 }, (_, index) => <div key={index} className="rounded-xl border border-white/5 p-4 flex items-center gap-3"><Skeleton className="h-6 w-6 rounded-md" /><div className="flex-1 space-y-2"><Skeleton className="h-3 w-28" /><Skeleton className="h-2 w-40" /></div><Skeleton className="h-8 w-12 rounded-md" /></div>)}
        </section>
        <section className="space-y-2"><Skeleton className="h-3 w-48" /><div className="grid grid-cols-3 gap-2">{[0, 1, 2].map((item) => <Skeleton key={item} className="h-12 w-full rounded-lg" />)}</div></section>
      </div>
    );
  }
  if (fanLoadError) {
    return (
      <div className="max-w-md mx-auto px-4 pt-12 pb-32">
        <Card className="glass-card"><CardContent className="p-6 text-center space-y-4">
          <p className="text-sm font-bold">{language === 'ru' ? 'Не удалось загрузить данные фан-базы' : 'Could not load fan data'}</p>
          <p className="text-xs text-muted-foreground">{fanLoadError}</p>
          <Button onClick={() => setFanLoadAttempt((attempt) => attempt + 1)}>{language === 'ru' ? 'Повторить' : 'Retry'}</Button>
        </CardContent></Card>
      </div>
    );
  }
  const ru = language === 'ru';
  const actions = [
    ['fan_groups', ru?'Фан-группы':'Fan groups', ru?'Организовать группу из 1000 болельщиков':'Organize a 1,000-fan group', Users],
    ['free_entry', ru?'Свободный вход':'Free entry', ru?'Максимальная посещаемость ближайшего дома':'Guarantee maximum home attendance', Ticket],
    ['away_trip', ru?'Выезд болельщиков':'Away trip', ru?'Организовать поддержку на выезде':'Organize away support', Bus],
    ['autograph', ru?'Автограф-сессия':'Autograph session', ru?'Повысить настроение сообщества':'Increase fan mood', Mic2],
  ] as const;
  const run = async (action:string) => { if(busy)return; setBusy(action); try { const r=await foundationFanAction(await user.getIdToken(true), action as any); if ('error' in r) throw new Error(String(r.error || 'FAN_ACTION_FAILED')); if (!r.success || !('fans' in r)) throw new Error('FAN_ACTION_FAILED'); setFans(r.fans as any); toast({title:ru?'Акция выполнена':'Action completed'}); } catch(e:any){toast({title:e?.message||'Error',variant:'destructive'});} finally{setBusy(null);} };
  return <div className="max-w-md mx-auto px-4 pt-8 pb-32"><header className="mb-7 flex items-center gap-4"><Link href="/"><Button variant="ghost" size="icon"><ChevronLeft/></Button></Link><div><h1 className="text-2xl font-black uppercase flex items-center gap-2"><Heart className="text-pink-400"/>{ru?'ФАН-БАЗА':'FAN BASE'}</h1><p className="text-[10px] text-muted-foreground uppercase tracking-widest">{ru?'Настроение, размер сообщества и посещаемость':'Mood, community size and attendance'}</p></div></header>
    <Card className="glass-card mb-4"><CardContent className="p-5 space-y-4"><div className="flex justify-between"><span className="text-[10px] uppercase font-black">{ru?'Настроение':'Mood'}</span><b>{fans.mood}/100</b></div><Progress value={fans.mood}/><div className="flex justify-between"><span className="text-[10px] uppercase font-black">{ru?'Сообщество':'Community'}</span><b>{fans.communitySize.toLocaleString()}</b></div><div className="flex justify-between"><span className="text-[10px] uppercase font-black">{ru?'Последняя посещаемость':'Last attendance'}</span><b>{fans.attendance.toLocaleString()}</b></div></CardContent></Card>
    <div className="space-y-2">{actions.map(([id,title,desc,Icon])=><Card key={id} className="glass-card"><CardContent className="p-4 flex items-center gap-3"><Icon className="w-5 h-5 text-pink-400"/><div className="flex-1"><b className="text-xs uppercase">{title}</b><p className="text-[9px] text-muted-foreground">{desc}</p></div><Button size="sm" onClick={()=>run(id)} disabled={!!busy}>{busy===id?<Loader2 className="w-3 h-3 animate-spin"/>:'OK'}</Button></CardContent></Card>)}</div>
    <div className="mt-5"><h3 className="text-[10px] font-black uppercase mb-2">{ru?'Последние 3 официальных дома':'Last 3 official home games'}</h3><div className="grid grid-cols-3 gap-2">{fans.attendanceLast3.length?fans.attendanceLast3.map((x,i)=><div key={i} className="p-3 rounded-xl bg-secondary/30 text-center text-xs font-bold">{x.toLocaleString()}</div>):<div className="col-span-3 text-center text-[9px] text-muted-foreground p-5">—</div>}</div></div>
  </div>;
}
