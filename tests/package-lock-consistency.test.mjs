import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

test('package manifest dependency ranges stay exactly aligned with the npm lockfile', () => {
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    assert.deepEqual(
      lock.packages?.['']?.[group] || {},
      manifest[group] || {},
      `package.json ${group} must match package-lock.json root ${group}`,
    );
  }
});
