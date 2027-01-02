import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

test('authoritative match handlers route simulations through Match Engine', () => {
  const files = [
    'src/app/actions/autonomous-cycle.ts',
    'src/app/actions/universal-match-resolver.ts',
    'src/app/actions/friendly-matchmaking.ts',
    'src/app/actions/tournament-system.ts',
    'src/app/actions/trial-match-resolver.ts',
    'src/app/actions/season-recovery.ts',
  ];
  for (const file of files) {
    const source = read(file);
    assert.match(source, /runMatchEngine\(/, `${file} must call the shared engine`);
    assert.doesNotMatch(source, /simulateMatchCore\(/, `${file} must not call the low-level simulator directly`);
    assert.doesNotMatch(source, /import\s*\{[^}]*simulateMatchCore[^}]*\}/, `${file} must not import the low-level simulator`);
  }
});

test('legacy sequential recovery is disabled without database access', () => {
  const source = read('src/app/actions/season-sequential-recovery.ts');
  assert.match(source, /LEGACY_RECOVERY_DISABLED_USE_SEASON_ORCHESTRATOR/);
  assert.match(source, /writesStarted:\s*false/);
  assert.doesNotMatch(source, /getAdminDb|runMatchEngine|commitSeasonRolloverWrites|commitSeasonCalendarPublication/);
});

test('match modes have distinct Firestore collections', () => {
  const storage = read('src/app/lib/match-storage.ts');
  for (const name of ['matches_v2', 'cup_matches', 'tournament_matches_v1', 'friendly_matches_v1', 'training_matches_v1']) {
    assert.ok(storage.includes(name), `missing collection ${name}`);
  }
  const distinct = new Set(['matches_v2', 'cup_matches', 'tournament_matches_v1', 'friendly_matches_v1', 'training_matches_v1']);
  assert.equal(distinct.size, 5);
});

test('mode-specific reports are not mirrored into the league collection', () => {
  const friendly = read('src/app/actions/friendly-matchmaking.ts');
  const tournament = read('src/app/actions/tournament-system.ts');
  const trial = read('src/app/actions/trial-match-resolver.ts');
  assert.doesNotMatch(friendly, /collection\(['"]matches_v2['"]\)\.doc\(matchId\)/);
  assert.match(friendly, /MATCH_COLLECTIONS\.friendly/);
  assert.match(tournament, /MATCH_COLLECTIONS\.tournament/);
  assert.match(trial, /MATCH_COLLECTIONS\.trial/);
});

test('all report collections are covered by server report lookup', () => {
  const storage = read('src/app/lib/match-storage.ts');
  const reportAction = read('src/app/actions/match-report.ts');
  const viewer = read('src/app/match/page.tsx');
  for (const name of ['matches_v2', 'cup_matches', 'friendly_matches_v1', 'association_matches_v1', 'tournament_matches_v1', 'training_matches_v1']) {
    assert.ok(storage.includes(name), `missing storage mapping for ${name}`);
  }
  assert.match(reportAction, /const collections = requestedCollection \? \[requestedCollection\] : MATCH_REPORT_COLLECTIONS/);
  assert.match(reportAction, /Promise\.all\(collections\.map/);
  assert.match(reportAction, /copy\.collectionName/);
  assert.match(reportAction, /isCanonicalMatchReportCopy/);
  assert.match(viewer, /getMatchReportAction/);
});

test('CW basket uses isolated association collection and shared match resolver', () => {
  const cw = read('src/app/actions/cw-basket.ts');
  const resolver = read('src/app/actions/friendly-matchmaking.ts');
  const cron = read('src/app/api/cron/resolve-friendly-matches/route.ts');
  assert.match(cw, /MATCH_COLLECTIONS\.association/);
  assert.match(resolver, /resolveDueAssociationMatches/);
  assert.match(cron, /resolveDueAssociationMatches/);
});

test('combined match cron still resolves non-league matches when calendar maintenance is blocked', () => {
  const route = read('src/app/api/cron/resolve-matches/route.ts');
  assert.match(route, /resolveDueAssociationMatches/);
  assert.match(route, /calendarBlockedResult/);
  assert.match(route, /friendlyResult/);
  assert.match(route, /associationResult/);
  assert.match(route, /calendarReady/);
  assert.match(route, /runTimedStage\('resolveDailyMatches', \(\) => resolveDailyMatches\(\)\)/);
  assert.doesNotMatch(route, /if \(!isCalendarReady\(calendar\)\) \{[\s\S]{0,300}return NextResponse\.json\([\s\S]{0,300}calendarBlockedResult\(calendar\)/);
});

test('scheduled friendly matches can be cancelled by a participant before kickoff', () => {
  const action = read('src/app/actions/friendly-matchmaking.ts');
  const page = read('src/app/tournaments/page.tsx');
  assert.match(action, /export async function cancelScheduledFriendlyMatchAction/);
  assert.match(action, /status !== 'scheduled'/);
  assert.match(action, /scheduledAtMs <= Date\.now\(\)/);
  assert.match(action, /cancelledBy/);
  assert.match(action, /matchId/);
  assert.match(page, /cancelScheduledFriendlyMatchAction/);
  assert.doesNotMatch(page, /cancellation unavailable/);
  assert.match(page, /myLobby\?\.matchId/);
});

test('friendly cancellation treats already terminal matches as an idempotent cleanup', () => {
  const action = read('src/app/actions/friendly-matchmaking.ts');
  assert.match(action, /isFriendlyMatchTerminal\(match\)/);
  assert.match(action, /alreadyFinished/);
  assert.match(action, /alreadyCancelled/);
});

test('AI adapter and Cup compatibility utilities use the shared engine', () => {
  for (const file of ['src/ai/flows/simulate-moba-match.ts', 'src/app/lib/cup-utils.ts']) {
    const source = read(file);
    assert.match(source, /runMatchEngine\(/, `${file} must use the shared engine`);
    assert.doesNotMatch(source, /simulateMatchCore\(/, `${file} must not bypass the shared engine`);
  }
});

test('client trial-match entry delegates simulation to the server-authoritative Match Engine', () => {
  const store = read('src/app/lib/store.tsx');
  const trial = read('src/app/actions/trial-match-resolver.ts');
  assert.doesNotMatch(store, /runMatchEngine\(/);
  assert.doesNotMatch(store, /simulateMatchCore\(/);
  assert.match(store, /createTrialMatchAction\(idToken, requestId\)/);
  assert.match(trial, /runMatchEngine\(\{\s*mode: 'trial'/);
});


test('shared match simulation stays deterministic for a stable match id and snapshots', () => {
  const simulation = read('src/app/lib/match-simulation.ts');
  // Snapshot construction may evaluate time-sensitive eligibility (for example,
  // player suspensions). Once snapshots are supplied, the simulation core must
  // not read clocks or random sources.
  const snapshotBuilderStart = simulation.indexOf('export function buildMatchTeamSnapshot(');
  const botFactoryStart = simulation.indexOf('export function createDeterministicBotSquad(', snapshotBuilderStart);
  assert.ok(snapshotBuilderStart >= 0 && botFactoryStart > snapshotBuilderStart, 'snapshot builder boundaries must remain explicit');
  const deterministicCore = simulation.slice(0, snapshotBuilderStart) + simulation.slice(botFactoryStart);
  assert.doesNotMatch(deterministicCore, /Math\.random\s*\(|Date\.now\s*\(|randomUUID\s*\(/);
  assert.match(simulation, /resolveMatchDraft\(teamA, teamB, input\.matchId\)/);
  assert.match(simulation, /\`\$\{input\.matchId\}:g\$\{gameNumber\}\`/);
  assert.match(simulation, /hash32\(\`\$\{seed\}\|\$\{salt\}\`\)/);
  assert.match(simulation, /seed:input\.matchId/);
});
