import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isProcessingLeaseStale } from '../src/app/lib/match-processing-lease.ts';
import { isMatchReportExpired, isMatchReportFinished } from '../src/app/lib/match-report-utils.ts';

const source = readFileSync(new URL('../src/app/actions/trial-match-resolver.ts', import.meta.url), 'utf8');

test('trial match scheduler delegates every worker phase to the shared terminal-state predicate', () => {
  assert.ok(source.includes("import { isMatchReportExpired, isMatchReportFinished } from '@/app/lib/match-report-utils';"));
  assert.ok(source.includes("function isTrialMatchTerminal(match: any): boolean {\n  return isMatchReportExpired(match) || isMatchReportFinished(match);\n}"));
  assert.match(source, /if \(isTrialMatchTerminal\(match\) \|\| !Number\.isFinite\(dueAt\)/);
  assert.ok(source.includes('data?.isTrial !== true || isTrialMatchTerminal(data)'));
  assert.ok(source.includes("if (data?.isProcessing === true && !isTrialMatchProcessingLeaseStale(data, Date.now())) return 'skipped'"));
  assert.match(source, /if \(isTrialMatchTerminal\(data\)\) return false/);
  assert.match(source, /!isTrialMatchTerminal\(data\) && data\?\.isProcessing === true/);
  assert.match(source, /const TRIAL_MATCH_PROCESSING_LEASE_MS = 5 \* 60 \* 1000/);
  assert.match(source, /const processingToken = randomUUID\(\)/);
  assert.match(source, /data\?\.processingToken !== processingToken/);
  assert.match(source, /data\?\.processingToken === processingToken/);
  assert.ok(source.includes('data?.isTrial !== true || isTrialMatchTerminal(data)'));
  assert.ok(source.includes("if (data?.isProcessing === true && !isTrialMatchProcessingLeaseStale(data, Date.now())) return 'skipped'"));
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'resolved' }), true);
  assert.equal(isMatchReportFinished({ status: ' RESOLVED ' }), true);
});

test('trial processing claims with missing or invalid timestamps are recoverable', () => {
  const nowMs = 10_000_000;
  const leaseMs = 5 * 60 * 1000;
  assert.equal(isProcessingLeaseStale({ isProcessing: true, startedAtMs: Number.NaN, nowMs, leaseMs }), true);
  assert.equal(isProcessingLeaseStale({ isProcessing: true, startedAtMs: 0, nowMs, leaseMs }), true);
  assert.equal(isProcessingLeaseStale({ isProcessing: true, startedAtMs: nowMs - leaseMs, nowMs, leaseMs }), true);
  assert.equal(isProcessingLeaseStale({ isProcessing: true, startedAtMs: nowMs - 1, nowMs, leaseMs }), false);
  assert.equal(isProcessingLeaseStale({ isProcessing: false, startedAtMs: nowMs, nowMs, leaseMs }), true);
  assert.equal(isProcessingLeaseStale({ isProcessing: true, startedAtMs: nowMs, nowMs, leaseMs: 0 }), true);
});

test('trial resolver delegates claim expiry to the shared processing lease policy', () => {
  assert.match(source, /isProcessingLeaseStale\(\{/);
  assert.match(source, /startedAtMs: timestampToMillis\(match\?\.processingStartedAt\)/);
});


test('expired trial fixtures are terminal scheduler records but never player-facing finished reports', () => {
  const expired = { isFinished: true, isExpired: true, status: 'expired', reportStatus: 'expired' };
  assert.equal(isMatchReportExpired(expired), true);
  assert.equal(isMatchReportFinished(expired), false);
  assert.equal(isMatchReportFinished({ isFinished: true, status: 'finished' }), true);
});

test('scheduler claim and finalization both fence XP against the active club lifetime', () => {
  const claimStart = source.indexOf('const claimOutcome = await db.runTransaction');
  const finalizeStart = source.indexOf('const finalized = await db.runTransaction');
  const claimBlock = source.slice(claimStart, finalizeStart);
  const finalizeBlock = source.slice(finalizeStart);
  assert.ok(claimStart >= 0 && finalizeStart > claimStart);
  assert.ok(claimBlock.includes('transaction.get(profileRef)'));
  assert.ok(claimBlock.includes('isTrialMatchFromCurrentClub(data, profileSnap.data() || {})'));
  assert.ok(claimBlock.includes('expireTrialMatch(transaction, matchRef'));
  assert.ok(claimBlock.indexOf('isTrialMatchFromCurrentClub') < claimBlock.indexOf('transaction.update(matchRef, {'));
  assert.ok(finalizeBlock.includes('isTrialMatchFromCurrentClub(data, profileSnap.data() || {})'));
  assert.ok(finalizeBlock.indexOf('isTrialMatchFromCurrentClub') < finalizeBlock.indexOf('tryCreateManagerXpAward'));
  assert.ok(finalizeBlock.includes('expireTrialMatch(transaction, matchRef'));
  assert.ok(source.includes('return { success: failed === 0, resolved, skipped, expired, failed, errors }'));
});


test('trial matches are included in the protected global minute sweep', () => {
  const route = readFileSync(new URL('../src/app/api/cron/resolve-matches/route.ts', import.meta.url), 'utf8');
  assert.ok(source.includes('export async function resolveDueTrialMatches(cronSecret: string)'));
  assert.ok(source.includes("where('isTrial', '==', true)"));
  const globalSweep = source.slice(source.indexOf('export async function resolveDueTrialMatches(cronSecret: string)'));
  assert.doesNotMatch(globalSweep, /where\('isFinished', '==', false\)/);
  assert.ok(source.includes('assertCronSecret(cronSecret)'));
  assert.ok(route.includes("runTimedStage('resolveDueTrialMatches', () => resolveDueTrialMatches(cronSecret))"));
  assert.ok(route.includes('trialResult?.success === true'));
  assert.ok(route.includes('trial: trialResult'));
});

test('trial resolver reports processing failures and undated backlog instead of false success', () => {
  assert.ok(source.includes('let failed = 0;'));
  assert.ok(source.includes('failed++;'));
  assert.ok(source.includes('success: failed === 0, resolved, skipped, expired, failed, errors'));
  assert.ok(source.includes('undated === 0'));
  assert.ok(source.includes('scanLimitReached: scanned >= scanLimit'));
});


test('trial global scan persists a rotating document cursor across minute ticks', () => {
  assert.ok(source.includes("doc('match_supervision_trial_cursor')"));
  assert.ok(source.includes("query.startAfter(cursorId)"));
  assert.ok(source.includes("lastDocumentId: endReached ? null : cursorId"));
  assert.ok(source.includes('scanLimitReached: scanned >= scanLimit && !endReached'));
});


test('global trial worker scans a larger ordered per-club backlog than the legacy 25-record window', () => {
  assert.ok(source.includes(".orderBy(FieldPath.documentId())"));
  assert.ok(source.includes(".limit(500)"));
});


test('global trial cursor passes exact due fixture IDs to the per-club resolver', () => {
  assert.ok(source.includes('candidateMatchIds?: string[]'));
  assert.ok(source.includes('candidateMatchIds.map(id => db.collection(MATCH_COLLECTIONS.trial).doc(id).get())'));
  assert.ok(source.includes('const dueMatchesByUid = new Map<string, string[]>()'));
  assert.ok(source.includes('resolveDueTrialMatchesForUid(uid, matchIds)'));
});


test('global trial supervisor persists failed and undated match IDs for retry on the next tick', () => {
  assert.ok(source.includes('pendingRetryMatchIds'));
  assert.ok(source.includes('retryMatchIds.map((id: string) => db.collection(MATCH_COLLECTIONS.trial).doc(id).get())'));
  assert.ok(source.includes('failedMatchIds.add(entry.matchId)'));
  assert.ok(source.includes('pendingRetryMatchIds,'));
});


test('global Trial supervisor requeues due matches that remain unfinished after a resolver pass', () => {
  assert.ok(source.includes('postResolveDocs'));
  assert.ok(source.includes('!isTrialMatchTerminal(doc.data())'));
  assert.ok(source.includes('failedMatchIds.add(doc.id)'));
});
