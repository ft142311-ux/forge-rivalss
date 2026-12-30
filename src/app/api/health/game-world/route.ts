import { NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';

/**
 * @fileOverview Системный мониторинг игрового мира.
 */

const LEAGUE_ID = 'ALPHA';
const CALENDAR_VERSION = 140;
const EXPECTED_GROUPS = 15;
const MATCHES_PER_GROUP = 56;

export async function GET() {
  try {
    const db = getAdminDb();
    const configSnap = await db.collection('system_v1').doc('season_config').get();
    const config = configSnap.data() || {};
    const activeSeason = Number(config.activeSeasonNumber || 1);

    const tablesQuery = db.collection('league_tables_v2')
      .where('season', '==', activeSeason)
      .where('leagueId', '==', LEAGUE_ID)
      .where('version', '==', CALENDAR_VERSION);
    const matchQuery = db.collection('matches_v2')
      .where('season', '==', activeSeason)
      .where('leagueId', '==', LEAGUE_ID)
      .where('version', '==', CALENDAR_VERSION);

    const [tablesSnap, totalMatchesSnap, groupMatchCounts] = await Promise.all([
      tablesQuery.get(),
      matchQuery.count().get(),
      Promise.all(
        Array.from({ length: EXPECTED_GROUPS }, (_, index) => {
          const level = index < 1 ? 1 : index < 3 ? 2 : index < 7 ? 3 : 4;
          const firstGroupIndex = level === 1 ? 0 : level === 2 ? 1 : level === 3 ? 3 : 7;
          const group = index - firstGroupIndex + 1;
          return matchQuery
            .where('level', '==', level)
            .where('groupId', '==', String(group))
            .count()
            .get();
        }),
      ),
    ]);

    const totalMatches = totalMatchesSnap.data().count;
    const groupsReady = groupMatchCounts.filter(
      (snapshot) => snapshot.data().count === MATCHES_PER_GROUP,
    ).length;
    const expectedMatches = EXPECTED_GROUPS * MATCHES_PER_GROUP;
    const worldReady =
      config.worldReady === true &&
      tablesSnap.size === EXPECTED_GROUPS &&
      groupsReady === EXPECTED_GROUPS &&
      totalMatches === expectedMatches;

    return NextResponse.json({
      status: worldReady ? 'OPERATIONAL' : 'NOT_READY',
      activeSeason,
      phase: config.phase || 'UNKNOWN',
      worldStatus: {
        ready: worldReady,
        groupsReady,
        totalGroups: EXPECTED_GROUPS,
        tables: tablesSnap.size,
        matches: totalMatches,
        expectedMatches,
      },
      timestamp: new Date().toISOString(),
    }, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  } catch (error: any) {
    console.error('[GAME_WORLD_HEALTH_CHECK_FAILED]', error);
    return NextResponse.json({
      status: 'DEGRADED',
      error: 'GAME_WORLD_HEALTH_CHECK_FAILED',
      timestamp: new Date().toISOString(),
    }, {
      status: 500,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  }
}
