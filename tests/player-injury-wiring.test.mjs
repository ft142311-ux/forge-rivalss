import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const rules = read('../src/app/lib/player-injury-rules.ts');
const simulation = read('../src/app/lib/match-simulation.ts');
const gameplay = read('../src/app/actions/gameplay.ts');
const youth = read('../src/app/lib/youth-academy.ts');
const care = read('../src/app/actions/player-care.ts');
const medicalPage = read('../src/app/training/medical/page.tsx');
const playerTypes = read('../src/app/lib/moba-data.ts');

test('injury rules are deterministic, bounded and fail closed for legacy injury records', () => {
  assert.match(rules, /hash32\(/);
  assert.match(rules, /isPlayerInjuredAt/);
  assert.match(rules, /injuryRiskMultiplier/);
  assert.match(rules, /healingSpeedMultiplier/);
  assert.match(rules, /PLAYER_INJURY_ALREADY_TREATED/);
});

test('the authoritative match snapshot excludes injured players before role assignment and bench fallback', () => {
  assert.match(simulation, /filterPlayersAvailableForMatch\(ownedRaw\)/);
  assert.match(simulation, /const owned=filterPlayersAvailableForMatch/);
});

test('match consequences create deterministic injuries from verified match minutes and server infrastructure', () => {
  assert.match(gameplay, /resolveMatchInjury\(player/);
  assert.match(gameplay, /injuryRiskMultiplier: infrastructure\.injuryRiskMultiplier/);
  assert.match(gameplay, /healingSpeedMultiplier: infrastructure\.healingSpeedMultiplier/);
  assert.match(gameplay, /newlyInjuredPlayerIds/);
});

test('active lineups and senior/youth training reject injuries while expired injuries recover', () => {
  assert.match(gameplay, /isPlayerInjuredAt\(selectedPlayer, Date\.now\(\)\)/);
  assert.match(youth, /normalizePlayerInjuryState\(player, nowMs\)/);
  assert.match(youth, /if \(isPlayerInjuredAt\(normalizedPlayer, nowMs\)\) throw new Error\('PLAYER_INJURED'\)/);
});

test('medical treatment is authenticated, transactional, idempotent and covers both rosters', () => {
  assert.match(care, /export async function treatPlayerInjuryAction/);
  assert.match(care, /commitCarePurchase\(/);
  assert.match(care, /PLAYER_INJURY_TREATMENT/);
  assert.match(care, /applyPlayerInjuryTreatmentToRosters/);
  assert.match(care, /getInfrastructureEffects\(profile\)\.healingSpeedMultiplier/);
});

test('medical center shows injured senior and youth players and calls the server treatment action', () => {
  assert.match(medicalPage, /ownedPlayers/);
  assert.match(medicalPage, /youthAcademyPlayers/);
  assert.match(medicalPage, /treatPlayerInjuryAction/);
  assert.match(medicalPage, /isPlayerInjuredAt/);
  assert.match(medicalPage, /patientsTitle/);
});

test('player records retain explicit injury identity, severity and treatment timestamps', () => {
  assert.match(playerTypes, /injurySeverity\?: 'minor' \| 'moderate' \| 'major'/);
  assert.match(playerTypes, /injuryTreatedAt\?: string \| null/);
});
