import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Firebase Emulator Suite binds only to the local machine', () => {
  const config = JSON.parse(readFileSync(new URL('../firebase.json', import.meta.url), 'utf8'));
  for (const service of ['auth', 'firestore', 'functions', 'ui']) {
    assert.equal(config.emulators?.[service]?.host, '127.0.0.1', `${service} emulator must not listen on public interfaces`);
  }
});
