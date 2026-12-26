import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveFirebaseEmulatorHost } from '../src/firebase/config-resolver.ts';

test('uses the computer LAN hostname when the game is opened from a phone', () => {
  assert.equal(resolveFirebaseEmulatorHost('192.168.1.25'), '192.168.1.25');
});

test('supports localhost for desktop-only local development', () => {
  assert.equal(resolveFirebaseEmulatorHost('localhost'), 'localhost');
});

test('normalizes a valid hostname', () => {
  assert.equal(resolveFirebaseEmulatorHost('DEV-PC.local'), 'dev-pc.local');
});

test('falls back to localhost for empty or unsafe host values', () => {
  for (const value of ['', undefined, 'http://192.168.1.25', '192.168.1.25:8080', '../host', 'bad host']) {
    assert.equal(resolveFirebaseEmulatorHost(value), 'localhost');
  }
});
