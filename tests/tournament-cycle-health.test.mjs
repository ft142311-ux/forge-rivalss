import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countTournamentRetryExhaustedMatches,
  isTournamentMatchRetryExhausted,
  TOURNAMENT_MATCH_MAX_ATTEMPTS,
  countTournamentUndatedUnfinishedMatches,
  isTournamentMatchUndatedUnfinished,
} from '../src/app/lib/tournament-match-health.ts';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('only terminal error matches at the retry limit require tournament intervention', () => {
  assert.equal(TOURNAMENT_MATCH_MAX_ATTEMPTS, 3);
  assert.equal(isTournamentMatchRetryExhausted({ status: 'error', attemptCount: 3 }), true);
  assert.equal(isTournamentMatchRetryExhausted({ status: 'error', attemptCount: 2 }), false);
  assert.equal(isTournamentMatchRetryExhausted({ status: 'processing', attemptCount: 3 }), false);
  assert.equal(isTournamentMatchRetryExhausted({ status: 'finished', attemptCount: 3 }), false);
  assert.equal(isTournamentMatchRetryExhausted({ status: 'error', attemptCount: '3' }), true);
  assert.equal(isTournamentMatchRetryExhausted(null), false);
});

test('retry exhaustion count ignores active leases and unfinished retry budgets', () => {
  assert.equal(countTournamentRetryExhaustedMatches([
    { status: 'error', attemptCount: 3 },
    { status: 'error', attemptCount: 2 },
    { status: 'processing', attemptCount: 3 },
    { status: 'finished', attemptCount: 3 },
  ]), 1);
  assert.equal(countTournamentRetryExhaustedMatches(null), 0);
});

test('tournament cycle persists operational attention and returns an explicit failure', () => {
  const source = read('../src/app/actions/tournament-system.ts');
  const start = source.indexOf('export async function runTournamentCycle');
  const end = source.indexOf('export async function getTournamentCatalogAction', start);
  const cycle = source.slice(start, end);
  assert.match(cycle, /reconcileTournamentOperationalHealth\(db, doc\.ref\)/);
  assert.match(cycle, /retryExhaustedMatches \+= health\.retryExhaustedMatchCount/);
  assert.match(cycle, /const success = retryExhaustedMatches === 0/);
  assert.match(cycle, /\bsuccess,/);
  assert.match(cycle, /TOURNAMENT_MATCH_RETRY_EXHAUSTED/);

  const resolver = source.slice(source.indexOf('async function resolveTournamentMatch'), source.indexOf('async function stageMatchesDone'));
  assert.match(resolver, /Number\(data\.attemptCount \|\| 0\) >= TOURNAMENT_MATCH_MAX_ATTEMPTS/);
});

test('cron and Scheduler fail closed and preserve the safe tournament error code', () => {
  const route = read('../src/app/api/cron/tournaments/route.ts');
  assert.match(route, /const success = result\?\.success === true && !pyramidCupFailed/);
  assert.doesNotMatch(route, /result\?\.success !== false/);

  const scheduler = read('../functions/season-orchestrator-scheduler.js');
  assert.match(scheduler, /TOURNAMENT_SWEEP_UNSUCCESSFUL\$\{errorCode\}/);
  assert.match(scheduler, /\^\[A-Z0-9_:\-\]\{1,80\}\$/);

  const healthHelper = read('../src/app/lib/tournament-cycle-health-firestore.ts');
  assert.match(healthHelper, /transaction\.get\(resetConfigRef\)/);
  assert.match(healthHelper, /resetState\.stagingSeasonOneResetInProgress === true/);
  assert.match(healthHelper, /resetState\.stagingFreshSeasonOneReset === true/);
  assert.match(healthHelper, /STAGING_SEASON_ONE_RESET_IN_PROGRESS/);
});

test('active tournaments remain visible and exhausted matches have a distinct player-facing state', () => {
  const list = read('../src/app/tournaments/open/page.tsx');
  assert.match(list, /\['initializing', 'groups', 'active'\]\.includes\(String\(t\.status\)\)/);
  assert.match(list, /needsAttention/);

  const detail = read('../src/app/tournaments/[id]/page.tsx');
  assert.match(detail, /isTournamentMatchRetryExhausted\(m\)/);
  assert.match(detail, /ТРЕБУЕТ ВМЕШАТЕЛЬСТВА/);
});


test('unfinished tournament fixtures without a valid scheduled timestamp are integrity failures', () => {
  assert.equal(isTournamentMatchUndatedUnfinished({ status: 'scheduled' }), true);
  assert.equal(isTournamentMatchUndatedUnfinished({ status: 'processing', scheduledAt: 0 }), true);
  assert.equal(isTournamentMatchUndatedUnfinished({ status: 'error', scheduledAt: 'invalid' }), true);
  assert.equal(isTournamentMatchUndatedUnfinished({ status: 'finished' }), false);
  assert.equal(isTournamentMatchUndatedUnfinished({ status: 'scheduled', scheduledAt: Date.now() }), false);
  assert.equal(countTournamentUndatedUnfinishedMatches([
    { status: 'scheduled' },
    { status: 'processing', scheduledAt: null },
    { status: 'finished' },
  ]), 2);
});

test('tournament cycle health surfaces undated fixture failures in cron result', () => {
  const health = read('../src/app/lib/tournament-cycle-health-firestore.ts');
  assert.match(health, /countTournamentUndatedUnfinishedMatches/);
  assert.match(health, /TOURNAMENT_MATCH_SCHEDULE_MISSING/);
  const source = read('../src/app/actions/tournament-system.ts');
  const start = source.indexOf('export async function runTournamentCycle');
  const end = source.indexOf('export async function getTournamentCatalogAction', start);
  const cycle = source.slice(start, end);
  assert.match(cycle, /undatedUnfinishedMatches \+= health\.undatedUnfinishedMatchCount/);
  assert.match(cycle, /undatedUnfinishedMatches === 0/);
  assert.match(cycle, /TOURNAMENT_MATCH_SCHEDULE_MISSING/);
});


test('tournament resolver refuses to simulate a fixture without a valid due timestamp', () => {
  const source = read('../src/app/actions/tournament-system.ts');
  const start = source.indexOf('async function resolveTournamentMatch');
  const end = source.indexOf('async function stageMatchesDone', start);
  const resolver = source.slice(start, end);
  assert.match(resolver, /!Number\.isFinite\(scheduledAt\)/);
  assert.match(resolver, /scheduledAt <= 0/);
  assert.match(resolver, /scheduledAt > now/);
});
