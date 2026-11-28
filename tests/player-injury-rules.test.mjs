import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPlayerInjuryTreatmentToRosters,
  calculateMatchInjuryRisk,
  filterPlayersAvailableForMatch,
  isPlayerInjuredAt,
  normalizePlayerInjuryState,
  resolveMatchInjury,
} from '../src/app/lib/player-injury-rules.ts';

const nowMs = Date.parse('2026-11-28T18:00:00.000Z');

test('injury risk rises with fatigue and aggressive tactics and falls with conditioning and physiotherapy', () => {
  const context = {
    matchId: 'risk-check',
    matchType: 'league',
    minutesPlayed: 100,
    tactics: { aggression: 'high', pressing: 'high' },
    nowMs,
  };
  const exhausted = { id: 'p1', fatigue: 10, physical: 30, resilience: 30 };
  const fresh = { id: 'p1', fatigue: 100, physical: 30, resilience: 30 };
  const conditioned = { id: 'p1', fatigue: 10, physical: 95, resilience: 95 };

  const exhaustedRisk = calculateMatchInjuryRisk(exhausted, context);
  assert.ok(exhaustedRisk > calculateMatchInjuryRisk(fresh, context));
  assert.ok(exhaustedRisk > calculateMatchInjuryRisk(conditioned, context));
  assert.ok(exhaustedRisk > calculateMatchInjuryRisk(exhausted, { ...context, injuryRiskMultiplier: 0.5 }));
  assert.ok(calculateMatchInjuryRisk(exhausted, { ...context, injuryRiskMultiplier: 0.4 }) < calculateMatchInjuryRisk(exhausted, { ...context, injuryRiskMultiplier: 0.5 }));
});

test('injury generation is deterministic and medical laboratory shortens the same injury', () => {
  const player = { id: 'player-1', fatigue: 0, physical: 20, resilience: 20 };
  const baseContext = {
    matchType: 'league',
    minutesPlayed: 120,
    injuryRiskMultiplier: 1,
    healingSpeedMultiplier: 1,
    tactics: { aggression: 'high', pressing: 'high' },
    nowMs,
  };
  let matchId = '';
  let injury = null;
  for (let index = 0; index < 5000 && !injury; index += 1) {
    const candidate = `injury-determinism-${index}`;
    const resolved = resolveMatchInjury(player, { ...baseContext, matchId: candidate });
    if (resolved) {
      matchId = candidate;
      injury = resolved;
    }
  }
  assert.ok(injury, 'a deterministic seed should produce an injury within the bounded search');
  assert.deepEqual(resolveMatchInjury(player, { ...baseContext, matchId }), injury);

  const accelerated = resolveMatchInjury(player, { ...baseContext, matchId, healingSpeedMultiplier: 1.5 });
  assert.ok(accelerated);
  assert.ok(Date.parse(String(accelerated.injuredUntil)) < Date.parse(String(injury.injuredUntil)));
  const doctorAccelerated = resolveMatchInjury(player, { ...baseContext, matchId, healingSpeedMultiplier: 1.6 });
  assert.ok(doctorAccelerated);
  assert.ok(Date.parse(String(doctorAccelerated.injuredUntil)) < Date.parse(String(accelerated.injuredUntil)));
  assert.equal(injury.isInjured, true);
  assert.ok(['minor', 'moderate', 'major'].includes(String(injury.injurySeverity)));
});

test('active and legacy injuries are unavailable while expired injuries normalize safely', () => {
  const active = { id: 'active', isInjured: true, injuredUntil: new Date(nowMs + 60_000).toISOString() };
  const legacy = { id: 'legacy', isInjured: true };
  const expired = { id: 'expired', isInjured: true, injuredUntil: new Date(nowMs - 1).toISOString() };

  assert.equal(isPlayerInjuredAt(active, nowMs), true);
  assert.equal(isPlayerInjuredAt(legacy, nowMs), true);
  assert.equal(isPlayerInjuredAt(expired, nowMs), false);
  assert.deepEqual(filterPlayersAvailableForMatch([active, legacy, expired], nowMs).map(player => player.id), ['expired']);

  const normalized = normalizePlayerInjuryState(expired, nowMs);
  assert.equal(normalized.isInjured, false);
  assert.equal(normalized.injuredUntil, null);
  assert.equal(normalized.lastInjuryHealedAt, new Date(nowMs).toISOString());
});

test('a treatment shortens an active injury once and supports both rosters', () => {
  const player = {
    id: 'youth-1',
    isYouth: true,
    isInjured: true,
    injuryId: 'match-1:youth-1',
    injuredUntil: new Date(nowMs + 24 * 60 * 60 * 1000).toISOString(),
  };
  const result = applyPlayerInjuryTreatmentToRosters([], [player], player.id, nowMs, 1.5);
  const doctorResult = applyPlayerInjuryTreatmentToRosters([], [player], player.id, nowMs, 1.6);
  assert.equal(Date.parse(String(doctorResult.injuredUntil)), nowMs + Math.floor(24 * 60 * 60 * 1000 * (0.75 / 1.6)));
  assert.equal(result.healed, false);
  assert.equal(result.ownedPlayers.length, 0);
  assert.equal(result.youthAcademyPlayers[0].injuryTreatedAt, new Date(nowMs).toISOString());
  assert.equal(Date.parse(String(result.injuredUntil)), nowMs + 12 * 60 * 60 * 1000);
  assert.ok(result.minutesSaved > 0);
  assert.throws(
    () => applyPlayerInjuryTreatmentToRosters([], result.youthAcademyPlayers, player.id, nowMs, 1.5),
    /PLAYER_INJURY_ALREADY_TREATED/,
  );
});

test('legacy injuries can be treated, but expired or ambiguous ownership cannot be charged', () => {
  const legacy = { id: 'legacy', isInjured: true };
  const treated = applyPlayerInjuryTreatmentToRosters([legacy], [], 'legacy', nowMs);
  assert.equal(treated.healed, true);
  assert.equal(treated.ownedPlayers[0].isInjured, false);
  assert.equal(treated.ownedPlayers[0].injuredUntil, null);

  const expired = { id: 'expired', isInjured: true, injuredUntil: new Date(nowMs - 1).toISOString() };
  assert.throws(() => applyPlayerInjuryTreatmentToRosters([expired], [], 'expired', nowMs), /PLAYER_NOT_INJURED/);
  assert.throws(() => applyPlayerInjuryTreatmentToRosters([legacy], [legacy], 'legacy', nowMs), /PLAYER_OWNERSHIP_AMBIGUOUS/);
});
