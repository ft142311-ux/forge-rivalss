import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { controlDb, requireControlAdmin } from '../../../lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EXPECTED_LEAGUE_MATCHES = 840;

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' },
  });
}

function isCanonicalLeagueFixture(match: any) {
  const type = String(match.type || match.matchType || match.competitionType || '').toLowerCase();
  if (/(cup|tournament|friendly|scrim|pyramid)/.test(type) ||
      match.isCup === true || match.isFriendly === true || match.tournamentId || match.cupId) return false;
  const level = Number(match.level || match.division || 0);
  const group = Number(match.groupId || match.group || 0);
  const homeRank = Number(match.homeRank || 0);
  const awayRank = Number(match.awayRank || 0);
  return level >= 1 && level <= 4 && group >= 1 && group <= Math.pow(2, level - 1) &&
    homeRank >= 1 && homeRank <= 8 && awayRank >= 1 && awayRank <= 8 &&
    homeRank !== awayRank && (!match.leagueId || String(match.leagueId) === 'ALPHA');
}

function isFinished(match: any) {
  return match.isFinished === true || ['finished', 'completed'].includes(String(match.status || '').toLowerCase());
}

export async function GET(request: NextRequest) {
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (!bearer) return json(401, { success: false, error: 'AUTHENTICATION_REQUIRED' });

  try {
    await requireControlAdmin(bearer[1]);
    const db = controlDb();
    const configSnap = await db.collection('system_v1').doc('season_config').get();
    if (!configSnap.exists) return json(503, { success: false, error: 'SEASON_CONFIG_MISSING' });

    const config = configSnap.data() || {};
    const season = Number(config.activeSeasonNumber || 0);
    if (!Number.isSafeInteger(season) || season < 1) {
      return json(503, { success: false, error: 'ACTIVE_SEASON_INVALID' });
    }

    const [tablesSnap, slotsSnap, matchesSnap, registrySnap, sequenceSnap, auditSnap] = await Promise.all([
      db.collection('league_tables_v2').where('season', '==', season).where('version', '==', 140).get(),
      db.collection('league_slots_v1').where('season', '==', season).where('leagueId', '==', 'ALPHA').get(),
      db.collection('matches_v2').where('season', '==', season).where('version', '==', 140).get(),
      db.collection('match_id_registry_v1').get(),
      db.collection('system_v1').doc('match_id_sequence_v1').get(),
      db.collection('season_admin_audit_v1').orderBy('createdAt', 'desc').limit(20).get(),
    ]);

    const leagueMatches = matchesSnap.docs
      .map(doc => ({ id: doc.id, ...doc.data() }))
      .filter(isCanonicalLeagueFixture);
    const finishedMatches = leagueMatches.filter(isFinished).length;
    const ids = leagueMatches.map(match => String(match.id));
    const numericIds = ids.filter(id => /^[1-9][0-9]*$/.test(id));
    const invalidNumericIds = ids.length - numericIds.length;
    const duplicateIds = numericIds.length - new Set(numericIds).size;
    const registryEntries: Array<{ id: string; fixtureKey: unknown; matchId: unknown }> = registrySnap.docs.map(doc => {
      const data = doc.data() as Record<string, unknown>;
      return { id: doc.id, fixtureKey: data.fixtureKey, matchId: data.matchId };
    });
    const registryIds = registryEntries.map(entry => String(entry.matchId ?? ''));
    const validRegistryIds = registryIds.filter(id => /^[1-9][0-9]*$/.test(id));
    const invalidRegistryIds = registryIds.length - validRegistryIds.length;
    const duplicateGlobalIds = validRegistryIds.length - new Set(validRegistryIds).size;
    const registryHashMismatches = registryEntries.filter(entry =>
      typeof entry.fixtureKey !== 'string' ||
      createHash('sha256').update(entry.fixtureKey, 'utf8').digest('hex') !== entry.id
    ).length;
    const sequence = sequenceSnap.exists ? sequenceSnap.data() || {} : {};
    const nextIdText = typeof sequence.nextId === 'string' && /^[0-9]+$/.test(sequence.nextId) ? sequence.nextId : '';
    const maxRegistryId = validRegistryIds.reduce((max, id) => {
      const value = BigInt(id);
      return value > max ? value : max;
    }, BigInt(0));
    const sequenceHealthy = sequence.initialized === true && Boolean(nextIdText) && BigInt(nextIdText || '0') > maxRegistryId;
    const tables = tablesSnap.size;
    const slots = slotsSnap.size;
    const missingMatches = Math.max(0, EXPECTED_LEAGUE_MATCHES - leagueMatches.length);
    const schedulerPaused = config.adminControl?.schedulerPaused === true;

    return json(200, {
      success: true,
      project: 'forge-rivals-beta',
      season,
      phase: String(config.phase || 'UNKNOWN'),
      worldReady: config.worldReady === true,
      schedulerPaused,
      pauseUpdatedAt: config.adminControl?.updatedAt?.toDate?.()?.toISOString?.() || null,
      recentActions: auditSnap.docs.map(doc => {
        const item = doc.data() || {};
        return {
          id: doc.id,
          action: String(item.action || ''),
          season: Number(item.season || 0),
          actorUid: String(item.actorUid || ''),
          schedulerPaused: item.schedulerPaused === true,
          createdAt: item.createdAt?.toDate?.()?.toISOString?.() || null,
        };
      }),
      globalMatchIds: {
        registryEntries: registryEntries.length,
        invalidRegistryIds,
        duplicateGlobalIds,
        registryHashMismatches,
        sequenceHealthy,
        nextId: nextIdText || null,
      },
      league: {
        expectedMatches: EXPECTED_LEAGUE_MATCHES,
        actualMatches: leagueMatches.length,
        finishedMatches,
        unfinishedMatches: leagueMatches.length - finishedMatches,
        missingMatches,
        tables,
        expectedTables: 15,
        slots,
        expectedSlots: 120,
        invalidNumericIds,
        duplicateIds,
      },
      healthy: config.worldReady === true && tables === 15 && slots === 120 &&
        leagueMatches.length === EXPECTED_LEAGUE_MATCHES && invalidNumericIds === 0 && duplicateIds === 0 &&
        invalidRegistryIds === 0 && duplicateGlobalIds === 0 && registryHashMismatches === 0 && sequenceHealthy,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    const code = String((error as Error)?.message || '');
    const denied = ['AUTHENTICATION_REQUIRED', 'CONTROL_ADMIN_REQUIRED'].includes(code) ||
      code.toLowerCase().includes('id-token') || code.toLowerCase().includes('token');
    return json(denied ? 403 : 503, {
      success: false,
      error: denied ? code : 'SEASON_CONTROL_UNAVAILABLE',
    });
  }
}

export async function POST(request: NextRequest) {
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (!bearer) return json(401, { success: false, error: 'AUTHENTICATION_REQUIRED' });

  try {
    const actor = await requireControlAdmin(bearer[1]);
    let body: { action?: unknown };
    try { body = await request.json(); } catch { return json(400, { success: false, error: 'INVALID_REQUEST' }); }
    if (body.action !== 'pause' && body.action !== 'resume') {
      return json(400, { success: false, error: 'UNSUPPORTED_SEASON_CONTROL_ACTION' });
    }

    const schedulerPaused = body.action === 'pause';
    const db = controlDb();
    const configRef = db.collection('system_v1').doc('season_config');
    const auditRef = db.collection('season_admin_audit_v1').doc();
    const result = await db.runTransaction(async tx => {
      const configSnap = await tx.get(configRef);
      if (!configSnap.exists) return { success: false, reason: 'SEASON_CONFIG_MISSING' };
      const config = configSnap.data() || {};
      const season = Number(config.activeSeasonNumber || 0);
      if (!Number.isSafeInteger(season) || season < 1) {
        return { success: false, reason: 'ACTIVE_SEASON_INVALID' };
      }
      const previousPaused = config.adminControl?.schedulerPaused === true;
      if (previousPaused === schedulerPaused) {
        return { success: true, changed: false, season, schedulerPaused };
      }
      const timestamp = FieldValue.serverTimestamp();
      tx.set(configRef, {
        adminControl: {
          schedulerPaused,
          updatedAt: timestamp,
          updatedBy: actor.uid,
          action: body.action,
        },
        updatedAt: timestamp,
      }, { merge: true });
      tx.create(auditRef, {
        action: body.action,
        season,
        schedulerPaused,
        actorUid: actor.uid,
        source: 'forge-rivals-control',
        createdAt: timestamp,
      });
      return { success: true, changed: true, season, schedulerPaused };
    });

    if (!result.success) return json(409, result);
    return json(200, { ...result, message: schedulerPaused
      ? 'Автоматический сезонный оркестратор будет приостановлен на следующих запусках.'
      : 'Автоматический сезонный оркестратор снова разрешён.' });
  } catch (error) {
    const code = String((error as Error)?.message || '');
    const denied = ['AUTHENTICATION_REQUIRED', 'CONTROL_ADMIN_REQUIRED'].includes(code) ||
      code.toLowerCase().includes('id-token') || code.toLowerCase().includes('token');
    return json(denied ? 403 : 503, {
      success: false,
      error: denied ? code : 'SEASON_CONTROL_UPDATE_FAILED',
    });
  }
}
