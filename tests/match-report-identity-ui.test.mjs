import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const matchPage = read('../src/app/match/page.tsx');
const reportsPage = read('../src/app/reports/page.tsx');

test('match player carries the authoritative report collection into presentation', () => {
  assert.ok(matchPage.includes('reportCollection: response.collection'));
  assert.ok(matchPage.includes("searchParams.get('collection')"));
  assert.ok(matchPage.includes('getMatchReportAction(idToken, matchIdFromUrl, matchCollectionFromUrl)'));
  assert.ok(matchPage.includes('shouldRejectLocalMatchReportFallback(response.error)'));
  assert.ok(matchPage.includes('isLeagueReportForCurrentGroup(matchData, reportLeagueContext, matchData.reportCollection)'));
  assert.ok(matchPage.includes('isMatchSideForManager(resolvedMatchData,'));
  assert.equal(matchPage.includes('Number(resolvedMatchData.homeRank) === Number(rank)'), false);
  assert.equal(matchPage.includes('Number(resolvedMatchData.awayRank) === Number(rank)'), false);
});

test('reports queue annotates collection origins and does not identify Cup teams by rank', () => {
  assert.ok(reportsPage.includes('reportCollection: MATCH_COLLECTIONS.cup'));
  assert.ok(reportsPage.includes('dedupeMatchReportQueueRecords(queueCandidates)'));
  assert.ok(reportsPage.includes('const queueCandidates ='));
  assert.ok(reportsPage.includes('&collection=${encodeURIComponent(nextCollection)}'));
  assert.ok(reportsPage.includes('reportCollection: MATCH_COLLECTIONS.league'));
  assert.ok(reportsPage.includes("isMatchSideForManager(report, 'home'"));
  assert.ok(reportsPage.includes("isMatchSideForManager(report, 'away'"));
  assert.equal(reportsPage.includes('Number(report.homeRank) === Number(rank)'), false);
  assert.equal(reportsPage.includes('Number(report.awayRank) === Number(rank)'), false);
});

test('match player labels the real competition and explains technical decisions without fake player stats', () => {
  assert.ok(matchPage.includes('getMatchCompetitionLabel(resolvedMatchData, language, resolvedMatchData.reportCollection)'));
  assert.ok(matchPage.includes('getTechnicalDecisionReason(resolvedMatchData, language)'));
  assert.ok(matchPage.includes('TECHNICAL DECISION REASON'));
  assert.ok(matchPage.includes('if (matchData?.technicalDecision === true && scoreboard.length === 0) return null'));
  assert.ok(matchPage.includes("matchData?.technicalDecision === true) setStep('stats')"));
});
