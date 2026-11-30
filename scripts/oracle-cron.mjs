const baseUrl = (process.env.APP_BASE_URL || 'http://app:3000').replace(/\/$/, '');
const secret = process.env.CRON_SECRET || '';
if (!secret || secret.length < 32) throw new Error('CRON_SECRET must contain at least 32 characters');
async function invoke(path) {
  const response = await fetch(baseUrl + path, {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' },
    signal: AbortSignal.timeout(290_000),
  });
  const body = await response.text();
  console.log(new Date().toISOString(), path, response.status, body.slice(0, 1200));
  if (!response.ok) throw new Error('Cron endpoint failed: ' + path + ' (' + response.status + ')');
}
let lastDailyRun = '';
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    await invoke('/api/cron/season-orchestrator');
    await invoke('/api/cron/market-expiry');
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date());
    const value = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const day = value.year + '-' + value.month + '-' + value.day;
    if (value.hour === '00' && Number(value.minute) < 5 && lastDailyRun !== day) {
      await invoke('/api/cron/daily-settlement');
      lastDailyRun = day;
    }
  } catch (error) {
    console.error('[ORACLE SCHEDULER]', error instanceof Error ? error.message : error);
  } finally { running = false; }
}
console.log('[ORACLE SCHEDULER] Lifecycle and market sweeps every 5 minutes; daily settlement at 00:00 Europe/Moscow.');
await tick();
setInterval(tick, 5 * 60 * 1000);
