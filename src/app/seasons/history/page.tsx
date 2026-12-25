'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Archive, ChevronLeft, ChevronRight, Trophy } from 'lucide-react';
import { useUser } from '@/firebase';
import { useGameState } from '@/app/lib/store';
import { getSeasonHistoryPageAction } from '@/app/actions/season-history-read';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { LoadingScreen } from '@/components/game/LoadingScreen';

type ArchiveSummary = {
  seasonNumber: number;
  status: 'completed' | 'recovered';
  completedAt: string | null;
  expectedMatches: number;
  finishedMatches: number;
  groupCount: number;
  teamCount: number;
  champion: { id?: string; name?: string } | null;
};

export default function SeasonHistoryPage() {
  const { user, isUserLoading } = useUser();
  const { language, isLoaded } = useGameState();
  const [archives, setArchives] = useState<ArchiveSummary[]>([]);
  const [nextBeforeSeason, setNextBeforeSeason] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const ru = language === 'ru';

  const load = useCallback(async (before?: number | null, append = false) => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const result = await getSeasonHistoryPageAction(await user.getIdToken(), before);
      if (!result.success) throw new Error(result.error || 'SEASON_HISTORY_UNAVAILABLE');
      setArchives(current => append ? [...current, ...result.archives] : result.archives);
      setNextBeforeSeason(result.nextBeforeSeason);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'SEASON_HISTORY_UNAVAILABLE');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => { void load(); }, [load]);

  if (isUserLoading || !isLoaded || !user) return <LoadingScreen />;

  return (
    <div className="mx-auto max-w-2xl px-4 pt-8 pb-28">
      <header className="mb-6 flex items-center gap-4">
        <Link href="/league"><Button variant="ghost" size="icon" className="rounded-full" aria-label={ru ? 'Назад к лиге' : 'Back to league'}><ChevronLeft className="h-6 w-6" /></Button></Link>
        <div>
          <h1 className="text-2xl font-headline font-bold uppercase tracking-tight">{ru ? 'ИСТОРИЯ СЕЗОНОВ' : 'SEASON HISTORY'}</h1>
          <p className="text-xs text-muted-foreground">{ru ? 'Проверенные архивы завершённых сезонов' : 'Verified archives of completed seasons'}</p>
        </div>
      </header>

      {error && <Card className="mb-4 border-red-500/30"><CardContent className="p-4 text-sm text-red-300">{error}</CardContent></Card>}
      {loading && archives.length === 0 ? <LoadingScreen /> : archives.length === 0 ? (
        <Card><CardContent className="p-8 text-center text-muted-foreground"><Archive className="mx-auto mb-3 h-8 w-8" />{ru ? 'Проверенных архивов пока нет' : 'No verified season archives yet'}</CardContent></Card>
      ) : (
        <div className="space-y-3">
          {archives.map(archive => (
            <Link key={archive.seasonNumber} href={`/seasons/history/${archive.seasonNumber}`}>
              <Card className="mb-3 border-white/10 transition-colors hover:bg-white/5">
                <CardContent className="flex items-center justify-between gap-4 p-4">
                  <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10"><Trophy className="h-5 w-5 text-primary" /></div>
                    <div>
                      <h2 className="font-bold uppercase">{ru ? `Сезон ${archive.seasonNumber}` : `Season ${archive.seasonNumber}`}</h2>
                      <p className="text-xs text-muted-foreground">{archive.status === 'completed'
                        ? (archive.champion?.name || archive.champion?.id || (ru ? 'Чемпион не указан' : 'Champion unavailable'))
                        : (ru ? 'Сезон закрыт без полного итогового протокола' : 'Season closed without complete final results')}</p>
                      <p className="mt-1 text-[10px] text-muted-foreground">{archive.completedAt ? new Date(archive.completedAt).toLocaleDateString(ru ? 'ru-RU' : 'en-US') : ''}</p>
                    </div>
                  </div>
                  <span className="text-right text-xs text-muted-foreground">{archive.finishedMatches}/{archive.expectedMatches}<ChevronRight className="ml-auto mt-1 h-4 w-4" /></span>
                </CardContent>
              </Card>
            </Link>
          ))}
          {nextBeforeSeason && <Button variant="outline" className="w-full" disabled={loading} onClick={() => void load(nextBeforeSeason, true)}>{ru ? 'Показать ещё' : 'Load more'}</Button>}
        </div>
      )}
    </div>
  );
}
