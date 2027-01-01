import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');

test('cached profile absence waits for server confirmation and distinguishes authoritative deletion', () => {
  assert.doesNotMatch(source, /console\\.error\\('\[PLAYER SYNC\] profile document is missing'/);
  assert.match(source, /\[PLAYER SYNC\] cached profile absence; waiting for server confirmation/);
  assert.match(source, /console\\.warn\\('\[PLAYER SYNC\] server-confirmed profile document is missing'/);
});
