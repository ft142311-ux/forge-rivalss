'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { WifiOff, RefreshCw, ShieldCheck } from 'lucide-react';

type Copy = {
  title: string;
  description: string;
  hint: string;
  retry: string;
  checking: string;
  offline: string;
  secure: string;
};

const RU: Copy = {
  title: 'СОЕДИНЕНИЕ ПОТЕРЯНО',
  description: 'Не удалось связаться с игровым сервером, потому что устройство не подключено к интернету.',
  hint: 'Проверьте Wi-Fi или мобильную сеть. Мы автоматически вернём вас в игру, когда соединение восстановится.',
  retry: 'ПОВТОРИТЬ ПОДКЛЮЧЕНИЕ',
  checking: 'ПРОВЕРЯЕМ СОЕДИНЕНИЕ…',
  offline: 'НЕТ ПОДКЛЮЧЕНИЯ',
  secure: 'Ваш игровой прогресс на сервере не сбрасывается.',
};

const EN: Copy = {
  title: 'CONNECTION LOST',
  description: 'Your device is currently offline, so Forge-Rivals cannot reach the game server.',
  hint: 'Check your Wi-Fi or mobile network. We will return you to the game automatically when the connection is restored.',
  retry: 'RETRY CONNECTION',
  checking: 'CHECKING CONNECTION…',
  offline: 'OFFLINE',
  secure: 'Your saved game progress is not reset.',
};

export function OfflineConnectionGuard() {
  const [offline, setOffline] = useState(false);
  const [checking, setChecking] = useState(false);
  const [language, setLanguage] = useState<'ru' | 'en'>('ru');

  const checkSequenceRef = useRef(0);

  const retry = useCallback(async () => {
    const sequence = ++checkSequenceRef.current;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setOffline(true);
      setChecking(false);
      return false;
    }

    setChecking(true);
    try {
      const response = await fetch('/?connection-check=' + Date.now(), {
        method: 'HEAD',
        cache: 'no-store',
      });
      if (sequence !== checkSequenceRef.current) return false;
      setOffline(!response.ok);
      return response.ok;
    } catch {
      if (sequence === checkSequenceRef.current) setOffline(true);
      return false;
    } finally {
      if (sequence === checkSequenceRef.current) setChecking(false);
    }
  }, []);

  useEffect(() => {
    setLanguage(navigator.language.toLowerCase().startsWith('ru') ? 'ru' : 'en');
    setOffline(navigator.onLine === false);
    const handleOffline = () => {
      // Invalidate any in-flight successful probe so it cannot hide the offline screen.
      checkSequenceRef.current += 1;
      setChecking(false);
      setOffline(true);
    };
    const handleOnline = () => {
      // Browser connectivity is only a hint; verify the app server before resuming.
      void retry();
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [retry]);

  if (!offline) return null;
  const t = language === 'ru' ? RU : EN;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="fixed inset-0 z-[10000] flex min-h-[100dvh] items-center justify-center overflow-y-auto bg-[#050a12] px-5 py-10 text-white"
    >
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute left-1/2 top-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-cyan-500/10 blur-[100px]" />
        <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-300/40 to-transparent" />
      </div>

      <section className="relative w-full max-w-md text-center">
        <div className="mx-auto mb-8 flex h-24 w-24 items-center justify-center rounded-[28px] border border-rose-300/20 bg-rose-400/[0.07] shadow-[0_0_70px_rgba(244,63,94,.12)]">
          <WifiOff className="h-11 w-11 text-rose-300" strokeWidth={1.6} />
        </div>
        <p className="mb-3 text-[10px] font-black uppercase tracking-[.35em] text-cyan-200/70">FORGE RIVALS</p>
        <h1 className="text-2xl font-black uppercase tracking-tight sm:text-3xl">{t.title}</h1>
        <p className="mx-auto mt-4 max-w-sm text-sm leading-6 text-slate-300">{t.description}</p>
        <div className="mt-7 rounded-2xl border border-white/10 bg-white/[0.035] p-4 text-left">
          <div className="flex items-center gap-2 text-[10px] font-black uppercase tracking-[.18em] text-rose-200">
            <span className="h-2 w-2 rounded-full bg-rose-400 shadow-[0_0_12px_rgba(251,113,133,.8)]" />
            {t.offline}
          </div>
          <p className="mt-3 text-xs leading-5 text-slate-400">{t.hint}</p>
        </div>
        <button
          type="button"
          onClick={retry}
          disabled={checking}
          className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-300 to-teal-400 px-5 py-3 text-xs font-black tracking-[.12em] text-[#031018] shadow-[0_8px_28px_rgba(20,220,200,.2)] transition hover:brightness-110 disabled:cursor-wait disabled:opacity-70"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
          {checking ? t.checking : t.retry}
        </button>
        <div className="mt-5 flex items-center justify-center gap-2 text-[10px] text-slate-500">
          <ShieldCheck className="h-4 w-4 text-emerald-400/80" />
          {t.secure}
        </div>
      </section>
    </div>
  );
}
