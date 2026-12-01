import { TOURNAMENT_RULES } from './config';
import type { TournamentRuleSet } from './types';

const TOURNAMENT_FORMATS = new Set([
  'association_cup',
  'olympic',
  'group_olympic',
  'friendly',
  'open',
]);
const TOURNAMENT_BEST_OF = new Set([1, 2, 3, 5]);

function isValidTournamentRule(value: unknown): value is TournamentRuleSet {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rule = value as Record<string, unknown>;
  if (typeof rule.id !== 'string' || !rule.id.trim() ||
      typeof rule.name !== 'string' || !rule.name.trim() ||
      typeof rule.format !== 'string' || !TOURNAMENT_FORMATS.has(rule.format) ||
      !TOURNAMENT_BEST_OF.has(Number(rule.bestOf))) return false;

  const min = rule.minParticipants;
  const max = rule.maxParticipants;
  if (min !== undefined && min !== null &&
      (!Number.isSafeInteger(min) || Number(min) < 0)) return false;
  if (max !== undefined && max !== null &&
      (!Number.isSafeInteger(max) || Number(max) < 1)) return false;
  if (min !== undefined && min !== null && max !== undefined && max !== null &&
      Number(min) > Number(max)) return false;
  return true;
}

/** Unknown rule IDs must never silently become a different tournament format. */
export function getTournamentRuleSet(id: unknown): TournamentRuleSet {
  const normalizedId = typeof id === 'string' ? id.trim() : '';
  const rule = TOURNAMENT_RULES.find(candidate => candidate.id === normalizedId);
  if (!rule) throw new Error('TOURNAMENT_RULE_NOT_FOUND');
  return { ...rule };
}

/** Normalize and validate the participant roster before capacity or bracket decisions. */
export function normalizeTournamentParticipantIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('TOURNAMENT_PARTICIPANTS_INVALID');
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const candidate of value) {
    if (typeof candidate !== 'string') throw new Error('TOURNAMENT_PARTICIPANTS_INVALID');
    const id = candidate.trim();
    if (!id || id.length > 128 || seen.has(id)) {
      throw new Error('TOURNAMENT_PARTICIPANTS_INVALID');
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Require one immutable club-lifetime timestamp for every tournament entrant. */
export function normalizeTournamentParticipantGenerationMap(
  value: unknown,
  participantIds: string[],
): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(participantIds)) {
    throw new Error('TOURNAMENT_PARTICIPANT_GENERATIONS_INVALID');
  }
  const source = value as Record<string, unknown>;
  const generations: Record<string, number> = {};
  for (const id of participantIds) {
    const generationMs = source[id];
    if (typeof generationMs !== 'number' || !Number.isSafeInteger(generationMs) || generationMs <= 0) {
      throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_UNVERIFIABLE');
    }
    generations[id] = generationMs;
  }
  return generations;
}

/** Compare stored and current club generations without accepting UID reuse. */
export function isTournamentParticipantGenerationCurrent(expected: unknown, actual: unknown): boolean {
  return typeof expected === 'number' && Number.isSafeInteger(expected) && expected > 0 &&
    typeof actual === 'number' && Number.isSafeInteger(actual) && actual > 0 && expected === actual;
}

function isValidParticipantCount(participantCount: number): boolean {
  return Number.isSafeInteger(participantCount) && participantCount >= 0;
}

/** Registration checks only the upper bound; minimums are evaluated at start time. */
export function canRegisterTournament(rule: TournamentRuleSet, participantCount: number): boolean {
  if (!isValidTournamentRule(rule) || !isValidParticipantCount(participantCount)) return false;
  return rule.maxParticipants == null || participantCount <= rule.maxParticipants;
}

/** A tournament may start only when both its minimum and maximum are satisfied. */
export function canStartTournament(rule: TournamentRuleSet, participantCount: number): boolean {
  if (!canRegisterTournament(rule, participantCount)) return false;
  return rule.minParticipants == null || participantCount >= rule.minParticipants;
}

/** Backward-compatible full-bound predicate for existing callers. */
export function canEnterTournament(rule: TournamentRuleSet, participantCount: number): boolean {
  return canStartTournament(rule, participantCount);
}

export function associationPairWinner(homeWins: number, awayWins: number, homeDiff: number, awayDiff: number, homeCriterion = 0, awayCriterion = 0) {
  if (homeWins !== awayWins) return homeWins > awayWins ? 'home' : 'away';
  if (homeDiff !== awayDiff) return homeDiff > awayDiff ? 'home' : 'away';
  return homeCriterion >= awayCriterion ? 'home' : 'away';
}

export interface TournamentPair { homeId: string; awayId: string; round: number; bye?: boolean; }
export function buildOlympicPairs(participantIds: string[], round = 1): TournamentPair[] {
  const ids = normalizeTournamentParticipantIds(participantIds);
  if (!Number.isSafeInteger(round) || round < 1) throw new Error('TOURNAMENT_ROUND_INVALID');
  const pairs: TournamentPair[] = [];
  for (let i=0;i<ids.length;i+=2) {
    const homeId = ids[i]; const awayId = ids[i+1];
    if (!awayId) pairs.push({homeId, awayId:'BYE', round, bye:true});
    else pairs.push({homeId, awayId, round});
  }
  return pairs;
}

export function validateRoundSubstitutions(previousStarterIds: string[], nextStarterIds: string[], substitutionsPerRound = 1) {
  const a = new Set(previousStarterIds); const b = new Set(nextStarterIds);
  let changed = 0;
  for (const id of a) if (!b.has(id)) changed++;
  return changed <= Math.max(0, substitutionsPerRound);
}

export function associationMatchWinner(pairResults: Array<{homePoints:number;awayPoints:number}>, homeExtra = 0, awayExtra = 0) {
  const homeWins = pairResults.filter(x=>x.homePoints>x.awayPoints).length;
  const awayWins = pairResults.filter(x=>x.awayPoints>x.homePoints).length;
  const homeDiff = pairResults.reduce((s,x)=>s+x.homePoints-x.awayPoints,0);
  const awayDiff = -homeDiff;
  return associationPairWinner(homeWins, awayWins, homeDiff+homeExtra, awayDiff+awayExtra, homeExtra, awayExtra);
}
