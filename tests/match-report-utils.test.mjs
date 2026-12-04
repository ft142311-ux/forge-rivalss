import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  getCompletedSeriesScore,
  getMatchCompetitionLabel,
  getTechnicalDecisionReason,
  isLeagueReportForCurrentGroup,
  isMatchSideForManager,
  hasValidClubCreatedAt,
  isMatchReportFinished,
  isMatchReportForManager,
  isMatchWithinClubLifetime,
  isMatchParticipantGenerationCurrent,
  shouldRejectLocalMatchReportFallback,
  normalizeMatchTimeline,
  parseMatchSeriesScore,
  resolveMatchSimulation,
} from '../src/app/lib/match-report-utils.ts';
import { createFreshSeasonOneHumanClubProfile } from '../src/app/actions/fresh-season-one-player-reset.ts';

test('resolveMatchSimulation preserves stored simulation and legacy fallback shape', () => {
  const simulation = { games: [{ homeScore: 1 }], seriesScore: '1-0' };
  assert.equal(resolveMatchSimulation({ simulation }), simulation);
  assert.deepEqual(resolveMatchSimulation({ scoreA: 2, scoreB: 1, winner: 'Home' }), {
    games: [{ scoreA: 2, scoreB: 1, winner: 'Home' }],
    seriesScore: '2-1',
    winner: 'Home',
    isTbdWin: undefined,
  });
  assert.equal(resolveMatchSimulation(null), null);
});

test('parseMatchSeriesScore supports object, string and legacy score fields', () => {
  assert.deepEqual(parseMatchSeriesScore({ homeScore: 2, awayScore: 1 }, {}), { home: 2, away: 1 });
  assert.deepEqual(parseMatchSeriesScore('2–1', {}), { home: 2, away: 1 });
  assert.deepEqual(parseMatchSeriesScore(undefined, { scoreA: 1, awayScore: 2 }), { home: 1, away: 2 });
});

test('normalizeMatchTimeline preserves source fields and normalizes legacy event shapes', () => {
  assert.deepEqual(normalizeMatchTimeline({ timeline: [
    { time: '03:00', description: 'First blood', score: '1:0', extra: true },
    'Tower destroyed',
    null,
    { minute: '10:00', message: 'Dragon secured' },
    { text: '' },
  ] }), [
    { time: '03:00', description: 'First blood', score: '1:0', extra: true, minute: '03:00', text: 'First blood' },
    { text: 'Tower destroyed', minute: '2:00' },
    { minute: '10:00', message: 'Dragon secured', text: 'Dragon secured' },
  ]);
});

test('getCompletedSeriesScore sums only completed maps and safely handles missing data', () => {
  const games = [{ homeScore: 1, awayScore: 0 }, { homeScore: 0, awayScore: 1 }, { homeScore: 1, awayScore: 0 }];
  assert.deepEqual(getCompletedSeriesScore(games, 2), { home: 1, away: 1 });
  assert.deepEqual(getCompletedSeriesScore(games, 3), { home: 2, away: 1 });
  assert.deepEqual(getCompletedSeriesScore(null, 2), { home: 0, away: 0 });
});


test('reports page loads finished league reports through authenticated profile-scoped action', () => {
  const page = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /getMyLeagueMatchReportsAction\(await user\.getIdToken\(\)\)/);
  assert.match(page, /const personal = \[\s*\.\.\.officialLeagueReports\.map/);
  assert.match(page, /reportCollection: MATCH_COLLECTIONS\.league/);
  assert.match(page, /officialLeagueReports, personalReports, cupReports/);
  assert.doesNotMatch(page, /personalHomeMatches|personalAwayMatches|personalHomeUidMatches|personalAwayUidMatches/);
});

test('finished personal report query composes participant OR branches and status in one Firestore filter', () => {
  const page = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  const start = page.indexOf('const personalReportsQuery = useMemoFirebase');
  const end = page.indexOf('const { data: personalReports }', start);
  const block = page.slice(start, end);
  assert.match(page, /import \{ collection, query, where, or, and, doc \} from 'firebase\/firestore'/);
  assert.match(block, /return query\(collection\(db, 'matches_v2'\), and\(/);
  assert.match(block, /or\(/);
  assert.match(block, /where\('isFinished', '==', true\)/);
  assert.doesNotMatch(block, /\), where\('isFinished'/);
});

test('server report lookup restricts rank-based matches to the authenticated profile league group', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  assert.match(action, /getMyUnreadMatchReportsCountAction/);
  assert.match(action, /Number\(raw\.level\) === level && String\(raw\.groupId \|\| ''\) === groupId/);
  assert.match(action, /\[Number\(raw\.homeRank\), Number\(raw\.awayRank\)\]\.includes\(rank\)/);
  assert.match(action, /isMatchReportFinished\(raw\)/);
});


test('viewed league reports are excluded from server unread count', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  assert.match(action, /raw\.seen === true \|\| raw\.reportStatus === 'viewed'/);
});

test('home header exposes the unread report count on the report-specific link', () => {
  const topBar = readFileSync(new URL('../src/components/game/TopBar.tsx', import.meta.url), 'utf8');
  assert.match(topBar, /getMyUnreadMatchReportsCountAction/);
  assert.match(topBar, /href="\/reports"[\s\S]*?unreadReportsCount/);
});

test('pyramid cup is not listed in tournament hub because it lives in rankings', () => {
  const tournaments = readFileSync(new URL('../src/app/tournaments/page.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(tournaments, /id: 'pyramid'/);
  const rankings = readFileSync(new URL('../src/app/rankings/page.tsx', import.meta.url), 'utf8');
  assert.match(rankings, /id: 'cup'.*Кубок Пирамиды/);
});


test('unread match count stays on Reports and does not become a general notification badge', () => {
  const home = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');
  const topBar = readFileSync(new URL('../src/components/game/TopBar.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(home, /getMyUnreadMatchReportsCountAction|serverUnreadReportsCount/);
  const notificationsLink = topBar.match(/<Link href="\/notifications"[\s\S]*?<\/Link>/);
  assert.ok(notificationsLink, 'general notifications link must remain available');
  assert.match(notificationsLink[0], /Bell/);
  assert.doesNotMatch(notificationsLink[0], /unreadReportsCount/);
  const reportsLink = topBar.match(/<Link href="\/reports"[\s\S]*?<\/Link>/);
  assert.ok(reportsLink, 'reports link must remain available');
  assert.match(reportsLink[0], /Mail/);
  assert.match(reportsLink[0], /unreadReportsCount/);
});


test('club lifetime cutoff rejects recycled-slot fixtures scheduled before registration', () => {
  const profileCreatedAt = '2026-11-10T10:00:00.000Z';
  assert.equal(isMatchWithinClubLifetime({
    startTime: '2026-11-09T10:00:00.000Z',
    resolvedAt: '2026-11-11T10:00:00.000Z',
  }, profileCreatedAt), false);
  assert.equal(isMatchWithinClubLifetime({
    startTime: '2026-11-10T10:00:00.000Z',
  }, profileCreatedAt), true);
  assert.equal(isMatchWithinClubLifetime({
    playedAt: { seconds: 1794304800, nanoseconds: 0 },
  }, profileCreatedAt), true);
  assert.equal(isMatchWithinClubLifetime({ startTime: 'invalid' }, profileCreatedAt), false);
  assert.equal(isMatchWithinClubLifetime({ startTime: '2026-11-01T10:00:00.000Z' }, null), false);
  assert.equal(hasValidClubCreatedAt(profileCreatedAt), true);
  assert.equal(hasValidClubCreatedAt({ seconds: 0, nanoseconds: 0 }), false);
  assert.equal(hasValidClubCreatedAt(null), false);
});

test('Pyramid Cup reports are fenced to the exact published club generation', () => {
  const generation = Date.parse('2026-11-01T00:00:00.000Z');
  const match = {
    type: 'cup', matchType: 'cup', source: 'pyramid-cup', cupId: 'cup_s1_lALPHA',
    participantGenerationVersion: 1, homeId: 'manager-1', awayId: 'manager-2',
    homeClubCreatedAtMs: generation,
    awayClubCreatedAtMs: Date.parse('2026-10-01T00:00:00.000Z'),
  };
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-1', new Date(generation)), true);
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-1', new Date(generation + 1)), false);
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-2', new Date(match.awayClubCreatedAtMs)), true);
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-3', new Date(generation)), false);
  assert.equal(isMatchParticipantGenerationCurrent({ ...match, homeClubCreatedAtMs: null }, 'manager-1', new Date(generation)), false);
  assert.equal(isMatchParticipantGenerationCurrent({ ...match, homeClubCreatedAtMs: undefined }, 'manager-1', new Date(generation)), false);
  const legacyMatch = { ...match, participantGenerationVersion: 0, startTime: new Date(generation) };
  delete legacyMatch.homeClubCreatedAtMs;
  delete legacyMatch.awayClubCreatedAtMs;
  assert.equal(isMatchParticipantGenerationCurrent(legacyMatch, 'manager-1', new Date(generation)), true);
  assert.equal(isMatchParticipantGenerationCurrent({ type: 'league', homeId: 'manager-1', startTime: new Date(generation) }, 'manager-1', null), false);
  assert.equal(isMatchParticipantGenerationCurrent({ ...match, homeClubCreatedAtMs: undefined, participantGenerationVersion: 0 }, 'manager-1', new Date(generation), false), false);
});

test('report list and offline Match Player fallback enforce Cup participant generation', () => {
  const reports = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  const matchPage = readFileSync(new URL('../src/app/match/page.tsx', import.meta.url), 'utf8');
  assert.match(reports, /isMatchParticipantGenerationCurrent\(m, user\.uid, profile\.createdAt\)/);
  assert.match(matchPage, /isMatchParticipantGenerationCurrent\(localCandidate, String\(user\?\.uid \|\| ''\), profile\.createdAt\)/);
});

test('server report reads and league queue enforce generation while acknowledgements use the shared guarded helper', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  assert.equal((action.match(/isMatchParticipantGenerationCurrent\(/g) || []).length, 2);
  assert.match(action, /markMatchViewedWithDb\(getAdminDb\(\), uid, matchId, requestedCollectionName\)/);
  assert.match(acknowledgement, /isMatchParticipantGenerationCurrent\(candidate\.match, uid, profile\.createdAt\)/);
});

test('server league report queue rejects a stale generation before serializing report data', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const start = action.indexOf('export async function getMyLeagueMatchReportsAction');
  const end = action.indexOf('export async function getMyUnreadMatchReportsCountAction', start);
  const queue = action.slice(start, end);
  assert.match(queue, /isMatchWithinClubLifetime\(raw, profile\.createdAt\)/);
  assert.match(queue, /isMatchParticipantGenerationCurrent\(raw, uid, profile\.createdAt\)/);
  const generationGate = queue.indexOf('isMatchParticipantGenerationCurrent(raw, uid, profile.createdAt)');
  const deduplication = queue.indexOf('dedupeMatchReportQueueRecords(queueCandidates)');
  const serialization = queue.indexOf('serializeMatchReportValue({');
  assert.ok(generationGate >= 0 && generationGate < deduplication && deduplication < serialization,
    'generation authorization and logical-copy deduplication must run before report serialization');
});

test('fresh Season 1 club profiles establish a lifetime cutoff for recycled-slot reports', () => {
  const createdAt = new Date('2026-11-20T15:00:00.000Z');
  const profile = createFreshSeasonOneHumanClubProfile(
    { id: 'human-club-uid', email: 'manager@example.invalid' },
    { tier: 2, group: 1, rank: 3 },
    1,
    createdAt,
  );
  assert.equal(profile.createdAt, createdAt.toISOString());
  assert.equal(isMatchWithinClubLifetime({
    startTime: '2026-11-19T15:00:00.000Z',
    resolvedAt: '2026-11-21T15:00:00.000Z',
  }, profile.createdAt), false);
  assert.equal(isMatchWithinClubLifetime({
    startTime: '2026-11-20T15:00:00.000Z',
  }, profile.createdAt), true);
});

test('server report reads, acknowledgements and unread counts enforce the current club lifetime', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const unreadCount = readFileSync(new URL('../src/app/lib/unread-match-report-count.ts', import.meta.url), 'utf8');
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  assert.match(acknowledgement, /isMatchWithinClubLifetime\(candidate\.match, profile\.createdAt\)/);
  assert.match(action, /!participant && hasValidClubCreatedAt\(profile\.createdAt\)/);
  assert.match(action, /const rankParticipant = !participant && hasValidClubCreatedAt\(profile\.createdAt\) &&\s*inGroup/);
  assert.match(action, /isMatchWithinClubLifetime\(raw, profile\.createdAt\)/);
  assert.match(unreadCount, /isMatchWithinClubLifetime\(match, profileCreatedAt\)/);
  assert.match(acknowledgement, /return \{ success: false, error: 'MATCH_ACCESS_DENIED' \}/);
});

test('unread report queue and header badge exclude local history from a prior club lifetime', () => {
  const reports = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  const home = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');
  const topBar = readFileSync(new URL('../src/components/game/TopBar.tsx', import.meta.url), 'utf8');
  const unreadCount = readFileSync(new URL('../src/app/lib/unread-match-report-count.ts', import.meta.url), 'utf8');
  assert.match(reports, /isMatchWithinClubLifetime\(m, profile\.createdAt\)/);
  assert.match(reports, /isMatchParticipantGenerationCurrent\(m, user\.uid, profile\.createdAt\)/);
  assert.match(reports, /if \(!user \|\| !rank \|\| !profile \|\| unreadCutoff === null\) return \[\]/);
  assert.match(topBar, /getMyUnreadMatchReportsCountAction/);
  assert.match(unreadCount, /isMatchWithinClubLifetime\(match, profileCreatedAt\)/);
  assert.doesNotMatch(home, /isMatchWithinClubLifetime|profile\.createdAt/);
  assert.match(home, /!isMatchReportFinished\(m\)/);
});

test('match player only restores local reports owned by the current manager and club lifetime', () => {
  const page = readFileSync(new URL('../src/app/match/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /isMatchReportForManager\(match, user\.uid, localLeagueContext, collectionName\)/);
  assert.match(page, /isMatchWithinClubLifetime\(localCandidate, profile\.createdAt\)/);
  assert.match(page, /shouldRejectLocalMatchReportFallback\(response\.error\)/);
  assert.match(page, /shouldRejectLocalMatchReportFallback\(error\)/);
});

test('authoritative report lookup and authorization failures never render stale local copies', () => {
  for (const error of [
    'INVALID_MATCH_ID',
    'INVALID_MATCH_COLLECTION',
    'MATCH_COLLECTION_REQUIRED',
    'MATCH_ACCESS_DENIED',
    'MATCH_NOT_FOUND',
    'UNAUTHENTICATED',
    'UNAUTHORIZED',
    'PERMISSION_DENIED',
    'auth/id-token-expired',
  ]) {
    assert.equal(shouldRejectLocalMatchReportFallback(error), true, error);
  }
  assert.equal(shouldRejectLocalMatchReportFallback('auth/network-request-failed'), false);
  assert.equal(shouldRejectLocalMatchReportFallback(new Error('fetch failed')), false);
});

test('local report restoration uses UID identity for every mode and scoped rank only for league', () => {
  const league = { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 };
  assert.equal(isMatchReportForManager({ homeUid: 'manager-1' }, 'manager-1', league, 'cup_matches'), true);
  assert.equal(isMatchReportForManager({ challengerId: 'manager-1' }, 'manager-1', league, 'association_matches_v1'), true);
  assert.equal(isMatchReportForManager({ homeRank: 3, awayRank: 4, type: 'cup' }, 'manager-1', league, 'cup_matches'), false);
  assert.equal(isMatchReportForManager({ homeRank: 3, awayRank: 4, type: 'league', leagueId: 'ALPHA', level: 2, groupId: 'G1' }, 'manager-1', league, 'matches_v2'), true);
  assert.equal(isMatchReportForManager({ homeRank: 3, awayRank: 4, type: 'league', leagueId: 'ALPHA', level: 2, groupId: 'G2' }, 'manager-1', league, 'matches_v2'), false);
});


test('friendly and association report subscriptions are scoped to the current club lifetime', () => {
  const reports = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  assert.match(reports, /isMatchWithinClubLifetime\(m, profile\.createdAt\).*friendly/);
  assert.match(reports, /isMatchWithinClubLifetime\(m, profile\.createdAt\).*basket/);
});


test('match report completion accepts explicit and terminal status variants consistently', () => {
  assert.equal(isMatchReportFinished({ isFinished: true, status: 'scheduled' }), true);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'finished' }), true);
  assert.equal(isMatchReportFinished({ status: 'COMPLETED' }), true);
  assert.equal(isMatchReportFinished({ status: 'resolved' }), true);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'scheduled' }), false);
  assert.equal(isMatchReportFinished({}), false);
});

test('reports queue uses the shared completion predicate for every game mode', () => {
  const page = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /isMatchReportFinished\(m\)/);
  assert.doesNotMatch(page, /m\?\.isFinished === true|m\?\.isFinished !== false/);
});

test('view acknowledgement discovers bounded matchInstanceId mirrors and updates only existing authorized copies', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  assert.match(action, /markMatchViewedWithDb/);
  assert.match(acknowledgement, /const candidates = MATCH_REPORT_COLLECTIONS\.map/);
  assert.match(acknowledgement, /candidates\.map\(candidate => tx\.get\(candidate\.ref\)\)/);
  assert.match(acknowledgement, /where\('matchInstanceId', '==', selectedInstanceId\)/);
  assert.match(acknowledgement, /tx\.get\(query\)/);
  assert.match(acknowledgement, /MAX_MATCH_REPORT_MIRRORS_PER_COLLECTION/);
  assert.match(acknowledgement, /MATCH_REPORT_MIRROR_SET_TOO_LARGE/);
  assert.match(acknowledgement, /export type MatchReportAcknowledgementResult/);
  assert.match(acknowledgement, /collections: string\[\]/);
  assert.match(acknowledgement, /documents: Array<\{ id: string; collectionName: string \}>/);
  const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
  assert.match(store, /result\.documents/);
  assert.match(store, /'error' in result/);
  assert.match(store, /acknowledgedScopedIds\.has\(scopedId\)/);
  assert.match(store, /rememberViewedMatchId\(document\.id, document\.collectionName\)/);
  assert.match(acknowledgement, /copiesToAcknowledge/);
  assert.match(acknowledgement, /tx\.update\(candidate\.ref, \{\s*seen: true/);
  assert.match(acknowledgement, /persisted: true/);
  assert.match(acknowledgement, /MATCH_NOT_FINISHED/);
  assert.match(acknowledgement, /MATCH_NOT_FOUND/);
  assert.doesNotMatch(acknowledgement, /localOnly: true/);
  assert.doesNotMatch(acknowledgement, /await ref\.set\(\{\s*seen: true/);
});

test('all Beta game mutation paths honor either fresh Season 1 reset marker', () => {
  const guardedPaths = [
    '../src/app/actions/cup-engine.ts',
    '../src/app/actions/tournament-system.ts',
    '../src/app/lib/match-report-acknowledgement.ts',
    '../src/app/actions/season-cycle.ts',
    '../src/app/actions/universal-match-resolver.ts',
    '../src/app/api/registration/initialize/route.ts',
    '../src/app/lib/auction-expiry-sweep.ts',
    '../src/app/actions/autonomous-cycle.ts',
    '../src/app/actions/season-init.ts',
    '../src/app/actions/season-calendar.ts',
    '../src/app/actions/season-rollover-lock.ts',
  ];
  for (const relativePath of guardedPaths) {
    const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8');
    assert.match(source, /stagingSeasonOneResetInProgress === true/, relativePath);
    assert.match(source, /stagingFreshSeasonOneReset === true/, relativePath);
  }
});

test('Universal Match Core and Pyramid Cup share the terminal match-report predicate', () => {
  const universal = readFileSync(new URL('../src/app/actions/universal-match-resolver.ts', import.meta.url), 'utf8');
  const cup = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  assert.match(universal, /isMatchReportFinished\(match\)/);
  assert.match(cup, /isMatchReportFinished\(match\)/);
  assert.equal(isMatchReportFinished({ isFinished: false, status: 'resolved' }), true);
});


test('match report lookup prefers a completed canonical copy over an unfinished legacy mirror', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  assert.match(action, /const collections = requestedCollection \? \[requestedCollection\] : MATCH_REPORT_COLLECTIONS/);
  assert.match(action, /Promise\.all\(collections\.map/);
  assert.match(action, /isCanonicalMatchReportCopy/);
  assert.match(action, /Number\(isMatchReportFinished\(right\.match\)\) - Number\(isMatchReportFinished\(left\.match\)\)/);
  assert.match(action, /Number\(isCanonicalMatchReportCopy\(right\.collectionName, right\.match\)\)/);
});


test('home dashboard keeps its live clock and renders the computed season transition state', () => {
  const home = readFileSync(new URL('../src/app/page.tsx', import.meta.url), 'utf8');
  assert.match(home, /setInterval\(\(\) => setNow\(getMoscowTime\(\)\), 1000\)/);
  assert.match(home, /const cardCountdown = showOffseason/);
  assert.match(home, /const cardTitle = showOffseason/);
  assert.match(home, /\{cardTitle\}/);
  assert.match(home, /\{cardStatusLabel\}/);
  assert.match(home, /showOffseason \? "\/roster" : "\/matches"/);
  assert.match(home, /toMillis\(a\.startTime\)/);
  assert.doesNotMatch(home, /groupPlayers/);
});


test('server league report queue deduplicates logical copies before serializing one card per match', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const start = action.indexOf('export async function getMyLeagueMatchReportsAction');
  const end = action.indexOf('export async function getMyUnreadMatchReportsCountAction', start);
  const queue = action.slice(start, end);
  assert.match(queue, /dedupeMatchReportQueueRecords\(queueCandidates\)/);
  assert.ok(queue.indexOf('dedupeMatchReportQueueRecords(queueCandidates)') < queue.indexOf('serializeMatchReport'));
  assert.match(queue, /reportCollection: MATCH_COLLECTIONS\.league/);
});

test('league report queue and unread badge retain unviewed reports across season boundaries', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const queueStart = action.indexOf('export async function getMyLeagueMatchReportsAction');
  const badgeStart = action.indexOf('export async function getMyUnreadMatchReportsCountAction');
  const queue = action.slice(queueStart, badgeStart);
  const badge = action.slice(badgeStart);

  const queryHelper = readFileSync(new URL('../src/app/lib/match-report-query.ts', import.meta.url), 'utf8');

  assert.match(queue, /MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS/);
  assert.match(queue, /createMatchReportParticipantFilter\(uid, MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS\)/);
  assert.match(queue, /where\('season', '==', season\)/);
  assert.match(queue, /where\('leagueId', '==', leagueId\)/);
  assert.match(queue, /isMatchReportParticipant\(raw, uid\)/);
  assert.match(queue, /isMatchWithinClubLifetime\(raw, profile\.createdAt\)/);

  assert.match(badge, /where\('season', '==', season\)/);
  assert.match(badge, /where\('leagueId', '==', league\.leagueId\)/);
  assert.match(badge, /MATCH_REPORT_PARTICIPANT_QUERY_GROUPS\.map/);
  assert.match(badge, /createMatchReportParticipantFilter\(uid, fields\)/);
  assert.match(badge, /countUnreadMatchReportRecords\(/);
  assert.doesNotMatch(badge, /querySpecs/);
  assert.match(queryHelper, /'homeId'[\s\S]*'awayId'[\s\S]*'homeUid'[\s\S]*'awayUid'[\s\S]*'hostId'[\s\S]*'challengerId'/);
});

test('league report queue does not discard completed legacy results solely because resolvedAt is absent', () => {
  const page = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
  const start = page.indexOf('const league = currentClubPersonal');
  const end = page.indexOf('const cup = currentClubPersonal', start);
  const leagueFilter = page.slice(start, end);
  assert.match(page, /const currentClubPersonal = personal\.filter\(\(m: any\) => isMatchWithinClubLifetime\(m, profile\.createdAt\) && isMatchParticipantGenerationCurrent\(m, user\.uid, profile\.createdAt\) && isAfterUnreadCutoff\(m\)\)/);
  assert.match(leagueFilter, /isMatchReportFinished\(m\)/);
  assert.match(leagueFilter, /\.filter\(\(m: any\) => m\.seen !== true && m\.reportStatus !== 'viewed' && !isLocallyViewed\(m\)\)/);
  assert.doesNotMatch(leagueFilter, /const resolved|regTime/);
});


test('manager side identity uses UIDs across modes and restricts rank fallback to the exact league group', () => {
  const league = { leagueId: 'ALPHA', level: 2, groupId: 'G1', rank: 3 };
  const cupReport = {
    type: 'cup',
    reportCollection: 'cup_matches',
    leagueId: 'ALPHA',
    level: 2,
    groupId: 'G1',
    homeRank: 3,
    awayRank: 5,
  };
  assert.equal(isLeagueReportForCurrentGroup(cupReport, league), false);
  assert.equal(isMatchSideForManager(cupReport, 'home', 'manager-uid', league), false);
  assert.equal(isMatchSideForManager({ ...cupReport, homeUid: 'manager-uid' }, 'home', 'manager-uid', league), true);

  const legacyLeagueReport = {
    type: 'league',
    reportCollection: 'matches_v2',
    leagueId: 'ALPHA',
    level: 2,
    groupId: 'G1',
    homeRank: 3,
    awayRank: 5,
  };
  assert.equal(isLeagueReportForCurrentGroup(legacyLeagueReport, league), true);
  assert.equal(isMatchSideForManager(legacyLeagueReport, 'home', 'manager-uid', league), true);
  assert.equal(isMatchSideForManager(legacyLeagueReport, 'away', 'manager-uid', league), false);
  assert.equal(isLeagueReportForCurrentGroup({ ...legacyLeagueReport, groupId: 'G2' }, league), false);
  assert.equal(isLeagueReportForCurrentGroup({ ...legacyLeagueReport, leagueId: 'BETA' }, league), false);
  assert.equal(isLeagueReportForCurrentGroup({ ...legacyLeagueReport, reportCollection: 'cup_matches' }, league), false);
});

test('match competition labels preserve actual game mode and best-of format', () => {
  assert.equal(getMatchCompetitionLabel({ type: 'cup', bestOf: 3 }, 'ru'), 'КУБОК ПИРАМИДЫ · BO3');
  assert.equal(getMatchCompetitionLabel({ type: 'tournament', matchFormat: 'BO2' }, 'en'), 'TOURNAMENT · BO2');
  assert.equal(getMatchCompetitionLabel({ reportCollection: 'matches_v2', bestOf: 1 }, 'ru'), 'ЛИГА · BO1');
  assert.equal(getMatchCompetitionLabel({ type: 'friendly' }, 'ru'), 'ТОВАРИЩЕСКИЙ МАТЧ');
  assert.equal(getMatchCompetitionLabel({ matchType: 'cw-basket', bestOf: 3 }, 'ru'), 'КЛУБНАЯ ВОЙНА · BO3');
  assert.equal(getMatchCompetitionLabel({ type: 'scrim' }, 'en'), 'SCRIM');
  assert.equal(getMatchCompetitionLabel({ type: 'tournament', bestOf: 2 }, 'de'), 'TOURNAMENT · BO2');
});

test('technical decision reasons are translated for known Pyramid Cup fallbacks', () => {
  assert.equal(getTechnicalDecisionReason({ technicalDecision: false }, 'ru'), null);
  assert.equal(
    getTechnicalDecisionReason({
      technicalDecision: true,
      technicalDecisionReason: 'Cup round deadline reached before match core completed',
    }, 'ru'),
    'Срок раунда Кубка истёк до завершения симуляции матча.',
  );
  assert.equal(
    getTechnicalDecisionReason({ technicalDecision: true }, 'en'),
    'The match result was decided administratively.',
  );
  assert.equal(getTechnicalDecisionReason({ technicalDecision: true }, 'de'), 'The match result was decided administratively.');
});


test('ambiguous cross-collection report IDs require an explicit collection before read or acknowledgement', () => {
  const action = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  const lookup = action.slice(action.indexOf('export async function getMatchReportAction'), action.indexOf('export async function markMatchViewedAction'));
  assert.match(lookup, /if \(reportKeys\.size > 1\) return \{ success: false, error: 'MATCH_COLLECTION_REQUIRED' \}/);
  assert.match(acknowledgement, /if \(reportKeys\.size > 1\) return \{ success: false, error: 'MATCH_COLLECTION_REQUIRED' \}/);
  assert.match(lookup, /INVALID_MATCH_COLLECTION/);
  assert.match(acknowledgement, /INVALID_MATCH_COLLECTION/);
});


test('league report identity requires complete versioned generations while unmarked legacy fixtures remain time-compatible', () => {
  const generation = Date.parse('2026-11-30T12:00:00.000Z');
  const awayGeneration = Date.parse('2026-10-30T12:00:00.000Z');
  const match = {
    type: 'league',
    homeId: 'manager-1',
    awayId: 'manager-2',
    participantGenerationVersion: 1,
    homeClubCreatedAtMs: generation,
    awayClubCreatedAtMs: awayGeneration,
  };
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-1', new Date(generation)), true);
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-1', new Date(generation + 1)), false);
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-2', new Date(awayGeneration)), true);
  assert.equal(isMatchParticipantGenerationCurrent(match, 'manager-2', new Date(generation)), false);

  const partial = { ...match };
  delete partial.awayClubCreatedAtMs;
  assert.equal(isMatchParticipantGenerationCurrent(partial, 'manager-1', new Date(generation)), false);
  assert.equal(isMatchParticipantGenerationCurrent(partial, 'manager-2', new Date(awayGeneration)), false);
  assert.equal(isMatchParticipantGenerationCurrent({ ...match, homeClubCreatedAtMs: null }, 'manager-1', new Date(generation)), false);

  const legacy = {
    type: 'league',
    homeId: 'manager-1',
    awayId: 'manager-2',
    startTime: new Date(generation),
  };
  assert.equal(isMatchParticipantGenerationCurrent(legacy, 'manager-1', new Date(generation)), true);
  assert.equal(isMatchParticipantGenerationCurrent(legacy, 'manager-2', new Date(generation)), true);
});
