'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useFirebase } from '@/firebase';

type Role = 'carry' | 'mid' | 'offlane' | 'support' | 'hardSupport';
type Skills = Record<string, number>;
type ProPlayer = {
  id: string; realName?: string; nickname: string; country?: string; age?: number | null;
  role: Role; secondaryRoles?: Role[]; teamName?: string; photoUrl?: string;
  overallRating: number; overallRatingMode?: 'manual' | 'calculated'; skills: Skills;
  notes?: string; status?: 'active' | 'archived';
};

const ROLE_LABELS: Record<Role, string> = {
  carry: 'Carry', mid: 'Mid', offlane: 'Offlane', support: 'Support', hardSupport: 'Hard Support',
};
const SKILLS = [
  ['lastHitting', 'Добивание крипов'],
  ['mapAwareness', 'Чтение карты'],
  ['positioning', 'Позиционирование'],
  ['reflexes', 'Реакция'],
  ['manaManagement', 'Управление ресурсами'],
  ['objectiveControl', 'Контроль объектов'],
  ['communication', 'Коммуникация'],
  ['tiltResistance', 'Устойчивость к давлению'],
  ['versatility', 'Универсальность'],
  ['ganking', 'Ротации и ганги'],
] as const;
const emptySkills = (): Skills => Object.fromEntries(SKILLS.map(([key]) => [key, 50]));
const emptyForm = () => ({
  id: '', realName: '', nickname: '', country: '', age: '', role: 'mid' as Role,
  secondaryRoles: [] as Role[], teamName: '', photoUrl: '', overallRating: '',
  skills: emptySkills(), notes: '',
});

export default function ProPlayersAdminPage() {
  const { user, isUserLoading } = useFirebase();
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [players, setPlayers] = useState<ProPlayer[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  const request = useCallback(async (method: string, body?: unknown, id?: string) => {
    if (!user) throw new Error('Требуется вход в Beta.');
    const token = await user.getIdToken(true);
    const url = id && method === 'DELETE' ? `/api/admin/pro-players?id=${encodeURIComponent(id)}` : '/api/admin/pro-players';
    const response = await fetch(url, {
      method, cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json();
    if (!response.ok || data.success !== true) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }, [user]);

  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true); setError('');
    try {
      const data = await request('GET');
      setPlayers(Array.isArray(data.players) ? data.players : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось загрузить базу игроков.');
    } finally { setLoading(false); }
  }, [request, user]);

  useEffect(() => {
    let alive = true;
    if (!user) { setAdmin(false); return; }
    void user.getIdTokenResult(true).then((result) => {
      if (alive) setAdmin(result.claims.admin === true);
    }).catch(() => { if (alive) setAdmin(false); });
    return () => { alive = false; };
  }, [user]);

  useEffect(() => { if (admin === true) void refresh(); }, [admin, refresh]);

  const visiblePlayers = useMemo(() => players.filter((player) =>
    (showArchived || player.status !== 'archived') &&
    [player.nickname, player.realName, player.teamName, player.country].some((value) =>
      String(value || '').toLowerCase().includes(query.toLowerCase())
    )
  ), [players, query, showArchived]);

  const updateSkill = (key: string, value: number) => setForm((current) => ({
    ...current, skills: { ...current.skills, [key]: value },
  }));

  const startEdit = (player: ProPlayer) => setForm({
    ...emptyForm(), id: player.id, realName: player.realName || '', nickname: player.nickname,
    country: player.country || '', age: player.age == null ? '' : String(player.age),
    role: player.role, secondaryRoles: player.secondaryRoles || [], teamName: player.teamName || '',
    photoUrl: player.photoUrl || '', overallRating: player.overallRatingMode === 'manual' ? String(player.overallRating) : '',
    skills: { ...emptySkills(), ...(player.skills || {}) }, notes: player.notes || '',
  });

  const resetForm = () => setForm(emptyForm());

  const save = async (event: FormEvent) => {
    event.preventDefault(); setSaving(true); setError(''); setNotice('');
    try {
      const payload = {
        realName: form.realName, nickname: form.nickname, country: form.country, age: form.age,
        role: form.role, secondaryRoles: form.secondaryRoles, teamName: form.teamName,
        photoUrl: form.photoUrl, overallRating: form.overallRating, skills: form.skills, notes: form.notes,
      };
      if (form.id) await request('PATCH', { ...payload, id: form.id });
      else await request('POST', payload);
      setNotice(form.id ? 'Профиль обновлён.' : 'Профессиональный игрок добавлен в базу.');
      resetForm(); await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось сохранить профиль.'); }
    finally { setSaving(false); }
  };

  const archive = async (player: ProPlayer) => {
    if (!window.confirm(`Переместить ${player.nickname} в архив? Игровые данные не затрагиваются.`)) return;
    setError(''); setNotice('');
    try { await request('DELETE', undefined, player.id); setNotice(`${player.nickname} перемещён в архив.`); await refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось архивировать профиль.'); }
  };

  if (isUserLoading || (user && admin === null)) return <main className="min-h-screen bg-[#090b12] p-8 text-slate-200">Проверяю доступ администратора…</main>;

  return (
    <main className="min-h-screen bg-[#090b12] px-4 py-8 text-slate-100 md:px-8">
      <div className="mx-auto max-w-7xl">
        <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.22em] text-cyan-300">Forge Rivals · Beta administration</p>
            <h1 className="mt-2 text-3xl font-bold md:text-4xl">Профессиональные игроки</h1>
            <p className="mt-2 max-w-2xl text-sm text-slate-400">Ручная база киберспортсменов Dota 2, их фотографий и характеристик.</p>
          </div>
          <a href="/admin/match-settlement-diagnostics" className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800">Диагностика матчей</a>
        </header>

        {!user && <div className="rounded-xl border border-amber-800 bg-amber-950/30 p-4 text-amber-200">Войдите в Beta под администраторским аккаунтом.</div>}
        {user && admin === false && <div className="rounded-xl border border-red-900 bg-red-950/30 p-4 text-red-200">Доступ запрещён. Нужен подтверждённый Firebase admin claim.</div>}
        {error && <p role="alert" className="mb-4 rounded-lg border border-red-900 bg-red-950/40 p-3 text-sm text-red-200">{error}</p>}
        {notice && <p role="status" className="mb-4 rounded-lg border border-emerald-900 bg-emerald-950/30 p-3 text-sm text-emerald-200">{notice}</p>}

        {admin === true && (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,0.9fr)]">
            <section className="rounded-2xl border border-slate-800 bg-[#111622] p-5">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
                <div><h2 className="text-xl font-semibold">База игроков</h2><p className="mt-1 text-xs text-slate-500">{players.length} профилей · отдельная коллекция pro_players_v1</p></div>
                <button onClick={() => void refresh()} disabled={loading} className="rounded-lg border border-slate-700 px-3 py-2 text-sm hover:bg-slate-800 disabled:opacity-50">{loading ? 'Загрузка…' : 'Обновить'}</button>
              </div>
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Поиск по нику, имени, команде или стране" className="mb-3 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm outline-none focus:border-cyan-500" />
              <label className="mb-4 flex items-center gap-2 text-xs text-slate-400"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />Показывать архив</label>
              <div className="space-y-2">
                {visiblePlayers.map((player) => (
                  <article key={player.id} className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="h-16 w-14 shrink-0 overflow-hidden rounded-lg bg-slate-800">
                      {player.photoUrl ? <img src={player.photoUrl} alt={player.nickname} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-xl font-bold text-slate-500">{player.nickname.slice(0, 1).toUpperCase()}</div>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2"><p className="truncate font-semibold">{player.nickname}</p><span className="rounded bg-cyan-950 px-2 py-0.5 text-xs text-cyan-200">{player.overallRating} OVR</span>{player.status === 'archived' && <span className="text-xs text-amber-300">Архив</span>}</div>
                      <p className="mt-1 truncate text-xs text-slate-500">{player.realName || 'Имя не указано'} · {ROLE_LABELS[player.role]} · {player.teamName || 'Без команды'}</p>
                    </div>
                    <button onClick={() => startEdit(player)} className="rounded-lg border border-slate-700 px-3 py-2 text-xs hover:bg-slate-800">Изменить</button>
                    {player.status !== 'archived' && <button onClick={() => void archive(player)} className="rounded-lg border border-amber-900 px-3 py-2 text-xs text-amber-300 hover:bg-amber-950/40">В архив</button>}
                  </article>
                ))}
                {!loading && visiblePlayers.length === 0 && <p className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-500">Игроки не найдены. Можно добавить первого справа.</p>}
              </div>
            </section>

            <section className="rounded-2xl border border-slate-800 bg-[#111622] p-5">
              <div className="mb-5 flex items-center justify-between gap-3"><div><h2 className="text-xl font-semibold">{form.id ? 'Редактирование профиля' : 'Новый игрок'}</h2><p className="mt-1 text-xs text-slate-500">Все характеристики редактируются вручную</p></div>{form.id && <button onClick={resetForm} className="text-xs text-cyan-300 hover:text-cyan-200">Отменить</button>}</div>
              <form onSubmit={save} className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-slate-400">Игровой никнейм *<input required maxLength={40} value={form.nickname} onChange={(e) => setForm({...form,nickname:e.target.value})} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                  <label className="text-xs text-slate-400">Настоящее имя<input maxLength={80} value={form.realName} onChange={(e) => setForm({...form,realName:e.target.value})} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                  <label className="text-xs text-slate-400">Страна<input maxLength={56} value={form.country} onChange={(e) => setForm({...form,country:e.target.value})} placeholder="Например, Украина" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                  <label className="text-xs text-slate-400">Возраст<input type="number" min="13" max="70" value={form.age} onChange={(e) => setForm({...form,age:e.target.value})} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                  <label className="text-xs text-slate-400">Основная позиция<select value={form.role} onChange={(e) => setForm({...form,role:e.target.value as Role})} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white">{Object.entries(ROLE_LABELS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
                  <label className="text-xs text-slate-400">Команда<input maxLength={80} value={form.teamName} onChange={(e) => setForm({...form,teamName:e.target.value})} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                </div>
                <label className="block text-xs text-slate-400">Фото игрока (прямая ссылка HTTPS)<input type="url" value={form.photoUrl} onChange={(e) => setForm({...form,photoUrl:e.target.value})} placeholder="https://..." className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                {form.photoUrl && <div className="flex items-center gap-3"><img src={form.photoUrl} alt="Предпросмотр фото" className="h-20 w-16 rounded-lg object-cover" /><span className="text-xs text-slate-500">Предпросмотр фотографии</span></div>}
                <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                  <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">Характеристики</h3><span className="text-xs text-slate-500">0–100</span></div>
                  <div className="space-y-3">
                    {SKILLS.map(([key,label]) => <label key={key} className="grid grid-cols-[1fr_54px] items-center gap-3 text-xs text-slate-300"><span>{label}<input type="range" min="0" max="100" value={form.skills[key] ?? 50} onChange={(e) => updateSkill(key, Number(e.target.value))} className="mt-1 block w-full accent-cyan-400" /></span><input type="number" min="0" max="100" value={form.skills[key] ?? 50} onChange={(e) => updateSkill(key, Math.max(0, Math.min(100, Number(e.target.value))))} className="w-full rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-center text-sm text-white" /></label>)}
                  </div>
                </div>
                <label className="block text-xs text-slate-400">Общий рейтинг (необязательно, пустое поле = среднее характеристик)<input type="number" min="0" max="100" value={form.overallRating} onChange={(e) => setForm({...form,overallRating:e.target.value})} placeholder="Автоматический расчёт" className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                <label className="block text-xs text-slate-400">Заметки администратора<textarea maxLength={1000} rows={3} value={form.notes} onChange={(e) => setForm({...form,notes:e.target.value})} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white" /></label>
                <button type="submit" disabled={saving} className="w-full rounded-xl bg-cyan-400 px-4 py-3 font-bold text-slate-950 hover:bg-cyan-300 disabled:opacity-50">{saving ? 'Сохраняю…' : form.id ? 'Сохранить изменения' : 'Добавить игрока в базу'}</button>
              </form>
            </section>
          </div>
        )}
        <p className="mt-6 text-xs text-slate-600">Все записи находятся в отдельной коллекции pro_players_v1. Архивация не удаляет профиль и не затрагивает players_v14, составы, матчи или историю сезонов. Фото на первом этапе задаётся прямой ссылкой.</p>
      </div>
    </main>
  );
}
