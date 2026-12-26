import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

test('missing player profile during registration is logged as a pending state, not a console error', () => {
  assert.doesNotMatch(source, /console\.error\('\[PLAYER SYNC\] profile document is missing'/);
  assert.match(source, /\[PLAYER SYNC\] profile document is pending/);
});
