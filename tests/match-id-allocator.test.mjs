import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allocateNumericMatchIds, assertNumericMatchId } from '../src/app/lib/match-id-allocator.ts';

function createFakeDb(initialNextId = '1') {
  const documents = new Map();
  if (initialNextId !== null) {
    documents.set('system_v1/match_id_sequence_v1', {
      initialized: true,
      nextId: initialNextId,
    });
  }

  const ref = (collection, id) => ({
    path: `${collection}/${id}`,
    collection,
    id,
    async get() {
      const value = documents.get(`${collection}/${id}`);
      return { exists: value !== undefined, data: () => value === undefined ? undefined : structuredClone(value) };
    },
  });

  let transactionTail = Promise.resolve();
  const db = {
    collection(name) {
      return {
        doc(id) { return ref(name, id); },
      };
    },
    async runTransaction(callback) {
      // Firestore serializes conflicting transactions through document-version
      // retries. This mutex models the successful serialized commit order.
      let release;
      const previous = transactionTail;
      transactionTail = new Promise((resolve) => { release = resolve; });
      await previous;
      const writes = [];
      const tx = {
        async get(documentRef) {
          const value = documents.get(documentRef.path);
          return {
            exists: value !== undefined,
            data: () => value === undefined ? undefined : structuredClone(value),
          };
        },
        create(documentRef, value) {
          writes.push({ kind: 'create', ref: documentRef, value });
        },
        set(documentRef, value, options) {
          writes.push({ kind: 'set', ref: documentRef, value, options });
        },
      };
      try {
        const result = await callback(tx);
        for (const write of writes) {
          if (write.kind === 'create' && documents.has(write.ref.path)) {
            throw new Error('ALREADY_EXISTS');
          }
          const previous = documents.get(write.ref.path) || {};
          documents.set(write.ref.path, { ...previous, ...write.value });
        }
        return result;
      } finally {
        release();
      }
    },
  };
  return { db, documents };
}

test('numeric match IDs accept only ASCII digits', () => {
  for (const id of ['1', '42', '9007199254740993123456789']) {
    assert.doesNotThrow(() => assertNumericMatchId(id));
  }
  for (const id of ['', '0', '00042', '01', ' 1', '1 ', 'match_1', '١٢٣', 123, null]) {
    assert.throws(() => assertNumericMatchId(id), { message: 'INVALID_NUMERIC_MATCH_ID' });
  }
});


test('allocator rejects non-canonical sequence strings with leading zeroes', async () => {
  for (const sequence of ['0', '01', '00042']) {
    const { db } = createFakeDb(sequence);
    await assert.rejects(
      allocateNumericMatchIds(db, [{ fixtureKey: 'league:noncanonical-sequence' }]),
      { message: 'MATCH_ID_SEQUENCE_INVALID' },
    );
  }
});

test('reservation validation rejects leading-zero aliases before comparing IDs', async () => {
  const { db } = createFakeDb('901');
  const { assertNumericMatchIdReservations } = await import('../src/app/lib/match-id-allocator.ts');
  await assert.rejects(
    assertNumericMatchIdReservations(db, [{ fixtureKey: 'league:legacy:42', matchId: '00042' }]),
    { message: 'INVALID_NUMERIC_MATCH_ID' },
  );
});

test('allocator assigns numeric IDs and keeps fixture identity stable on retry', async () => {
  const { db, documents } = createFakeDb('700');
  const first = await allocateNumericMatchIds(db, [
    { fixtureKey: 'league:season-1:division-1:group-1:round-1:pair-1' },
    { fixtureKey: 'cup:season-1:round-1:pair-1' },
  ]);
  assert.deepEqual(first.map((entry) => entry.matchId), ['700', '701']);

  const retry = await allocateNumericMatchIds(db, [
    { fixtureKey: 'league:season-1:division-1:group-1:round-1:pair-1' },
    { fixtureKey: 'cup:season-1:round-1:pair-1' },
  ]);
  assert.deepEqual(retry, first);
  assert.equal(documents.get('system_v1/match_id_sequence_v1').nextId, '702');
});

test('allocator shares one sequence across competition types and preserves large integer precision', async () => {
  const { db, documents } = createFakeDb('900719925474099312345');
  const league = await allocateNumericMatchIds(db, [{ fixtureKey: 'league:s2:g1:m1' }]);
  const cup = await allocateNumericMatchIds(db, [{ fixtureKey: 'cup:s2:r1:m1' }]);
  assert.equal(league[0].matchId, '900719925474099312345');
  assert.equal(cup[0].matchId, '900719925474099312346');
  assert.equal(documents.get('system_v1/match_id_sequence_v1').nextId, '900719925474099312347');
});

test('existing numeric match IDs must already have an exact registry reservation', async () => {
  const { db, documents } = createFakeDb('901');
  const fixtureKey = 'league:s1:g1:existing-fixture';
  const { createHash } = await import('node:crypto');
  const registryPath = `match_id_registry_v1/${createHash('sha256').update(fixtureKey, 'utf8').digest('hex')}`;
  documents.set(registryPath, { fixtureKey, matchId: '900' });
  const { assertNumericMatchIdReservations } = await import('../src/app/lib/match-id-allocator.ts');
  await assert.doesNotReject(assertNumericMatchIdReservations(db, [{ fixtureKey, matchId: '900' }]));
  await assert.rejects(assertNumericMatchIdReservations(db, [{ fixtureKey, matchId: '899' }]), { message: 'MATCH_ID_REGISTRY_MAPPING_CONFLICT' });
  await assert.rejects(assertNumericMatchIdReservations(db, [{ fixtureKey: 'league:s1:g1:missing', matchId: '899' }]), { message: 'MATCH_ID_REGISTRY_ENTRY_MISSING' });
});

test('allocator fails closed when the global sequence is not initialized', async () => {
  const { db } = createFakeDb(null);
  await assert.rejects(
    allocateNumericMatchIds(db, [{ fixtureKey: 'league:s1:g1:m1' }]),
    { message: 'MATCH_ID_SEQUENCE_NOT_INITIALIZED' },
  );
});

test('allocator rejects duplicate or malformed fixture identities before transaction', async () => {
  const { db } = createFakeDb('1');
  await assert.rejects(
    allocateNumericMatchIds(db, [{ fixtureKey: 'same' }, { fixtureKey: 'same' }]),
    { message: 'MATCH_FIXTURE_KEY_DUPLICATE' },
  );
  await assert.rejects(
    allocateNumericMatchIds(db, [{ fixtureKey: '  ' }]),
    { message: 'MATCH_FIXTURE_KEY_INVALID' },
  );
});


test('parallel allocations serialize on one global sequence without duplicate IDs', async () => {
  const { db, documents } = createFakeDb('5000');
  const results = await Promise.all([
    allocateNumericMatchIds(db, [{ fixtureKey: 'friendly:lobby:host-a:challenger-b' }]),
    allocateNumericMatchIds(db, [{ fixtureKey: 'association:queue:user-c:user-d' }]),
    allocateNumericMatchIds(db, [{ fixtureKey: 'trial:user-e:request-1234567890123456' }]),
    allocateNumericMatchIds(db, [{ fixtureKey: 'tournament:daily:2026-12-27:group-a:round-1:pair-1' }]),
  ]);
  const ids = results.map((result) => result[0].matchId);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1), ['5000', '5001', '5002', '5003']);
  assert.equal(documents.get('system_v1/match_id_sequence_v1').nextId, '5004');
});

test('same fixture allocated concurrently resolves to one stable public ID', async () => {
  const { db, documents } = createFakeDb('8100');
  const fixture = { fixtureKey: 'friendly:lobby:host-a:challenger-b' };
  const results = await Promise.all([
    allocateNumericMatchIds(db, [fixture]),
    allocateNumericMatchIds(db, [fixture]),
  ]);
  assert.equal(results[0][0].matchId, results[1][0].matchId);
  assert.equal(documents.get('system_v1/match_id_sequence_v1').nextId, '8101');
  assert.equal(
    [...documents.keys()].filter((key) => key.startsWith('match_id_registry_v1/')).length,
    1,
  );
});


test('allocation survives a crash before fixture publication and reuses the reserved ID', async () => {
  const { db, documents } = createFakeDb('12000');
  const fixture = { fixtureKey: 'friendly:lobby:host-1:challenger-2:challenged-at:1766851200000' };

  // First worker commits the registry/counter transaction, then crashes before
  // writing the match document.
  const first = await allocateNumericMatchIds(db, [fixture]);
  assert.equal(first[0].matchId, '12000');
  assert.equal(documents.has('friendly_matches_v1/12000'), false);

  // Recovery must retrieve the durable reservation, not consume another ID.
  const recovered = await allocateNumericMatchIds(db, [fixture]);
  assert.deepEqual(recovered, first);
  assert.equal(documents.get('system_v1/match_id_sequence_v1').nextId, '12001');
});


test('allocator rejects duplicate public IDs already present in fixture registry', async () => {
  const { db, documents } = createFakeDb('900');
  const keyA = 'legacy:fixture:a';
  const keyB = 'legacy:fixture:b';
  const { createHash } = await import('node:crypto');
  for (const key of [keyA, keyB]) {
    documents.set(`match_id_registry_v1/${createHash('sha256').update(key, 'utf8').digest('hex')}`, {
      fixtureKey: key,
      matchId: '899',
    });
  }
  await assert.rejects(
    allocateNumericMatchIds(db, [{ fixtureKey: keyA }, { fixtureKey: keyB }]),
    { message: 'MATCH_ID_REGISTRY_DUPLICATE_PUBLIC_ID' },
  );
});

test('allocator rejects a sequence counter that is behind an existing registry ID', async () => {
  const { db, documents } = createFakeDb('900');
  const { createHash } = await import('node:crypto');
  const fixtureKey = 'legacy:fixture:sequence-ahead';
  documents.set(`match_id_registry_v1/${createHash('sha256').update(fixtureKey, 'utf8').digest('hex')}`, {
    fixtureKey,
    matchId: '900',
  });
  await assert.rejects(
    allocateNumericMatchIds(db, [{ fixtureKey }]),
    { message: 'MATCH_ID_SEQUENCE_BEHIND_REGISTRY' },
  );
});


test('fixture identity builder encodes components without delimiter collisions', async () => {
  const { buildMatchFixtureKey } = await import('../src/app/lib/match-fixture-identity.ts');
  const first = buildMatchFixtureKey('friendly', ['lobby:a', 'challenger|b', 7]);
  const second = buildMatchFixtureKey('friendly', ['lobby', 'a:challenger|b', 7]);
  assert.notEqual(first, second);
  assert.equal(first, 'fixture:v1:["friendly","lobby:a","challenger|b","7"]');
});

test('league and Cup fixture keys change across competition generations', async () => {
  const { buildMatchFixtureKey } = await import('../src/app/lib/match-fixture-identity.ts');
  const leagueCoordinates = [1, 'ALPHA', 1, 1, 1, 1, 2];
  const cupCoordinates = ['cup_s1_lALPHA', 1, 1, 1, 'club-a', 'club-b'];
  const oldLeague = buildMatchFixtureKey('league', leagueCoordinates, 'fresh-s1-100');
  const newLeague = buildMatchFixtureKey('league', leagueCoordinates, 'fresh-s1-200');
  const oldCup = buildMatchFixtureKey('pyramid-cup', cupCoordinates, 'fresh-s1-100');
  const newCup = buildMatchFixtureKey('pyramid-cup', cupCoordinates, 'fresh-s1-200');

  assert.notEqual(oldLeague, newLeague);
  assert.notEqual(oldCup, newCup);
  assert.equal(buildMatchFixtureKey('league', leagueCoordinates, 'fresh-s1-100'), oldLeague);
  assert.throws(() => buildMatchFixtureKey('league', leagueCoordinates, '  '), {
    message: 'MATCH_FIXTURE_COMPETITION_GENERATION_INVALID',
  });
});

test('fixture identity builder rejects missing or unsafe identity components', async () => {
  const { buildMatchFixtureKey } = await import('../src/app/lib/match-fixture-identity.ts');
  assert.throws(() => buildMatchFixtureKey('', ['season-1']), { message: 'MATCH_FIXTURE_NAMESPACE_INVALID' });
  assert.throws(() => buildMatchFixtureKey('league', []), { message: 'MATCH_FIXTURE_IDENTITY_PARTS_INVALID' });
  assert.throws(() => buildMatchFixtureKey('league', ['season-1', '  ']), { message: 'MATCH_FIXTURE_IDENTITY_PART_INVALID' });
  assert.throws(() => buildMatchFixtureKey('league', [Number.MAX_SAFE_INTEGER + 1]), { message: 'MATCH_FIXTURE_IDENTITY_PART_INVALID' });
  assert.throws(() => buildMatchFixtureKey('league', ['x'.repeat(600)]), { message: 'MATCH_FIXTURE_KEY_TOO_LONG' });
});


test('CW Basket fixture identity is order-independent but generation-specific', async () => {
  const { buildCwBasketFixtureKey } = await import('../src/app/lib/match-fixture-identity.ts');
  const first = buildCwBasketFixtureKey({
    userA: 'manager-a', generationA: 'queue-a-1',
    userB: 'manager-b', generationB: 'queue-b-1',
  });
  const reversed = buildCwBasketFixtureKey({
    userA: 'manager-b', generationA: 'queue-b-1',
    userB: 'manager-a', generationB: 'queue-a-1',
  });
  const rematch = buildCwBasketFixtureKey({
    userA: 'manager-a', generationA: 'queue-a-2',
    userB: 'manager-b', generationB: 'queue-b-1',
  });
  assert.equal(first, reversed);
  assert.notEqual(first, rematch);
  assert.throws(() => buildCwBasketFixtureKey({
    userA: 'manager-a', generationA: 'same',
    userB: 'manager-a', generationB: 'same',
  }), { message: 'CW_BASKET_FIXTURE_PARTICIPANTS_INVALID' });
  assert.throws(() => buildCwBasketFixtureKey({
    userA: 'manager-a', generationA: '',
    userB: 'manager-b', generationB: 'queue-b-1',
  }), { message: 'CW_BASKET_FIXTURE_GENERATION_INVALID' });
});


test('tournament group, knockout and report projections use the global numeric Match ID', () => {
  const action = readFileSync(new URL('../src/app/actions/tournament-system.ts', import.meta.url), 'utf8');
  const compatibility = readFileSync(new URL('../src/app/lib/tournament-stage-transition.ts', import.meta.url), 'utf8');
  assert.match(action, /allocateNumericMatchIds/);
  assert.match(action, /const groupAllocations = await allocateNumericMatchIds/);
  assert.match(action, /assignTournamentPublicMatchIds/);
  assert.match(action, /matchId: allocations\[index\]\.matchId/);
  assert.match(action, /const reportId = String\(m\.matchId \|\| ''\)/);
  assert.match(action, /matchId: String\(m\.matchId/);
  assert.match(compatibility, /'matchId', 'fixtureKey'/);
});

test('tournament knockout draws cannot be converted into strength-based winners', () => {
  const action = readFileSync(new URL('../src/app/actions/tournament-system.ts', import.meta.url), 'utf8');
  assert.match(action, /TOURNAMENT_KNOCKOUT_RESULT_UNRESOLVED/);
  assert.doesNotMatch(action, /simulation\.homeStrength\s*>=\s*simulation\.awayStrength/);
  assert.match(action, /String\(fixture\.homeId\), String\(fixture\.awayId\)/);
  assert.match(action, /String\(item\.data\.homeId\), String\(item\.data\.awayId\)/);
});

test('tournament public ID allocation remains outside the stage commit transaction', () => {
  const action = readFileSync(new URL('../src/app/actions/tournament-system.ts', import.meta.url), 'utf8');
  const allocation = action.indexOf('assignTournamentPublicMatchIds(db, tournament.id, nextStage, fixtures)');
  const transaction = action.indexOf('async function commitTournamentStageTransition');
  assert.ok(allocation > transaction, 'stage transition allocator helper must be called by advanceTournament, not inside the transaction');
});


test('Pyramid Cup opening round and later rounds allocate shared numeric public Match IDs', () => {
  const cup = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  assert.match(cup, /const firstRoundAllocations = await allocateNumericMatchIds/);
  assert.match(cup, /const allocations = await allocateNumericMatchIds/);
  assert.match(cup, /buildMatchFixtureKey\('pyramid-cup'/);
  assert.match(cup, /String\(pairing\.home\.id\), String\(pairing\.away\.id\)/);
  assert.match(cup, /id: pairing\.matchId, matchId: pairing\.matchId, fixtureKey: pairing\.fixtureKey/);
  assert.match(cup, /CUP_STAGE_PUBLIC_MATCH_ID_INVALID/);
  assert.match(cup, /CUP_LEGACY_MATCH_ID_REQUIRES_BACKFILL/);
  assert.equal(cup.split('!/^[1-9][0-9]*$/.test(pairing.matchId)').length - 1, 3,
    'Cup initialization, prepared-fixture validation and recovery must all reject zero/leading-zero IDs');
});

test('Pyramid Cup overdue-match handling never manufactures a score or winner', () => {
  const cup = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  const start = cup.indexOf('async function leaveCupMatchUnresolved');
  const end = cup.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start);
  const handler = cup.slice(start, end);
  assert.match(handler, /return false/);
  assert.doesNotMatch(handler, /(?:winnerId|scoreA|scoreB|playedAt|resolvedAt|technicalDecision)\s*:/);
  assert.match(cup, /await leaveCupMatchUnresolved/);
});


test('league resolver supports explicit offseason recovery without unpausing normal daily settlement', () => {
  const autonomous = readFileSync(new URL('../src/app/actions/autonomous-cycle.ts', import.meta.url), 'utf8');
  const seasonCycle = readFileSync(new URL('../src/app/actions/season-cycle.ts', import.meta.url), 'utf8');
  assert.match(autonomous, /resolveDailyMatches\(options: \{ allowOffseasonRecovery\?: boolean \} = \{\}\)/);
  assert.match(autonomous, /lifecycle\.leagueMatchesPaused && options\.allowOffseasonRecovery !== true/);
  assert.match(autonomous, /freshLifecycle\.leagueMatchesPaused && options\.allowOffseasonRecovery !== true/);
  assert.match(autonomous, /settlementLifecycle\.leagueMatchesPaused && options\.allowOffseasonRecovery !== true/);
  assert.match(seasonCycle, /resolveDailyMatches\(\{\s*allowOffseasonRecovery: retryLifecycle\.leagueMatchesPaused/);
  assert.match(seasonCycle, /catchUp\?\.success !== true/);
});

test('season rollover cannot finalize while any canonical league fixture is unfinished', () => {
  const rollover = readFileSync(new URL('../src/app/actions/season-rollover.ts', import.meta.url), 'utf8');
  assert.match(rollover, /unfinishedCanonicalMatches: needsSettlement\.length/);
  assert.match(rollover, /reason: 'SEASON_RESULTS_INCOMPLETE'/);
  assert.match(rollover, /if \(canonicalMatches\.length !== EXPECTED_MATCHES \|\| freshTablesSnap\.size !== TOTAL_GROUPS \|\| unfinished > 0/);
});


test('canonical League calendar and repair writers allocate numeric IDs for new fixtures', () => {
  const calendar = readFileSync(new URL('../src/app/actions/season-calendar.ts', import.meta.url), 'utf8');
  const repair = readFileSync(new URL('../src/app/actions/repair-league-calendar.ts', import.meta.url), 'utf8');
  for (const source of [calendar, repair]) {
    assert.match(source, /allocateNumericMatchIds/);
    assert.match(source, /buildMatchFixtureKey\('league'/);
    assert.match(source, /LEAGUE_MATCH_NUMERIC_ID_ALLOCATION_MISSING/);
    assert.match(source, /(?:matchId,|matchId:\s*id)/);
    assert.match(source, /fixtureKey,/);
  }
  assert.doesNotMatch(calendar, /const matchId = `match_v140_S/);
  assert.doesNotMatch(repair, /const id=`match_v140_S/);
});


test('League calendar generation and repair refuse legacy document IDs pending reviewed backfill', () => {
  const calendar = readFileSync(new URL('../src/app/actions/season-calendar.ts', import.meta.url), 'utf8');
  const repair = readFileSync(new URL('../src/app/actions/repair-league-calendar.ts', import.meta.url), 'utf8');
  assert.match(calendar, /LEAGUE_EXISTING_MATCH_ID_REQUIRES_BACKFILL/);
  assert.match(repair, /LEAGUE_EXISTING_MATCH_ID_REQUIRES_BACKFILL/);
  assert.match(calendar, /!\/\^\[1-9\]\[0-9\]\*\$\/.test\(matchId\)/);
  assert.match(repair, /!\/\^\[1-9\]\[0-9\]\*\$\/.test\(id\)/);
});


test('every active match creation domain is wired to the shared global allocator', () => {
  const paths = [
    'src/app/actions/season-calendar.ts',
    'src/app/actions/repair-league-calendar.ts',
    'src/app/actions/season-recovery-core.ts',
    'src/app/actions/season-recovery.ts',
    'src/app/actions/cup-engine.ts',
    'src/app/actions/tournament-system.ts',
    'src/app/actions/friendly-matchmaking.ts',
    'src/app/actions/cw-basket.ts',
    'src/app/actions/trial-match-resolver.ts',
  ];
  for (const path of paths) {
    const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
    assert.match(source, /allocateNumericMatchIds|allocateSeasonRecoveryMatchIds/, path);
  }
  const trial = readFileSync(new URL('../src/app/actions/trial-match-resolver.ts', import.meta.url), 'utf8');
  assert.match(trial, /collection\(MATCH_COLLECTIONS\.trial\)\.doc\(matchId\)/);
  const friendly = readFileSync(new URL('../src/app/actions/friendly-matchmaking.ts', import.meta.url), 'utf8');
  assert.match(friendly, /collection\('friendly_matches_v1'\)\.doc\(reservedMatchId\)/);
  assert.match(friendly, /id: reservedMatchId,\s*matchId: reservedMatchId,\s*fixtureKey,/);
  assert.match(trial, /id: matchId,\s*matchId,\s*fixtureKey,/);
  const basket = readFileSync(new URL('../src/app/actions/cw-basket.ts', import.meta.url), 'utf8');
  assert.match(basket, /collection\(MATCH_COLLECTIONS\.association\)\.doc\(matchId\)/);
  const cup = readFileSync(new URL('../src/app/actions/cup-engine.ts', import.meta.url), 'utf8');
  assert.match(cup, /collection\(MATCH_COLLECTIONS\.cup\)\.doc\(String\(pairing\.matchId\)\)/);
});


test('league season archives preserve allocator fixture provenance when available', () => {
  const rollover = readFileSync(new URL('../src/app/actions/season-rollover.ts', import.meta.url), 'utf8');
  const recovery = readFileSync(new URL('../src/app/actions/season-recovery.ts', import.meta.url), 'utf8');
  assert.match(rollover, /matchArchive\.push\(\{ matchId: fixture\.id, \.\.\.\(typeof m\.fixtureKey === 'string' && m\.fixtureKey \? \{ fixtureKey: m\.fixtureKey \} : \{\}\)/);
  assert.match(recovery, /archivedMatches\.push\(\{ matchId: doc\.id, \.\.\.\(typeof match\.fixtureKey === 'string' && match\.fixtureKey \? \{ fixtureKey: match\.fixtureKey \} : \{\}\)/);
});

test('deep match inventory can read only the isolated Beta project or the explicitly fenced emulator', () => {
  const audit = readFileSync(new URL('../scripts/audit-nested-match-references.cjs', import.meta.url), 'utf8');
  assert.match(audit, /AUDIT_TARGET === 'beta'/);
  assert.match(audit, /BETA_PROJECT_ID = 'forge-rivals-beta'/);
  assert.match(audit, /PROJECT_ID !== BETA_PROJECT_ID/);
  assert.match(audit, /serviceAccount\.project_id !== BETA_PROJECT_ID/);
  assert.match(audit, /Cloud Beta audit refuses any Firestore Emulator host/);
  assert.match(audit, /match_id_registry_v1/);
  assert.match(audit, /duplicateRegistryPublicIds/);
  assert.match(audit, /matchRegistryMismatches/);
  assert.match(audit, /sequenceBehindRegistry/);
  assert.match(audit, /sequenceNextIdValid = sequenceNextId !== null/);
  assert.match(audit, /numericPublicId: \/\^\[1-9\]\[0-9\]\*\$\//);
  assert.match(audit, /numericMatchId: \/\^\[1-9\]\[0-9\]\*\$\//);
  assert.match(audit, /documentHashValid/);
  assert.match(audit, /READ ONLY/);
  assert.doesNotMatch(audit, /\.collection\([^)]*\)\.doc\([^)]*\)\.(?:set|create|update|delete)\s*\(/);
});

test('read-only match ID inventory covers all canonical collections and refuses non-emulator targets', () => {
  const audit = readFileSync(new URL('../scripts/audit-match-type-separation.cjs', import.meta.url), 'utf8');
  for (const collection of [
    'matches_v2', 'cup_matches', 'tournament_matches_v1',
    'friendly_matches_v1', 'training_matches_v1', 'association_matches_v1',
  ]) assert.match(audit, new RegExp(collection));
  assert.match(audit, /READ_ONLY_GLOBAL_MATCH_ID_INVENTORY/);
  assert.match(audit, /FIRESTORE_EMULATOR_HOST/);
  assert.match(audit, /duplicateDocumentIdsAcrossCollections/);
  assert.match(audit, /\^\[1-9\]\[0-9\]\*\$/);
  assert.match(audit, /nextIdValid/);
  assert.match(audit, /match_id_sequence_v1/);
  assert.match(audit, /match_id_registry_v1/);
});
