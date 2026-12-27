import { NextResponse } from 'next/server';
import { resolveDailyMatches } from '@/app/actions/autonomous-cycle';
import { resolveDueAssociationMatches, resolveDueFriendlyMatches } from '@/app/actions/friendly-matchmaking';
import { runTournamentCycle } from '@/app/actions/tournament-system';
import { runPyramidCupCycle } from '@/app/actions/cup-engine';
import { resolveDueTrialMatches } from '@/app/actions/trial-match-resolver';
import { ensureSeasonCalendar } from '@/app/actions/season-calendar';
import { calendarBlockedResult, isCalendarReady } from '@/app/actions/season-calendar-gate';
import { isCronAuthorized } from '../cron-auth';

export const maxDuration = 300;

async function runTimedStage<T>(stage: string, task: () => Promise<T>): Promise<T | { success: false; error: string }> {
  const startedAt = Date.now();
  console.info(`[CRON TIMING] ${stage} started`);
  try {
    const result = await task();
    console.info(`[CRON TIMING] ${stage} completed in ${Date.now() - startedAt}ms`);
    return result;
  } catch (error) {
    console.error(`[CRON TIMING] ${stage} failed after ${Date.now() - startedAt}ms`, error);
    return {
      success: false,
      error: String((error as any)?.message || `${stage.toUpperCase()}_FAILED`).slice(0, 240),
    };
  }
}

export async function GET(request: Request) {
  const requestStartedAt = Date.now();
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || !isCronAuthorized(request, cronSecret)) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  console.info('[CRON TIMING] resolve-matches request started');
  const calendarResult = await runTimedStage('ensureSeasonCalendar', () => ensureSeasonCalendar());
  const calendar = calendarResult && typeof calendarResult === 'object' && 'error' in calendarResult
    ? null
    : calendarResult;
    const calendarReady = calendar !== null && isCalendarReady(calendar);
    // The league resolver has its own transaction-level season, reset and
    // rollover fences. A calendar diagnostic must not prevent it from
    // settling due fixtures when the persisted local Season 1 timeline is
    // valid but differs from the canonical production timeline.
    const leagueStage = () => resolveDailyMatches();

    // Keep the existing concurrency model; measure each workload independently.
    // League settlement is gated by the canonical season calendar, but social
    // and tournament matches have isolated collections and must keep resolving
    // when calendar maintenance is temporarily blocked.
    const [result, friendlyResult, associationResult, tournamentResult, pyramidCupResult, trialResult] = await Promise.all([
      runTimedStage('resolveDailyMatches', leagueStage),
      runTimedStage('resolveDueFriendlyMatches', () => resolveDueFriendlyMatches(cronSecret)),
      runTimedStage('resolveDueAssociationMatches', () => resolveDueAssociationMatches(cronSecret)),
      runTimedStage('runTournamentCycle', () => runTournamentCycle(cronSecret)),
      runTimedStage('runPyramidCupCycle', () => runPyramidCupCycle()),
      runTimedStage('resolveDueTrialMatches', () => resolveDueTrialMatches(cronSecret)),
    ]);

    const totalMs = Date.now() - requestStartedAt;
    console.info(`[CRON TIMING] resolve-matches completed in ${totalMs}ms`);
    const success = result?.success === true && friendlyResult?.success === true &&
      associationResult?.success === true && tournamentResult?.success === true &&
      (pyramidCupResult as any)?.success === true && pyramidCupResult?.integrityFailed !== true &&
      trialResult?.success === true &&
      pyramidCupResult?.incompatibleFormat !== true;
    return NextResponse.json({
      ...result,
      success,
      timestamp: new Date().toISOString(),
      friendly: friendlyResult,
      association: associationResult,
      tournaments: tournamentResult,
      pyramidCup: pyramidCupResult,
      trial: trialResult,
      calendar: calendarReady ? calendar : calendarBlockedResult(calendar),
      calendarError: calendarResult && typeof calendarResult === 'object' && 'error' in calendarResult ? calendarResult.error : null,
      calendarReady,
      diagnostics: { totalMs },
    }, { status: success ? 200 : 207 });
  const totalMs = Date.now() - requestStartedAt;
  return NextResponse.json({ success: false, error: 'MATCH_RESOLUTION_FAILED', diagnostics: { totalMs } }, { status: 500 });
}
