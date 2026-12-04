import { Filter } from 'firebase-admin/firestore';
import { MATCH_COLLECTIONS } from './match-storage';

/**
 * Legacy report documents may identify a manager through different fields.
 * Keep one OR query per mode while preserving every supported identity alias.
 */
export const MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS = [
  'homeId',
  'awayId',
  'homeUid',
  'awayUid',
  'hostId',
  'challengerId',
] as const;

export const MATCH_REPORT_PARTICIPANT_QUERY_GROUPS = [
  { collectionName: MATCH_COLLECTIONS.league, fields: MATCH_REPORT_LEAGUE_PARTICIPANT_FIELDS },
  { collectionName: MATCH_COLLECTIONS.cup, fields: ['homeId', 'awayId', 'homeUid', 'awayUid'] },
  { collectionName: MATCH_COLLECTIONS.friendly, fields: ['hostId', 'challengerId', 'homeId', 'awayId', 'homeUid', 'awayUid'] },
  { collectionName: MATCH_COLLECTIONS.association, fields: ['hostId', 'challengerId', 'homeId', 'awayId', 'homeUid', 'awayUid'] },
  { collectionName: MATCH_COLLECTIONS.tournament, fields: ['homeId', 'awayId', 'homeUid', 'awayUid'] },
  { collectionName: MATCH_COLLECTIONS.trial, fields: ['homeId', 'awayId', 'homeUid', 'awayUid'] },
] as const;

/** Build a single Firestore OR filter for all identity aliases in one mode. */
export function createMatchReportParticipantFilter(uid: string, fields: readonly string[]) {
  const managerId = String(uid || '').trim();
  const uniqueFields = [...new Set(fields.map(field => String(field || '').trim()).filter(Boolean))];
  if (!managerId || uniqueFields.length === 0) {
    throw new Error('MATCH_REPORT_PARTICIPANT_QUERY_INVALID');
  }
  const filters = uniqueFields.map(field => Filter.where(field, '==', managerId));
  return filters.length === 1 ? filters[0] : Filter.or(...filters);
}


/**
 * Legacy league fixtures may store groupId as a number while player profiles
 * expose it as a string. Query both Firestore scalar types so rank-addressed
 * reports are not silently omitted by strict equality.
 */
export function getMatchReportGroupIdQueryValues(groupId: string | number): Array<string | number> {
  const normalized = String(groupId ?? '').trim();
  if (!normalized) return [];
  const numeric = Number(normalized);
  if (Number.isSafeInteger(numeric)) return normalized === String(numeric) ? [normalized, numeric] : [normalized, numeric];
  return [normalized];
}
