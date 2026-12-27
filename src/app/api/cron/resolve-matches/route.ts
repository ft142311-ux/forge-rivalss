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

type StageFailure = { success: false; error: string };

async function runTimedStage<T>(stage: string, task: () => Promise<T>): Promise<T | StageFailure> {
  const startedAt = Date.now();
  console.info(`[CRON TIMING] ${stage} started`);
  try {
    const result = await task();
    console.info(`[CRON TIMING] ${stage} completed in ${Date.now() - startedAt}ms`);
    return result;
  } catch (error: any) {
    console.error(`[CRON TIMING] ${stage} failed after ${Date.now() - startedAt}ms`, error);
    return {
      success: false,
      error: String(error?.message || `${stage.toUpperCase()}_FAILED`).slice(0, 240),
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
  const [calendarResult, result, friendlyResult, associationResult, tournamentResult, pyramidCupResult, trialResult]: any[] = await Promise.all([
    runTimedStage('ensureSeasonCalendar', () => ensureSeasonCalendar()),
    runTimedStage('resolveDailyMatches', () => resolveDailyMatches()),
    runTimedStage('resolveDueFriendlyMatches', () => resolveDueFriendlyMatches(cronSecret)),
    runTimedStage('resolveDueAssociationMatches', () => resolveDueAssociationMatches(cronSecret)),
    runTimedStage('runTournamentCycle', () => runTournamentCycle(cronSecret)),
    runTimedStage('runPyramidCupCycle', () => runPyramidCupCycle()),
    runTimedStage('resolveDueTrialMatches', () => resolveDueTrialMatches(cronSecret)),
  ]);

  const calendarFailed = Boolean(calendarResult && typeof calendarResult === 'object' && 'error' in calendarResult);
  const calendar = calendarFailed ? null : calendarResult;
  const calendarReady = calendar !== null && isCalendarReady(calendar);
  const totalMs = Date.now() - requestStartedAt;
  const success = result?.success === true && friendlyResult?.success === true &&
    associationResult?.success === true && tournamentResult?.success === true &&
    pyramidCupResult?.success === true && pyramidCupResult?.integrityFailed !== true &&
    trialResult?.success === true && pyramidCupResult?.incompatibleFormat !== true;

  console.info(`[CRON TIMING] resolve-matches completed in ${totalMs}ms`);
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
    calendarError: calendarFailed ? calendarResult.error : null,
    calendarReady,
    diagnostics: { totalMs },
  }, { status: success ? 200 : 207 });
}
