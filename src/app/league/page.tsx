'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { CalendarDays, ChevronLeft, ChevronRight, Medal, Shield, Trophy } from 'lucide-react';
import { useUser } from '@/firebase';
import { useGameState } from '../lib/store';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { LoadingScreen } from '@/components/game/LoadingScreen';

export default function LeaguePage() {
  const router = useRouter();
  const { user, isUserLoading } = useUser();
  const { language, isLoaded } = useGameState();
  const ru = language === 'ru';

  useEffect(() => {
    if (!isUserLoading && !user) router.push('/auth/login');
  }, [isUserLoading, router, user]);

  if (isUserLoading || !isLoaded || !user) return <LoadingScreen />;

  const menu = [
    { label: ru ? 'Таблица лиги' : 'League standings', desc: ru ? 'Положение клубов в своей группе' : 'Club positions in your group', href: '/league/standings', icon: Shield, color: 'text-primary' },
    { label: ru ? 'Матчи чемпионата' : 'League matches', desc: ru ? 'Расписание, туры и результаты' : 'Schedule, rounds and results', href: '/league/matches', icon: Trophy, color: 'text-cyan-300' },
    { label: ru ? 'Календарь лиги' : 'League calendar', desc: ru ? 'Ближайшие события и матчи клуба' : 'Upcoming club fixtures and events', href: '/league/calendar', icon: CalendarDays, color: 'text-accent' },
    { label: ru ? 'История сезонов' : 'Season history', desc: ru ? 'Итоговые таблицы и результаты прошлых сезонов' : 'Final standings and results from past seasons', href: '/seasons/history', icon: Medal, color: 'text-amber-300' },
    { label: ru ? 'Рейтинги и Кубок Пирамиды' : 'Rankings and Pyramid Cup', desc: ru ? 'Пирамида лиг и Кубок' : 'League pyramid and Cup', href: '/rankings', icon: Trophy, color: 'text-cyan-300' },
  ];

  return (
    <div className="max-w-md mx-auto px-4 pt-8 pb-24">
      <header className="mb-8 flex items-center gap-4">
        <Link href="/">
          <Button variant="ghost" size="icon" className="rounded-full bg-secondary/50 border border-white/5" aria-label={ru ? 'Назад' : 'Back'}>
            <ChevronLeft className="w-6 h-6" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-headline font-bold uppercase tracking-tighter flex items-center gap-2"><Shield className="w-6 h-6 text-primary" />{ru ? 'ЛИГА' : 'LEAGUE'}</h1>
          <p className="text-muted-foreground text-[10px] uppercase tracking-widest font-black opacity-50">{ru ? 'Центр чемпионата' : 'Championship hub'}</p>
        </div>
      </header>

      <nav aria-label={ru ? 'Разделы лиги' : 'League sections'} className="space-y-2">
        {menu.map((item) => (
          <Link key={item.href} href={item.href} className="block">
            <Card className="glass-card border-white/5 transition-all group overflow-hidden hover:bg-white/5 cursor-pointer">
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="p-2.5 rounded-xl bg-secondary/50 border border-white/5 group-hover:bg-primary/10 transition-colors shadow-inner">
                    <item.icon className={`w-5 h-5 ${item.color}`} />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold uppercase group-hover:text-white transition-colors">{item.label}</h2>
                    <p className="text-[10px] text-muted-foreground font-medium">{item.desc}</p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-all" />
              </CardContent>
            </Card>
          </Link>
        ))}
      </nav>
    </div>
  );
}
