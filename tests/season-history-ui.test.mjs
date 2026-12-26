import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('season history is read-only and exposes archive and match snapshots only after server auth', () => {
  const action = read('../src/app/actions/season-history-read.ts');
  assert.match(action, /requireServerActor\(idToken\)/);
  assert.match(action, /league_season_archives_v1/);
  assert.match(action, /collection\('matches'\)/);
  assert.match(action, /validateSeasonArchiveSnapshot/);
  assert.doesNotMatch(action, /\.runTransaction\s*\(|\.(?:set|create|update|delete)\s*\(/);
});

test('season history pages expose archive browsing, group standings and round filters', () => {
  const index = read('../src/app/seasons/history/page.tsx');
  const detail = read('../src/app/seasons/history/[seasonNumber]/page.tsx');
  const league = read('../src/app/league/page.tsx');
  assert.match(index, /Load more/);
  assert.match(index, /seasons\/history/);
  assert.match(detail, /FINAL STANDINGS/);
  assert.match(detail, /MATCH RESULTS/);
  assert.match(detail, /Array\.from\(\{ length: 14 \}/);
  assert.match(league, /href: '\/seasons\/history'/);
});
