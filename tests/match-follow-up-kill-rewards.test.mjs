import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/lib/match-simulation.ts', import.meta.url), 'utf8');

test('follow-up kills award player gold and experience consistently with team rewards', () => {
  const start = source.indexOf('const survivors = def.filter');
  assert.ok(start >= 0, 'follow-up kill survivor selection must remain explicit');
  const end = source.indexOf("addTimeline(events, minute + .05, 'kill'", start);
  assert.ok(end > start, 'follow-up kill event block must remain explicit');
  const block = source.slice(start, end);
  assert.match(block, /const secondTarget = survivors\[/);
  assert.match(block, /actor\.kills\+\+/);
  assert.match(block, /secondTarget\.deaths\+\+/);
  assert.match(block, /state\.kills\[active\]\+\+/);
  assert.match(block, /state\.gold\[active\] \+= 300/);
  assert.match(block, /actor\.gold \+= 300/);
  assert.match(block, /actor\.xp \+= 240/);
  assert.match(block, /secondTarget\.xp \+= 90/);
  assert.match(block, /actor\.rating \+= 0\.24/);
  assert.match(block, /secondTarget\.rating -= 0\.18/);
  assert.match(block, /assist2:/);
});
