import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const guard = readFileSync(new URL('../src/components/game/OfflineConnectionGuard.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8');

function retryBlock() {
  const start = guard.indexOf('const retry = useCallback');
  const end = guard.indexOf('  useEffect(() => {', start);
  assert.notEqual(start, -1, 'retry callback must exist');
  assert.notEqual(end, -1, 'retry callback must end before the effect');
  return guard.slice(start, end);
}

test('offline connection guard is mounted globally outside the game loading state', () => {
  assert.ok(layout.includes('import { OfflineConnectionGuard } from "@/components/game/OfflineConnectionGuard";'));
  assert.ok(layout.indexOf('<OfflineConnectionGuard />') < layout.indexOf('<FirebaseClientProvider>'));
});

test('offline screen responds to browser connectivity changes and supports a verified retry', () => {
  assert.ok(guard.includes("window.addEventListener('offline', handleOffline)"));
  assert.ok(guard.includes("window.addEventListener('online', handleOnline)"));
  assert.ok(guard.includes('const handleOnline = () => {'));
  assert.ok(guard.includes('void retry()'));

  const retry = retryBlock();
  assert.ok(retry.includes("fetch('/?connection-check=' + Date.now(),"));
  assert.ok(retry.includes("method: 'HEAD'"));
  assert.ok(retry.includes("cache: 'no-store'"));
  assert.ok(retry.includes('if (sequence !== checkSequenceRef.current) return false;'));
  assert.ok(retry.includes('setOffline(!response.ok);'));
  assert.ok(retry.includes('return response.ok;'));
  assert.ok(retry.includes('if (sequence === checkSequenceRef.current) setChecking(false);'));
});

test('offline events invalidate stale successful probes before they can hide the error screen', () => {
  const retry = retryBlock();
  const staleResponseGuard = retry.indexOf('if (sequence !== checkSequenceRef.current) return false;');
  const updateOfflineState = retry.indexOf('setOffline(!response.ok);');
  assert.ok(staleResponseGuard >= 0, 'retry must reject stale responses');
  assert.ok(updateOfflineState > staleResponseGuard, 'stale response guard must run before state updates');

  const offlineHandlerStart = guard.indexOf('const handleOffline = () => {');
  const offlineHandlerEnd = guard.indexOf("window.addEventListener('offline', handleOffline)", offlineHandlerStart);
  const offlineHandler = guard.slice(offlineHandlerStart, offlineHandlerEnd);
  assert.ok(offlineHandler.includes('checkSequenceRef.current += 1;'));
  assert.ok(offlineHandler.includes('setOffline(true);'));
});

test('offline screen explains that server progress is preserved and offers accessible feedback', () => {
  assert.ok(guard.includes('Ваш игровой прогресс на сервере не сбрасывается'));
  assert.ok(guard.includes('role="alert"'));
  assert.ok(guard.includes('aria-live="assertive"'));
  assert.ok(guard.includes('ПОВТОРИТЬ ПОДКЛЮЧЕНИЕ'));
});

test('offline guard starts in a hydration-safe state and cleans up listeners', () => {
  assert.ok(guard.includes('const [offline, setOffline] = useState(false)'));
  assert.ok(guard.includes("window.removeEventListener('offline', handleOffline)"));
  assert.ok(guard.includes("window.removeEventListener('online', handleOnline)"));
  assert.equal(guard.includes('window.location.reload'), false);
  assert.equal(guard.includes('router.refresh('), false);
});
