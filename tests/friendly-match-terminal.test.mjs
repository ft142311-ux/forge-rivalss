import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { isMatchReportFinished } from '../src/app/lib/match-report-utils.ts';

const source = readFileSync(new URL('../src/app/actions/friendly-matchmaking.ts', import.meta.url), 'utf8');

test('friendly match terminal predicate delegates to shared finished/completed/resolved semantics', () => {
  assert.match(source, /import \{ isMatchReportFinished \} from '\@\/app\/lib\/match-report-utils'/);
  assert.match(source, /function isFriendlyMatchTerminal\(match: any\): boolean \{\s*return isMatchReportFinished\(match\);\s*\}/);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'resolved' }), true);
  assert.equal(isMatchReportFinished({ status: ' RESOLVED ' }), true);
});

test('friendly resolver checks terminal state inside its transaction before simulation', () => {
  const start = source.indexOf('async function resolveFriendlyMatchDocument');
  const end = source.indexOf('/**', start);
  assert.ok(start >= 0 && end > start);
  const resolver = source.slice(start, end);
  const terminalIndex = resolver.indexOf('if (isFriendlyMatchTerminal(match))');
  const scheduledIndex = resolver.indexOf("if (match.status !== 'scheduled')");
  const simulationIndex = resolver.indexOf('const simulation = runMatchEngine');
  assert.ok(terminalIndex >= 0 && scheduledIndex > terminalIndex && simulationIndex > scheduledIndex);
  assert.match(resolver, /alreadyResolved: true/);
});

test('friendly entry points reuse the same terminal predicate before attempting resolution', () => {
  assert.match(source, /reportSnap\.exists && isFriendlyMatchTerminal\(reportSnap\.data\(\) \|\| \{\}\)/);
  assert.match(source, /if \(isFriendlyMatchTerminal\(match\)\) return \{ success: true, started: false, finished: true, matchId \}/);
  assert.match(source, /isFriendlyMatchTerminal\(match\) \|\| !scheduledAtMs/);
});


test('global Friendly and Association sweeps report scheduled fixtures with missing or invalid timestamps', () => {
  const friendlyStart = source.indexOf('export async function resolveDueFriendlyMatches(cronSecret: string)');
  const associationStart = source.indexOf('export async function resolveDueAssociationMatches(cronSecret: string)');
  assert.ok(friendlyStart >= 0 && associationStart > friendlyStart);
  const friendly = source.slice(friendlyStart, associationStart);
  const association = source.slice(associationStart);
  for (const resolver of [friendly, association]) {
    assert.match(resolver, /!Number\.isFinite\(scheduledAtMs\) \|\| scheduledAtMs <= 0/);
    assert.match(resolver, /SCHEDULED_MATCH_MISSING_VALID_START_TIME/);
    assert.match(resolver, /if \(scheduledAtMs > nowMs\) continue/);
  }
});


test('global Friendly and Association sweeps recover only overdue stale processing fixtures', () => {
  assert.equal((source.match(/where\('status', 'in', \['scheduled', 'processing'\]\)/g) || []).length, 2);
  assert.match(source, /recoverStaleProcessing\?: boolean/);
  assert.match(source, /now\.toMillis\(\) - processingAtMs >= 10 \* 60 \* 1000/);
  assert.match(source, /now\.toMillis\(\) - scheduledAtMs >= 2 \* 60 \* 60 \* 1000/);
  assert.match(source, /recoverStaleProcessing: true/);
});


test('Friendly and Association terminal reports clear processing lease metadata', () => {
  assert.match(source, /isProcessing: false/);
  assert.match(source, /processingStartedAt: null/);
});
