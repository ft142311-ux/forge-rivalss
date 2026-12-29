import { TOURNAMENT_RULES } from './config';
import type { TournamentRuleSet } from './types';

function validParticipantCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function getTournamentRuleSet(id: string): TournamentRuleSet {
  if (typeof id !== 'string') throw new Error('TOURNAMENT_RULE_NOT_FOUND');
  const normalized = id.trim();
  const rule = TOURNAMENT_RULES.find(item => item.id === normalized);
  if (!rule) throw new Error('TOURNAMENT_RULE_NOT_FOUND');
  return rule;
}

/** Registration may remain open below a tournament's start threshold. */
export function canRegisterTournament(rule: TournamentRuleSet, participantCount: number): boolean {
  if (!rule || !validParticipantCount(participantCount)) return false;
  if (rule.maxParticipants !== undefined &&
      (!validParticipantCount(rule.maxParticipants) || participantCount > rule.maxParticipants)) return false;
  return true;
}

/** A tournament may start only after satisfying both its lower and upper bounds. */
export function canStartTournament(rule: TournamentRuleSet, participantCount: number): boolean {
  if (!canRegisterTournament(rule, participantCount)) return false;
  if (rule.minParticipants !== undefined &&
      (!validParticipantCount(rule.minParticipants) || participantCount < rule.minParticipants)) return false;
  return true;
}

/** Legacy capacity predicate: both configured participant bounds apply. */
export function canEnterTournament(rule: TournamentRuleSet, participantCount: number): boolean {
  return canStartTournament(rule, participantCount);
}

export function normalizeTournamentParticipantIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('TOURNAMENT_PARTICIPANTS_INVALID');
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== 'string') throw new Error('TOURNAMENT_PARTICIPANTS_INVALID');
    const id = raw.trim();
    if (!id || id.length > 128 || seen.has(id)) throw new Error('TOURNAMENT_PARTICIPANTS_INVALID');
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function normalizeTournamentParticipantGenerationMap(value: unknown, participantIds: string[]): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(participantIds) || participantIds.length === 0) {
    throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_INVALID');
  }
  const input = value as Record<string, unknown>;
  const expected = new Set(participantIds);
  const keys = Object.keys(input);
  if (keys.length !== expected.size || keys.some(key => !expected.has(key))) {
    throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_INVALID');
  }
  const result: Record<string, number> = {};
  for (const id of participantIds) {
    const generation = input[id];
    if (!Number.isSafeInteger(generation) || typeof generation !== 'number' || generation <= 0) {
      throw new Error('TOURNAMENT_PARTICIPANT_GENERATION_INVALID');
    }
    result[id] = generation;
  }
  return result;
}

export function isTournamentParticipantGenerationCurrent(snapshot: unknown, current: unknown): boolean {
  return typeof snapshot === 'number' && Number.isSafeInteger(snapshot) && snapshot > 0 &&
    typeof current === 'number' && Number.isSafeInteger(current) && current > 0 && snapshot === current;
}

export function associationPairWinner(homeWins: number, awayWins: number, homeDiff: number, awayDiff: number, homeCriterion = 0, awayCriterion = 0) {
  if (homeWins !== awayWins) return homeWins > awayWins ? 'home' : 'away';
  if (homeDiff !== awayDiff) return homeDiff > awayDiff ? 'home' : 'away';
  return homeCriterion >= awayCriterion ? 'home' : 'away';
}

export interface TournamentPair { homeId: string; awayId: string; round: number; bye?: boolean; }

export function buildOlympicPairs(participantIds: string[], round = 1): TournamentPair[] {
  if (!Number.isSafeInteger(round) || round < 1) throw new Error('TOURNAMENT_ROUND_INVALID');
  const ids = normalizeTournamentParticipantIds(participantIds);
  const pairs: TournamentPair[] = [];
  for (let i = 0; i < ids.length; i += 2) {
    const homeId = ids[i];
    const awayId = ids[i + 1];
    if (!awayId) pairs.push({ homeId, awayId: 'BYE', round, bye: true });
    else pairs.push({ homeId, awayId, round });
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
