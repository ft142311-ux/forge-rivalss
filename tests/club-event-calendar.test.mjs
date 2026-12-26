import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  isFinishedFixture,
  isLiveFixture,
  selectUpcomingClubFixtures,
  toMillis,
} from '../src/app/lib/club-event-calendar.ts';

const scope = {
  uid: 'manager-1',
  selectedLeagueId: 'ALPHA',
  leagueLevel: 2,
  groupId: 1,
  season: 1,
  rank: 3,
};

function fixture(id, overrides = {}) {
  return {
    id,
    leagueId: 'ALPHA',
    level: 2,
    groupId: 1,
    season: 1,
    homeRank: 3,
    awayRank: 4,
    status: 'scheduled',
    startTime: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

test('event timestamps accept numbers, dates, ISO strings and Firestore timestamp shapes', () => {
  assert.equal(toMillis(1234), 1234);
  assert.equal(toMillis(new Date(1234)), 1234);
  assert.equal(toMillis('2026-11-29T10:00:00.000Z'), Date.parse('2026-11-29T10:00:00.000Z'));
  assert.equal(toMillis({ seconds: 10, nanoseconds: 500_000_000 }), 10_500);
  assert.equal(toMillis({ _seconds: 10, _nanoseconds: 250_000_000 }), 10_250);
  assert.equal(Number.isNaN(toMillis('not-a-date')), true);
  assert.equal(Number.isNaN(toMillis(null)), true);
});

test('fixture terminal and live statuses are normalized consistently', () => {
  for (const status of ['finished', 'COMPLETED', 'resolved', 'cancelled', 'canceled']) {
    assert.equal(isFinishedFixture({ status }), true, status);
  }
  assert.equal(isFinishedFixture({ isFinished: true, status: 'scheduled' }), true);
  assert.equal(isFinishedFixture({ status: 'scheduled' }), false);
  for (const status of ['live', 'IN_PROGRESS', 'processing']) {
    assert.equal(isLiveFixture({ status }), true, status);
  }
  assert.equal(isLiveFixture({ isLive: true }), true);
  assert.equal(isLiveFixture({ status: 'scheduled' }), false);
});

test('upcoming event selection is scoped, identity-aware, terminal-safe and chronologically ordered', () => {
  const fixtures = [
    fixture('later', { startTime: '2026-11-29T14:00:00.000Z' }),
    fixture('earlier', { startTime: '2026-11-29T09:00:00.000Z' }),
    fixture('uid-match', {
      homeId: 'different-legacy-id',
      homeUid: 'manager-1',
      homeRank: 7,
      awayRank: 8,
      status: 'live',
      startTime: '2026-11-29T11:00:00.000Z',
    }),
    fixture('wrong-group', { groupId: 2, homeId: 'manager-1' }),
    fixture('wrong-season', { season: 2, homeId: 'manager-1' }),
    fixture('wrong-league', { leagueId: 'BETA', homeId: 'manager-1' }),
    fixture('resolved', { status: 'resolved' }),
    fixture('cancelled', { status: 'cancelled' }),
    fixture('invalid-time', { startTime: 'invalid' }),
  ];

  const selected = selectUpcomingClubFixtures(fixtures, scope);
  assert.deepEqual(selected.map(match => match.id), ['earlier', 'uid-match', 'later']);
  assert.equal(selected[1].status, 'live');
});

test('rank-addressed legacy fixtures work without a direct manager UID', () => {
  const selected = selectUpcomingClubFixtures([
    fixture('legacy-rank'),
    fixture('foreign-rank', { homeRank: 6, awayRank: 7 }),
  ], { ...scope, uid: null });
  assert.deepEqual(selected.map(match => match.id), ['legacy-rank']);
});

test('fixture selection enforces a bounded positive result limit and rejects invalid scope', () => {
  const fixtures = Array.from({ length: 30 }, (_, index) =>
    fixture('match-' + String(index).padStart(2, '0'), {
      startTime: new Date(Date.parse('2026-11-29T00:00:00.000Z') + index * 60_000).toISOString(),
    }),
  );
  assert.equal(selectUpcomingClubFixtures(fixtures, scope, 5).length, 5);
  assert.deepEqual(selectUpcomingClubFixtures(fixtures, { ...scope, groupId: 0 }), []);
  assert.deepEqual(selectUpcomingClubFixtures(null, scope), []);
});

test('events page remains valid TSX and uses the shared authenticated fixture selector', () => {
  const page = readFileSync(new URL('../src/app/events/page.tsx', import.meta.url), 'utf8');
  const transpiled = ts.transpileModule(page, {
    fileName: 'src/app/events/page.tsx',
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (transpiled.diagnostics || [])
    .filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error)
    .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  assert.deepEqual(errors, []);
  const tick = String.fromCharCode(96);
  assert.ok(page.includes('Authorization: ' + tick + 'Bearer \${token}' + tick));
  assert.match(page, /selectUpcomingClubFixtures\(fixtures/);
});
