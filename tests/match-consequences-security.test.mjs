import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/gameplay.ts', import.meta.url), 'utf8');

test('match consequences require a real finished match and an authenticated participant', () => {
  const start = source.indexOf('export async function applyMatchConsequencesAction');
  const action = source.slice(start);
  assert.match(action, /MATCH_REPORT_COLLECTIONS/);
  assert.match(action, /MATCH_NOT_FOUND/);
  assert.match(action, /MATCH_NOT_FINISHED/);
  assert.match(action, /MATCH_ACCESS_DENIED/);
  assert.match(action, /storedMatchType !== safeMatchType/);
  assert.match(action, /db\.runTransaction\(async t =>/);
});

test('match consequences derive the complete owned participant set from the persisted simulation lineup', () => {
  const start = source.indexOf('export async function applyMatchConsequencesAction');
  const action = source.slice(start);
  assert.match(action, /simulation\.homeRoles : simulation\.awayRoles/);
  assert.match(action, /resolveMatchConsequencePlayerIds\(actualRoles, ownedIds, requestedIds\)/);
  assert.match(action, /readFoundationRoster\(data\.ownedPlayers \?\? \[\]\)/);
  assert.doesNotMatch(action, /new Set\(requestedIds\.length \?/);
});

test('training focus accepts only canonical skills and validates the persisted roster before writing', () => {
  const start = source.indexOf('export async function setTrainingFocusAction');
  const end = source.indexOf('export async function startDailyTrainingAction', start);
  const action = source.slice(start, end);
  assert.match(action, /safePlayerId\.length > 128/);
  assert.match(action, /isFoundationSkill\(focus\)/);
  assert.match(action, /readFoundationRoster\(data\.ownedPlayers \?\? \[\]\)/);
  assert.match(action, /TRAINING_FOCUS_INVALID/);
});

test('training minutes are derived from persisted game durations rather than caller input', () => {
  const start = source.indexOf('export async function applyMatchConsequencesAction');
  const action = source.slice(start);
  assert.match(action, /_minutesPlayed: number/);
  assert.match(action, /game\?\.duration/);
  assert.match(action, /const verifiedMinutesPlayed = Math\.min\(120, Math\.round\(minutesPlayed\)\)/);
  assert.match(action, /verifiedMinutesPlayed \/ 90/);
  assert.doesNotMatch(action, /Math\.max\(0, Math\.min\(1\.25, Number\(minutesPlayed\) \/ 90\)\)/);
});

test('match consequences are applied at most once per user and match', () => {
  const start = source.indexOf('export async function applyMatchConsequencesAction');
  const action = source.slice(start);
  assert.match(action, /match_consequence_receipts/);
  assert.match(action, /const \[matchSnap, profileSnap, receiptSnap\] = await Promise\.all/);
  assert.match(action, /if \(receiptSnap\.exists\) return \{ duplicate: true, newlyInjuredPlayerIds:/);
  assert.match(action, /t\.create\(receiptRef/);
  assert.match(action, /duplicate: transactionResult\.duplicate/);
});


test('match consequences accept every shared terminal status, including legacy resolved', () => {
  const start = source.indexOf('export async function applyMatchConsequencesAction');
  const action = source.slice(start);
  assert.match(source, /import \{ isMatchReportFinished \} from '\@\/app\/lib\/match-report-utils'/);
  assert.match(action, /if \(!isMatchReportFinished\(match\)\) \{/);
  assert.doesNotMatch(action, /\['finished', 'completed'\]\.includes/);
});
