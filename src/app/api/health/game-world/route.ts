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

    const matchQuery = db.collection('matches_v2')
      .where('season', '==', activeSeason)
      .where('leagueId', '==', LEAGUE_ID)
      .where('version', '==', CALENDAR_VERSION);
    const expectedGroupKeys = Array.from({ length: EXPECTED_GROUPS }, (_, index) => {
      const level = index < 1 ? 1 : index < 3 ? 2 : index < 7 ? 3 : 4;
      const offset = level === 1 ? 0 : level === 2 ? 1 : level === 3 ? 3 : 7;
      return { level, group: index - offset + 1 };
    });

    const [tablesSnap, totalMatchesSnap, ...groupCountSnaps] = await Promise.all([
      db.collection('league_tables_v2')
        .where('season', '==', activeSeason)
        .where('leagueId', '==', LEAGUE_ID)
        .where('version', '==', CALENDAR_VERSION)
        .get(),
      matchQuery.count().get(),
      ...expectedGroupKeys.map(({ level, group }) =>
        matchQuery
          .where('level', '==', level)
          .where('groupId', '==', group)
          .count()
          .get(),
      ),
    ]);

    const tableGroups = new Set<string>();
    for (const doc of tablesSnap.docs) {
      const data = doc.data() || {};
      const level = Number(data.level || data.division || 0);
      const group = Number(data.group || data.groupId || 0);
      if (level >= 1 && level <= 4 && group >= 1 && group <= Math.pow(2, level - 1)) {
        tableGroups.add(`${level}:${group}`);
      }
    }

    const matchCounts = new Map<string, number>();
    expectedGroupKeys.forEach(({ level, group }, index) => {
      matchCounts.set(`${level}:${group}`, groupCountSnaps[index].data().count);
    });

    const groupsReady = [...tableGroups].filter(
      (key) => matchCounts.get(key) === MATCHES_PER_GROUP,
    ).length;
    const totalMatches = totalMatchesSnap.data().count;
    const expectedMatches = EXPECTED_GROUPS * MATCHES_PER_GROUP;
    const worldReady =
      config.worldReady === true &&
      tablesSnap.size === EXPECTED_GROUPS &&
      tableGroups.size === EXPECTED_GROUPS &&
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
  } catch (error) {
    // Keep infrastructure details in server-side logs; this endpoint is public.
    console.error('[GAME_WORLD_HEALTH_CHECK_FAILED]', error);
    return NextResponse.json({
      status: 'DEGRADED',
      error: 'GAME_WORLD_HEALTH_CHECK_FAILED',
    }, { status: 500, headers: { 'Cache-Control': 'no-store, max-age=0' } });
  }
}
