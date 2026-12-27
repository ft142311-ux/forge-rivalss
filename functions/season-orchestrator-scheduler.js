'use strict';

const ORCHESTRATOR_PATH = '/api/cron/season-orchestrator';
const DAILY_SETTLEMENT_PATH = '/api/cron/daily-settlement';
// Keep the HTTP request below the Next.js route's 300-second maxDuration.
// The 30-second margin lets the scheduler record a clean timeout before the route is terminated.
const REQUEST_TIMEOUT_MS = 270_000;
const DAILY_SETTLEMENT_MAX_EVENT_AGE_MS = 2 * 60 * 60 * 1000;
const DAILY_SETTLEMENT_MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Drop delayed Pub/Sub retries instead of replaying a prior day's cycle. */
function isFreshDailySettlementEvent(timestamp, nowMs = Date.now()) {
  if (typeof timestamp !== 'string' || !Number.isFinite(nowMs)) return false;
  const eventMs = Date.parse(timestamp);
  return Number.isFinite(eventMs) &&
    eventMs <= nowMs + DAILY_SETTLEMENT_MAX_CLOCK_SKEW_MS &&
    nowMs - eventMs <= DAILY_SETTLEMENT_MAX_EVENT_AGE_MS;
}

function resolveOrchestratorUrl(value) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('SEASON_ORCHESTRATOR_URL_MISSING');
  }

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('SEASON_ORCHESTRATOR_URL_INVALID');
  }

  if (parsed.protocol !== 'https:' ||
      parsed.pathname !== ORCHESTRATOR_PATH ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash) {
    throw new Error('SEASON_ORCHESTRATOR_URL_INVALID');
  }

  return parsed.toString();
}

async function invokeSeasonOrchestrator({
  url,
  secret,
  fetchImpl = globalThis.fetch,
}) {
  const endpoint = resolveOrchestratorUrl(url);
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new Error('CRON_SECRET_MISSING_OR_INVALID');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('FETCH_UNAVAILABLE');
  }

  const response = await fetchImpl(endpoint, {
    method: 'GET',
    headers: {
      authorization: `Bearer ${secret.trim()}`,
      accept: 'application/json',
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`SEASON_ORCHESTRATOR_HTTP_${response.status}`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('SEASON_ORCHESTRATOR_INVALID_RESPONSE');
  }

  if (payload?.success !== true) {
    throw new Error('SEASON_ORCHESTRATOR_UNSUCCESSFUL');
  }

  return {
    success: true,
    status: response.status,
    action: typeof payload.action === 'string' ? payload.action : null,
  };
}

async function invokeMatchResolutionSweep({
  seasonOrchestratorUrl,
  secret,
  fetchImpl = globalThis.fetch,
}) {
  const seasonEndpoint = resolveOrchestratorUrl(seasonOrchestratorUrl);
  const endpoint = new URL(seasonEndpoint);
  endpoint.pathname = '/api/cron/resolve-matches';
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new Error('CRON_SECRET_MISSING_OR_INVALID');
  }
  if (typeof fetchImpl !== 'function') throw new Error('FETCH_UNAVAILABLE');
  const response = await fetchImpl(endpoint.toString(), {
    method: 'GET',
    headers: { authorization: 'Bearer ' + secret.trim(), accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('MATCH_RESOLUTION_SWEEP_HTTP_' + response.status);
  let payload;
  try { payload = await response.json(); }
  catch { throw new Error('MATCH_RESOLUTION_SWEEP_INVALID_RESPONSE'); }
  if (payload?.success !== true) {
    const code = typeof payload?.error === 'string' && /^[A-Z0-9_:-]{1,80}$/.test(payload.error)
      ? '_' + payload.error : '';
    throw new Error('MATCH_RESOLUTION_SWEEP_UNSUCCESSFUL' + code);
  }
  return { success: true, status: response.status, timestamp: payload.timestamp || null,
    league: payload.count ?? null, friendly: payload.friendly || null,
    association: payload.association || null, tournaments: payload.tournaments || null,
    pyramidCup: payload.pyramidCup || null };
}

async function invokeMarketExpirySweep({
  seasonOrchestratorUrl,
  secret,
  fetchImpl = globalThis.fetch,
}) {
  // Reuse the already-validated HTTPS App Hosting origin; only the exact
  // market-expiry route is derived, so no new host/secret configuration exists.
  const seasonEndpoint = resolveOrchestratorUrl(seasonOrchestratorUrl);
  const endpoint = new URL(seasonEndpoint);
  endpoint.pathname = '/api/cron/market-expiry';
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new Error('CRON_SECRET_MISSING_OR_INVALID');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('FETCH_UNAVAILABLE');
  }

  const response = await fetchImpl(endpoint.toString(), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${secret.trim()}`,
      accept: 'application/json',
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    if (!response.ok) throw new Error(`MARKET_EXPIRY_HTTP_${response.status}`);
    throw new Error('MARKET_EXPIRY_INVALID_RESPONSE');
  }

  // Keep scheduled-function logs actionable without copying arbitrary document
  // IDs or user data from the route response. Only normalized error codes and
  // their counts cross this boundary.
  const errorCounts = new Map();
  for (const entry of Array.isArray(payload?.errors) ? payload.errors.slice(0, 50) : []) {
    const code = typeof entry?.error === 'string' && /^[A-Z0-9_:-]{1,80}$/.test(entry.error)
      ? entry.error
      : 'UNKNOWN_MARKET_EXPIRY_ERROR';
    errorCounts.set(code, (errorCounts.get(code) || 0) + 1);
  }
  const errorSummary = [...errorCounts.entries()]
    .map(([code, count]) => `${code}:${count}`)
    .join(',');

  if (!response.ok) {
    throw new Error(`MARKET_EXPIRY_HTTP_${response.status}${errorSummary ? `_ERRORS_${errorSummary}` : ''}`);
  }
  if (payload?.success !== true) {
    throw new Error(`MARKET_EXPIRY_UNSUCCESSFUL${errorSummary ? `_ERRORS_${errorSummary}` : ''}`);
  }
  return {
    success: true,
    status: response.status,
    settled: Number(payload.settled || 0),
    complete: payload.complete === true,
    continuation: payload.continuation === true,
    busy: payload.busy === true,
  };
}


async function invokeTournamentSweep({
  seasonOrchestratorUrl,
  secret,
  fetchImpl = globalThis.fetch,
}) {
  // Reuse the validated App Hosting origin and derive only the protected
  // tournaments route; no additional URL or credential is required.
  const seasonEndpoint = resolveOrchestratorUrl(seasonOrchestratorUrl);
  const endpoint = new URL(seasonEndpoint);
  endpoint.pathname = '/api/cron/tournaments';
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new Error('CRON_SECRET_MISSING_OR_INVALID');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('FETCH_UNAVAILABLE');
  }

  const response = await fetchImpl(endpoint.toString(), {
    method: 'GET',
    headers: {
      authorization: `Bearer ${secret.trim()}`,
      accept: 'application/json',
    },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`TOURNAMENT_SWEEP_HTTP_${response.status}`);

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('TOURNAMENT_SWEEP_INVALID_RESPONSE');
  }
  const cupResult = payload?.pyramidCup;
  if (!cupResult || typeof cupResult !== 'object' || Array.isArray(cupResult)) {
    throw new Error('TOURNAMENT_SWEEP_PYRAMID_CUP_RESULT_INVALID');
  }

  const cupFailure = cupResult.incompatibleFormat === true
    ? 'INCOMPATIBLE'
    : cupResult.integrityFailed === true
      ? 'INTEGRITY'
      : cupResult.success === false
        ? 'UNSUCCESSFUL'
        : null;
  if (cupFailure) {
    const reason = typeof cupResult.reason === 'string' && /^[A-Z0-9_:-]{1,80}$/.test(cupResult.reason)
      ? `_${cupResult.reason}`
      : '';
    throw new Error(`TOURNAMENT_SWEEP_PYRAMID_CUP_${cupFailure}${reason}`);
  }
  if (payload?.success !== true) {
    const errorCode = typeof payload?.error === 'string' && /^[A-Z0-9_:-]{1,80}$/.test(payload.error)
      ? `_${payload.error}`
      : '';
    throw new Error(`TOURNAMENT_SWEEP_UNSUCCESSFUL${errorCode}`);
  }

  return {
    success: true,
    status: response.status,
    pyramidCup: cupResult,
  };
}

async function invokeDailySettlement({
  seasonOrchestratorUrl,
  secret,
  fetchImpl = globalThis.fetch,
}) {
  // Reuse the validated staging origin and derive only the protected daily route.
  const seasonEndpoint = resolveOrchestratorUrl(seasonOrchestratorUrl);
  const endpoint = new URL(seasonEndpoint);
  endpoint.pathname = DAILY_SETTLEMENT_PATH;
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new Error('CRON_SECRET_MISSING_OR_INVALID');
  }
  if (typeof fetchImpl !== 'function') throw new Error('FETCH_UNAVAILABLE');

  const response = await fetchImpl(endpoint.toString(), {
    method: 'GET',
    headers: { authorization: 'Bearer ' + secret.trim(), accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error('DAILY_SETTLEMENT_HTTP_' + response.status);

  let payload;
  try { payload = await response.json(); }
  catch { throw new Error('DAILY_SETTLEMENT_INVALID_RESPONSE'); }
  const matches = payload?.matches;
  const foundation = payload?.foundation;
  const isNonNegativeSafeInteger = (value) => Number.isSafeInteger(value) && value >= 0;
  const isValidDateKey = (value) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };

  // Do not acknowledge a partial or malformed run as successful. The route
  // must return explicit success from both subsystems and complete payroll
  // accounting; otherwise Cloud Scheduler's bounded retry policy must run.
  if (
    payload?.success !== true ||
    matches?.success !== true ||
    !isNonNegativeSafeInteger(matches.count) ||
    foundation?.success !== true ||
    !isValidDateKey(foundation.date) ||
    !isNonNegativeSafeInteger(foundation.scanned) ||
    !isNonNegativeSafeInteger(foundation.pages) ||
    !isNonNegativeSafeInteger(foundation.processed) ||
    !isNonNegativeSafeInteger(foundation.paid) ||
    !isNonNegativeSafeInteger(foundation.unpaid) ||
    !isNonNegativeSafeInteger(foundation.failed) ||
    foundation.failed !== 0
  ) {
    throw new Error('DAILY_SETTLEMENT_UNSUCCESSFUL');
  }

  return {
    success: true,
    status: response.status,
    date: foundation.date,
    processed: foundation.processed,
    paid: foundation.paid,
    unpaid: foundation.unpaid,
    failed: foundation.failed,
    matchSettlementSuccess: true,
  };
}

module.exports = {
  ORCHESTRATOR_PATH,
  REQUEST_TIMEOUT_MS,
  resolveOrchestratorUrl,
  invokeSeasonOrchestrator,
  invokeMatchResolutionSweep,
  invokeMarketExpirySweep,
  invokeTournamentSweep,
  invokeDailySettlement,
  DAILY_SETTLEMENT_MAX_EVENT_AGE_MS,
  isFreshDailySettlementEvent,
};
