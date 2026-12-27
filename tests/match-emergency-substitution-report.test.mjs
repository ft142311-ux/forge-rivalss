import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTeamStrength, simulateMatchCore } from '../src/app/lib/match-simulation.ts';

function player(id, role) {
  return {
    id,
    name: id,
    role,
    currentRole: role,
    overallRating: 70,
    form: 100,
    fatigue: 100,
    chemistryMatches: 30,
    proStats: {
      lastHitting: 70, mapAwareness: 70, positioning: 70, reflexes: 70,
      manaManagement: 70, objectiveControl: 70, communication: 70,
      tiltResistance: 70, versatility: 70, ganking: 70,
    },
  };
}

test('incomplete roster padding is explicitly marked as emergency substitutes', () => {
  const result = calculateTeamStrength({
    id: 'human-club',
    name: 'Human Club',
    players: [player('carry-1', 'Carry'), player('mid-1', 'Midlaner')],
  });
  assert.equal(result.playersUsed, 5);
  const emergency = result.players.filter(p => p.isEmergencySubstitute === true);
  assert.equal(emergency.length, 3);
  assert.ok(emergency.every(p => p.substitutionReason === 'incomplete-roster'));
  assert.equal(result.players.filter(p => !p.isEmergencySubstitute).length, 2);
});

test('a complete roster is not mislabeled as emergency-filled', () => {
  const roles = ['Carry', 'Midlaner', 'Tank', 'Jungler', 'Support'];
  const result = calculateTeamStrength({
    id: 'complete-club',
    name: 'Complete Club',
    players: roles.map((role, index) => player('p' + index, role)),
  });
  assert.equal(result.playersUsed, 5);
  assert.equal(result.players.some(p => p.isEmergencySubstitute === true), false);
});

test('match scoreboard preserves emergency-substitute provenance', () => {
  const result = simulateMatchCore({
    matchId: 'emergency-roster-report-test',
    bestOf: 1,
    teamA: {
      id: 'short-home',
      name: 'Short Home',
      players: [player('home-carry', 'Carry')],
    },
    teamB: {
      id: 'full-away',
      name: 'Full Away',
      players: ['Carry', 'Midlaner', 'Tank', 'Jungler', 'Support'].map((role, index) => player('away-' + index, role)),
    },
  });
  const homeEmergency = result.games[0].scoreboard.filter(p => p.team === 'Short Home' && p.isEmergencySubstitute);
  assert.equal(homeEmergency.length, 4);
  assert.ok(homeEmergency.every(p => p.substitutionReason === 'incomplete-roster'));
  assert.equal(result.games[0].scoreboard.filter(p => p.team === 'Full Away' && p.isEmergencySubstitute).length, 0);
});
