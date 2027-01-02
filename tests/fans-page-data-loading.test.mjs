import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/fans/page.tsx', import.meta.url), 'utf8');

test('fan base loads persisted server-owned metrics before showing the page', () => {
  assert.match(source, /getFoundationFansAction\(await user\.getIdToken\(true\)\)/);
  assert.match(source, /setFans\(result\.fans as any\)/);
  assert.match(source, /const \[isFansLoading, setIsFansLoading\] = useState\(true\)/);
  assert.match(source, /if \(isFansLoading \|\| \(fansLoadedForUid !== user\.uid && !fanLoadError\)\)/);
  assert.match(source, /<Skeleton className=/);
  assert.match(source, /aria-busy="true"/);
  assert.match(source, /fansLoadedForUid !== user\.uid/);
  assert.match(source, /setFansLoadedForUid\(user\.uid\)/);
  assert.match(source, /setFanLoadError\(message\)/);
  assert.match(source, /setFanLoadAttempt\(\(attempt\) => attempt \+ 1\)/);
  assert.match(source, /return \(\) => \{ active = false; \}/);
});
