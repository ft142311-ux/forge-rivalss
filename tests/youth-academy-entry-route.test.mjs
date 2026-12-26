import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');

test('junior scouting entry opens the Youth Academy hub', () => {
  assert.match(home, /id: 'scouting'[\s\S]*href: '\/youth-academy'/);
  assert.doesNotMatch(home, /id: 'scouting'[\s\S]*href: '\/scouting'/);
});
