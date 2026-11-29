import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/api/cron/tournaments/route.ts', import.meta.url), 'utf8');

test('tournament cron response reflects failures from both tournament engines', () => {
  assert.ok(source.includes("('success' in pyramidCup && pyramidCup.success === false)"));
  assert.ok(source.includes("('incompatibleFormat' in pyramidCup && pyramidCup.incompatibleFormat === true)"));
  assert.ok(source.includes("('integrityFailed' in pyramidCup && pyramidCup.integrityFailed === true)"));
  assert.ok(source.includes("const success = result?.success !== false && !pyramidCupFailed;"));
  assert.ok(source.includes("{ status: success ? 200 : 207 },"));
  assert.ok(source.includes("{ timestamp: new Date().toISOString(), ...result, pyramidCup, success },"));
});
