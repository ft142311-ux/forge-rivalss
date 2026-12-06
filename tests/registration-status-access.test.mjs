import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/api/registration/status/route.ts', import.meta.url), 'utf8');

test('registration status diagnostics require an administrator claim', () => {
  assert.match(source, /import\s*\{\s*requireAdminActor\s*\}\s*from\s*['"]@\/lib\/server-auth['"]/);
  assert.match(source, /await\s+requireAdminActor\(match\[1\]\)/);
  assert.match(source, /!actor\.isAdmin[\s\S]*?ADMIN_REQUIRED/);
  assert.doesNotMatch(source, /requireServerActor/);
});

test('registration status diagnostics return 403 for authenticated non-admin users', () => {
  assert.match(source, /message\s*===\s*'ADMIN_REQUIRED'[\s\S]*?respond\(403,\s*\{\s*success:\s*false,\s*error:\s*'ADMIN_REQUIRED'/);
});

test('registration status diagnostics normalize invalid and revoked sessions', () => {
  assert.match(source, /AUTH_TOKEN_INVALID[\s\S]*?AUTH_TOKEN_REVOKED[\s\S]*?respond\(401/);
});

test('registration status diagnostics remain scoped to the Beta project', () => {
  assert.match(source, /const EXPECTED_PROJECT = 'forge-rivals-beta'/);
  assert.match(source, /projectId !== EXPECTED_PROJECT/);
});
