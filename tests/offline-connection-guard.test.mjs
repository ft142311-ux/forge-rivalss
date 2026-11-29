import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const guard = readFileSync(new URL('../src/components/game/OfflineConnectionGuard.tsx', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/app/layout.tsx', import.meta.url), 'utf8');

test('offline connection guard is mounted globally outside the game loading state', () => {
  assert.ok(layout.includes('import { OfflineConnectionGuard } from "@/components/game/OfflineConnectionGuard";'));
  assert.ok(layout.indexOf('<OfflineConnectionGuard />') < layout.indexOf('<FirebaseClientProvider>'));
});

test('offline screen responds to browser connectivity changes and supports a real retry', () => {
  assert.match(guard, /window\.addEventListener\('offline', handleOffline\)/);
  assert.match(guard, /window\.addEventListener\('online', handleOnline\)/);
  assert.match(guard, /const handleOnline = \(\) => \{[\s\S]*?void retry\(\)/);
  assert.match(guard, /setOffline\(!response\.ok\)/);
  assert.match(guard, /checkSequenceRef\.current \+= 1/);
  assert.match(guard, /fetch\('\/\?connection-check='/);
  assert.match(guard, /if \(response\.ok\)/);
  assert.match(guard, /finally \{\s*setChecking\(false\);/);
});

test('offline screen explains that server progress is preserved and offers accessible feedback', () => {
  assert.match(guard, /Ваш игровой прогресс на сервере не сбрасывается/);
  assert.match(guard, /role="alert"/);
  assert.match(guard, /aria-live="assertive"/);
  assert.match(guard, /ПОВТОРИТЬ ПОДКЛЮЧЕНИЕ/);
});

test('offline guard starts in a hydration-safe state and cleans up listeners', () => {
  assert.match(guard, /const \[offline, setOffline\] = useState\(false\)/);
  assert.match(guard, /window\.removeEventListener\('offline', handleOffline\)/);
  assert.match(guard, /window\.removeEventListener\('online', handleOnline\)/);
  assert.doesNotMatch(guard, /window\.location\.reload|router\.refresh\(/);
});
