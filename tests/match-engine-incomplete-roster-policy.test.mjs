import test from 'node:test';
import assert from 'node:assert/strict';

test('incomplete roster fallback is deterministic and marks every synthetic emergency substitute', async () => {
  const { calculateTeamStrength } = await import('../src/app/lib/match-simulation.ts');
  const club = {
    id: 'ROSTER_GAP_ACCEPTANCE',
    name: 'Roster Gap Acceptance',
    players: [{
      id: 'REAL_PLAYER_1',
      name: 'Registered Player',
      currentRole: 'Carry',
      overall: 70,
      form: 100,
      fatigue: 100,
      proStats: {
        lastHitting: 70, reflexes: 70, ganking: 70, positioning: 70,
        mapAwareness: 70, objectiveControl: 70, communication: 70,
        tiltResistance: 70, versatility: 70, manaManagement: 70,
      },
    }],
  };

  const first = calculateTeamStrength(club);
  const replay = calculateTeamStrength(club);
  assert.equal(first.playersUsed, 5);
  assert.equal(first.players.filter(player => player.id === 'REAL_PLAYER_1').length, 1);
  const substitutes = first.players.filter(player => player.isEmergencySubstitute === true);
  assert.equal(substitutes.length, 4);
  assert.ok(substitutes.every(player => player.substitutionReason === 'incomplete-roster'));
  assert.deepEqual(replay.players, first.players, 'same incomplete roster must produce the same emergency substitutes');
  assert.equal(new Set(first.players.map(player => player.id)).size, 5);
});
