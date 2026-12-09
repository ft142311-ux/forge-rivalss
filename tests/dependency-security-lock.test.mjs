import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const packageLock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

test('patch-package is a development-only tool, not a production dependency', () => {
  assert.equal(packageJson.dependencies?.['patch-package'], undefined);
  assert.equal(packageJson.devDependencies?.['patch-package'], '^8.0.0');
  assert.equal(packageLock.packages[''].dependencies?.['patch-package'], undefined);
  assert.equal(packageLock.packages[''].devDependencies?.['patch-package'], '^8.0.0');
  assert.equal(packageLock.packages['node_modules/patch-package'].dev, true);
});

test('the production dependency graph pins the fixed cross-spawn release', () => {
  const crossSpawn = packageLock.packages['node_modules/cross-spawn'];
  assert.equal(crossSpawn.version, '7.1.0');
  assert.equal(crossSpawn.resolved, 'https://registry.npmjs.org/cross-spawn/-/cross-spawn-7.1.0.tgz');
  assert.equal(crossSpawn.integrity, 'sha512-/PHUIV1x/hZLpJN8KmyV2aYkT8pll4RjQ59TmhwkL/9B4HdOtlBQ2pos6iB2cfVRzpGHk3HXlRa8sdVYrPjIYw==');
});
