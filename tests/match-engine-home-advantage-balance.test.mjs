import test from 'node:test';
import assert from 'node:assert/strict';

test('home advantage balance matrix reports paired side-swapped win rates for BO1 and BO3', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const [{ runMatchEngine }, { createDeterministicBotSquad }] = await Promise.all([
    import('../src/app/lib/match-engine.ts'),
    import('../src/app/lib/match-simulation.ts'),
  ]);

  const makeClub = (id, overall, rosterSeed = id) => ({
    id,
    name: id,
    players: createDeterministicBotSquad(rosterSeed, overall).map((player, index) => ({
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
    { label: 'equal-strength', a: makeClub('BALANCE_EQUAL_A', 65, 'BALANCE_EQUAL_SHARED'), b: makeClub('BALANCE_EQUAL_B', 65, 'BALANCE_EQUAL_SHARED') },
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
        // Use an independent deterministic seed for the swapped fixture.
        // Reusing the same seed binds the same side-index random stream to the
        // home position and can confound team identity with side-index effects.
        const homeB = runMatchEngine({
          matchId: `${matchId}:SWAPPED`,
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


test('isolates the explicit 1.012 home multiplier from all other deterministic match factors', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const { simulateMatchCore, createDeterministicBotSquad } = await import('../src/app/lib/match-simulation.ts');
  const makeClub = (id, overall, rosterSeed = id) => ({
    id,
    name: id,
    players: createDeterministicBotSquad(rosterSeed, overall).map((player, index) => ({
      ...player,
      id: `${id}_P${index + 1}`,
      form: 90,
      fatigue: 95,
      chemistryMatches: 30,
      proStats: Object.fromEntries([
        'lastHitting','reflexes','ganking','positioning','mapAwareness',
        'objectiveControl','communication','tiltResistance','versatility','manaManagement',
      ].map(key => [key, overall])),
    })),
  });

  for (const bestOf of [1, 3]) {
    const sampleCount = bestOf === 1 ? 1000 : 400;
    for (const cohort of [
      { label: 'equal', home: makeClub('HOME_FACTOR_EQUAL_A', 65, 'HOME_FACTOR_EQUAL_SHARED'), away: makeClub('HOME_FACTOR_EQUAL_B', 65, 'HOME_FACTOR_EQUAL_SHARED') },
      { label: 'moderate-gap', home: makeClub('HOME_FACTOR_GAP_A', 72), away: makeClub('HOME_FACTOR_GAP_B', 58) },
    ]) {
      let baselineHomeWins = 0;
      let adjustedHomeWins = 0;
      let changedOutcomes = 0;
      for (let index = 0; index < sampleCount; index += 1) {
        const matchId = `HOME_FACTOR_${bestOf}_${cohort.label}_${String(index).padStart(4, '0')}`;
        const common = { matchId, teamA: cohort.home, teamB: cohort.away, bestOf };
        const baseline = simulateMatchCore({ ...common, homeAdvantageMultiplier: 1 });
        const adjusted = simulateMatchCore({ ...common, homeAdvantageMultiplier: 1.012 });
        baselineHomeWins += Number(baseline.winnerSide === 'home');
        adjustedHomeWins += Number(adjusted.winnerSide === 'home');
        changedOutcomes += Number(baseline.winnerSide !== adjusted.winnerSide);
      }
      t.diagnostic(`${bestOf === 1 ? 'BO1' : 'BO3'} ${cohort.label}: baseline home wins ${(baselineHomeWins / sampleCount * 100).toFixed(1)}%, with 1.012 ${(adjustedHomeWins / sampleCount * 100).toFixed(1)}%, changed outcomes ${changedOutcomes}/${sampleCount}`);
      assert.ok(baselineHomeWins >= 0 && baselineHomeWins <= sampleCount);
      assert.ok(adjustedHomeWins >= 0 && adjustedHomeWins <= sampleCount);
      assert.ok(changedOutcomes >= 0 && changedOutcomes <= sampleCount);
    }
  }
});


test('neutral equal-strength cohorts do not retain a systematic home-side skew', {
  timeout: 20 * 60 * 1000,
}, async (t) => {
  const { simulateMatchCore, createDeterministicBotSquad } = await import('../src/app/lib/match-simulation.ts');
  // Both sides must receive byte-for-byte equivalent player attributes.
  // Different deterministic squad seeds can create different hidden skill
  // profiles even when the displayed overall rating is identical, which
  // invalidates a supposedly neutral side-bias measurement.
  const neutralPlayers = createDeterministicBotSquad('NEUTRAL_SIDE_SHARED', 65).map((player, index) => ({
    ...player,
    id: `NEUTRAL_SHARED_P${index + 1}`,
    form: 90,
    fatigue: 95,
    chemistryMatches: 30,
    proStats: Object.fromEntries([
      'lastHitting','reflexes','ganking','positioning','mapAwareness',
      'objectiveControl','communication','tiltResistance','versatility','manaManagement',
    ].map(key => [key, 65])),
  }));
  const makeClub = id => ({ id, name: id, players: neutralPlayers.map(player => ({ ...player })) });
  const a = makeClub('NEUTRAL_SIDE_A');
  const b = makeClub('NEUTRAL_SIDE_B');
  for (const bestOf of [1, 3]) {
    const sampleCount = 2000;
    let homeWins = 0;
    let homeFirstPickWins = 0;
    let awayFirstPickWins = 0;
    let homeFirstPickCount = 0;
    let awayFirstPickCount = 0;
    for (let index = 0; index < sampleCount; index += 1) {
      const result = simulateMatchCore({
        matchId: `NEUTRAL_SIDE_${bestOf}_${String(index).padStart(5, '0')}`,
        teamA: a,
        teamB: b,
        bestOf,
        homeAdvantageMultiplier: 1,
      });
      const homeWon = result.winnerSide === 'home';
      homeWins += Number(homeWon);
      if (result.draft.firstPickSide === 'home') {
        homeFirstPickCount += 1;
        homeFirstPickWins += Number(homeWon);
      } else {
        awayFirstPickCount += 1;
        awayFirstPickWins += Number(homeWon);
      }
    }
    const homeWinRate = homeWins / sampleCount;
    t.diagnostic(`Neutral ${bestOf === 1 ? 'BO1' : 'BO3'}: home win rate ${(homeWinRate * 100).toFixed(2)}%; first pick home ${homeFirstPickCount}/${sampleCount}, away ${awayFirstPickCount}/${sampleCount}; home wins when first pick home ${homeFirstPickWins}/${homeFirstPickCount}, when first pick away ${awayFirstPickWins}/${awayFirstPickCount}`);
    assert.ok(homeWinRate >= 0.45 && homeWinRate <= 0.55,
      `neutral equal-strength ${bestOf === 1 ? 'BO1' : 'BO3'} home win rate ${(homeWinRate * 100).toFixed(2)}% is outside 45–55%`);
  }
});
