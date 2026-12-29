import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));

test('default Firebase Emulator Suite binds only to the local machine', () => {
  const config = readJson('../firebase.json');
  for (const service of ['auth', 'firestore', 'functions', 'ui']) {
    assert.equal(config.emulators?.[service]?.host, '127.0.0.1', `${service} emulator must not listen on public interfaces by default`);
  }
});

test('LAN emulator exposure is explicit and isolated in its own config', () => {
  const config = readJson('../firebase.lan.json');
  for (const service of ['auth', 'firestore', 'functions', 'ui']) {
    assert.equal(config.emulators?.[service]?.host, '0.0.0.0', `${service} LAN emulator must bind to network interfaces`);
  }
});

test('LAN emulator script explicitly opts into the LAN config', () => {
  const packageJson = readJson('../package.json');
  assert.match(packageJson.scripts?.['emulators:lan'] || '', /--config\s+firebase\.lan\.json/);
});
