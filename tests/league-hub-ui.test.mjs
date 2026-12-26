import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('restored legacy home keeps the next-match source without the championship summary card', () => {
  const source = read('src/app/page.tsx');
  assert.doesNotMatch(source, /Road to the title|Путь к чемпионству/);
  assert.doesNotMatch(source, /SEASON \$\{effectiveSeason\}.*LEAGUE/);
  assert.match(source, /allSeasonMatches/);
});

test('league remains directly available as an independent section', () => {
  const source = read('src/app/league/page.tsx');
  for (const href of ['/league/standings', '/league/matches', '/league/calendar', '/rankings']) {
    assert.equal(source.includes(`href: '${href}'`), true);
  }
});

test('league aliases reuse existing pages and preserve direct routes', () => {
  for (const [alias, target] of [
    ['src/app/league/standings/page.tsx', '@/app/rankings/page'],
    ['src/app/league/matches/page.tsx', '@/app/matches/page'],
    ['src/app/league/calendar/page.tsx', '@/app/events/page'],
  ]) {
    assert.equal(existsSync(new URL(`../${alias}`, import.meta.url)), true);
    assert.match(read(alias), new RegExp(`from ['\\"]${target.replace('/', '\\/')}['\\"]`));
  }
});

