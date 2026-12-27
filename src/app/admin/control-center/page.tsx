'use client';

import { useCallback, useEffect, useState } from 'react';
import { useFirebase } from '@/firebase';

type Overview = {
  success?: boolean;
  error?: string;
  readOnly?: boolean;
  environment?: string;
  world?: {
    configExists?: boolean;
    season?: number;
    phase?: string;
    ready?: boolean;
    generation?: string;
    seasonStart?: unknown;
    stagingResetInProgress?: boolean;
    pyramidCupRequired?: boolean;
    pyramidCupReady?: boolean;
  };
  counts?: {
    tables?: number; expectedTables?: number;
    slots?: number; expectedSlots?: number;
    leagueMatches?: number; expectedMatches?: number;
    cupExists?: boolean; cupParticipants?: number; cupTotalMatches?: number;
  };
  readiness?: Record<string, boolean>;
  checkedAt?: string;
};

function StatusPill({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>{children}</span>;
}

function Metric({ label, value, expected, ready }: { label: string; value: number | string; expected?: number; ready?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <p className="text-xs text-slate-400">{label}</p>
      <div className="mt-2 flex items-end justify-between gap-2">
        <p className="text-2xl font-bold text-white tabular-nums">{value}{expected !== undefined && <span className="text-sm font-medium text-slate-500"> / {expected}</span>}</p>
        {ready !== undefined && <StatusPill ok={ready}>{ready ? 'OK' : 'Проверить'}</StatusPill>}
      </div>
    </div>
  );
}

export default function ControlCenterPage() {
  const { user, isUserLoading } = useFirebase();
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError('');
    try {
      const token = await user.getIdToken(true);
      const response = await fetch('/api/admin/control-center/overview', {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      const result = await response.json() as Overview;
      if (!response.ok || result.success !== true) throw new Error(result.error || `HTTP_${response.status}`);
      setData(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'CONTROL_CENTER_LOAD_FAILED');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    let active = true;
    const verify = async () => {
      if (!user) { if (active) setIsAdmin(false); return; }
      try {
        const token = await user.getIdTokenResult(true);
        if (active) setIsAdmin(token.claims.admin === true);
      } catch {
        if (active) setIsAdmin(null);
      }
    };
    void verify();
    return () => { active = false; };
  }, [user]);

  useEffect(() => {
    if (isAdmin === true) void refresh();
  }, [isAdmin, refresh]);

  if (isUserLoading || isAdmin === null) {
    return <main className="min-h-screen bg-slate-950 p-8 text-slate-200">Проверяю доступ администратора…</main>;
  }
  if (!user || isAdmin !== true) {
    return <main className="min-h-screen bg-slate-950 p-8 text-slate-200"><div className="mx-auto max-w-xl rounded-2xl border border-amber-900 bg-slate-900 p-6"><h1 className="text-xl font-bold">Доступ закрыт</h1><p className="mt-2 text-sm text-slate-400">Control Center доступен только авторизованным администраторам Forge Rivals Beta.</p></div></main>;
  }

  const world = data?.world;
  const counts = data?.counts;
  const readiness = data?.readiness || {};
  const allReady = Object.keys(readiness).length > 0 && Object.values(readiness).every(Boolean);

  return (
    <main className="min-h-screen bg-[#080b14] px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.24em] text-fuchsia-300">Forge Rivals · Beta Operations</p>
            <h1 className="mt-2 text-3xl font-black tracking-tight">Control Center</h1>
            <p className="mt-2 text-sm text-slate-400">Диспетчерская игрового мира. Сейчас все операции панели работают в режиме чтения.</p>
          </div>
          <button onClick={() => void refresh()} disabled={loading} className="rounded-xl border border-fuchsia-800 bg-fuchsia-950/40 px-4 py-2.5 text-sm font-semibold text-fuchsia-200 hover:bg-fuchsia-900/50 disabled:opacity-50">
            {loading ? 'Обновляю…' : 'Обновить состояние'}
          </button>
        </header>

        <section className="mt-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Окружение</p>
            <p className="mt-2 text-lg font-bold text-fuchsia-200">BETA PREVIEW</p>
            <p className="mt-1 text-xs text-slate-500">Production недоступен</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Активный сезон</p>
            <p className="mt-2 text-2xl font-bold">{world?.season ?? '—'}</p>
            <p className="mt-1 text-xs text-slate-500">{world?.phase || 'Состояние не загружено'}</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Игровой мир</p>
            <div className="mt-2"><StatusPill ok={world?.ready === true}>{world?.ready ? 'WORLD READY' : 'NOT READY'}</StatusPill></div>
            <p className="mt-2 text-xs text-slate-500">Поколение: {world?.generation || '—'}</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs text-slate-400">Проверка компонентов</p>
            <p className="mt-2 text-lg font-bold">{allReady ? 'Все проверки пройдены' : 'Есть что проверить'}</p>
            <p className="mt-1 text-xs text-slate-500">{data?.checkedAt ? new Date(data.checkedAt).toLocaleString() : 'Нет данных'}</p>
          </div>
        </section>

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-900 bg-red-950/40 p-4 text-sm text-red-200"><strong>Не удалось получить состояние:</strong> {error}</div>}

        <section className="mt-8">
          <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-bold">Здоровье игрового мира</h2><StatusPill ok={data?.readOnly === true}>READ ONLY</StatusPill></div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label="Таблицы лиги" value={counts?.tables ?? '—'} expected={counts?.expectedTables} ready={readiness.tables}/>
            <Metric label="Клубные места" value={counts?.slots ?? '—'} expected={counts?.expectedSlots} ready={readiness.slots}/>
            <Metric label="Матчи лиги" value={counts?.leagueMatches ?? '—'} expected={counts?.expectedMatches} ready={readiness.leagueMatches}/>
            <Metric label="Кубок Пирамиды" value={counts?.cupExists ? 'Создан' : 'Не найден'} ready={readiness.cup}/>
          </div>
          <div className="mt-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-sm text-slate-300">
            <div className="flex flex-wrap gap-x-6 gap-y-2"><span>Участники Кубка: <strong>{counts?.cupParticipants ?? '—'}</strong></span><span>Матчи Кубка: <strong>{counts?.cupTotalMatches ?? '—'}</strong></span><span>Сброс в процессе: <strong>{world?.stagingResetInProgress ? 'Да' : 'Нет'}</strong></span></div>
          </div>
        </section>

        <section className="mt-8 grid gap-3 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="flex items-center gap-3"><span className="rounded-lg bg-red-500/10 p-2 text-red-300">!</span><div><h2 className="font-bold">Ошибки и инциденты</h2><p className="text-xs text-slate-500">Следующий модуль: долговременный журнал ошибок</p></div></div>
            <p className="mt-4 text-sm leading-6 text-slate-400">Сюда будут поступать ошибки API, регистрации, Firebase, матчевого движка и сезонных процессов. Для каждого инцидента добавим request ID, этап, частоту и безопасную причину сбоя.</p>
            <StatusPill ok={false}>Сбор событий ещё не подключён</StatusPill>
          </div>
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5">
            <div className="flex items-center gap-3"><span className="rounded-lg bg-fuchsia-500/10 p-2 text-fuchsia-200">◷</span><div><h2 className="font-bold">Сезонный движок</h2><p className="text-xs text-slate-500">Только мониторинг на первом этапе</p></div></div>
            <p className="mt-4 text-sm leading-6 text-slate-400">Будем отображать расписание, следующий переход, статус Cron, пропущенные циклы и результаты последнего запуска. Кнопки изменения сезона появятся только после тестов безопасного восстановления.</p>
            <StatusPill ok={false}>Управляющие действия отключены</StatusPill>
          </div>
        </section>

        <footer className="mt-8 border-t border-slate-800 pt-4 text-xs text-slate-500">Защита: Firebase admin claim + серверная проверка + точная Beta Preview branch + проект forge-rivals-beta. Панель не выполняет запись, сброс или миграцию данных.</footer>
      </div>
    </main>
  );
}
