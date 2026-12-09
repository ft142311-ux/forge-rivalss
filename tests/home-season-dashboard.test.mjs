import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');

test('home dashboard derives season progress from completed league fixtures only', () => {
  assert.match(home, /const myCurrentSeasonMatches = \(allSeasonMatches \|\| \[\]\)\.filter/);
  assert.match(home, /const playedSeasonMatches = myCurrentSeasonMatches\.filter\(\(match: any\) => isMatchReportFinished\(match\)\)/);
  assert.match(home, /const remainingSeasonMatches = Math\.max\(0, 14 - playedSeasonMatches\.length\)/);
  assert.match(home, /const seasonProgress = Math\.min\(100, Math\.round\(\(playedSeasonMatches\.length \/ 14\) \* 100\)\)/);
});

test('home dashboard separates wins, draws and losses using the manager perspective', () => {
  assert.match(home, /const isHome = Number\(match\.homeRank\) === Number\(rank\)/);
  assert.match(home, /ownScore > opponentScore\) record\.wins/);
  assert.match(home, /ownScore < opponentScore\) record\.losses/);
  assert.match(home, /else record\.draws/);
});

test('season performance panel is localized and excludes cup and friendly results', () => {
  assert.match(home, /СЕЗОН \$\{effectiveSeason\} · ЧЕМПИОНАТ/);
  assert.match(home, /SEASON \$\{effectiveSeason\} · LEAGUE/);
  assert.ok(home.includes("selectedLeagueId || 'ALPHA'"));
  assert.ok(home.includes("DIVISION ${leagueLevel} · GROUP ${groupId}"));
  assert.match(home, /Кубковые и товарищеские игры не влияют/);
  assert.match(home, /Cup and friendly matches are excluded/);
  assert.match(home, /seasonRecord\.wins/);
  assert.match(home, /seasonRecord\.draws/);
  assert.match(home, /seasonRecord\.losses/);
});
