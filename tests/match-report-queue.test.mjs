import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dedupeMatchReportQueueRecords } from '../src/app/lib/match-report-queue.ts';
import { countUnreadMatchReportRecords } from '../src/app/lib/unread-match-report-count.ts';
import { MATCH_COLLECTIONS } from '../src/app/lib/match-storage.ts';

const uid = 'queue-manager-1';
const createdAt = new Date('2026-01-01T00:00:00.000Z');
const generationMs = createdAt.getTime();
const league = { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 };
const baseMatch = (matchInstanceId, overrides = {}) => ({
  type: 'league',
  reportCollection: MATCH_COLLECTIONS.league,
  matchInstanceId,
  homeId: uid,
  awayId: 'opponent-1',
  participantGenerationVersion: 1,
  homeClubCreatedAtMs: generationMs,
  awayClubCreatedAtMs: generationMs - 86_400_000,
  isFinished: true,
  status: 'finished',
  startTime: new Date('2026-02-01T00:00:00.000Z'),
  seen: false,
  ...overrides,
});
const candidate = (id, match) => ({
  id,
  collectionName: MATCH_COLLECTIONS.league,
  match,
});

test('league report queue collapses same-instance mirrors and selects the most complete copy', () => {
  const records = [
    candidate('mirror-z', baseMatch('logical-league-1')),
    candidate('canonical-a', baseMatch('logical-league-1', {
      simulation: { games: [{ homeScore: 2, awayScore: 1 }] },
      games: [{ homeScore: 2, awayScore: 1 }],
      seriesScore: '1-0',
      winner: uid,
      timeline: [{ minute: 10, text: 'First objective' }],
    })),
    candidate('league-2', baseMatch('logical-league-2')),
    candidate('wrong-mode', baseMatch('logical-league-1', { type: 'cup' })),
  ];

  const queue = dedupeMatchReportQueueRecords(records);
  assert.equal(queue.length, 2);
  assert.equal(queue.find(item => item.match.matchInstanceId === 'logical-league-1')?.id, 'canonical-a');
  assert.equal(queue.some(item => item.id === 'wrong-mode'), false);

  const unreadCount = countUnreadMatchReportRecords(
    records,
    uid,
    createdAt,
    league,
  );
  assert.equal(queue.length, unreadCount);
});

test('legacy reports without matchInstanceId remain collection-and-document scoped', () => {
  const records = [
    candidate('legacy-a', baseMatch(undefined)),
    {
      id: 'legacy-a',
      collectionName: MATCH_COLLECTIONS.cup,
      match: {
        ...baseMatch(undefined),
        type: 'cup',
        reportCollection: MATCH_COLLECTIONS.cup,
      },
    },
  ];
  const queue = dedupeMatchReportQueueRecords(records);
  assert.equal(queue.length, 2);
});

test('same logical report mirrored across modes is represented once by the preferred canonical collection', () => {
  const records = [
    candidate('league-mirror', baseMatch('cross-mode-match')),
    {
      id: 'cup-mirror',
      collectionName: MATCH_COLLECTIONS.cup,
      match: {
        ...baseMatch('cross-mode-match'),
        type: 'cup',
        reportCollection: MATCH_COLLECTIONS.cup,
      },
    },
  ];
  const queue = dedupeMatchReportQueueRecords(records);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].collectionName, MATCH_COLLECTIONS.league);
});


test('Reports page uses the shared canonical deduper for every unread source and stable report timestamps', () => {
  const page = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  assert.ok(page.includes("import { dedupeMatchReportQueueRecords } from '@/app/lib/match-report-queue';"));
  const start = page.indexOf('const queueCandidates =');
  const dedupe = page.indexOf('dedupeMatchReportQueueRecords(queueCandidates)', start);
  const sort = page.indexOf('return deduplicated.sort', dedupe);
  assert.ok(start >= 0 && dedupe > start && sort > dedupe);
  const aggregation = page.slice(start, sort);
  for (const source of ['history', 'league', 'cup', 'friendly', 'association', 'tournament', 'trial', 'training']) {
    assert.ok(aggregation.includes('...'+source), `missing unread source ${source}`);
  }
  assert.ok(page.slice(sort, sort + 160).includes('getReportTimestamp(b) - getReportTimestamp(a)'));
  assert.doesNotMatch(aggregation, /new Map/);
});

test('queue deduplication orders copies by a valid fallback when resolvedAt is malformed', () => {
  const older = candidate('older-copy', baseMatch('timestamp-fallback', {
    resolvedAt: new Date('2026-02-01T00:00:00.000Z'),
    playedAt: new Date('2026-02-01T00:00:00.000Z'),
  }));
  const newer = candidate('newer-copy', baseMatch('timestamp-fallback', {
    resolvedAt: 'not-a-date',
    playedAt: new Date('2026-02-02T00:00:00.000Z'),
  }));
  const queue = dedupeMatchReportQueueRecords([older, newer]);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, 'newer-copy');
});

test('queue completeness ignores malformed completion timestamps when selecting a mirror', () => {
  const malformed = candidate('malformed-copy', baseMatch('timestamp-quality', {
    resolvedAt: 'not-a-date',
    playedAt: 'not-a-date',
    finishedAt: 'not-a-date',
  }));
  const valid = candidate('valid-copy', baseMatch('timestamp-quality', {
    resolvedAt: undefined,
    playedAt: new Date('2026-02-02T00:00:00.000Z'),
    finishedAt: undefined,
  }));

  const queue = dedupeMatchReportQueueRecords([malformed, valid]);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, 'valid-copy');
});

test('server league report queue uses the shared resilient report timestamp ordering', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  assert.ok(action.includes("import { getReportTimestamp } from '@/app/lib/report-unread-cutoff';"));
  assert.ok(action.includes('getReportTimestamp(right) - getReportTimestamp(left)'));
  assert.doesNotMatch(action, /new Date\(left\.playedAt \|\| left\.resolvedAt/);
});
