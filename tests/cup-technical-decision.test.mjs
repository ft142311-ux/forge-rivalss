import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing source section: ${startMarker}`);
  return source.slice(start, end);
}

test('Pyramid Cup deadline fallback is transactional and fenced against a Season 1 reset', () => {
  const fallback = section('async function finishTechnically', 'async function repairCurrentRoundFixtures');
  assert.match(fallback, /db\.runTransaction\(async \(tx: any\) =>/);
  assert.match(fallback, /stagingSeasonOneResetInProgress === true/);
  assert.match(fallback, /stagingFreshSeasonOneReset === true/);
  assert.match(fallback, /const snap = await tx\.get\(ref\)/);
  assert.match(fallback, /if \(terminal && existing\.winnerId\)/);
  assert.match(fallback, /if \(terminal\)/);
});

test('a completed knockout draw without a winner uses the stronger frozen seed and preserves its report', () => {
  const fallback = section('async function finishTechnically', 'async function repairCurrentRoundFixtures');
  assert.match(fallback, /const stronger = pairing\.home!\.seed < pairing\.away!\.seed \? pairing\.home! : pairing\.away!/);
  assert.match(fallback, /if \(terminal\) \{[\s\S]*?winnerId: stronger\.id/);
  assert.match(fallback, /technicalDecisionReason: 'Completed cup knockout draw resolved by deterministic seed tie-break'/);
  assert.match(fallback, /reportStatus: existing\.reportStatus === 'viewed' \? 'viewed' : 'new'/);
  assert.match(fallback, /seen: existing\.seen === true/);
});

test('missed BO1 and BO3 deadlines produce decisive technical results without affecting league standings', () => {
  const fallback = section('async function finishTechnically', 'async function repairCurrentRoundFixtures');
  assert.match(fallback, /const bestOf = round === ROUND_COUNT \? 3 : 1/);
  assert.match(fallback, /const scoreA = bestOf === 3 \? \(homeWon \? 2 : 0\) : \(homeWon \? 1 : 0\)/);
  assert.match(fallback, /const scoreB = bestOf === 3 \? \(homeWon \? 0 : 2\) : \(homeWon \? 0 : 1\)/);
  assert.match(fallback, /technicalDecision: true/);
  assert.match(fallback, /affectsLeagueStandings: false/);
  assert.match(fallback, /technicalDecisionReason: 'Cup round deadline reached before match core completed'/);
});

test('Cup Match Core gets the opportunity to finish before the deterministic deadline fallback', () => {
  const cycle = source.slice(source.indexOf('export async function runPyramidCupCycle'));
  const resolveCore = cycle.indexOf('resolveUniversalMatchDocument');
  const deadlineCheck = cycle.indexOf('now >= nextRoundDeadline');
  const fallbackCall = cycle.indexOf('finishTechnically(db, season, round, pairing, matchCollection)');
  assert.ok(resolveCore >= 0 && deadlineCheck > resolveCore && fallbackCall > deadlineCheck);
  assert.match(cycle, /if \(Number\.isFinite\(startMs\) && startMs > now\) continue/);
  assert.match(cycle, /expectedCompetition: 'pyramid-cup'/);
});

test('a previously committed winner is never replaced by a later technical fallback retry', () => {
  const fallback = section('async function finishTechnically', 'async function repairCurrentRoundFixtures');
  const terminalWinner = fallback.indexOf('if (terminal && existing.winnerId)');
  const drawTieBreak = fallback.indexOf('if (terminal) {', terminalWinner + 1);
  const deadlineWinner = fallback.indexOf('const stronger =', drawTieBreak + 1);
  assert.ok(terminalWinner >= 0 && drawTieBreak > terminalWinner && deadlineWinner > drawTieBreak);
  assert.match(fallback, /return true;[\s\S]*?\/\/ A completed knockout draw still needs a bracket winner/);
});
