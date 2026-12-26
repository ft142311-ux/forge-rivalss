import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

test('player profile listener does not resubscribe when only the UI language changes', () => {
  const effect = source.match(/const unsubscribe = onSnapshot\(playerRef[\s\S]*?\n  \}, \[user\?\.uid, state\.isLoaded, ([^\]]+)\]\);/);
  assert.ok(effect, 'profile listener effect should be present');
  assert.doesNotMatch(effect[1], /state\.language/);
});
