'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ChevronLeft, Trophy } from 'lucide-react';
import { useUser } from '@/firebase';
import { useGameState } from '@/app/lib/store';
import { getSeasonHistoryDetailAction } from '@/app/actions/season-history-read';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { LoadingScreen } from '@/components/game/LoadingScreen';

export default function SeasonHistoryDetailPage() {
  const params = useParams<{ seasonNumber: string }>();
  const seasonNumber = Number(params.seasonNumber);
  const { user, isUserLoading } = useUser();
  const { language, isLoaded } = useGameState();
  const [archive, setArchive] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [group, setGroup] = useState('D1-G1');
  const [tour, setTour] = useState(0);
  const ru = language === 'ru';

  useEffect(() => {
    if (!user) return;
    let active = true;
    void (async () => {
      try {
        const result = await getSeasonHistoryDetailAction(await user.getIdToken(), seasonNumber);
        if (!result.success) throw new Error(result.error || 'SEASON_HISTORY_UNAVAILABLE');
        if (active) setArchive(result.archive);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'SEASON_HISTORY_UNAVAILABLE');
      }
    })();
    return () => { active = false; };
  }, [seasonNumber, user]);

  const groups = useMemo(() => Array.from({ length: 15 }, (_, index) => {
    const level = Math.floor(Math.log2(index + 1)) + 1;
    const firstAtLevel = 2 ** (level - 1) - 1;
    return `D${level}-G${index - firstAtLevel + 1}`;
  }), []);
  const rows = archive?.standings?.[group] || [];
  const matches = (archive?.matches || []).filter((match: any) =>
    `${match.level === 1 ? 'D1' : `D${match.level}`}-G${match.group}` === group &&
    (!tour || Number(match.tour) === tour)
  ).sort((left: any, right: any) => Number(left.tour) - Number(right.tour) || String(left.matchId).localeCompare(String(right.matchId)));

  if (isUserLoading || !isLoaded || !user || (!archive && !error)) return <LoadingScreen />;

  return (
    <div className="mx-auto max-w-3xl px-4 pt-8 pb-28">
      <header className="mb-6 flex items-center gap-4">
        <Link href="/seasons/history"><Button variant="ghost" size="icon" className="rounded-full" aria-label={ru ? 'К истории сезонов' : 'Back to season history'}><ChevronLeft className="h-6 w-6" /></Button></Link>
        <div><h1 className="text-2xl font-headline font-bold uppercase">{ru ? `СЕЗОН ${seasonNumber}` : `SEASON ${seasonNumber}`}</h1><p className="text-xs text-muted-foreground">{archive?.status === 'completed' ? (ru ? 'Архив итоговых результатов' : 'Final results archive') : (ru ? 'Запись о незавершённом сезоне' : 'Incomplete season record')}</p></div>
      </header>
      {error && <Card className="border-red-500/30"><CardContent className="p-4 text-sm text-red-300">{error}</CardContent></Card>}
      {archive && <>
        <Card className="mb-4"><CardContent className="flex items-center gap-3 p-4"><Trophy className="h-5 w-5 text-amber-300" /><span>{ru ? 'Матчи зафиксированы' : 'Recorded matches'}: {archive.finishedMatches}/{archive.expectedMatches}</span></CardContent></Card>
        {archive.status === 'recovered' ? (
          <Card><CardContent className="p-4 text-sm text-muted-foreground">{ru ? 'Итоговые результаты не создавались. Доступны только исходные места клубов.' : 'No final results were created. Only starting club placements are available.'}</CardContent></Card>
        ) : <>
          <div className="mb-4 grid grid-cols-2 gap-3">
            <label className="text-xs text-muted-foreground">{ru ? 'Группа' : 'Group'}<select className="mt-1 w-full rounded-md bg-background p-2 text-foreground" value={group} onChange={event => setGroup(event.target.value)}>{groups.map(value => <option key={value}>{value}</option>)}</select></label>
            <label className="text-xs text-muted-foreground">{ru ? 'Тур' : 'Round'}<select className="mt-1 w-full rounded-md bg-background p-2 text-foreground" value={tour} onChange={event => setTour(Number(event.target.value))}><option value={0}>{ru ? 'Все' : 'All'}</option>{Array.from({ length: 14 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}</select></label>
          </div>
          <Card className="mb-4"><CardContent className="overflow-x-auto p-3"><h2 className="mb-2 font-bold">{ru ? 'ИТОГОВАЯ ТАБЛИЦА' : 'FINAL STANDINGS'} · {group}</h2><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>№</th><th>{ru ? 'Клуб' : 'Club'}</th><th>И</th><th>В</th><th>Н</th><th>П</th><th>{ru ? 'Очки' : 'Pts'}</th></tr></thead><tbody>{rows.map((row: any) => <tr key={row.id} className="border-t border-white/5"><td className="py-2">{row.rank}</td><td>{row.name || row.id}</td><td>{row.matchesPlayed}</td><td>{row.wins}</td><td>{row.draws}</td><td>{row.losses}</td><td>{row.points}</td></tr>)}</tbody></table></CardContent></Card>
          <section className="space-y-2"><h2 className="font-bold">{ru ? 'РЕЗУЛЬТАТЫ МАТЧЕЙ' : 'MATCH RESULTS'} · {matches.length}</h2>{matches.map((match: any) => <Card key={match.matchId}><CardContent className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 p-3 text-xs"><span>{match.homeName}</span><strong>{match.score.home} : {match.score.away}</strong><span className="text-right">{match.awayName}</span><span className="col-span-3 text-[10px] text-muted-foreground">{ru ? 'Тур' : 'Round'} {match.tour} · {match.matchId} · {match.resolvedAt ? new Date(match.resolvedAt).toLocaleString(ru ? 'ru-RU' : 'en-US') : ''}</span></CardContent></Card>)}</section>
        </>}
      </>}
    </div>
  );
}
