import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import scheduler from '../functions/season-orchestrator-scheduler.js';
const { isFreshDailySettlementEvent, DAILY_SETTLEMENT_MAX_EVENT_AGE_MS } = scheduler;

const url = 'https://forge-rivals.example.com/api/cron/season-orchestrator';
const secret = 'test-secret-value-that-is-long-enough-123456';

test('scheduler request timeout stays below the Next.js route execution limit', () => {
  assert.equal(scheduler.REQUEST_TIMEOUT_MS, 270_000);
  assert.ok(scheduler.REQUEST_TIMEOUT_MS < 300_000);
});

test('scheduler invokes only the exact HTTPS season orchestrator route with bearer auth', async () => {
  let requestedUrl;
  let requestedOptions;

  const result = await scheduler.invokeSeasonOrchestrator({
    url,
    secret,
    fetchImpl: async (target, options) => {
      requestedUrl = target;
      requestedOptions = options;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, action: 'SEASON_PUBLISHED_WAITING_ACTIVATION' }),
      };
    },
  });

  assert.equal(requestedUrl, url);
  assert.equal(requestedOptions.method, 'GET');
  assert.equal(requestedOptions.headers.authorization, `Bearer ${secret}`);
  assert.equal(requestedOptions.headers.accept, 'application/json');
  assert.equal(requestedOptions.cache, 'no-store');
  assert.equal(requestedOptions.redirect, 'error');
  assert.equal(requestedOptions.signal.aborted, false);
  assert.deepEqual(result, {
    success: true,
    status: 200,
    action: 'SEASON_PUBLISHED_WAITING_ACTIVATION',
  });
});

test('scheduler fails closed when endpoint or secret is missing or malformed', async () => {
  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({ url: '', secret }),
    /SEASON_ORCHESTRATOR_URL_MISSING/,
  );
  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({ url, secret: '' }),
    /CRON_SECRET_MISSING_OR_INVALID/,
  );
  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({
      url: 'http://forge-rivals.example.com/api/cron/season-orchestrator',
      secret,
    }),
    /SEASON_ORCHESTRATOR_URL_INVALID/,
  );
  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({
      url: 'https://forge-rivals.example.com/another-route',
      secret,
    }),
    /SEASON_ORCHESTRATOR_URL_INVALID/,
  );
});

test('scheduler treats HTTP errors and unsuccessful orchestrator payloads as failures', async () => {
  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({
      url,
      secret,
      fetchImpl: async () => ({
        ok: false,
        status: 409,
        json: async () => ({ success: false, action: 'ACTIVATION_BLOCKED' }),
      }),
    }),
    /SEASON_ORCHESTRATOR_HTTP_409/,
  );

  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({
      url,
      secret,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: false }),
      }),
    }),
    /SEASON_ORCHESTRATOR_UNSUCCESSFUL/,
  );
});

test('scheduler rejects non-JSON responses instead of recording a false success', async () => {
  await assert.rejects(
    scheduler.invokeSeasonOrchestrator({
      url,
      secret,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => { throw new Error('invalid json'); },
      }),
    }),
    /SEASON_ORCHESTRATOR_INVALID_RESPONSE/,
  );
});

test('App Hosting exposes cron and system credentials only to the server runtime', () => {
  const config = readFileSync(new URL('../apphosting.yaml', import.meta.url), 'utf8');
  assert.match(config, /^env:/m);
  assert.doesNotMatch(config, /^environmentVariables:/m);
  assert.match(config, /variable: CRON_SECRET\s+secret: CRON_SECRET\s+availability:\s+- RUNTIME/s);
  assert.match(config, /variable: SYSTEM_ACCOUNT_PASSWORD\s+secret: SYSTEM_ACCOUNT_PASSWORD\s+availability:\s+- RUNTIME/s);
  assert.match(config, /variable: NEXT_PUBLIC_FIREBASE_API_KEY\s+value:/);
});

test('Firebase scheduled function provisions a five-minute UTC trigger with the cron secret bound', () => {
  const source = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('exports.runSeasonOrchestrator = functions');
  assert.notEqual(start, -1);
  const scheduledFunction = source.slice(start);
  assert.match(scheduledFunction, /\.schedule\('every 5 minutes'\)/);
  assert.match(scheduledFunction, /\.timeZone\('UTC'\)/);
  assert.match(scheduledFunction, /secrets:\s*\['CRON_SECRET'\]/);
  assert.match(scheduledFunction, /process\.env\.SEASON_ORCHESTRATOR_URL/);
  assert.match(scheduledFunction, /process\.env\.CRON_SECRET/);
  assert.match(scheduledFunction, /maxInstances:\s*1/);
  assert.match(scheduledFunction, /invokeSeasonOrchestrator\(/);
});


test('market expiry scheduler derives the protected route from the validated App Hosting URL', async () => {
  let requestedUrl;
  let requestedOptions;
  const result = await scheduler.invokeMarketExpirySweep({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async (target, options) => {
      requestedUrl = target;
      requestedOptions = options;
      return { ok: true, status: 200, json: async () => ({ success: true, complete: false, continuation: true, settled: 3 }) };
    },
  });
  assert.equal(requestedUrl, 'https://forge-rivals.example.com/api/cron/market-expiry');
  assert.equal(requestedOptions.headers.authorization, `Bearer ${secret}`);
  assert.equal(requestedOptions.redirect, 'error');
  assert.deepEqual(result, { success: true, status: 200, settled: 3, complete: false, continuation: true, busy: false });
});

test('market expiry scheduler fails closed on HTTP and unsuccessful payloads', async () => {
  await assert.rejects(scheduler.invokeMarketExpirySweep({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ success: false }) }),
  }), /MARKET_EXPIRY_HTTP_503/);
  await assert.rejects(scheduler.invokeMarketExpirySweep({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: false }) }),
  }), /MARKET_EXPIRY_UNSUCCESSFUL/);
});

test('Firebase scheduled market expiry sweep runs every five minutes with the shared secret', () => {
  const source = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('exports.runMarketExpirySweep = functions');
  assert.notEqual(start, -1);
  const scheduledFunction = source.slice(start);
  assert.match(scheduledFunction, /\.schedule\('every 5 minutes'\)/);
  assert.match(scheduledFunction, /\.timeZone\('UTC'\)/);
  assert.match(scheduledFunction, /secrets:\s*\['CRON_SECRET'\]/);
  assert.match(scheduledFunction, /process\.env\.SEASON_ORCHESTRATOR_URL/);
  assert.match(scheduledFunction, /invokeMarketExpirySweep\(/);
  assert.match(scheduledFunction, /maxInstances:\s*1/);
});


test('tournament scheduler derives the protected tournaments route from the validated App Hosting URL', async () => {
  let requestedUrl;
  let requestedOptions;
  const result = await scheduler.invokeTournamentSweep({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async (target, options) => {
      requestedUrl = target;
      requestedOptions = options;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, pyramidCup: { generated: true, cupId: 'cup_s1_lALPHA' } }),
      };
    },
  });
  assert.equal(requestedUrl, 'https://forge-rivals.example.com/api/cron/tournaments');
  assert.equal(requestedOptions.method, 'GET');
  assert.equal(requestedOptions.headers.authorization, `Bearer ${secret}`);
  assert.equal(requestedOptions.redirect, 'error');
  assert.deepEqual(result, {
    success: true,
    status: 200,
    pyramidCup: { generated: true, cupId: 'cup_s1_lALPHA' },
  });
});

test('tournament scheduler rejects failed HTTP and unsuccessful route responses', async () => {
  await assert.rejects(scheduler.invokeTournamentSweep({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ success: false }) }),
  }), /TOURNAMENT_SWEEP_HTTP_503/);
  await assert.rejects(scheduler.invokeTournamentSweep({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: true, status: 207, json: async () => ({ success: false, error: 'TOURNAMENT_MATCH_RETRY_EXHAUSTED', pyramidCup: { generated: false } }) }),
  }), /TOURNAMENT_SWEEP_UNSUCCESSFUL_TOURNAMENT_MATCH_RETRY_EXHAUSTED/);
});

test('tournament scheduler rejects incompatible or corrupt Pyramid Cup outcomes even when the route envelope says success', async () => {
  const failedCupResults = [
    {
      result: { incompatibleFormat: true, reason: 'CUP_FORMAT_VERSION_MISMATCH' },
      expected: /TOURNAMENT_SWEEP_PYRAMID_CUP_INCOMPATIBLE_CUP_FORMAT_VERSION_MISMATCH/,
    },
    {
      result: { integrityFailed: true, reason: 'CUP_BRACKET_INTEGRITY_FAILED' },
      expected: /TOURNAMENT_SWEEP_PYRAMID_CUP_INTEGRITY_CUP_BRACKET_INTEGRITY_FAILED/,
    },
    {
      result: { success: false },
      expected: /TOURNAMENT_SWEEP_PYRAMID_CUP_UNSUCCESSFUL/,
    },
  ];

  for (const item of failedCupResults) {
    await assert.rejects(scheduler.invokeTournamentSweep({
      seasonOrchestratorUrl: url,
      secret,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, pyramidCup: item.result }),
      }),
    }), item.expected);
  }

  await assert.rejects(scheduler.invokeTournamentSweep({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    }),
  }), /TOURNAMENT_SWEEP_PYRAMID_CUP_RESULT_INVALID/);

  const waiting = await scheduler.invokeTournamentSweep({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, pyramidCup: { generated: false, waitingForSeason: true } }),
    }),
  });
  assert.equal(waiting.success, true, 'expected pre-season waiting states remain successful no-ops');
});

test('Firebase scheduled tournament and Pyramid Cup sweep runs every five minutes with the shared secret', () => {
  const source = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('exports.runTournamentSweep = functions');
  assert.notEqual(start, -1);
  const scheduledFunction = source.slice(start);
  assert.match(scheduledFunction, /\.schedule\('every 5 minutes'\)/);
  assert.match(scheduledFunction, /\.timeZone\('UTC'\)/);
  assert.match(scheduledFunction, /secrets:\s*\['CRON_SECRET'\]/);
  assert.match(scheduledFunction, /process\.env\.SEASON_ORCHESTRATOR_URL/);
  assert.match(scheduledFunction, /invokeTournamentSweep\(/);
  assert.match(scheduledFunction, /maxInstances:\s*1/);
});

test('minute match dispatcher derives the protected resolve-matches route and rejects partial sweeps', async () => {
  let requestedUrl;
  let requestedOptions;
  const result = await scheduler.invokeMatchResolutionSweep({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async (target, options) => {
      requestedUrl = target;
      requestedOptions = options;
      return { ok: true, status: 200, json: async () => ({
        success: true, timestamp: '2026-12-27T12:00:00.000Z', count: 8,
        friendly: { success: true }, association: { success: true },
        tournaments: { success: true }, pyramidCup: { success: true },
      }) };
    },
  });
  assert.equal(requestedUrl, 'https://forge-rivals.example.com/api/cron/resolve-matches');
  assert.equal(requestedOptions.method, 'GET');
  assert.equal(requestedOptions.headers.authorization, 'Bearer ' + secret);
  assert.equal(requestedOptions.redirect, 'error');
  assert.equal(result.success, true);
  assert.deepEqual(result.pyramidCup, { success: true });

  await assert.rejects(scheduler.invokeMatchResolutionSweep({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: true, status: 207, json: async () => ({ success: false, error: 'MATCH_RESOLUTION_FAILED' }) }),
  }), /MATCH_RESOLUTION_SWEEP_UNSUCCESSFUL_MATCH_RESOLUTION_FAILED/);
});

test('Firebase match dispatcher is provisioned every minute and includes League, Friendly, Association, Tournament, Pyramid Cup and Trial', () => {
  const functions = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
  const schedulerSource = readFileSync(new URL('../functions/season-orchestrator-scheduler.js', import.meta.url), 'utf8');
  const route = readFileSync(new URL('../src/app/api/cron/resolve-matches/route.ts', import.meta.url), 'utf8');
  const start = functions.indexOf('exports.runMatchResolutionSweep = functions');
  assert.notEqual(start, -1);
  const block = functions.slice(start);
  assert.ok(block.includes(".schedule('every 1 minutes')"));
  assert.ok(block.includes('invokeMatchResolutionSweep('));
  assert.ok(block.includes('maxInstances: 1'));
  assert.ok(schedulerSource.includes("endpoint.pathname = '/api/cron/resolve-matches'"));
  for (const stage of ['resolveDailyMatches', 'resolveDueFriendlyMatches', 'resolveDueAssociationMatches', 'runTournamentCycle', 'runPyramidCupCycle']) {
    assert.ok(route.includes(stage), 'missing minute sweep stage: ' + stage);
  }
});

test('daily settlement retries discard stale or invalid Pub/Sub events after a bounded freshness window', () => {
  const now = Date.parse('2026-11-29T21:00:00.000Z');
  assert.equal(DAILY_SETTLEMENT_MAX_EVENT_AGE_MS, 2 * 60 * 60 * 1000);
  assert.equal(isFreshDailySettlementEvent('2026-11-29T21:00:00.000Z', now), true);
  assert.equal(isFreshDailySettlementEvent('2026-11-29T19:00:00.000Z', now), true);
  assert.equal(isFreshDailySettlementEvent('2026-11-29T18:59:59.999Z', now), false);
  assert.equal(isFreshDailySettlementEvent('2026-11-29T21:04:59.999Z', now), true);
  assert.equal(isFreshDailySettlementEvent('2026-11-29T21:05:00.001Z', now), false);
  assert.equal(isFreshDailySettlementEvent('not-a-timestamp', now), false);
  assert.equal(isFreshDailySettlementEvent(undefined, now), false);
});

test('daily settlement scheduler derives the protected route and reports Foundation payroll outcomes', async () => {
  let requestedUrl;
  let requestedOptions;
  const result = await scheduler.invokeDailySettlement({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async (target, options) => {
      requestedUrl = target;
      requestedOptions = options;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          matches: { success: true, count: 14 },
          foundation: { success: true, date: '2026-11-29', scanned: 120, pages: 1, processed: 120, paid: 9000, unpaid: 250, failed: 0 },
        }),
      };
    },
  });
  assert.equal(requestedUrl, 'https://forge-rivals.example.com/api/cron/daily-settlement');
  assert.equal(requestedOptions.method, 'GET');
  assert.equal(requestedOptions.headers.authorization, 'Bearer ' + secret);
  assert.equal(requestedOptions.redirect, 'error');
  assert.deepEqual(result, {
    success: true, status: 200, date: '2026-11-29', processed: 120,
    paid: 9000, unpaid: 250, failed: 0, matchSettlementSuccess: true,
  });
});

test('daily settlement scheduler fails closed on HTTP, malformed JSON and unsuccessful results', async () => {
  await assert.rejects(scheduler.invokeDailySettlement({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ success: false }) }),
  }), /DAILY_SETTLEMENT_HTTP_503/);
  await assert.rejects(scheduler.invokeDailySettlement({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }),
  }), /DAILY_SETTLEMENT_INVALID_RESPONSE/);
  await assert.rejects(scheduler.invokeDailySettlement({
    seasonOrchestratorUrl: url, secret,
    fetchImpl: async () => ({ ok: true, status: 207, json: async () => ({ success: false }) }),
  }), /DAILY_SETTLEMENT_UNSUCCESSFUL/);
  await assert.rejects(scheduler.invokeDailySettlement({ seasonOrchestratorUrl: url, secret: '' }), /CRON_SECRET_MISSING_OR_INVALID/);
});

test('daily settlement scheduler rejects missing, partial and malformed subsystem success envelopes', async () => {
  const validMatches = { success: true, count: 14 };
  const validFoundation = {
    success: true, date: '2026-11-29', scanned: 120, pages: 1,
    processed: 120, paid: 9000, unpaid: 250, failed: 0,
  };
  const invalidPayloads = [
    { success: true },
    { success: true, matches: validMatches },
    { success: true, matches: { success: false, count: 0 }, foundation: validFoundation },
    { success: true, matches: validMatches, foundation: { ...validFoundation, success: false } },
    { success: true, matches: validMatches, foundation: { ...validFoundation, failed: 1 } },
    { success: true, matches: validMatches, foundation: { ...validFoundation, paid: -1 } },
    { success: true, matches: { success: true, count: -1 }, foundation: validFoundation },
    { success: true, matches: validMatches, foundation: { ...validFoundation, date: '2026-02-30' } },
  ];

  for (const payload of invalidPayloads) {
    await assert.rejects(scheduler.invokeDailySettlement({
      seasonOrchestratorUrl: url,
      secret,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => payload }),
    }), /DAILY_SETTLEMENT_UNSUCCESSFUL/);
  }
});

test('Firebase daily settlement scheduler runs at 00:00 Moscow time with the shared secret', () => {
  const source = readFileSync(new URL('../functions/index.js', import.meta.url), 'utf8');
  const start = source.indexOf('exports.runDailySettlement = functions');
  assert.notEqual(start, -1);
  const scheduledFunction = source.slice(start);
  assert.ok(scheduledFunction.includes(".schedule('0 21 * * *')"));
  assert.ok(scheduledFunction.includes(".timeZone('UTC')"));
  assert.ok(scheduledFunction.includes("secrets: ['CRON_SECRET']"));
  assert.ok(scheduledFunction.includes('invokeDailySettlement('));
  assert.ok(scheduledFunction.includes('maxInstances: 1'));
  assert.ok(scheduledFunction.includes("memory: '512MB'"));
  assert.match(scheduledFunction, /failurePolicy:\s*true/);
  assert.match(scheduledFunction, /isFreshDailySettlementEvent\(context\?\.timestamp\)/);
  assert.match(scheduledFunction, /\.retryConfig\(DAILY_SETTLEMENT_RETRY_CONFIG\)/);
  const retryConfigStart = source.indexOf('const DAILY_SETTLEMENT_RETRY_CONFIG');
  assert.notEqual(retryConfigStart, -1);
  const retryConfig = source.slice(retryConfigStart, start);
  assert.match(retryConfig, /retryCount:\s*4/);
  assert.match(retryConfig, /maxRetryDuration:\s*'1h'/);
  assert.match(retryConfig, /minBackoffDuration:\s*'30s'/);
  assert.match(retryConfig, /maxBackoffDuration:\s*'5m'/);
  assert.match(retryConfig, /maxDoublings:\s*3/);
});

test('daily settlement route executes match settlement and Foundation payroll/event cycle', () => {
  const route = readFileSync(new URL('../src/app/api/cron/daily-settlement/route.ts', import.meta.url), 'utf8');
  assert.match(route, /isCronAuthorized\(request\)/);
  assert.match(route, /resolveDailyMatches\(\)/);
  assert.match(route, /runFoundationDailyCycle\(process\.env\.CRON_SECRET \|\| ''\)/);
  assert.match(route, /matches\?\.success === true && foundation\?\.success === true/);
});


test('market expiry scheduler surfaces sanitized error-code counts from failed sweep responses', async () => {
  await assert.rejects(scheduler.invokeMarketExpirySweep({
    seasonOrchestratorUrl: url,
    secret,
    fetchImpl: async () => ({
      ok: false,
      status: 503,
      json: async () => ({
        success: false,
        errors: [
          { id: 'private-lot-document-id', error: 'MARKET_EXPIRY_INVALID' },
          { id: 'another-private-lot-id', error: 'MARKET_EXPIRY_INVALID' },
          { id: 'corrupt-lot', error: 'AUCTION_PRICE_INVALID' },
          { id: 'untrusted', error: 'raw user payload should not be logged' },
        ],
      }),
    }),
  }), error => {
    assert.match(error.message, /MARKET_EXPIRY_HTTP_503/);
    assert.match(error.message, /MARKET_EXPIRY_INVALID:2/);
    assert.match(error.message, /AUCTION_PRICE_INVALID:1/);
    assert.match(error.message, /UNKNOWN_MARKET_EXPIRY_ERROR:1/);
    assert.doesNotMatch(error.message, /private-lot-document-id|another-private-lot-id|raw user payload/);
    return true;
  });
});


test('global minute match route fails closed unless every resolver explicitly reports success', () => {
  const route = readFileSync(new URL('../src/app/api/cron/resolve-matches/route.ts', import.meta.url), 'utf8');
  for (const field of ['result', 'friendlyResult', 'associationResult', 'tournamentResult', 'pyramidCupResult', 'trialResult']) {
    assert.ok(route.includes(`${field}?.success === true`), `missing strict success check for ${field}`);
  }
  assert.doesNotMatch(route, /\?\.success !== false/);
});


test('one failed match resolver is isolated and does not prevent other supervision stages from running', () => {
  const route = readFileSync(new URL('../src/app/api/cron/resolve-matches/route.ts', import.meta.url), 'utf8');
  assert.match(route, /async function runTimedStage/);
  assert.match(route, /return \{\s*success: false,/);
  assert.match(route, /Promise\.all\(\[/);
  assert.match(route, /resolveDueFriendlyMatches/);
  assert.match(route, /resolveDueAssociationMatches/);
  assert.match(route, /runTournamentCycle/);
  assert.match(route, /runPyramidCupCycle/);
  assert.match(route, /resolveDueTrialMatches/);
  assert.match(route, /status: success \? 200 : 207/);
});
