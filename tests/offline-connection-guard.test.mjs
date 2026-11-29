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
  assert.match(guard, /window\\.addEventListener\\('offline', handleOffline'\\)/);
  assert.match(guard, /window\\.addEventListener\\('online', handleOnline'\\)/);
  assert.match(guard, /const handleOnline = \\(\\) => \\{[\\s\\S]*?void retry\\(\\)/);
  assert.match(retryBlock(), /fetch\\('\\/\\?connection-check='/);
  assert.match(retryBlock(), /method: 'HEAD'/);
  assert.match(retryBlock(), /cache: 'no-store'/);
  assert.match(retryBlock(), /setOffline\\(!response\\.ok\\)/);
  assert.match(retryBlock(), /return response\\.ok/);
  assert.match(retryBlock(), /finally \\{\\s*if \\(sequence === checkSequenceRef\\.current\\) setChecking\\(false\\);\\s*\\}/);
});

test('offline events invalidate stale successful probes before they can hide the error screen', () => {
  const block = retryBlock();
  const staleResponseGuard = block.indexOf('if (sequence !== checkSequenceRef.current) return false;');
  const updateOfflineState = block.indexOf('setOffline(!response.ok)');
  assert.ok(staleResponseGuard >= 0, 'retry must reject stale responses');
  assert.ok(updateOfflineState > staleResponseGuard, 'stale response guard must run before state updates');
  const offlineHandlerStart = guard.indexOf('const handleOffline');
  const offlineHandlerEnd = guard.indexOf("window.addEventListener('offline'", offlineHandlerStart);
  const offlineHandler = guard.slice(offlineHandlerStart, offlineHandlerEnd);
  assert.match(offlineHandler, /checkSequenceRef\\.current \\+= 1/);
  assert.match(offlineHandler, /setOffline\\(true\\)/);
});

test('offline screen explains that server progress is preserved and offers accessible feedback', () => {
  assert.match(guard, /Ваш игровой прогресс на сервере не сбрасывается/);
  assert.match(guard, /role="alert"/);
  assert.match(guard, /aria-live="assertive"/);
  assert.match(guard, /ПОВТОРИТЬ ПОДКЛЮЧЕНИЕ/);
});

test('offline guard starts in a hydration-safe state and cleans up listeners', () => {
  assert.match(guard, /const \\[offline, setOffline\\] = useState\\(false\\)/);
  assert.match(guard, /window\\.removeEventListener\\('offline', handleOffline'\\)/);
  assert.match(guard, /window\\.removeEventListener\\('online', handleOnline'\\)/);
  assert.doesNotMatch(guard, /window\\.location\\.reload|router\\.refresh\\(/);
});
