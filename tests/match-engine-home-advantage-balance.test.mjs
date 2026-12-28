import test from 'node:test';
import assert from 'node:assert/strict';

test('home advantage balance matrix reports paired side-swapped win rates for BO1 and BO3', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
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
      chemistryMatches: 30,
      proStats: {
        lastHitting: overall,
        reflexes: overall,
        ganking: overall,
        positioning: overall,
        mapAwareness: overall,
        objectiveControl: overall,
        communication: overall,
        tiltResistance: overall,
        versatility: overall,
        manaManagement: overall,
      },
    })),
  });

  const cohorts = [
    { label: 'equal-strength', a: makeClub('BALANCE_EQUAL_A', 65), b: makeClub('BALANCE_EQUAL_B', 65) },
    { label: 'moderate-gap', a: makeClub('BALANCE_GAP_A', 72), b: makeClub('BALANCE_GAP_B', 58) },
  ];

  for (const bestOf of [1, 3]) {
    const sampleCount = bestOf === 1 ? 1000 : 400;
    for (const cohort of cohorts) {
      let aWinsWhenHome = 0;
      let aWinsWhenAway = 0;
      let homeWins = 0;
      let awayWins = 0;
      let draws = 0;

      for (let index = 0; index < sampleCount; index += 1) {
        const matchId = `HOME_ADVANTAGE_${bestOf}_${cohort.label}_${String(index).padStart(4, '0')}`;
        const homeA = runMatchEngine({
          matchId,
          mode: 'league',
          bestOf,
          teamA: cohort.a,
          teamB: cohort.b,
        });
        const homeB = runMatchEngine({
          matchId,
          mode: 'league',
          bestOf,
          teamA: cohort.b,
          teamB: cohort.a,
        });

        // In homeA, club A is home. In homeB, club A is away.
        if (homeA.winnerSide === 'home') aWinsWhenHome += 1;
        else if (homeA.winnerSide === 'draw') draws += 1;
        if (homeB.winnerSide === 'away') aWinsWhenAway += 1;
        else if (homeB.winnerSide === 'draw') draws += 1;

        homeWins += Number(homeA.winnerSide === 'home') + Number(homeB.winnerSide === 'home');
        awayWins += Number(homeA.winnerSide === 'away') + Number(homeB.winnerSide === 'away');
      }

      const total = sampleCount * 2;
      const aWinRate = (aWinsWhenHome + aWinsWhenAway) / total;
      const homeWinRate = homeWins / total;
      const awayWinRate = awayWins / total;
      t.diagnostic(`${bestOf === 1 ? 'BO1' : 'BO3'} ${cohort.label}: A win rate ${(aWinRate * 100).toFixed(1)}% (A home ${(aWinsWhenHome / sampleCount * 100).toFixed(1)}%, A away ${(aWinsWhenAway / sampleCount * 100).toFixed(1)}%), home win rate ${(homeWinRate * 100).toFixed(1)}%, away win rate ${(awayWinRate * 100).toFixed(1)}%, draws ${draws}`);

      assert.equal(homeWins + awayWins + draws, total);
      assert.ok(aWinRate >= 0 && aWinRate <= 1);
      assert.ok(homeWinRate >= 0 && homeWinRate <= 1);
      assert.ok(awayWinRate >= 0 && awayWinRate <= 1);
    }
  }
});
