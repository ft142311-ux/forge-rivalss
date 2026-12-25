'use server';

import 'server-only';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireServerActor } from '@/lib/server-auth';
import {
  getVisibleSeasonArchives,
  isCompletedSeasonArchive,
  isRecoveredSeasonArchive,
  validateSeasonArchiveSnapshot,
} from './season-archive';

function toIso(value: any): string | null {
  if (!value) return null;
  const date = value instanceof Date
    ? value
    : typeof value.toDate === 'function'
      ? value.toDate()
      : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^[A-Z][A-Z0-9_:-]{1,79}$/.test(message) ? message : 'SEASON_HISTORY_UNAVAILABLE';
}

export async function getSeasonHistoryPageAction(idToken: string, beforeSeason?: number | null) {
  try {
    await requireServerActor(idToken);
    const snapshot = await getAdminDb().collection('league_season_archives_v1').get();
    const archives = getVisibleSeasonArchives(snapshot.docs.map((doc: any) => ({
      ...doc.data(),
      id: doc.id,
    })));
    const cursor = Number(beforeSeason);
    const eligible = Number.isSafeInteger(cursor) && cursor > 0
      ? archives.filter((archive: any) => Number(archive.sourceSeason) < cursor)
      : archives;
    const pageSize = 20;
    const page = eligible.slice(0, pageSize);
    return {
      success: true,
      archives: page.map((archive: any) => ({
        seasonNumber: Number(archive.sourceSeason),
        status: isCompletedSeasonArchive(archive) ? 'completed' as const : 'recovered' as const,
        completedAt: toIso(archive.completedAt || archive.recoveredAt),
        expectedMatches: Number(archive.expectedMatches || 0),
        finishedMatches: Number(archive.finishedMatches || 0),
        groupCount: Number(archive.groups || 0),
        teamCount: Number(archive.teamCount || 0),
        champion: archive.standings?.['D1-G1']?.find((row: any) => Number(row.rank) === 1) || null,
      })),
      nextBeforeSeason: eligible.length > pageSize
        ? Number(page[page.length - 1]?.sourceSeason || 0) || null
        : null,
    };
  } catch (error) {
    return { success: false, error: safeError(error), archives: [], nextBeforeSeason: null };
  }
}

export async function getSeasonHistoryDetailAction(idToken: string, seasonNumber: number) {
  try {
    await requireServerActor(idToken);
    if (!Number.isSafeInteger(seasonNumber) || seasonNumber < 1) {
      return { success: false, error: 'SEASON_NUMBER_INVALID' };
    }
    const db = getAdminDb();
    const archiveRef = db.collection('league_season_archives_v1').doc(`S${seasonNumber}`);
    const archiveSnapshot = await archiveRef.get();
    if (!archiveSnapshot.exists) return { success: false, error: 'SEASON_ARCHIVE_NOT_FOUND' };
    const archive = archiveSnapshot.data() || {};
    if (isRecoveredSeasonArchive(archive)) {
      return {
        success: true,
        archive: {
          seasonNumber,
          status: 'recovered',
          completedAt: toIso(archive.recoveredAt),
          expectedMatches: Number(archive.expectedMatches || 0),
          finishedMatches: Number(archive.finishedMatches || 0),
          standings: {},
          startingParticipants: archive.startingParticipants || {},
          matches: [],
        },
      };
    }
    if (!isCompletedSeasonArchive(archive)) {
      return { success: false, error: 'SEASON_ARCHIVE_INCOMPLETE' };
    }
    const matchesSnapshot = await archiveRef.collection('matches').get();
    const matches = matchesSnapshot.docs.map((doc: any) => ({
      ...doc.data(),
      matchId: doc.id,
    }));
    const validation = validateSeasonArchiveSnapshot(archive, matches);
    if (!validation.valid) return { success: false, error: 'SEASON_ARCHIVE_INTEGRITY_FAILED' };

    return {
      success: true,
      archive: {
        seasonNumber,
        status: 'completed',
        completedAt: toIso(archive.completedAt),
        expectedMatches: Number(archive.expectedMatches || 0),
        finishedMatches: Number(archive.finishedMatches || 0),
        standings: archive.standings || {},
        matches: matches.map((match: any) => ({
          matchId: String(match.matchId),
          level: Number(match.level),
          group: Number(match.group),
          tour: Number(match.tour),
          homeRank: Number(match.homeRank),
          awayRank: Number(match.awayRank),
          homeId: String(match.homeId),
          homeName: String(match.homeName || match.homeId),
          awayId: String(match.awayId),
          awayName: String(match.awayName || match.awayId),
          score: { home: Number(match.score?.home), away: Number(match.score?.away) },
          status: String(match.status || ''),
          resolvedAt: toIso(match.resolvedAt),
        })),
      },
    };
  } catch (error) {
    return { success: false, error: safeError(error) };
  }
}
