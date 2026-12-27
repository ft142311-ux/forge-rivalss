import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { requireAdminActor } from '@/lib/server-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EXPECTED_PROJECT = 'forge-rivals-beta';
const EXPECTED_BRANCH = 'feature/beta-control-center';

function respond(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' },
  });
}

/** Read-only operational snapshot. This endpoint never mutates the game world. */
export async function GET(request: NextRequest) {
  const match = (request.headers.get('authorization') || '').match(/^Bearer\\s+(\\S+)$/i);
  if (!match) return respond(401, { success: false, error: 'AUTHENTICATION_REQUIRED' });

  try {
    const actor = await requireAdminActor(match[1]);
    if (!actor.isAdmin) return respond(403, { success: false, error: 'ADMIN_REQUIRED' });

    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT ||
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '';
    if (
      process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF !== EXPECTED_BRANCH ||
      projectId !== EXPECTED_PROJECT
    ) {
      return respond(403, { success: false, error: 'BETA_PREVIEW_SCOPE_REQUIRED' });
    }

    const db = getAdminDb();
    const configSnap = await db.collection('system_v1').doc('season_config').get();
    if (!configSnap.exists) {
      return respond(200, {
        success: true,
        readOnly: true,
        environment: 'BETA_PREVIEW',
        world: { configExists: false, ready: false, phase: 'CONFIG_MISSING' },
        counts: { tables: 0, slots: 0, leagueMatches: 0 },
        checkedAt: new Date().toISOString(),
      });
    }

    const config = configSnap.data() || {};
    const season = Math.max(1, Number(config.activeSeasonNumber || 1));
    const cupId = `cup_s${season}_lALPHA`;
    const [tables, slots, matches, cup] = await Promise.all([
      db.collection('league_tables_v2').where('season', '==', season).where('version', '==', 140).get(),
      db.collection('league_slots_v1').where('season', '==', season).where('leagueId', '==', 'ALPHA').get(),
      db.collection('matches_v2').where('season', '==', season).where('version', '==', 140).where('leagueId', '==', 'ALPHA').get(),
      db.collection('cup_pyramid_v1').doc(cupId).get(),
    ]);

    const leagueMatches = matches.docs.filter((doc) => {
      const data = doc.data() || {};
      const type = String(data.matchType || data.type || data.competitionType || '').toLowerCase();
      return !data.cupId && !data.tournamentId && !data.isFriendly &&
        !/(cup|tournament|friendly|scrim|association)/.test(type);
    });
    const expectedTables = 15;
    const expectedSlots = 120;
    const expectedMatches = 840;
    const worldReady = config.worldReady === true;
    const phase = String(config.phase || 'UNKNOWN');
    const cupData = cup.exists ? cup.data() || {} : {};

    return respond(200, {
      success: true,
      readOnly: true,
      environment: 'BETA_PREVIEW',
      world: {
        configExists: true,
        season,
        phase,
        ready: worldReady,
        generation: String(config.worldGeneration || ''),
        seasonStart: config.seasonStart || null,
        stagingResetInProgress: config.stagingSeasonOneResetInProgress === true ||
          config.stagingFreshSeasonOneReset === true,
        pyramidCupRequired: config.pyramidCupRequired === true,
        pyramidCupReady: config.pyramidCupReady === true,
      },
      counts: {
        tables: tables.size,
        expectedTables,
        slots: slots.size,
        expectedSlots,
        leagueMatches: leagueMatches.length,
        expectedMatches,
        cupExists: cup.exists,
        cupParticipants: Array.isArray(cupData.participants) ? cupData.participants.length : 0,
        cupTotalMatches: Number(cupData.totalMatches || 0),
      },
      readiness: {
        tables: tables.size === expectedTables,
        slots: slots.size === expectedSlots,
        leagueMatches: leagueMatches.length === expectedMatches,
        cup: config.pyramidCupRequired !== true || (cup.exists && config.pyramidCupReady === true),
      },
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'CONTROL_CENTER_OVERVIEW_FAILED';
    const safeCode = message.replace(/[^a-zA-Z0-9_:-]/g, '_').slice(0, 100);
    console.error('[CONTROL CENTER] Overview failed', { code: safeCode });
    const status = safeCode === 'ADMIN_REQUIRED' ? 403 :
      safeCode.startsWith('AUTH_') ? 401 : 503;
    return respond(status, { success: false, error: safeCode });
  }
}
