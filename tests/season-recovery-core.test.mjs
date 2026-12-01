import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRecoveryStartingParticipants,
  buildSeasonRecoveryDocuments,
  buildSeasonTwoRecoveryDocuments,
  isValidSeasonTwoRecoveryResult,
  reconcileSeasonRecoverySlotSnapshot,
  validateRecoveryParticipantProfileGenerations,
} from '../src/app/actions/season-recovery-core.ts';
import { expectedRolloverGroups } from '../src/app/actions/season-rollover-plan.ts';

function validS2Plan() {
  const groups = {};
  let generation = 0;
  for (const key of expectedRolloverGroups()) {
    groups[key] = Array.from({ length: 8 }, (_, index) => {
      const isBot = index % 3 !== 0;
      const id = isBot ? \`BOT_\${key}_TEAM-\${index + 1}\` : \`\${key}-TEAM-\${index + 1}\`;
      return {
        id,
        name: \`\${key} Team \${index + 1}\`,
        rank: index + 1,
        isBot,
        ...(!isBot ? { clubCreatedAtMs: 1_780_000_000_000 + generation++ } : {}),
      };
    });
  }
  return { sourceSeason: 1, targetSeason: 2, leagueId: 'ALPHA', ready: true, groups };
}

test('builds the complete canonical S2 schedule from the saved S1→S2 plan without publishing S2', () => {
  const start = new Date('2026-10-08T15:00:00.000Z');
  const built = buildSeasonTwoRecoveryDocuments(validS2Plan(), start);
  assert.equal(built.readiness.ready, true);
  assert.equal(built.tables.length, 15);
  assert.equal(built.slots.length, 120);
  assert.equal(built.matches.length, 840);
  assert.equal(new Set(built.matches.map(item => item.id)).size, 840);
  assert.equal(built.matches.every(item => item.data.season === 2 && item.data.isFinished === false && item.data.status === 'scheduled'), true);
  assert.equal(Math.min(...built.matches.map(item => Date.parse(item.data.startTime))), Date.parse('2026-10-08T15:00:00.000Z'));
  assert.equal(Math.max(...built.matches.map(item => Date.parse(item.data.startTime))), Date.parse('2026-10-21T15:00:00.000Z'));
  assert.equal(built.tables.every(table => Object.keys(table.data.stats).length === 8), true);
  assert.equal(built.slots.filter(slot => slot.data.status === 'OCCUPIED').length, 45);
  assert.equal(built.slots.filter(slot => slot.data.status === 'OCCUPIED').every(slot =>
    slot.data.occupancyGeneration === 1 && Number.isSafeInteger(slot.data.occupantCreatedAtMs) && slot.data.occupantCreatedAtMs > 0
  ), true);
  assert.equal(built.slots.filter(slot => slot.data.status === 'FREE').every(slot =>
    slot.data.occupancyGeneration === 0 && slot.data.occupantCreatedAtMs === null
  ), true);
});

test('refuses an invalid saved placement plan instead of guessing participants', () => {
  const plan = validS2Plan();
  plan.groups['D1-G1'][1].rank = 1;
  assert.throws(() => buildSeasonTwoRecoveryDocuments(plan, new Date('2026-10-08T15:00:00.000Z')), /ROLLOVER_PLAN_SLOT_CONFLICT/);
});

test('builds a canonical S3 recovery schedule only from the validated S2→S3 placement plan', () => {
  const plan = validS2Plan();
  plan.sourceSeason = 2;
  plan.targetSeason = 3;
  const built = buildSeasonRecoveryDocuments(plan, 2, 3, new Date('2026-10-23T15:00:00.000Z'));
  assert.equal(built.readiness.ready, true);
  assert.equal(built.tables.length, 15);
  assert.equal(built.slots.length, 120);
  assert.equal(built.matches.length, 840);
  assert.equal(built.matches.every(item => item.data.season === 3 && item.id.includes('_S3_')), true);
  assert.equal(Math.min(...built.matches.map(item => Date.parse(item.data.startTime))), Date.parse('2026-10-23T15:00:00.000Z'));
  assert.throws(() => buildSeasonRecoveryDocuments(plan, 1, 3, new Date('2026-10-23T15:00:00.000Z')), /ROLLOVER_PLAN_METADATA_INVALID/);
});

test('preserves only confirmed final scores as results', () => {
  assert.equal(isValidSeasonTwoRecoveryResult({ status: 'finished', isFinished: true, scoreA: 2, scoreB: 1 }), true);
  assert.equal(isValidSeasonTwoRecoveryResult({ status: 'finished', isFinished: true, scoreA: 0, scoreB: 0 }), false);
  assert.equal(isValidSeasonTwoRecoveryResult({ status: 'processing', isFinished: false, scoreA: 2, scoreB: 0 }), false);
  assert.equal(isValidSeasonTwoRecoveryResult({ status: 'finished', isFinished: true, scoreA: 3, scoreB: 0 }), false);
});

test('builds a canonical S4 recovery schedule only from the validated S3→S4 placement plan', () => {
  const plan = validS2Plan();
  plan.sourceSeason = 3;
  plan.targetSeason = 4;
  const start = new Date('2026-11-06T15:00:00.000Z');
  const built = buildSeasonRecoveryDocuments(plan, 3, 4, start);
  assert.equal(built.readiness.ready, true);
  assert.equal(built.tables.length, 15);
  assert.equal(built.slots.length, 120);
  assert.equal(built.matches.length, 840);
  assert.equal(new Set(built.matches.map(item => item.id)).size, 840);
  assert.equal(built.matches.every(item => item.data.season === 4 && item.id.includes('_S4_')), true);
  assert.equal(Math.min(...built.matches.map(item => Date.parse(item.data.startTime))), start.getTime());
  assert.equal(Math.max(...built.matches.map(item => Date.parse(item.data.startTime))), start.getTime() + 13 * 86400000);
  assert.equal(built.tables.every(table => Object.keys(table.data.stats).length === 8), true);
});


test('carries immutable club generations into recovery starting participants', () => {
  const plan = validS2Plan();
  const result = buildRecoveryStartingParticipants(plan.groups);
  assert.equal(result.ready, true);
  const human = result.groups['D1-G1'].find(row => !row.isBot);
  const source = plan.groups['D1-G1'].find(row => row.id === human.id);
  assert.equal(human.clubCreatedAtMs, source.clubCreatedAtMs);
  assert.equal(result.groups['D1-G1'].filter(row => row.isBot).every(row => row.clubCreatedAtMs === undefined), true);
});

test('refuses to create recovery participants when a human generation snapshot is missing', () => {
  const plan = validS2Plan();
  delete plan.groups['D1-G1'][0].clubCreatedAtMs;
  const result = buildRecoveryStartingParticipants(plan.groups);
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'SEASON_RECOVERY_PARTICIPANT_GENERATION_UNVERIFIABLE');
  assert.throws(() => buildSeasonRecoveryDocuments(plan, 1, 2, new Date('2026-10-08T15:00:00.000Z')),
    /SEASON_RECOVERY_PARTICIPANT_GENERATION_UNVERIFIABLE/);
});

test('requires live profiles to match the generation saved in the recovery plan', () => {
  const plan = validS2Plan();
  const profiles = new Map();
  for (const rows of Object.values(plan.groups)) {
    for (const row of rows) {
      if (!row.isBot) profiles.set(row.id, { createdAt: row.clubCreatedAtMs });
    }
  }
  assert.equal(validateRecoveryParticipantProfileGenerations(plan.groups, profiles).ready, true);
  const participant = plan.groups['D1-G1'].find(row => !row.isBot);
  profiles.set(participant.id, { createdAt: participant.clubCreatedAtMs + 1 });
  const result = validateRecoveryParticipantProfileGenerations(plan.groups, profiles);
  assert.equal(result.ready, false);
  assert.equal(result.reason, 'SEASON_RECOVERY_PARTICIPANT_GENERATION_CHANGED');
  assert.equal(result.participantId, participant.id);
});

test('repairs only missing recovery slot generation fields and rejects conflicting generations', () => {
  const expected = {
    season: 2, division: 1, group: 1, rank: 1, status: 'OCCUPIED',
    occupantId: 'human-club', occupancyGeneration: 1, occupantCreatedAtMs: 1_780_000_000_123,
  };
  const legacy = { ...expected };
  delete legacy.occupancyGeneration;
  delete legacy.occupantCreatedAtMs;
  assert.deepEqual(reconcileSeasonRecoverySlotSnapshot(legacy, expected), {
    ready: true,
    repair: { occupantCreatedAtMs: expected.occupantCreatedAtMs, occupancyGeneration: 1 },
  });
  assert.equal(reconcileSeasonRecoverySlotSnapshot({ ...expected, occupantCreatedAtMs: expected.occupantCreatedAtMs + 1 }, expected).reason,
    'SEASON_RECOVERY_SLOT_GENERATION_CHANGED');
  assert.equal(reconcileSeasonRecoverySlotSnapshot({ ...expected, occupantId: 'different-club' }, expected).reason,
    'SEASON_RECOVERY_SLOT_IDENTITY_CONFLICT');
});
