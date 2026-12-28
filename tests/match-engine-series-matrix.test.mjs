import test from 'node:test';
import assert from 'node:assert/strict';

test('Match Engine resolves real BO1, BO2 and BO3 series to valid terminal states', { timeout: 20 * 60 * 1000 }, async () => {
  const [{ runMatchEngine }, { createDeterministicBotSquad }] = await Promise.all([
    import('../src/app/lib/match-engine.ts'),
    import('../src/app/lib/match-simulation.ts'),
  ]);
  const makeClub = (id, overall) => ({
    id,
    name: id,
    players: createDeterministicBotSquad(id, overall).map((player, index) => ({
      ...player,
      id: `${id}_P${index + 1}`,
      form: 90,
      fatigue: 95,
      chemistryMatches: 25,
    })),
  });

  const teamA = makeClub('SERIES_MATRIX_A', 65);
  const teamB = makeClub('SERIES_MATRIX_B', 64);
  for (const bestOf of [1, 2, 3]) {
    const sampleCount = 150;
    for (let index = 0; index < sampleCount; index += 1) {
      const matchId = `SERIES_MATRIX_BO${bestOf}_${String(index).padStart(3, '0')}`;
      const request = { matchId, mode: bestOf === 3 ? 'cup' : 'league', bestOf, teamA, teamB };
      const result = runMatchEngine(request);
      const [a, b] = result.seriesScore.split('-').map(Number);
      assert.ok(Number.isInteger(a) && Number.isInteger(b));
      assert.ok(result.games.length >= 1 && result.games.length <= bestOf);
      assert.equal(result.games.length, a + b);
      if (bestOf === 1) {
        assert.equal(a + b, 1);
        assert.ok(result.winnerSide === 'home' || result.winnerSide === 'away');
      } else if (bestOf === 2) {
        assert.equal(result.games.length, 2);
        assert.ok((a === 1 && b === 1 && result.winnerSide === 'draw') ||
          (a === 2 && b === 0 && result.winnerSide === 'home') ||
          (a === 0 && b === 2 && result.winnerSide === 'away'));
      } else {
        assert.ok((a === 2 && (b === 0 || b === 1)) || (b === 2 && (a === 0 || a === 1)),
          `invalid BO3 terminal score ${result.seriesScore} for ${matchId}`);
        assert.ok(result.winnerSide === 'home' || result.winnerSide === 'away');
      }
      const replay = runMatchEngine(request);
      assert.deepEqual(replay, result, `BO${bestOf} ${matchId} must be deterministic`);
    }
  }
});

test('resumed BO3 series only simulates the remaining games and preserves the accumulated score', async () => {
  const [{ runMatchEngine }, { createDeterministicBotSquad }] = await Promise.all([
    import('../src/app/lib/match-engine.ts'),
    import('../src/app/lib/match-simulation.ts'),
  ]);
  const teamA = { id: 'RESUME_A', name: 'Resume A', players: createDeterministicBotSquad('RESUME_A', 65) };
  const teamB = { id: 'RESUME_B', name: 'Resume B', players: createDeterministicBotSquad('RESUME_B', 65) };
  const result = runMatchEngine({
    matchId: 'SERIES_MATRIX_RESUME_BO3',
    mode: 'cup',
    bestOf: 3,
    existingScore: { a: 1, b: 0 },
    teamA,
    teamB,
  });
  const [a, b] = result.seriesScore.split('-').map(Number);
  assert.ok(a === 2 || b === 2);
  assert.equal(result.games.length, a + b - 1);
});
