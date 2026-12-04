import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = readFileSync(new URL('../src/app/lib/store.tsx', import.meta.url), 'utf8');
const matchPage = readFileSync(new URL('../src/app/match/page.tsx', import.meta.url), 'utf8');
const reportsPage = readFileSync(new URL('../src/app/reports/page.tsx', import.meta.url), 'utf8');
const matchReportAction = readFileSync(new URL('../src/app/actions/match-report.ts', import.meta.url), 'utf8');
const topBar = readFileSync(new URL('../src/components/game/TopBar.tsx', import.meta.url), 'utf8');
const reportEvents = readFileSync(new URL('../src/app/lib/match-report-events.ts', import.meta.url), 'utf8');

test('view acknowledgement waits for server acceptance and propagates every acknowledged mirror into local state', () => {
  const start = store.indexOf('const markMatchIdAsSeen = useCallback(async');
  assert.notEqual(start, -1);
  const end = store.indexOf('const sendGift = useCallback', start);
  const block = store.slice(start, end);
  const serverAcknowledgement = block.indexOf('await markMatchViewedAction(idToken, matchId, reportCollection)');
  const localAcknowledgement = block.indexOf('for (const document of acknowledgedDocuments)');
  assert.ok(serverAcknowledgement >= 0 && localAcknowledgement > serverAcknowledgement);
  assert.ok(block.includes('rememberViewedMatchId(document.id, document.collectionName)'));
  assert.match(block, /result\.persisted !== true/);
  assert.match(block, /acknowledgedScopedIds\.has\(scopedId\)/);
  assert.match(block, /return true/);
  assert.match(block, /return false/);
  assert.doesNotMatch(block, /void\s*\(async\s*\(\)/);
});

test('scheduled match previews can exit without acknowledging a report', () => {
  assert.match(matchPage, /isMatchReportFinished/);
  const start = matchPage.indexOf('const handleNext = async');
  const end = matchPage.indexOf('if (isUserLoading', start);
  const handler = matchPage.slice(start, end);
  assert.match(handler, /if \(isMatchReportFinished\(matchData\)\)/);
  assert.ok(handler.indexOf('await markMatchIdAsSeen(viewedId, String(matchData?.reportCollection || matchCollectionFromUrl || \'\') || undefined)') < handler.indexOf("router.replace('/')"));
  assert.match(handler, /if \(!acknowledged\)[\s\S]*?return;/);
  assert.match(handler, /Upcoming or scheduled matches may be inspected/);
});

test('server refuses acknowledgements for missing, unauthorized or unfinished report documents', () => {
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  assert.match(acknowledgement, /if \(!initialRecords\.length\) return \{ success: false, error: 'MATCH_NOT_FOUND' \}/);
  assert.match(acknowledgement, /if \(!selectedCandidate\.finished\) return \{ success: false, error: 'MATCH_NOT_FINISHED' \}/);
  assert.match(acknowledgement, /isMatchReportFinished\(candidate\.match\)/);
  assert.match(acknowledgement, /MATCH_ACCESS_DENIED/);
  assert.doesNotMatch(acknowledgement, /localOnly: true/);
});

test('finishing a report waits for the viewed acknowledgement before leaving', () => {
  assert.match(matchPage, /const handleNext = async/);
  assert.match(matchPage, /await markMatchIdAsSeen\(viewedId, String\(matchData\?\.reportCollection \|\| matchCollectionFromUrl \|\| ''\) \|\| undefined\)/);
  assert.match(matchPage, /disabled=\{isFinalizingReview\}/);
});

test('reports queue excludes locally and server-marked viewed matches', () => {
  assert.match(reportsPage, /!isLocallyViewed\(m\)/);
  assert.match(reportsPage, /m\.seen !== true/);
  assert.match(reportsPage, /m\.reportStatus !== 'viewed'/);
});


test('report lookup, league queue and acknowledgement share every participant identity field', () => {
  const authorization = readFileSync(new URL('../src/app/lib/match-report-authorization.ts', import.meta.url), 'utf8');
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  const getReport = matchReportAction.slice(
    matchReportAction.indexOf('export async function getMatchReportAction'),
    matchReportAction.indexOf('export async function markMatchViewedAction'),
  );
  const leagueReports = matchReportAction.slice(
    matchReportAction.indexOf('export async function getMyLeagueMatchReportsAction'),
    matchReportAction.indexOf('export async function getMyUnreadMatchReportsCountAction'),
  );
  for (const field of ['homeId', 'awayId', 'homeUid', 'awayUid', 'hostId', 'challengerId']) {
    assert.match(authorization, new RegExp(`match\\?\\.${field}`));
  }
  assert.match(getReport, /isMatchReportParticipant\(match, uid\)/);
  assert.match(acknowledgement, /isMatchReportParticipant\(candidate\.match, uid\)/);
  assert.match(leagueReports, /isMatchReportParticipant\(raw, uid\)/);
  assert.doesNotMatch(leagueReports, /raw\.homeId \|\| raw\.homeUid/);
});

test('view acknowledgement rechecks the reset marker and acknowledges only selected logical mirrors in one transaction', () => {
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  assert.ok(acknowledgement.includes('db.runTransaction(async (tx: any) =>'));
  assert.ok(acknowledgement.includes('tx.get(configRef)'));
  assert.ok(acknowledgement.includes('stagingSeasonOneResetInProgress'));
  assert.match(acknowledgement, /const candidates = MATCH_REPORT_COLLECTIONS\.map/);
  assert.match(acknowledgement, /candidates\.map\(candidate => tx\.get\(candidate\.ref\)\)/);
  assert.match(acknowledgement, /where\('matchInstanceId', '==', selectedInstanceId\)/);
  assert.match(acknowledgement, /requestedCollection/);
  assert.match(acknowledgement, /copiesToAcknowledge/);
  assert.match(acknowledgement, /initialRecords\.length/);
  assert.match(acknowledgement, /tx\.update\(candidate\.ref/);
  assert.match(acknowledgement, /updatedCopies: copiesToAcknowledge\.length/);
  assert.ok(acknowledgement.indexOf('Promise.all') < acknowledgement.indexOf('tx.update(candidate.ref'));
  assert.ok(!acknowledgement.includes('await ref.update('));
});

test('legacy rank-based report access requires exact league, group and division coordinates', () => {
  const authorization = readFileSync(new URL('../src/app/lib/match-report-authorization.ts', import.meta.url), 'utf8');
  const acknowledgement = readFileSync(new URL('../src/app/lib/match-report-acknowledgement.ts', import.meta.url), 'utf8');
  assert.match(authorization, /export async function isRankBasedLeagueParticipant/);
  assert.match(authorization, /collectionName !== MATCH_COLLECTIONS\.league/);
  assert.match(authorization, /profile\.selectedLeagueId \|\| ''\) === leagueId/);
  assert.match(authorization, /profile\.groupId \|\| ''\) === groupId/);
  assert.match(authorization, /Number\(profile\.leagueLevel\) === level/);
  assert.match(authorization, /\[homeRank, awayRank\]\.includes\(Number\(profile\.rank\)\)/);
  assert.match(acknowledgement, /await isRankBasedLeagueParticipant\(db, uid, candidate\.match, candidate\.collectionName, profile\)/);
  assert.match(matchReportAction, /isCanonicalMatchReportCopy/);
  assert.match(matchReportAction, /isMatchReportFinished\(right\.match\)/);
});

test('reports queue aggregates the canonical training collection for trial reports', () => {
  const aggregationStart = reportsPage.indexOf('const personal = [');
  const aggregationEnd = reportsPage.indexOf(';', aggregationStart);
  assert.ok(aggregationStart >= 0 && aggregationEnd > aggregationStart);
  const aggregation = reportsPage.slice(aggregationStart, aggregationEnd);
  assert.ok(aggregation.includes('...(trainingReports || [])'));
  assert.equal(aggregation.split('...(trainingReports || [])').length - 1, 1);
  assert.ok(reportsPage.includes("m?.type === 'trial' || m?.matchType === 'trial' || m?.isTrial === true"));
});

test('training fixtures have their own unread report queue classification', () => {
  assert.ok(reportsPage.includes('const training = currentClubPersonal'));
  assert.ok(reportsPage.includes("m?.type === 'training' || m?.matchType === 'training'"));
  assert.ok(reportsPage.includes("source: 'training', isUnread: true"));
  assert.ok(reportsPage.includes("training: 'Тренировка'"));
  assert.ok(reportsPage.includes("training: 'Training'"));
  assert.ok(reportsPage.includes('...trial, ...training'));
});

test('the menu badge and report queue share the same one-time historical unread cutoff', () => {
  assert.match(topBar, /getReportUnreadCutoff\(user\.uid\)/);
  assert.match(topBar, /getMyUnreadMatchReportsCountAction\(await user\.getIdToken\(\), viewedIds, unreadCutoff\)/);
  assert.match(reportsPage, /getReportUnreadCutoff\(user\.uid\)/);
  assert.match(reportsPage, /getReportTimestamp\(m\) > unreadCutoff/);
  assert.match(reportsPage, /unreadCutoff === null/);
  assert.match(matchReportAction, /rawUnreadCutoff: unknown = 0/);
  assert.match(matchReportAction, /Math\.min\(requestedCutoff, Date\.now\(\)\)/);
});


test('report queue and unread badge cover every supported manager identity in non-league modes', () => {
  for (const field of ['homeId', 'awayId', 'homeUid', 'awayUid', 'hostId', 'challengerId']) {
    assert.ok(reportsPage.includes(`where('${field}', '==', user.uid)`), `report queue is missing ${field}`);
  }
  assert.ok(reportsPage.includes('const personalReportsQuery = useMemoFirebase'));
  assert.ok(reportsPage.includes('const { data: personalReports } = useCollection(personalReportsQuery)'));
  assert.ok(reportsPage.includes('...(personalReports || [])'));
  assert.equal((reportsPage.match(/useCollection\(personalReportsQuery\)/g) || []).length, 1);
  assert.match(matchReportAction, /MATCH_REPORT_PARTICIPANT_QUERY_GROUPS\.map/);
  assert.match(matchReportAction, /createMatchReportParticipantFilter\(uid, fields\)/);
  assert.doesNotMatch(matchReportAction, /querySpecs\.map|participantFields\.map/);
  for (const queryName of ['cupReportsQuery', 'friendlyReportsQuery', 'associationReportsQuery', 'tournamentReportsQuery', 'trainingReportsQuery']) {
    const queryStart = reportsPage.indexOf(`const ${queryName} =`);
    assert.ok(queryStart >= 0, `missing ${queryName}`);
    assert.ok(reportsPage.indexOf('or(', queryStart) > queryStart, `${queryName} must use an OR identity query`);
  }
  assert.ok(!reportsPage.includes('cupHomeMatches'));
  assert.ok(!reportsPage.includes('friendlyHostReports'));
  assert.ok(!reportsPage.includes('associationHostMatches'));
});

test('the report badge does not re-fetch on every route transition', () => {
  assert.match(topBar, /\}, \[user, rank\]\);/);
  assert.doesNotMatch(topBar, /\}, \[pathname, user, rank\]\);/);
});

test('legacy league report identities share one finished-match listener', () => {
  const queryStart = reportsPage.indexOf('const personalReportsQuery = useMemoFirebase');
  const queryEnd = reportsPage.indexOf('const { data: personalReports }', queryStart);
  const queryBlock = reportsPage.slice(queryStart, queryEnd);
  for (const field of ['homeId', 'awayId', 'homeUid', 'awayUid']) {
    assert.ok(queryBlock.includes(`where('${field}', '==', user.uid)`), `missing ${field} branch`);
  }
  assert.ok(queryBlock.includes("where('isFinished', '==', true)"));
  assert.match(queryBlock, /and\(\s*or\(/);
  assert.equal((reportsPage.match(/useCollection\(personalReportsQuery\)/g) || []).length, 1);
});


test('local viewed state follows the exact server-acknowledged document identities', () => {
  const start = store.indexOf('const markMatchIdAsSeen = useCallback');
  const end = store.indexOf('const sendGift = useCallback', start);
  const block = store.slice(start, end);
  assert.match(block, /Array\.isArray\(result\.collections\)/);
  assert.match(block, /Array\.isArray\(result\.documents\)/);
  assert.match(block, /acknowledgedScopedIds\.has\(scopedId\)/);
  assert.match(block, /getMatchReportCopyKey\(candidateCollection, candidateId, m\)/);
  assert.match(block, /rememberViewedMatchId\(document\.id, document\.collectionName\)/);
  assert.doesNotMatch(block, /rememberViewedMatchId\(matchId, collection\)/);
});

test('trial match history stores its collection and uses canonical copy identity', () => {
  const start = store.indexOf('const runTrialMatch = useCallback');
  const end = store.indexOf('// Keep world-sync callbacks', start);
  const block = store.slice(start, end);
  assert.match(block, /reportCollection: MATCH_COLLECTIONS\.trial/);
  assert.match(block, /upsertMatchReportHistoryEntry\(/);
  assert.doesNotMatch(block, /filter\(\(match: any\) => match\?\.id !== result\.matchId\)/);
});

test('unavailable browser storage never prevents in-memory state updates', () => {
  assert.match(store, /try \{\s*localStorage\.setItem\(STORAGE_KEY, JSON\.stringify\(newState\)\)/);
  assert.match(store, /\[STORE\] Local persistence unavailable; keeping in-memory state/);
  assert.match(store, /let saved: string \| null = null/);
  assert.match(store, /\[STORE\] Could not read local cache; continuing with server hydration/);
});


test('successful report acknowledgement immediately notifies the navigation badge', () => {
  assert.match(reportEvents, /export const MATCH_REPORT_VIEWED_EVENT = 'forge-rivals:match-report-viewed'/);
  const start = store.indexOf('const markMatchIdAsSeen = useCallback(async');
  const end = store.indexOf('const sendGift = useCallback', start);
  const action = store.slice(start, end);
  assert.ok(action.indexOf('result.persisted !== true') >= 0);
  assert.ok(action.indexOf('notifyMatchReportViewed()') > action.indexOf('setState(prev =>'));
  assert.match(topBar, /window.addEventListener\(MATCH_REPORT_VIEWED_EVENT, handleReportViewed\)/);
  assert.match(topBar, /window.removeEventListener\(MATCH_REPORT_VIEWED_EVENT, handleReportViewed\)/);
});

test('unread badge coalesces an acknowledgement that arrives during an in-flight count request', () => {
  assert.match(topBar, /let refreshQueued = false/);
  assert.match(topBar, /if \(inFlight\) \{\s*\/\/ An acknowledgement[\s\S]*?refreshQueued = true;\s*return;/);
  assert.match(topBar, /if \(refreshQueued && !cancelled && document\.visibilityState === 'visible'\)/);
  assert.match(topBar, /handleReportViewed = \(\) =>/);
});

test('temporary unread-count failures preserve the last confirmed badge value', () => {
  const refreshStart = topBar.indexOf('const refresh = async');
  const catchStart = topBar.indexOf('} catch (error) {', refreshStart);
  const finallyStart = topBar.indexOf('} finally {', catchStart);
  const catchBlock = topBar.slice(catchStart, finallyStart);
  assert.ok(catchStart >= 0 && finallyStart > catchStart);
  assert.doesNotMatch(catchBlock, /setUnreadReportsCount\(0\)/);
  assert.match(topBar, /result\?\.error === 'PLAYER_NOT_FOUND' \|\| result\?\.error === 'INVALID_MANAGER_LEAGUE_PROFILE'/);
});


test('league report queue rejects unknown or cross-mode documents stored in matches_v2', () => {
  const queueStart = matchReportAction.indexOf('export async function getMyLeagueMatchReportsAction');
  const queueEnd = matchReportAction.indexOf('export async function getMyUnreadMatchReportsCountAction', queueStart);
  const queue = matchReportAction.slice(queueStart, queueEnd);
  const canonicalGate = queue.indexOf('getMatchReportCopyKey(MATCH_COLLECTIONS.league, doc.id, raw)');
  const queueCandidateReturn = queue.indexOf('return [{');
  const deduplication = queue.indexOf('dedupeMatchReportQueueRecords(queueCandidates)');
  assert.ok(canonicalGate >= 0 && queueCandidateReturn > canonicalGate && deduplication > queueCandidateReturn);
});
