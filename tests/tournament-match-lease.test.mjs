import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isTournamentMatchLeaseExpired, TOURNAMENT_MATCH_LEASE_MS } from '../src/app/lib/tournament-match-lease.ts';
import { TOURNAMENT_MATCH_MAX_ATTEMPTS, TOURNAMENT_MATCH_RETRY_EXHAUSTED } from '../src/app/lib/tournament-match-health.ts';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(resolve(root, path), 'utf8');

test('tournament processing lease expires only after its bounded timeout', () => {
  const now = 2_000_000;
  assert.equal(isTournamentMatchLeaseExpired(now - TOURNAMENT_MATCH_LEASE_MS + 1, now), false);
  assert.equal(isTournamentMatchLeaseExpired(now - TOURNAMENT_MATCH_LEASE_MS, now), true);
  assert.equal(isTournamentMatchLeaseExpired(now - TOURNAMENT_MATCH_LEASE_MS - 1, now), true);
});

test('tournament processing lease accepts Firestore-like timestamps and fails closed on invalid/future values', () => {
  const now = 5_000_000;
  assert.equal(isTournamentMatchLeaseExpired({ toMillis: () => now - TOURNAMENT_MATCH_LEASE_MS }, now), true);
  assert.equal(isTournamentMatchLeaseExpired(new Date(now + 1), now), false);
  assert.equal(isTournamentMatchLeaseExpired('not-a-date', now), false);
  assert.equal(isTournamentMatchLeaseExpired(undefined, now), false);
});

test('tournament match workers reclaim stale processing leases with a fencing token', () => {
  const source = read('src/app/actions/tournament-system.ts');
  assert.match(source, /status', 'in', \['scheduled', 'error', 'processing'\]/);
  assert.match(source, /isTournamentMatchLeaseExpired\(m\.processingAt, now, TOURNAMENT_MATCH_LEASE_MS\)/);
  assert.match(source, /processingToken = randomUUID\(\)/);
  assert.match(source, /freshData\.processingToken !== processingToken/);
  assert.match(source, /data\.processingToken !== processingToken/);
  assert.match(source, /TOURNAMENT_MATCH_RETRY_EXHAUSTED/);
  assert.match(source, /attempts >= TOURNAMENT_MATCH_MAX_ATTEMPTS/);
});

test('third failed tournament attempt is marked retry-exhausted instead of blocking the stage forever', () => {
  const source = read('src/app/actions/tournament-system.ts');
  const start = source.indexOf('async function resolveTournamentMatch');
  const end = source.indexOf('async function stageMatchesDone', start);
  const resolver = source.slice(start, end);
  const exhausted = resolver.indexOf('if (attempts >= TOURNAMENT_MATCH_MAX_ATTEMPTS)');
  const marker = resolver.indexOf('lastError: TOURNAMENT_MATCH_RETRY_EXHAUSTED', exhausted);
  assert.ok(exhausted >= 0 && marker > exhausted);
  assert.match(resolver.slice(exhausted, marker), /status !== 'processing' \|\| staleProcessing/);
  assert.match(resolver.slice(marker - exhausted), /return false/);
});


test('retry exhaustion constants stay aligned with the resolver contract', () => {
  assert.equal(TOURNAMENT_MATCH_MAX_ATTEMPTS, 3);
  assert.equal(TOURNAMENT_MATCH_RETRY_EXHAUSTED, 'TOURNAMENT_MATCH_RETRY_EXHAUSTED');
});
