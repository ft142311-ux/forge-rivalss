import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LOCAL_FIREBASE_EMULATOR_CONFIG,
  resolveFirebaseEmulatorHost,
  resolveFirebaseWebConfig,
} from '../src/firebase/config-resolver.ts';

test('Shared Beta emulator host accepts the browser hostname used by tailnet clients', () => {
  assert.equal(resolveFirebaseEmulatorHost('100.88.12.34'), '100.88.12.34');
  assert.equal(resolveFirebaseEmulatorHost('forge-host.tailnet-example.ts.net'), 'forge-host.tailnet-example.ts.net');
});

test('Shared Beta emulator host fails closed for empty or unsafe hostnames', () => {
  assert.equal(resolveFirebaseEmulatorHost(undefined), 'localhost');
  assert.equal(resolveFirebaseEmulatorHost(''), 'localhost');
  assert.equal(resolveFirebaseEmulatorHost('http://attacker.example'), 'localhost');
  assert.equal(resolveFirebaseEmulatorHost('host.example:8080'), 'localhost');
  assert.equal(resolveFirebaseEmulatorHost('bad..hostname'), 'localhost');
  assert.equal(resolveFirebaseEmulatorHost('.leading.example'), 'localhost');
  assert.equal(resolveFirebaseEmulatorHost('trailing.example.'), 'localhost');
});

test('Shared Beta emulator config never inherits hosted Beta credentials', () => {
  const resolved = resolveFirebaseWebConfig({
    apiKey: 'hosted-secret',
    authDomain: 'forge-rivals-beta.firebaseapp.com',
    projectId: 'forge-rivals-beta',
    storageBucket: 'forge-rivals-beta.appspot.com',
    messagingSenderId: '123',
    appId: 'hosted-app-id',
  }, true);

  assert.deepEqual(resolved, LOCAL_FIREBASE_EMULATOR_CONFIG);
  assert.equal(resolved.projectId, 'demo-forge-rivals');
  assert.notEqual(resolved.apiKey, 'hosted-secret');
});

test('non-emulator config refuses a project other than the isolated Beta project', () => {
  assert.throws(
    () => resolveFirebaseWebConfig({
      apiKey: 'key',
      authDomain: 'wrong-project.firebaseapp.com',
      projectId: 'demo-forge-rivals',
      messagingSenderId: '123',
      appId: 'app',
    }, false),
    /FIREBASE_PROJECT_MISMATCH/,
  );
});

test('non-emulator config requires explicit hosted Firebase fields', () => {
  assert.throws(
    () => resolveFirebaseWebConfig({}, false),
    /Missing Firebase Web configuration/,
  );
});
