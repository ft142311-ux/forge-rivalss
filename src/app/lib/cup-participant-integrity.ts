const CUP_TEAMS_PER_GROUP = 8;

/** Resolve the immutable 1-based Cup seed for a league slot. */
export function getCanonicalCupSeed(level: number, group: number, rank: number): number | null {
  if (!Number.isInteger(level) || level < 1 || level > 4 ||
      !Number.isInteger(group) || group < 1 || group > Math.pow(2, level - 1) ||
      !Number.isInteger(rank) || rank < 1 || rank > CUP_TEAMS_PER_GROUP) return null;
  const groupsInDivision = Math.pow(2, level - 1);
  const teamsBeforeDivision = (groupsInDivision - 1) * CUP_TEAMS_PER_GROUP;
  return teamsBeforeDivision + (rank - 1) * groupsInDivision + group;
}

/** Validates all 120 league slots and their unique, slot-derived Cup seeds. */
export function isCanonicalCupParticipantField(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 120) return false;
  const ids = new Set<string>();
  const slots = new Set<string>();
  const seeds = new Set<number>();
  const divisionCounts = [0, 0, 0, 0, 0];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return false;
    const team = raw as Record<string, unknown>;
    const id = String(team.id || '').trim();
    const name = String(team.name || '').trim();
    const level = Number(team.level);
    const group = Number(team.group);
    const rank = Number(team.rank);
    const seed = Number(team.seed);
    const expectedSeed = getCanonicalCupSeed(level, group, rank);
    if (!id || !name || typeof team.isBot !== 'boolean' ||
        ids.has(id) || !Number.isInteger(level) || level < 1 || level > 4 ||
        !Number.isInteger(group) || group < 1 || group > Math.pow(2, level - 1) ||
        !Number.isInteger(rank) || rank < 1 || rank > 8 ||
        !Number.isInteger(seed) || seed !== expectedSeed || seeds.has(seed)) return false;
    const slotKey = [level, group, rank].join(':');
    if (slots.has(slotKey)) return false;
    ids.add(id);
    slots.add(slotKey);
    seeds.add(seed);
    divisionCounts[level] += 1;
  }
  return ids.size === 120 && slots.size === 120 && seeds.size === 120 &&
    divisionCounts[1] === 8 && divisionCounts[2] === 16 &&
    divisionCounts[3] === 32 && divisionCounts[4] === 64;
}

/** Compare every immutable public identity field against the canonical participant record. */
function matchesCanonicalCupTeam(value: unknown, canonical: Record<string, unknown> | undefined): boolean {
  if (!value || typeof value !== 'object' || !canonical) return false;
  const team = value as Record<string, unknown>;
  return String(team.id || '').trim() === String(canonical.id || '').trim() &&
    String(team.name || '').trim() === String(canonical.name || '').trim() &&
    Number(team.level) === Number(canonical.level) &&
    Number(team.group) === Number(canonical.group) &&
    Number(team.rank) === Number(canonical.rank) &&
    Number(team.seed) === Number(canonical.seed) &&
    typeof team.isBot === 'boolean' && team.isBot === canonical.isBot;
}

/** A completed Cup match must name exactly one of its two participants as winner. */
export function isValidPyramidCupWinner(match: unknown, homeId: string, awayId: string): boolean {
  if (!match || typeof match !== 'object') return false;
  const home = String(homeId || '').trim();
  const away = String(awayId || '').trim();
  const winner = String((match as Record<string, unknown>).winnerId || '').trim();
  return Boolean(home && away && home !== away && winner && (winner === home || winner === away));
}

/** Verifies the no-BYE opening: every D2-D4 team plays and all D1 teams rest. */
export function isCanonicalPyramidCupOpeningField(participants: unknown, openingRound: unknown, restTeams: unknown): boolean {
  if (!isCanonicalCupParticipantField(participants) || !Array.isArray(openingRound) || openingRound.length !== 56 ||
      !Array.isArray(restTeams) || restTeams.length !== 8) return false;
  const byId = new Map<string, Record<string, unknown>>();
  for (const raw of participants as any[]) {
    byId.set(String(raw.id).trim(), raw as Record<string, unknown>);
  }
  const d1Ids = new Set([...byId.entries()].filter(([, team]) => Number(team.level) === 1).map(([id]) => id));
  const restIds = new Set<string>();
  for (const raw of restTeams as any[]) {
    const id = String(raw?.id || '');
    const canonical = byId.get(id);
    if (!canonical || Number(canonical.level) !== 1 || restIds.has(id) ||
        !matchesCanonicalCupTeam(raw, canonical)) return false;
    restIds.add(id);
  }
  if (d1Ids.size !== 8 || restIds.size !== 8 || [...d1Ids].some(id => !restIds.has(id))) return false;
  const openingIds = new Set<string>();
  for (const raw of openingRound as any[]) {
    const home = raw?.home;
    const away = raw?.away;
    const homeId = String(home?.id || '');
    const awayId = String(away?.id || '');
    const canonicalHome = byId.get(homeId);
    const canonicalAway = byId.get(awayId);
    if (!canonicalHome || !canonicalAway || homeId === awayId ||
        Number(canonicalHome.level) === 1 || Number(canonicalAway.level) === 1 ||
        openingIds.has(homeId) || openingIds.has(awayId) ||
        !matchesCanonicalCupTeam(home, canonicalHome) ||
        !matchesCanonicalCupTeam(away, canonicalAway)) return false;
    openingIds.add(homeId);
    openingIds.add(awayId);
  }
  const eligibleIds = [...byId.entries()].filter(([, team]) => team.level !== 1).map(([id]) => id);
  return openingIds.size === 112 && eligibleIds.every(id => openingIds.has(id)) &&
    [...openingIds].every(id => !restIds.has(id));
}

/** Every active round must contain previous-round winners; D1 joins in R2. */
export function isPyramidCupRoundProgressionValid(
  rounds: any,
  currentRound: number,
  restTeams: unknown,
  participants?: unknown,
): boolean {
  const pairingCounts = [56, 32, 16, 8, 4, 2, 1];
  const participantCounts = [112, 64, 32, 16, 8, 4, 2];
  if (!rounds || typeof rounds !== 'object' || !Number.isInteger(currentRound) ||
      currentRound < 1 || currentRound > 7 || !Array.isArray(restTeams) || restTeams.length !== 8) return false;
  const canonicalById = new Map<string, Record<string, unknown>>();
  if (participants !== undefined) {
    if (!isCanonicalCupParticipantField(participants)) return false;
    for (const team of participants as any[]) canonicalById.set(String(team.id).trim(), team);
  }
  const restEntries = restTeams as any[];
  const restIds = new Set(restEntries.map(team => String(team?.id || '').trim()).filter(Boolean));
  if (restIds.size !== 8 || restEntries.some(team =>
    !team || typeof team !== 'object' || Number(team.level) !== 1 ||
    (canonicalById.size > 0 && !matchesCanonicalCupTeam(team, canonicalById.get(String(team.id || '').trim())))
  )) return false;
  for (let round = 1; round <= currentRound; round += 1) {
    const pairings = Array.isArray(rounds['r' + round]) ? rounds['r' + round] : [];
    if (pairings.length !== pairingCounts[round - 1]) return false;
    const actualIds = new Set<string>();
    for (const pairing of pairings) {
      const homeId = String(pairing?.home?.id || '');
      const awayId = String(pairing?.away?.id || '');
      if (!homeId || !awayId || homeId === awayId || actualIds.has(homeId) || actualIds.has(awayId) ||
          (canonicalById.size > 0 && (
            !matchesCanonicalCupTeam(pairing?.home, canonicalById.get(homeId)) ||
            !matchesCanonicalCupTeam(pairing?.away, canonicalById.get(awayId))
          ))) return false;
      const status = String(pairing?.status || '').toLowerCase();
      const winnerId = String(pairing?.winnerId || '').trim();
      if (!['scheduled', 'finished'].includes(status) ||
          (status === 'finished' && !isValidPyramidCupWinner({ winnerId }, homeId, awayId)) ||
          (status === 'scheduled' && winnerId) ||
          (round < currentRound && status !== 'finished')) return false;
      actualIds.add(homeId);
      actualIds.add(awayId);
    }
    if (actualIds.size !== participantCounts[round - 1]) return false;
    if (round === 1) {
      if ([...restIds].some(id => actualIds.has(id))) return false;
      continue;
    }
    const previous = Array.isArray(rounds['r' + (round - 1)]) ? rounds['r' + (round - 1)] : [];
    const expectedIds = new Set<string>(round === 2 ? [...restIds] : []);
    for (const pairing of previous) {
      const homeId = String(pairing?.home?.id || '');
      const awayId = String(pairing?.away?.id || '');
      const winnerId = String(pairing?.winnerId || '');
      if (String(pairing?.status || '').toLowerCase() !== 'finished' ||
          !isValidPyramidCupWinner({ winnerId }, homeId, awayId) || expectedIds.has(winnerId)) return false;
      expectedIds.add(winnerId);
    }
    if (expectedIds.size !== participantCounts[round - 1] ||
        [...expectedIds].some(id => !actualIds.has(id))) return false;
  }
  return true;
}

/** A frozen Cup entrant must retain five distinct, addressable player identities. */
export function isValidCupParticipantMatchSnapshot(value: unknown, teamId: string): boolean {
  const expectedId = String(teamId || '').trim();
  if (!expectedId || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  if (snapshot.id !== expectedId || !Array.isArray(snapshot.players) || snapshot.players.length !== 5) {
    return false;
  }

  const playerIds = new Set<string>();
  for (const rawPlayer of snapshot.players) {
    if (!rawPlayer || typeof rawPlayer !== 'object' || Array.isArray(rawPlayer)) return false;
    const playerId = String((rawPlayer as Record<string, unknown>).id ?? '').trim();
    if (!playerId || playerIds.has(playerId)) return false;
    playerIds.add(playerId);
  }
  return playerIds.size === 5;
}

/** Stable JSON comparison ignores object-key order but preserves array order and values. */
function stableCupSnapshotJson(value: unknown): string | null {
  try {
    const serialized = JSON.stringify(value, (_key, current) => {
      if (current && typeof current === 'object' && !Array.isArray(current)) {
        const ordered: Record<string, unknown> = {};
        for (const key of Object.keys(current).sort()) ordered[key] = current[key];
        return ordered;
      }
      return current;
    });
    return typeof serialized === 'string' ? serialized : null;
  } catch {
    return null;
  }
}

/** Existing fixtures may be reused only with the same frozen roster snapshot. */
export function isCupParticipantMatchSnapshotCompatible(
  existing: unknown,
  expected: unknown,
  teamId: string,
): boolean {
  if (!isValidCupParticipantMatchSnapshot(existing, teamId) ||
      !isValidCupParticipantMatchSnapshot(expected, teamId)) return false;
  const existingJson = stableCupSnapshotJson(existing);
  const expectedJson = stableCupSnapshotJson(expected);
  return existingJson !== null && existingJson === expectedJson;
}


/** Compare immutable participant metadata copied onto a Cup fixture. */
export function isCupFixtureParticipantMetadataCompatible(value: unknown, expected: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !expected || typeof expected !== 'object' || Array.isArray(expected)) return false;
  const actual = value as Record<string, unknown>;
  const wanted = expected as Record<string, unknown>;
  for (const field of ['homeName', 'awayName']) {
    const actualName = String(actual[field] ?? '').trim();
    const expectedName = String(wanted[field] ?? '').trim();
    if (!actualName || !expectedName || actualName !== expectedName) return false;
  }
  for (const field of [
    'homeRank', 'awayRank',
    'homeLevel', 'awayLevel',
    'homeGroup', 'awayGroup',
    'homeSeed', 'awaySeed',
  ]) {
    const actualNumber = Number(actual[field]);
    const expectedNumber = Number(wanted[field]);
    if (!Number.isSafeInteger(actualNumber) || !Number.isSafeInteger(expectedNumber) ||
        actualNumber !== expectedNumber) return false;
  }
  return true;
}

/** Validates the immutable Pyramid Cup match-routing and competition contract. */
export function isCanonicalPyramidCupMatchContract(value: unknown, matchId: string): boolean {
  const id = String(matchId || '').trim();
  if (!id || !value || typeof value !== 'object' || Array.isArray(value)) return false;
  const match = value as Record<string, unknown>;
  const identity = /^cup_S([1-9]\d*)_R([1-7])_M(\d{2})$/.exec(id);
  if (!identity || match.id !== id) return false;

  const season = Number(identity[1]);
  const round = Number(identity[2]);
  const index = Number(identity[3]);
  const pairingCounts = [56, 32, 16, 8, 4, 2, 1];
  const homeId = String(match.homeId ?? '').trim();
  const awayId = String(match.awayId ?? '').trim();
  const homeName = String(match.homeName ?? '').trim();
  const awayName = String(match.awayName ?? '').trim();
  const homeRank = Number(match.homeRank);
  const awayRank = Number(match.awayRank);
  const homeLevel = Number(match.homeLevel);
  const awayLevel = Number(match.awayLevel);
  const homeGroup = Number(match.homeGroup);
  const awayGroup = Number(match.awayGroup);
  const homeSeed = Number(match.homeSeed);
  const awaySeed = Number(match.awaySeed);

  return Number.isSafeInteger(season) && season >= 1 &&
    Number.isInteger(index) && index >= 1 && index <= pairingCounts[round - 1] &&
    Number(match.season) === season &&
    Number(match.cupRound) === round &&
    Number(match.bestOf) === (round === 7 ? 3 : 1) &&
    match.type === 'cup' &&
    match.matchType === 'cup' &&
    match.source === 'pyramid-cup' &&
    match.cupId === `cup_s${season}_lALPHA` &&
    match.leagueId === 'ALPHA' &&
    Boolean(homeId) && Boolean(awayId) && homeId !== awayId &&
    Boolean(homeName) && Boolean(awayName) &&
    getCanonicalCupSeed(homeLevel, homeGroup, homeRank) === homeSeed &&
    getCanonicalCupSeed(awayLevel, awayGroup, awayRank) === awaySeed &&
    homeSeed !== awaySeed &&
    match.affectsLeagueStandings === false;
}


/** Validate the immutable generation record for one frozen Cup entrant. */
export function isCupParticipantSnapshotRecordCompatible(
  value: unknown,
  expectedCupId: string,
  expectedSeason: number,
  participant: unknown,
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !participant || typeof participant !== 'object' || Array.isArray(participant)) return false;
  const data = value as Record<string, unknown>;
  const team = participant as Record<string, unknown>;
  const teamId = String(team.id || '').trim();
  if (!teamId || data.cupId !== expectedCupId || data.teamId !== teamId ||
      Number(data.season) !== expectedSeason ||
      !isValidCupParticipantMatchSnapshot(data.matchSnapshot, teamId)) return false;
  const expectedMarker = team.clubCreatedAtMs == null ? null : Number(team.clubCreatedAtMs);
  const actualMarker = data.clubCreatedAtMs == null ? null : Number(data.clubCreatedAtMs);
  if (team.isBot === true) return expectedMarker === null && actualMarker === null;
  return expectedMarker !== null && Number.isSafeInteger(expectedMarker) && expectedMarker > 0 &&
    actualMarker === expectedMarker;
}

/** Inspect one persisted fixture against its frozen bracket pairing and entrant snapshots. */
export function inspectCupFixtureIntegrity(
  value: unknown,
  expected: {
    matchId: string;
    season: number;
    round: number;
    pairing: any;
    homeSnapshotData: unknown;
    awaySnapshotData: unknown;
  },
) {
  const fixture = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
  const pairing = expected?.pairing;
  const home = pairing?.home;
  const away = pairing?.away;
  const homeId = String(home?.id || '').trim();
  const awayId = String(away?.id || '').trim();
  const index = Number(pairing?.index);
  const canonicalMatchId = Number.isSafeInteger(index) && index > 0
    ? `cup_S${expected.season}_R${expected.round}_M${String(index).padStart(2, '0')}`
    : '';
  const pairingIdentityValid = Boolean(
    canonicalMatchId && expected.matchId === canonicalMatchId &&
    pairing?.id === `r${expected.round}_m${index}` &&
    pairing?.matchId === canonicalMatchId && homeId && awayId && homeId !== awayId
  );
  const contractValid = Boolean(
    fixture && pairingIdentityValid && fixture.id === canonicalMatchId &&
    fixture.type === 'cup' && fixture.matchType === 'cup' && fixture.source === 'pyramid-cup' &&
    fixture.cupId === `cup_s${expected.season}_lALPHA` && fixture.leagueId === 'ALPHA' &&
    Number(fixture.season) === expected.season && Number(fixture.cupRound) === expected.round &&
    Number(fixture.bestOf) === (expected.round === 7 ? 3 : 1) &&
    String(fixture.homeId || '') === homeId && String(fixture.awayId || '') === awayId &&
    fixture.affectsLeagueStandings === false
  );
  const metadataValid = Boolean(fixture && isCupFixtureParticipantMetadataCompatible(fixture, {
    homeName: home?.name, awayName: away?.name,
    homeRank: home?.rank, awayRank: away?.rank,
    homeLevel: home?.level, awayLevel: away?.level,
    homeGroup: home?.group, awayGroup: away?.group,
    homeSeed: home?.seed, awaySeed: away?.seed,
  }));
  const homeSnapshotData = expected?.homeSnapshotData && typeof expected.homeSnapshotData === 'object'
    ? expected.homeSnapshotData as Record<string, any> : null;
  const awaySnapshotData = expected?.awaySnapshotData && typeof expected.awaySnapshotData === 'object'
    ? expected.awaySnapshotData as Record<string, any> : null;
  const snapshotsValid = Boolean(
    fixture && homeSnapshotData && awaySnapshotData &&
    isCupParticipantMatchSnapshotCompatible(fixture.homeTeamSnapshot, homeSnapshotData.matchSnapshot, homeId) &&
    isCupParticipantMatchSnapshotCompatible(fixture.awayTeamSnapshot, awaySnapshotData.matchSnapshot, awayId)
  );
  const markerMatches = (fixtureMarker: unknown, snapshotMarker: unknown) => {
    const actual = fixtureMarker == null ? null : Number(fixtureMarker);
    const expectedMarker = snapshotMarker == null ? null : Number(snapshotMarker);
    return actual === expectedMarker &&
      (expectedMarker === null || (Number.isSafeInteger(expectedMarker) && expectedMarker > 0));
  };
  const generationValid = Boolean(
    fixture && homeSnapshotData && awaySnapshotData &&
    Number(fixture.participantGenerationVersion) === 1 &&
    markerMatches(fixture.homeClubCreatedAtMs, homeSnapshotData.clubCreatedAtMs) &&
    markerMatches(fixture.awayClubCreatedAtMs, awaySnapshotData.clubCreatedAtMs)
  );
  const pairingStatus = String(pairing?.status || '').toLowerCase();
  const fixtureStatus = String(fixture?.status || '').toLowerCase();
  const fixtureFinished = fixture?.isFinished === true || ['finished', 'completed'].includes(fixtureStatus);
  const fixtureWinner = String(fixture?.winnerId || '').trim();
  const pairingWinner = String(pairing?.winnerId || '').trim();
  const resultValid = pairingStatus === 'finished'
    ? Boolean(fixtureFinished && isValidPyramidCupWinner({ winnerId: fixtureWinner }, homeId, awayId) &&
      fixtureWinner === pairingWinner)
    : pairingStatus === 'scheduled' && !fixtureFinished && !fixtureWinner && !pairingWinner;
  return {
    contractValid, metadataValid, snapshotsValid, generationValid, resultValid,
    ready: contractValid && metadataValid && snapshotsValid && generationValid && resultValid,
  };
}

/** Shared read-only contract for a prepared Cup; used by publication and diagnostics. */
export function inspectPreparedPyramidCupIntegrity(
  value: unknown,
  expectedSeason: number,
  snapshotDocuments: Array<{ id: string; data: Record<string, any> }>,
  fixtureDocuments: Array<{ id: string; data: Record<string, any> }>,
) {
  const cup = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any> : null;
  const cupId = `cup_s${expectedSeason}_lALPHA`;
  const participants = Array.isArray(cup?.participants) ? cup!.participants : [];
  const rounds = cup?.rounds && typeof cup.rounds === 'object' ? cup.rounds : {};
  const openingRound = Array.isArray(rounds.r1) ? rounds.r1 : [];
  const restTeams = Array.isArray(cup?.openingRoundRestTeams) ? cup!.openingRoundRestTeams : [];
  const cupMetadataValid = Boolean(
    cup && cup.id === cupId && Number(cup.season) === expectedSeason && cup.leagueId === 'ALPHA' &&
    cup.name === 'Кубок Пирамиды' && cup.status === 'active' && Number(cup.currentRound) === 1 &&
    Number(cup.formatVersion) === 4 && cup.format === 'D1_REST_OPENING_ROUND' &&
    Number(cup.totalRounds) === 7 && Number(cup.totalParticipants) === 120 &&
    Number(cup.totalMatches) === 119 && Number(cup.preliminaryMatches) === 56 &&
    Number(cup.openingRoundRestCount) === 8 && Number(cup.byeCount) === 0
  );
  const participantFieldValid = isCanonicalCupParticipantField(participants);
  const openingFieldValid = isCanonicalPyramidCupOpeningField(participants, openingRound, restTeams);
  const progressionValid = isPyramidCupRoundProgressionValid(rounds, 1, restTeams, participants);
  const futureRoundsEmpty = [2, 3, 4, 5, 6, 7].every(round => {
    const future = rounds[`r${round}`];
    return future === undefined || (Array.isArray(future) && future.length === 0);
  });
  const snapshotById = new Map<string, Record<string, any>>();
  let snapshotDocumentsUnique = Array.isArray(snapshotDocuments) && snapshotDocuments.length === 120;
  for (const document of Array.isArray(snapshotDocuments) ? snapshotDocuments : []) {
    const id = String(document?.id || '').trim();
    if (!id || snapshotById.has(id)) snapshotDocumentsUnique = false;
    else snapshotById.set(id, document.data || {});
  }
  const participantIds = new Set(participants.map((team: any) => String(team?.id || '').trim()).filter(Boolean));
  const snapshotsValid = Boolean(
    snapshotDocumentsUnique && snapshotById.size === 120 && participantIds.size === 120 &&
    [...snapshotById.keys()].every(id => participantIds.has(id)) &&
    participants.every((team: any) =>
      isCupParticipantSnapshotRecordCompatible(snapshotById.get(String(team?.id || '')), cupId, expectedSeason, team)
    )
  );
  const fixtureById = new Map<string, Record<string, any>>();
  let fixtureCollectionsUnambiguous = Array.isArray(fixtureDocuments) && fixtureDocuments.length === 56;
  for (const document of Array.isArray(fixtureDocuments) ? fixtureDocuments : []) {
    const id = String(document?.id || '').trim();
    if (!id || fixtureById.has(id)) fixtureCollectionsUnambiguous = false;
    else fixtureById.set(id, document.data || {});
  }
  const fixtureCountValid = fixtureById.size === 56 && fixtureCollectionsUnambiguous;
  const orderedPairings = [...openingRound].sort((left: any, right: any) => Number(left?.index) - Number(right?.index));
  const pairingOrderValid = orderedPairings.length === 56 && orderedPairings.every((pairing: any, index: number) =>
    Number(pairing?.index) === index + 1 && pairing?.id === `r1_m${index + 1}` &&
    Number(pairing?.home?.seed) === 120 - index * 2 &&
    Number(pairing?.away?.seed) === 119 - index * 2 &&
    String(pairing?.status || '').toLowerCase() === 'scheduled' && !pairing?.winnerId
  );
  let fixtureContractValid = true;
  let fixtureMetadataValid = true;
  let fixtureSnapshotsValid = true;
  let fixtureGenerationValid = true;
  let fixtureResultsValid = true;
  for (const pairing of orderedPairings) {
    const index = Number(pairing?.index);
    const matchId = `cup_S${expectedSeason}_R1_M${String(index).padStart(2, '0')}`;
    const homeId = String(pairing?.home?.id || '');
    const awayId = String(pairing?.away?.id || '');
    const inspection = inspectCupFixtureIntegrity(fixtureById.get(matchId), {
      matchId, season: expectedSeason, round: 1, pairing,
      homeSnapshotData: snapshotById.get(homeId), awaySnapshotData: snapshotById.get(awayId),
    });
    fixtureContractValid = fixtureContractValid && inspection.contractValid;
    fixtureMetadataValid = fixtureMetadataValid && inspection.metadataValid;
    fixtureSnapshotsValid = fixtureSnapshotsValid && inspection.snapshotsValid;
    fixtureGenerationValid = fixtureGenerationValid && inspection.generationValid;
    fixtureResultsValid = fixtureResultsValid && inspection.resultValid;
  }
  const fixtureIntegrity = fixtureCountValid && fixtureContractValid && fixtureMetadataValid &&
    fixtureSnapshotsValid && fixtureGenerationValid && fixtureResultsValid && pairingOrderValid;
  const ready = cupMetadataValid && participantFieldValid && openingFieldValid && progressionValid &&
    futureRoundsEmpty && snapshotsValid && fixtureIntegrity;
  const reason = ready ? null
    : !cupMetadataValid ? 'CUP_PREPARED_METADATA_INVALID'
    : !participantFieldValid ? 'CUP_PREPARED_PARTICIPANT_FIELD_INVALID'
    : !openingFieldValid ? 'CUP_PREPARED_OPENING_FIELD_INVALID'
    : !progressionValid ? 'CUP_PREPARED_PROGRESSION_INVALID'
    : !futureRoundsEmpty ? 'CUP_PREPARED_FUTURE_ROUNDS_NOT_EMPTY'
    : !snapshotsValid ? 'CUP_PREPARED_PARTICIPANT_SNAPSHOT_INVALID'
    : !fixtureCountValid ? 'CUP_PREPARED_FIXTURE_COUNT_INVALID'
    : !fixtureContractValid ? 'CUP_PREPARED_FIXTURE_CONTRACT_INVALID'
    : !fixtureMetadataValid ? 'CUP_PREPARED_FIXTURE_METADATA_INVALID'
    : !fixtureSnapshotsValid ? 'CUP_PREPARED_FIXTURE_SNAPSHOT_INVALID'
    : !fixtureGenerationValid ? 'CUP_PREPARED_FIXTURE_GENERATION_INVALID'
    : !fixtureResultsValid ? 'CUP_PREPARED_FIXTURE_RESULT_INVALID'
    : 'CUP_PREPARED_PAIRING_ORDER_INVALID';
  return {
    ready, reason, cupMetadataValid, participantFieldValid, openingFieldValid, progressionValid,
    futureRoundsEmpty, snapshotsValid, fixtureCountValid, fixtureCollectionsUnambiguous,
    pairingOrderValid, fixtureContractValid, fixtureMetadataValid, fixtureSnapshotsValid,
    fixtureGenerationValid, fixtureResultsValid, fixtureIntegrity,
  };
}
