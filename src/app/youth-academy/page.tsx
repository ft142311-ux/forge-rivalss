
'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@/firebase';
import { useGameState } from '../lib/store';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { 
  Users, GraduationCap, Dumbbell, ShoppingCart,
  ChevronLeft, ChevronRight, Search, Radar
} from 'lucide-react';
import { cn } from '@/lib/utils';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { LoadingScreen } from '@/components/game/LoadingScreen';

export default function YouthAcademyHubPage() {
  const { user, isUserLoading } = useUser();
  const router = useRouter();
  const { language, isLoaded, scoutingCandidates, youthAcademyDepartureHistory } = useGameState();

  useEffect(() => {
    if (!isUserLoading && !user) {
      router.push('/auth/login');
    }
  }, [user, isUserLoading, router]);

  if (isUserLoading || !isLoaded || !user) {
    return <LoadingScreen />;
  }

  const translations = {
    en: {
      title: "YOUTH ACADEMY",
      subtitle: "Talent Development Hub",
      locked: "Locked",
      departuresTitle: "RECENT CAREER DEPARTURES",
      departuresDesc: "These youth players chose to leave competitive esports.",
      menu: [
        { label: 'Academy Squad', desc: 'Manage your current students', icon: Users, href: '/youth-academy/squad', active: true },
        { label: 'Scouting Terminal', desc: 'Find and recruit rising talents', icon: Radar, href: '/youth-academy/scouting', active: true, badge: scoutingCandidates?.length > 0 ? scoutingCandidates.length.toString() : null },
        { label: 'Youth Training', desc: 'Daily skill development for pupils', icon: Dumbbell, href: '/youth-academy/training', active: true },
        { label: 'Youth Transfers', desc: 'Market operations for rising stars', icon: ShoppingCart, href: '/youth-academy/transfers', active: true },
      ]
    },
    ru: {
      title: "ЮНОШЕСКАЯ АКАДЕМИЯ",
      subtitle: "Центр развития талантов",
      locked: "Закрыто",
      departuresTitle: "ПОСЛЕДНИЕ УХОДЫ ИЗ КАРЬЕРЫ",
      departuresDesc: "Эти юниоры решили завершить карьеру в киберспорте.",
      menu: [
        { label: 'Состав академии', desc: 'Ваши текущие ученики', icon: Users, href: '/youth-academy/squad', active: true },
        { label: 'Терминал скаутинга', desc: 'Поиск и набор новых талантов', icon: Radar, href: '/youth-academy/scouting', active: true, badge: scoutingCandidates?.length > 0 ? scoutingCandidates.length.toString() : null },
        { label: 'Тренировка юниоров', desc: 'Развитие навыков молодежи', icon: Dumbbell, href: '/youth-academy/training', active: true },
        { label: 'Трансферы юниоров', desc: 'Рынок будущих легенд', icon: ShoppingCart, href: '/youth-academy/transfers', active: true },
      ]
    }
  };

  const t = translations[language as keyof typeof translations] || translations.ru;

  return (
    <div className="max-w-md mx-auto px-4 pt-8 pb-20">
      <header className="mb-6 flex items-center gap-4">
        <Link href="/">
          <Button variant="ghost" size="icon" className="rounded-full">
            <ChevronLeft className="w-6 h-6" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-headline font-bold uppercase tracking-tighter flex items-center gap-2 text-primary">
            <GraduationCap className="w-6 h-6 text-primary" />
            {t.title}
          </h1>
          <p className="text-muted-foreground text-[10px] uppercase tracking-widest font-black opacity-50">{t.subtitle}</p>
        </div>
      </header>

      {Array.isArray(youthAcademyDepartureHistory) && youthAcademyDepartureHistory.length > 0 && (
        <Card className="mb-4 border-orange-500/20 bg-orange-500/5">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-black tracking-widest text-orange-300">{t.departuresTitle}</p>
                <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">{t.departuresDesc}</p>
              </div>
              <Badge variant="outline" className="border-orange-500/30 text-orange-300">{youthAcademyDepartureHistory.length}</Badge>
            </div>
            <div className="space-y-2">
              {youthAcademyDepartureHistory.slice(-3).reverse().map((departure) => (
                <div key={departure.id + ':' + departure.date} className="flex items-center justify-between gap-3 border-t border-white/5 pt-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-white">{departure.name}</p>
                    <p className="text-[9px] text-muted-foreground">{Number(departure.age || 0).toFixed(1)} {language === 'ru' ? 'лет' : 'yrs'}</p>
                  </div>
                  <p className="shrink-0 text-[9px] font-mono text-muted-foreground">
                    {new Date(departure.date + 'T00:00:00.000Z').toLocaleDateString(language === 'ru' ? 'ru-RU' : 'en-GB', { timeZone: 'UTC' })}
                  </p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
      <div className="space-y-2">
        {t.menu.map((item) => {
          const content = (
            <Card 
              className={cn(
                "glass-card border-white/5 transition-all group overflow-hidden",
                item.active ? "hover:bg-white/5 cursor-pointer" : "opacity-60"
              )}
            >
              <CardContent className="p-4 flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="p-2.5 rounded-xl bg-secondary/50 border border-white/5 group-hover:bg-primary/20 transition-colors shadow-inner">
                    <item.icon className={cn("w-5 h-5", item.active ? "text-primary" : "text-muted-foreground")} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-bold uppercase group-hover:text-white transition-colors">{item.label}</h3>
                      {item.badge && (
                        <Badge className="bg-primary text-primary-foreground text-[8px] font-black h-4 px-1.5 animate-pulse">
                          {item.badge}
                        </Badge>
                      )}
                    </div>
                    <p className="text-[10px] text-muted-foreground font-medium">{item.desc}</p>
                  </div>
                </div>
                {item.active ? (
                  <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-primary transition-all" />
                ) : (
                  <Badge variant="outline" className="text-[8px] uppercase">{t.locked}</Badge>
                )}
              </CardContent>
            </Card>
          );

          if (item.active && item.href) {
            return (
              <Link key={item.label} href={item.href} className="block">
                {content}
              </Link>
            );
          }

          return (
            <div key={item.label} className={cn("block", !item.active && "cursor-not-allowed")}>
              {content}
            </div>
          );
        })}
      </div>
    </div>
  );
}
