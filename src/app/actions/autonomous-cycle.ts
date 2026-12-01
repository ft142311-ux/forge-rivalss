import 'server-only';
import { randomUUID } from 'node:crypto';
import { clampNumber } from '@/app/lib/numeric-utils';
import { isPlayerSkillKey } from '@/game/player-skills';
import { getMatchWinnerId } from '@/app/lib/match-winner';
import { tryCreateManagerXpAward, getManagerMatchXp, isEligibleManagerProfile } from '@/app/lib/manager-progression';
import { getInfrastructureEffects } from '@/app/lib/infrastructure-effects';
import { resolveMatchInjury } from '@/app/lib/player-injury-rules';
import { isMatchParticipantGenerationCurrent, isMatchReportFinished } from '@/app/lib/match-report-utils';
import { aggregatePlayerCombatStats } from '@/app/lib/player-combat-stats';
import { resolveSeasonLifecycleWindow } from './season-boundary';
import { isSeasonRolloverLockStale, SEASON_ROLLOVER_LOCK_ID } from './season-rollover-lock';
import { runTransferMarketExpirySweepWithDb } from '@/app/lib/auction-expiry-sweep';
import { isValidMatchEconomyReceipt, isValidMatchPlayerEffectReceipt } from '@/app/lib/match-economy-ledger';
import { timestampToMillis } from '@/app/lib/timestamp-utils';

/**
 * @fileOverview Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р РЋРЎв„ўР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРЎС™Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’ВР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В РІР‚В Р В Р вЂ Р В РІР‚С™Р РЋРІР‚С”Р В Р Р‹Р РЋРІР‚С”Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р РЋРЎв„ўР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В¬Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В«Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРІР‚СњР В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРІР‚Сњ Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В РІР‚В Р В Р вЂ Р В РІР‚С™Р РЋРІР‚С”Р В Р Р‹Р РЋРІР‚С”Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†Р вЂљРЎвЂќР В Р’В Р В Р вЂ№Р В Р Р‹Р Р†Р вЂљРЎвЂќР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†Р вЂљРЎСљР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРЎС™Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРЎС™Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В РІР‚В Р В Р вЂ Р В РІР‚С™Р РЋРІР‚С”Р В Р Р‹Р РЋРІР‚С”Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В«Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРІР‚СњР В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРІР‚Сњ Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†Р вЂљРЎвЂќР В Р’В Р В Р вЂ№Р В Р Р‹Р Р†Р вЂљРЎвЂќР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’ВР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В РІР‚В Р В Р вЂ Р В РІР‚С™Р РЋРІР‚С”Р В Р Р‹Р РЋРІР‚С”Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћвЂ“Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†Р вЂљРЎСљР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р вЂ Р В РІР‚С™Р РЋРІР‚СњР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р РЋРЎв„ўР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р Р†РІР‚С›РЎС›Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В¬ v149 (Admin SDK Transition).
 */

import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getTableId, MAX_LEVELS } from '@/app/lib/leagues-data';
import { getGlobalSeasonInfo } from '@/app/lib/time-utils';
import { logger } from '@/app/lib/logger';
import { calculateMatchEconomy } from './match-economy';
import { applyTraining } from '@/game/foundation/training';
import type { TrainingSkill } from '@/game/foundation/types';
import { buildMatchTeamSnapshot } from '@/app/lib/match-simulation';
import { runMatchEngine } from '@/app/lib/match-engine';
import { calculateGroupStandings, selectFinishedFixtures } from './season-rollover-standings';
import { evaluateCanonicalDocuments } from './season-canonical';


function readSafeNonNegativeBalance(value: unknown, errorCode: string) {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error(errorCode);
  if (typeof value === 'string' && value.trim().length === 0) throw new Error(errorCode);
  const balance = Number(value);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error(errorCode);
  return balance;
}

/**
 * Stage 3A v1 Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р Р†Р вЂљРІвЂћСћР В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р’В Р Р†Р вЂљР’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р РЋРІвЂћСћР В Р’В Р В Р вЂ№Р В Р вЂ Р Р†Р вЂљРЎвЂєР РЋРЎвЂєР В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В Р вЂ Р В РІР‚С™Р вЂ™Р’В Р В Р’В Р вЂ™Р’В Р В РІР‚в„ўР вЂ™Р’В Р В Р’В Р В РІР‚В Р В Р’В Р Р†Р вЂљРЎв„ўР В Р Р‹Р Р†РІР‚С›РЎС›Р В Р’В Р вЂ™Р’В Р В Р’В Р В РІР‚в„–Р В Р’В Р В Р вЂ№Р В Р Р‹Р Р†РІР‚С›РЎС› deterministic sporting engine.
 *
 * IMPORTANT:
 * - There is no random factor in the match result.
 * - Current player skills are the primary input.
 * - Talent/training is intentionally NOT handled here yet.
 * - The extractor accepts the common skill shapes already used by the game:
 *   player.skills.{...}, player.skill.{...}, player.attributes.{...},
 *   plus direct numeric skill fields.
 */
type SportingPlayer = Record<string, any>;



class FirestoreBatcher {
  private count = 0;
  private batch;
  constructor(private db: any) {
    this.batch = db.batch();
  }
  async update(ref: any, data: any) {
    this.batch.update(ref, data);
    this.count++;
    if (this.count >= 480) await this.commit();
  }
  async set(ref: any, data: any, options?: any) {
    this.batch.set(ref, data, options);
    this.count++;
    if (this.count >= 480) await this.commit();
  }
  async updateTable(ref: any, data: any) {
    this.batch.set(ref, data, { merge: true });
    this.count++;
    if (this.count >= 480) await this.commit();
  }
  async commit() {
    if (this.count > 0) {
      await this.batch.commit();
      this.batch = this.db.batch();
      this.count = 0;
    }
  }
}

export async function rebuildLeagueTablesFromFinishedMatches(db: any, currentSeason: number, onlyTableIds?: string[]) {
  // Stage 3A.5: league tables are rebuilt from the authoritative finished
  // matches instead of relying only on incremental resolver writes. This keeps
  // the standings correct after catch-up, emulator restarts, or older matches
  // that were already recorded in matches_v2 before the table-sync fix.
  const [tablesSnap, allMatchesSnap] = await Promise.all([
    db.collection('league_tables_v2').where('season', '==', currentSeason).where('leagueId', '==', 'ALPHA').where('version', '==', 140).get(),
    db.collection('matches_v2')
      .where('season', '==', currentSeason)
      .where('version', '==', 140)
      .get(),
  ]);
  const slotsSnap = await db.collection('league_slots_v1')
    .where('season', '==', currentSeason)
    .where('leagueId', '==', 'ALPHA')
    .get();

  const leagueMatches = allMatchesSnap.docs.filter((doc: any) => String((doc.data() || {}).type || 'league').toLowerCase() === 'league');
  const canonicalReadiness = evaluateCanonicalDocuments({ tables: tablesSnap.docs, slots: slotsSnap.docs, matches: leagueMatches });
  if (!canonicalReadiness.ready) {
    return {
      success: false,
      code: 'CANONICAL_SEASON_STRUCTURE_INVALID',
      diagnostics: canonicalReadiness.reasons,
      skippedTables: 0,
      finishedMatches: allMatchesSnap.docs.filter((doc: any) => (doc.data() || {}).isFinished === true).length,
    };
  }
  const finishedMatchDocs = selectFinishedFixtures(leagueMatches.map((doc: any) => ({ ...(doc.data() || {}), id: doc.id })));
  const invalidFinishedMatches = finishedMatchDocs.filter((match: any) => {
    const home = Number(match.score?.home ?? match.seriesScore?.home ?? match.scoreA);
    const away = Number(match.score?.away ?? match.seriesScore?.away ?? match.scoreB);
    return !Number.isInteger(home) || !Number.isInteger(away) || home < 0 || home > 2 || away < 0 || away > 2 ||
      (home === 0 && away === 0) || (match.status !== undefined && String(match.status).toLowerCase() !== 'finished');
  });
  if (invalidFinishedMatches.length) {
    return {
      success: false,
      code: 'INVALID_FINISHED_MATCH_RESULT',
      diagnostics: invalidFinishedMatches.map((match: any) => ({ matchId: match.id || match.matchId || 'UNKNOWN_MATCH' })),
      skippedTables: 0,
      finishedMatches: finishedMatchDocs.length,
    };
  }

  const byTable = new Map<string, Map<string, any>>();
  const sourceStatsByTable = new Map<string, Record<string, any>>();
  const fixturesByTable = new Map<string, any[]>();

  for (const tableDoc of tablesSnap.docs) {
    const existing = tableDoc.data() || {};
    const stats = existing.stats || {};
    const map = new Map<string, any>();
    for (const [id, entry] of Object.entries(stats)) {
      const e: any = entry || {};
      map.set(id, {
        ...e,
        id,
        matchesPlayed: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        points: 0,
        diff: 0,
      });
    }
    byTable.set(tableDoc.id, map);
    sourceStatsByTable.set(tableDoc.id, stats);
  }

  for (const m of finishedMatchDocs) {
    const tableId = getTableId(
      currentSeason,
      String(m.leagueId || 'ALPHA'),
      Number(m.level || 4),
      Number(m.groupId || 1)
    );
    if (!byTable.has(tableId)) byTable.set(tableId, new Map());
    const table = byTable.get(tableId)!;
    if (!fixturesByTable.has(tableId)) fixturesByTable.set(tableId, []);
    fixturesByTable.get(tableId)!.push(m);

    const homeId = String(m.homeId || '');
    const awayId = String(m.awayId || '');
    if (!homeId || !awayId) continue;

    const ensure = (id: string, name: string, rank: number) => {
      if (!table.has(id)) {
        table.set(id, {
          id,
          name: name || id,
          rank: Number.isFinite(rank) ? rank : 99,
          matchesPlayed: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          points: 0,
          diff: 0,
        });
      }
      return table.get(id);
    };

    const home = ensure(homeId, m.homeName || m.homeClubName || homeId, Number(m.homeRank));
    const away = ensure(awayId, m.awayName || m.awayClubName || awayId, Number(m.awayRank));

    const scoreA = Number(m.seriesScore?.home ?? m.scoreA ?? 0);
    const scoreB = Number(m.seriesScore?.away ?? m.scoreB ?? 0);
    if (![0, 1, 2].includes(scoreA) || ![0, 1, 2].includes(scoreB)) continue;

    home.matchesPlayed += 1;
    away.matchesPlayed += 1;
    home.diff += scoreA - scoreB;
    away.diff += scoreB - scoreA;

    if (scoreA > scoreB) {
      home.wins += 1;
      home.points += 3;
      away.losses += 1;
    } else if (scoreB > scoreA) {
      away.wins += 1;
      away.points += 3;
      home.losses += 1;
    } else {
      home.draws += 1;
      away.draws += 1;
      home.points += 1;
      away.points += 1;
    }
  }

  const diagnostics: any[] = [];
  let skippedTables = 0;
  const pendingWrites: Array<{ tableId: string; stats: Record<string, any> }> = [];
  const expectedTableIds: string[] = [];
  for (let level = 1; level <= MAX_LEVELS; level++) {
    for (let group = 1; group <= Math.pow(2, level - 1); group++) {
      expectedTableIds.push(getTableId(currentSeason, 'ALPHA', level, group));
    }
  }
  const tablesToRebuild = onlyTableIds ? expectedTableIds.filter(id => onlyTableIds.includes(id)) : expectedTableIds;
  for (const tableId of tablesToRebuild) {
    const table = byTable.get(tableId) || new Map<string, any>();
    const fixtures = fixturesByTable.get(tableId) || [];
    if (!sourceStatsByTable.has(tableId)) {
      skippedTables++;
      diagnostics.push({ tableId, reasons: ['TABLE_MISSING'], staleRows: [], slotConflicts: [] });
      continue;
    }
    const resultFixtures = selectFinishedFixtures(fixtures);
    const rebuiltRows = calculateGroupStandings(sourceStatsByTable.get(tableId) || {}, resultFixtures);
    if (rebuiltRows.length !== 8 || new Set(rebuiltRows.map(row => String(row.id))).size !== 8) {
      skippedTables++;
      diagnostics.push({
        tableId,
        reasons: ['PARTIAL_STANDINGS_PROJECTION_INVALID'],
        staleRows: [],
        slotConflicts: [],
      });
      continue;
    }
    const stats: Record<string, any> = Object.fromEntries(rebuiltRows.map(row => [String(row.id), row]));
    pendingWrites.push({ tableId, stats });
  }
  if (diagnostics.length) {
    return {
      success: false,
      code: 'STANDINGS_REBUILD_PREFLIGHT_FAILED',
      diagnostics,
      skippedTables,
      finishedMatches: finishedMatchDocs.length,
    };
  }

  const writes = new FirestoreBatcher(db);
  for (const { tableId, stats } of pendingWrites) {
    await writes.set(db.collection('league_tables_v2').doc(tableId), {
      stats,
      updatedAt: FieldValue.serverTimestamp(),
      standingsEngine: 'stage3a5-finished-matches-rebuild',
    }, { merge: true });
  }
  await writes.commit();

  return { success: true, tables: pendingWrites.length, skippedTables: 0, diagnostics: [], finishedMatches: finishedMatchDocs.length };
}

/**
 * Narrow, idempotent recovery for the single canonical Season 1 fixture that
 * was observed stuck in processing. It does not update player stats, credits,
 * or the transaction ledger. It rebuilds the group standings from
 * finished matches for this group.
 */
export async function recoverStuckSeason1MatchAction(cronToken: string) {
  // This recovery is exposed by a Next.js Server Actions module. Keep the
  // worker-only operation behind the same server secret as its cron route so
  // callers cannot force-settle a match by invoking the action directly.
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || typeof cronToken !== 'string' || cronToken !== cronSecret) {
    return { success: false, code: 'UNAUTHORIZED' };
  }
  const recoveryStartedAt = Date.now();
  const targetMatchId = 'match_v140_S1_LALPHA_V3_G1_T14_R2_vs_R1';
  console.info('[TARGETED MATCH RECOVERY] start', { targetMatchId, at: new Date(recoveryStartedAt).toISOString() });
  const recoveryToken = `targeted-season1-recovery:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  const db = getAdminDb();
  const configRef = db.collection('system_v1').doc('season_config');
  const rolloverLockRef = db.collection('system_v1').doc(SEASON_ROLLOVER_LOCK_ID);
  const matchRef = db.collection('matches_v2').doc(targetMatchId);
  const seasonInfo = getGlobalSeasonInfo();

  const claim = await db.runTransaction(async (tx: any) => {
    const [snap, configSnap, rolloverLockSnap] = await Promise.all([
      tx.get(matchRef),
      tx.get(configRef),
      tx.get(rolloverLockRef),
    ]);
    if (!snap.exists) return { ok: false, code: 'MATCH_NOT_FOUND' };
    if (!configSnap.exists) return { ok: false, code: 'SEASON_CONFIG_MISSING' };

    const m = snap.data() || {};
    const config = configSnap.data() || {};
    const rolloverLock = rolloverLockSnap.exists ? rolloverLockSnap.data() || {} : null;
    if (config.stagingSeasonOneResetInProgress === true || config.stagingFreshSeasonOneReset === true) {
      return { ok: false, code: 'STAGING_SEASON_ONE_RESET_IN_PROGRESS' };
    }
    if (Number(config.activeSeasonNumber || 1) !== 1 || config.worldReady === false) {
      return { ok: false, code: 'ACTIVE_SEASON_MISMATCH' };
    }
    if (rolloverLock && !isSeasonRolloverLockStale(rolloverLock, Date.now())) {
      return { ok: false, code: 'SEASON_ROLLOVER_IN_PROGRESS' };
    }
    if (Number(m.season) !== 1 || Number(m.version) !== 140 ||
        String(m.type || 'league').toLowerCase() !== 'league') {
      return { ok: false, code: 'MATCH_IDENTITY_MISMATCH' };
    }
    if (isMatchReportFinished(m)) {
      return { ok: false, code: 'ALREADY_FINISHED' };
    }

    let lifecycle: ReturnType<typeof resolveSeasonLifecycleWindow>;
    try {
      lifecycle = resolveSeasonLifecycleWindow({
        seasonStart: config.seasonStart || seasonInfo.currentSeasonStart,
        nextSeasonStart: config.nextSeasonStart || seasonInfo.nextSeasonStart,
        now: new Date(),
      });
    } catch {
      return { ok: false, code: 'SEASON_LIFECYCLE_WINDOW_INVALID' };
    }
    if (lifecycle.leagueMatchesPaused) {
      return { ok: false, code: lifecycle.activationDue ? 'SEASON_ACTIVATION_PENDING' : 'OFFSEASON_LEAGUE_MATCHES_DISABLED' };
    }

    const now = Date.now();
    const toMillis = (v: any): number => {
      if (v && typeof v.toMillis === 'function') return v.toMillis();
      if (v instanceof Date) return v.getTime();
      const n = typeof v === 'string' || typeof v === 'number' ? new Date(v).getTime() : NaN;
      return Number.isFinite(n) ? n : 0;
    };
    const lockAt = toMillis(m.processingStartedAt) || toMillis(m.updatedAt) || toMillis(m.lastUpdatedAt);
    const scheduledStartAt = toMillis(m.startTime);
    const lockIsStale = lockAt > 0
      ? now - lockAt >= 15 * 60 * 1000
      : scheduledStartAt > 0 && now - scheduledStartAt >= 2 * 60 * 60 * 1000;
    if (m.isProcessing === true && !lockIsStale) {
      return { ok: false, code: 'PROCESSING_LOCK_NOT_STALE' };
    }

    const homeId = String(m.homeId || '').trim();
    const awayId = String(m.awayId || '').trim();
    if (!homeId || !awayId || homeId === awayId) {
      return { ok: false, code: 'MATCH_TEAM_IDS_INVALID' };
    }
    const [homeSnap, awaySnap] = await Promise.all([
      tx.get(db.collection('players_v14').doc(homeId)),
      tx.get(db.collection('players_v14').doc(awayId)),
    ]);
    if (!homeSnap.exists || !awaySnap.exists) {
      return { ok: false, code: 'MATCH_TEAM_DOCUMENT_MISSING' };
    }

    const homeData = homeSnap.data() || {};
    const awayData = awaySnap.data() || {};
    if (!isMatchParticipantGenerationCurrent(m, homeId, homeData.createdAt, true) ||
        !isMatchParticipantGenerationCurrent(m, awayId, awayData.createdAt, true)) {
      tx.update(matchRef, {
        isProcessing: false,
        processingStartedAt: FieldValue.delete(),
        processingToken: FieldValue.delete(),
        recoveryAttemptedBy: FieldValue.delete(),
        settlementBlocked: true,
        settlementBlockedReason: 'MATCH_PARTICIPANT_GENERATION_CHANGED',
        settlementBlockedAt: FieldValue.serverTimestamp(),
        lastSettlementError: 'MATCH_PARTICIPANT_GENERATION_CHANGED',
      });
      return { ok: false, code: 'MATCH_PARTICIPANT_GENERATION_CHANGED' };
    }

    tx.update(matchRef, {
      isProcessing: true,
      processingStartedAt: FieldValue.serverTimestamp(),
      recoveryAttemptedAt: FieldValue.serverTimestamp(),
      recoveryAttemptedBy: recoveryToken,
      settlementBlocked: FieldValue.delete(),
      settlementBlockedReason: FieldValue.delete(),
      settlementBlockedAt: FieldValue.delete(),
      lastSettlementError: FieldValue.delete(),
    });
    return { ok: true, match: m, homeData, awayData };
  });
  if (!claim.ok) {
    console.warn('[TARGETED MATCH RECOVERY] claim rejected', { targetMatchId, code: claim.code });
    return { success: false, code: claim.code };
  }
  console.info('[TARGETED MATCH RECOVERY] lock claimed', { targetMatchId, elapsedMs: Date.now() - recoveryStartedAt });

  try {
    const m = claim.match || {};
    const homeId = String(m.homeId || '');
    const awayId = String(m.awayId || '');
    const homeData = claim.homeData || {};
    const awayData = claim.awayData || {};
    console.info('[TARGETED MATCH RECOVERY] validated team documents reused from claim', { homeId, awayId, elapsedMs: Date.now() - recoveryStartedAt });
    const teamA = buildMatchTeamSnapshot(homeData, m.homeName || 'Home', m.homeId, 'league');
    const teamB = buildMatchTeamSnapshot(awayData, m.awayName || 'Away', m.awayId, 'league');
    console.info('[TARGETED MATCH RECOVERY] simulation start', { targetMatchId, elapsedMs: Date.now() - recoveryStartedAt });
    const simulation = runMatchEngine({ mode: 'league', matchId: targetMatchId, teamA, teamB, bestOf: 2 });
    console.info('[TARGETED MATCH RECOVERY] simulation complete', { targetMatchId, elapsedMs: Date.now() - recoveryStartedAt, seriesScore: simulation?.seriesScore, winnerSide: simulation?.winnerSide });
    const parts = String(simulation.seriesScore || '').split('-');
    const scoreA = Number(parts[0]);
    const scoreB = Number(parts[1]);
    if (!Number.isFinite(scoreA) || !Number.isFinite(scoreB) ||
        scoreA < 0 || scoreB < 0 || scoreA === scoreB) {
      throw new Error('SIMULATION_RESULT_INVALID');
    }
    const winnerId = getMatchWinnerId(simulation.winnerSide, String(m.homeId), String(m.awayId));
    if (!winnerId) throw new Error('SIMULATION_WINNER_MISSING');

    const commit = await db.runTransaction(async (tx: any) => {
      const [latestSnap, latestConfigSnap, latestRolloverLockSnap] = await Promise.all([
        tx.get(matchRef),
        tx.get(configRef),
        tx.get(rolloverLockRef),
      ]);
      if (!latestSnap.exists) throw new Error('MATCH_NOT_FOUND_AT_COMMIT');
      if (!latestConfigSnap.exists) throw new Error('SEASON_CONFIG_MISSING_AT_COMMIT');

      const latest = latestSnap.data() || {};
      const latestConfig = latestConfigSnap.data() || {};
      const latestRolloverLock = latestRolloverLockSnap.exists ? latestRolloverLockSnap.data() || {} : null;
      if (isMatchReportFinished(latest)) throw new Error('ALREADY_FINISHED_AT_COMMIT');
      if (latest.isProcessing !== true || latest.recoveryAttemptedBy !== recoveryToken) {
        throw new Error('RECOVERY_LOCK_LOST');
      }
      if (String(latest.homeId || '') !== homeId || String(latest.awayId || '') !== awayId ||
          Number(latest.season) !== 1 || Number(latest.version) !== 140 ||
          String(latest.type || 'league').toLowerCase() !== 'league') {
        throw new Error('MATCH_IDENTITY_CHANGED_AT_COMMIT');
      }
      if (latestConfig.stagingSeasonOneResetInProgress === true || latestConfig.stagingFreshSeasonOneReset === true ||
          Number(latestConfig.activeSeasonNumber || 1) !== 1 || latestConfig.worldReady === false ||
          (latestRolloverLock && !isSeasonRolloverLockStale(latestRolloverLock, Date.now()))) {
        throw new Error('MATCH_ROLLOVER_IN_PROGRESS');
      }
      let latestLifecycle: ReturnType<typeof resolveSeasonLifecycleWindow>;
      try {
        latestLifecycle = resolveSeasonLifecycleWindow({
          seasonStart: latestConfig.seasonStart || seasonInfo.currentSeasonStart,
          nextSeasonStart: latestConfig.nextSeasonStart || seasonInfo.nextSeasonStart,
          now: new Date(),
        });
      } catch {
        throw new Error('MATCH_SEASON_WINDOW_INVALID');
      }
      if (latestLifecycle.leagueMatchesPaused) throw new Error('MATCH_OFFSEASON_STARTED');

      const [latestHomeSnap, latestAwaySnap] = await Promise.all([
        tx.get(db.collection('players_v14').doc(homeId)),
        tx.get(db.collection('players_v14').doc(awayId)),
      ]);
      if (!latestHomeSnap.exists || !latestAwaySnap.exists) throw new Error('MATCH_TEAM_DOCUMENT_MISSING_AT_COMMIT');
      const latestHomeData = latestHomeSnap.data() || {};
      const latestAwayData = latestAwaySnap.data() || {};
      if (!isMatchParticipantGenerationCurrent(latest, homeId, latestHomeData.createdAt, true) ||
          !isMatchParticipantGenerationCurrent(latest, awayId, latestAwayData.createdAt, true)) {
        throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED');
      }

      tx.update(matchRef, {
        scoreA, scoreB, winnerId,
        seriesScore: { home: scoreA, away: scoreB },
        bestOf: 2, matchFormat: 'BO2',
        status: 'finished', isFinished: true, isProcessing: false,
        processingStartedAt: FieldValue.delete(),
        recoveryAttemptedBy: FieldValue.delete(),
        settlementBlocked: FieldValue.delete(),
        settlementBlockedReason: FieldValue.delete(),
        settlementBlockedAt: FieldValue.delete(),
        lastSettlementError: FieldValue.delete(),
        sportingEngine: simulation.engineVersion,
        sportingStrength: {
          home: simulation.homeStrength, away: simulation.awayStrength,
          homePlayersUsed: simulation.homePlayersUsed, awayPlayersUsed: simulation.awayPlayersUsed,
          homeOverall: simulation.homeOverall, awayOverall: simulation.awayOverall,
          relativeGap: simulation.relativeGap, homeRoles: simulation.homeRoles, awayRoles: simulation.awayRoles
        },
        simulation,
        recoveryMode: 'targeted-match-only-no-economy-or-player-progression',
        resolvedAt: FieldValue.serverTimestamp(),
        recoveryError: FieldValue.delete()
      });
      return true;
    });
    console.info('[TARGETED MATCH RECOVERY] commit complete', { targetMatchId, scoreA, scoreB, winnerId, elapsedMs: Date.now() - recoveryStartedAt });
    const tableId = getTableId(1, 'ALPHA', 3, 1);
    const standingsSync = await rebuildLeagueTablesFromFinishedMatches(db, 1, [tableId]);
    if (!standingsSync.success) {
      console.error('[TARGETED MATCH RECOVERY] result committed; standings projection requires retry', { tableId, code: standingsSync.code });
    }
    return { success: true, matchId: targetMatchId, scoreA, scoreB, winnerId, standingsSync, sideEffectsSkipped: ['player progression', 'club credits', 'economy ledger'] };
  } catch (error: any) {
    const errorMessage = String(error?.message || error).slice(0, 500);
    console.error('[TARGETED MATCH RECOVERY] failed after claim', { targetMatchId, error: errorMessage, elapsedMs: Date.now() - recoveryStartedAt });
    // Only release this invocation's lock. Never clear another worker's lock or overwrite a finished result.
    await db.runTransaction(async (tx: any) => {
      const latestSnap = await tx.get(matchRef);
      if (!latestSnap.exists) return;
      const latest = latestSnap.data() || {};
      if (latest.isFinished === true || ['finished', 'completed'].includes(String(latest.status || '').toLowerCase())) return;
      if (latest.recoveryAttemptedBy !== recoveryToken) return;
      const generationMismatch = errorMessage === 'MATCH_PARTICIPANT_GENERATION_CHANGED';
      tx.update(matchRef, {
        isProcessing: false,
        processingStartedAt: FieldValue.delete(),
        recoveryAttemptedBy: FieldValue.delete(),
        recoveryError: errorMessage,
        recoveryFailedAt: FieldValue.serverTimestamp(),
        ...(generationMismatch ? {
          settlementBlocked: true,
          settlementBlockedReason: 'MATCH_PARTICIPANT_GENERATION_CHANGED',
          settlementBlockedAt: FieldValue.serverTimestamp(),
          lastSettlementError: 'MATCH_PARTICIPANT_GENERATION_CHANGED',
        } : {}),
      });
    });
    return { success: false, code: 'RECOVERY_FAILED', error: errorMessage };
  }
}
export async function resolveDailyMatches() {
  const info = getGlobalSeasonInfo();
  const db = getAdminDb();
  const configRef = db.collection('system_v1').doc('season_config');
  const rolloverLockRef = db.collection('system_v1').doc(SEASON_ROLLOVER_LOCK_ID);
  const [configSnap, initialRolloverLockSnap] = await Promise.all([configRef.get(), rolloverLockRef.get()]);
  const config = configSnap.exists ? (configSnap.data() || {}) : {};
  const currentSeason = Number(config.activeSeasonNumber || info.activeSeasonNumber || 1);
  const initialRolloverLock = initialRolloverLockSnap.exists ? initialRolloverLockSnap.data() || {} : null;
  if (initialRolloverLock && !isSeasonRolloverLockStale(initialRolloverLock, Date.now())) {
    return { success: true, count: 0, skipped: true, reason: 'SEASON_ROLLOVER_IN_PROGRESS', currentSeason, writesStarted: false };
  }

  // Hard server-side boundary: after Day 15 begins, league fixtures are never
  // simulated or caught up. Keep the gate before match queries, standings
  // rebuilds, lock claims, and every settlement write. The persisted next start
  // remains authoritative, including the one-time 17-day S1 -> S2 interval.
  let lifecycle: ReturnType<typeof resolveSeasonLifecycleWindow>;
  try {
    lifecycle = resolveSeasonLifecycleWindow({
      seasonStart: config.seasonStart || info.currentSeasonStart,
      nextSeasonStart: config.nextSeasonStart || info.nextSeasonStart,
      now: new Date(),
    });
  } catch (error: any) {
    logger.error('[LEAGUE RESOLVER] Invalid season lifecycle window; settlement blocked', { error: error?.message || String(error) });
    return { success: false, code: 'SEASON_LIFECYCLE_WINDOW_INVALID', count: 0, writesStarted: false };
  }
  if (lifecycle.leagueMatchesPaused) {
    const reason = lifecycle.activationDue ? 'SEASON_ACTIVATION_PENDING' : 'OFFSEASON_LEAGUE_MATCHES_DISABLED';
    logger.info('[LEAGUE RESOLVER] League settlement paused for season transition', { currentSeason, reason });
    return { success: true, count: 0, skipped: true, reason, currentSeason, writesStarted: false };
  }
  const salariesPaid = 0; // Salaries are now processed by foundation-cycle at 00:00 MSK.
  const nowIso = new Date().toISOString();

  // IMPORTANT: prebuilt-world matches may store startTime as a Firestore Timestamp,
  // while older calendar documents may store it as an ISO string. Firestore range
  // queries do not safely normalize those two representations. Also, some prebuilt
  // documents may not have isProcessing/isFinished fields at all. Query only by the
  // stable indexed fields, then normalize/filter due matches in server code.
  // A canonical season contains 840 league matches. Fetch the full season;
  // a 400-document cap can leave late-round fixtures out of the resolver.
  const snap = await db.collection('matches_v2')
    .where('season', '==', currentSeason)
    .where('version', '==', 140)
    .get();

  const nowMs = Date.now();
  const dueDocs = snap.docs.filter(doc => {
    const m = doc.data() || {};
    // This worker is the legacy/canonical league settlement worker. Pyramid Cup
    // and other official match types have their own resolver and must never be
    // settled here, otherwise their results could alter league standings.
    if (String(m.type || 'league').toLowerCase() !== 'league') return false;
    if (isMatchReportFinished(m)) return false;
    if (m.settlementBlocked === true && m.settlementBlockedReason !== 'MATCH_PARTICIPANT_GENERATION_CHANGED') return false;

    const rawStart = m.startTime;
    let startMs = NaN;
    if (rawStart && typeof rawStart.toMillis === 'function') {
      startMs = rawStart.toMillis();
    } else if (rawStart instanceof Date) {
      startMs = rawStart.getTime();
    } else if (typeof rawStart === 'number') {
      startMs = rawStart;
    } else if (typeof rawStart === 'string') {
      startMs = Date.parse(rawStart);
    }

    if (!Number.isFinite(startMs) || startMs > nowMs) return false;

    // Recover abandoned locks only after a conservative timeout. New locks carry
    // processingStartedAt; legacy locks without it are recoverable only when
    // their scheduled start is at least two hours old.
    if (m.isProcessing === true) {
      const rawLock = m.processingStartedAt;
      let lockMs = NaN;
      if (rawLock && typeof rawLock.toMillis === 'function') lockMs = rawLock.toMillis();
      else if (rawLock instanceof Date) lockMs = rawLock.getTime();
      else if (typeof rawLock === 'number') lockMs = rawLock;
      else if (typeof rawLock === 'string') lockMs = Date.parse(rawLock);

      const lockIsStale = Number.isFinite(lockMs)
        ? nowMs - lockMs >= 15 * 60 * 1000
        : nowMs - startMs >= 2 * 60 * 60 * 1000;
      if (!lockIsStale) return false;
    }

    return true;
  });

  // IMPORTANT: standings rebuild must run even when there are no newly due
  // matches. Otherwise a database where all matches were already marked
  // finished can keep stale league_tables_v2.stats forever.
  // Rebuild BEFORE the early return so Match Center and group standings always
  // converge from the same authoritative matches_v2 history.
  const standingsBeforeResolve = await rebuildLeagueTablesFromFinishedMatches(db, currentSeason);
  if (!standingsBeforeResolve.success) {
    return { success: false, code: standingsBeforeResolve.code, diagnostics: standingsBeforeResolve.diagnostics, skippedTables: standingsBeforeResolve.skippedTables };
  }

  if (dueDocs.length === 0) {
    return {
      success: true,
      count: 0,
      salariesPaid,
      standingsRebuilt: standingsBeforeResolve,
      progress: `Standings rebuilt from ${standingsBeforeResolve.finishedMatches} finished matches`,
    };
  }

  let count = 0;

  for (const matchDoc of dueDocs) {
    const processingToken = randomUUID();
    const claimed = await db.runTransaction(async (tx: any) => {
      const [fresh, freshConfigSnap, freshRolloverLockSnap] = await Promise.all([
        tx.get(matchDoc.ref),
        tx.get(configRef),
        tx.get(rolloverLockRef),
      ]);
      if (!fresh.exists || !freshConfigSnap.exists) return false;
      const current = fresh.data() || {};
      const freshConfig = freshConfigSnap.data() || {};
      const freshRolloverLock = freshRolloverLockSnap.exists ? freshRolloverLockSnap.data() || {} : null;
      if (isMatchReportFinished(current)) return false;
      if (String(current.type || 'league').toLowerCase() !== 'league' ||
          Number(current.season) !== currentSeason || Number(current.version) !== 140) return false;
      if (freshConfig.stagingSeasonOneResetInProgress === true || freshConfig.stagingFreshSeasonOneReset === true ||
          Number(freshConfig.activeSeasonNumber || 0) !== currentSeason || freshConfig.worldReady !== true ||
          (freshRolloverLock && !isSeasonRolloverLockStale(freshRolloverLock, Date.now()))) return false;
      try {
        const freshLifecycle = resolveSeasonLifecycleWindow({
          seasonStart: freshConfig.seasonStart,
          nextSeasonStart: freshConfig.nextSeasonStart,
          now: new Date(),
        });
        if (freshLifecycle.leagueMatchesPaused) return false;
      } catch {
        return false;
      }

      const now = Date.now();
      const rawStart = current.startTime;
      const startMs = rawStart && typeof rawStart.toMillis === 'function'
        ? rawStart.toMillis()
        : rawStart instanceof Date
          ? rawStart.getTime()
          : typeof rawStart === 'number'
            ? rawStart
            : typeof rawStart === 'string'
              ? Date.parse(rawStart)
              : NaN;
      if (!Number.isFinite(startMs) || startMs > now) return false;

      if (current.isProcessing === true) {
        const rawLock = current.processingStartedAt;
        const lockMs = rawLock && typeof rawLock.toMillis === 'function'
          ? rawLock.toMillis()
          : rawLock instanceof Date
            ? rawLock.getTime()
            : typeof rawLock === 'number'
              ? rawLock
              : typeof rawLock === 'string'
                ? Date.parse(rawLock)
                : NaN;
        const stale = Number.isFinite(lockMs)
          ? now - lockMs >= 15 * 60 * 1000
          : now - startMs >= 2 * 60 * 60 * 1000;
        if (!stale) return false;
      }

      if (current.settlementBlocked === true) {
        if (current.settlementBlockedReason !== 'MATCH_PARTICIPANT_GENERATION_CHANGED') return false;
        const blockedHomeId = String(current.homeId || '');
        const blockedAwayId = String(current.awayId || '');
        if (!blockedHomeId || !blockedAwayId || blockedHomeId === blockedAwayId) return false;
        const [blockedHomeSnap, blockedAwaySnap] = await Promise.all([
          tx.get(db.collection('players_v14').doc(blockedHomeId)),
          tx.get(db.collection('players_v14').doc(blockedAwayId)),
        ]);
        if (!blockedHomeSnap.exists || !blockedAwaySnap.exists) return false;
        const blockedHomeData = blockedHomeSnap.data() || {};
        const blockedAwayData = blockedAwaySnap.data() || {};
        if (!isMatchParticipantGenerationCurrent(current, blockedHomeId, blockedHomeData.createdAt, true) ||
            !isMatchParticipantGenerationCurrent(current, blockedAwayId, blockedAwayData.createdAt, true)) return false;
      }

      tx.update(matchDoc.ref, {
        isProcessing: true,
        processingStartedAt: FieldValue.serverTimestamp(),
        processingToken,
        settlementBlocked: FieldValue.delete(),
        settlementBlockedReason: FieldValue.delete(),
        settlementBlockedAt: FieldValue.delete(),
        lastSettlementError: FieldValue.delete(),
      });
      return true;
    });
    if (!claimed) continue;

    try {
      // Settlement is committed as one Firestore transaction per match. The
      // result, player progression, home revenue, and their idempotency ledgers
      // can no longer be split across independent 480-write batches.
      const settled = await db.runTransaction(async (tx: any) => {
        const [latestSnap, latestConfigSnap, latestRolloverLockSnap] = await Promise.all([
          tx.get(matchDoc.ref),
          tx.get(configRef),
          tx.get(rolloverLockRef),
        ]);
        if (!latestSnap.exists || !latestConfigSnap.exists) return false;
        const m = latestSnap.data() || {};
        const settlementConfig = latestConfigSnap.data() || {};
        const settlementRolloverLock = latestRolloverLockSnap.exists ? latestRolloverLockSnap.data() || {} : null;
        if (isMatchReportFinished(m)) return false;
        if (m.processingToken !== processingToken || m.isProcessing !== true) {
          throw new Error('MATCH_PROCESSING_LOCK_LOST');
        }
        if (String(m.type || 'league').toLowerCase() !== 'league' ||
            Number(m.season) !== currentSeason || Number(m.version) !== 140) {
          throw new Error('MATCH_IDENTITY_CHANGED_DURING_SETTLEMENT');
        }
        if (settlementConfig.stagingSeasonOneResetInProgress === true || settlementConfig.stagingFreshSeasonOneReset === true ||
            Number(settlementConfig.activeSeasonNumber || 0) !== currentSeason || settlementConfig.worldReady !== true ||
            (settlementRolloverLock && !isSeasonRolloverLockStale(settlementRolloverLock, Date.now()))) {
          throw new Error('MATCH_ROLLOVER_IN_PROGRESS');
        }
        try {
          const settlementLifecycle = resolveSeasonLifecycleWindow({
            seasonStart: settlementConfig.seasonStart,
            nextSeasonStart: settlementConfig.nextSeasonStart,
            now: new Date(),
          });
          if (settlementLifecycle.leagueMatchesPaused) throw new Error('MATCH_OFFSEASON_STARTED');
        } catch (error: any) {
          throw new Error(error?.message === 'MATCH_OFFSEASON_STARTED' ? error.message : 'MATCH_SEASON_WINDOW_INVALID');
        }

        const homeId = String(m.homeId || '');
        const awayId = String(m.awayId || '');
        if (homeId && awayId && homeId === awayId) {
          throw new Error('MATCH_SELF_PLAY_INVALID');
        }
        const homeRef = homeId ? db.collection('players_v14').doc(homeId) : null;
        const awayRef = awayId ? db.collection('players_v14').doc(awayId) : null;
        const [homeSnap, awaySnap] = await Promise.all([
          homeRef ? tx.get(homeRef) : Promise.resolve(null),
          awayRef ? tx.get(awayRef) : Promise.resolve(null),
        ]);

        const homePlayerData = homeSnap?.exists ? (homeSnap.data() || {}) : {};
        const awayPlayerData = awaySnap?.exists ? (awaySnap.data() || {}) : {};
        // New league fixtures are bound to the exact club generation that claimed
        // the slot. Keep unmarked legacy fixtures readable during rollout, but
        // never simulate, award XP, or credit revenue to a recycled UID.
        const homeGenerationCurrent = isMatchParticipantGenerationCurrent(m, homeId, homePlayerData.createdAt, true);
        const awayGenerationCurrent = isMatchParticipantGenerationCurrent(m, awayId, awayPlayerData.createdAt, true);
        if (!homeGenerationCurrent || !awayGenerationCurrent) {
          throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED');
        }

        const homeClubCreatedAtMs = timestampToMillis(homePlayerData.createdAt);
        const awayClubCreatedAtMs = timestampToMillis(awayPlayerData.createdAt);
        if (!Number.isSafeInteger(homeClubCreatedAtMs) || homeClubCreatedAtMs <= 0 ||
            !Number.isSafeInteger(awayClubCreatedAtMs) || awayClubCreatedAtMs <= 0) {
          throw new Error('MATCH_PARTICIPANT_GENERATION_CHANGED');
        }

        // Match/player and economy receipts are read only after the live profiles
        // have passed their generation fence. Existing receipts must prove that
        // they belong to the same club generation before they can suppress effects.
        const homeEffectRef = homeId ? db.collection('match_player_effects_v1').doc(`${matchDoc.id}_${homeId}`) : null;
        const awayEffectRef = awayId ? db.collection('match_player_effects_v1').doc(`${matchDoc.id}_${awayId}`) : null;
        const economyTxRef = homeId ? db.collection('economy_transactions').doc(`match_${matchDoc.id}_${homeId}`) : null;
        const [homeEffectSnap, awayEffectSnap, economyTxSnap] = await Promise.all([
          homeEffectRef ? tx.get(homeEffectRef) : Promise.resolve(null),
          awayEffectRef ? tx.get(awayEffectRef) : Promise.resolve(null),
          economyTxRef ? tx.get(economyTxRef) : Promise.resolve(null),
        ]);

        if (homeEffectSnap?.exists && !isValidMatchPlayerEffectReceipt(homeEffectSnap.data(), {
          matchId: matchDoc.id,
          userId: homeId,
          clubCreatedAtMs: homeClubCreatedAtMs,
        })) {
          throw new Error('MATCH_PLAYER_EFFECT_RECEIPT_CONFLICT');
        }
        if (awayEffectSnap?.exists && !isValidMatchPlayerEffectReceipt(awayEffectSnap.data(), {
          matchId: matchDoc.id,
          userId: awayId,
          clubCreatedAtMs: awayClubCreatedAtMs,
        })) {
          throw new Error('MATCH_PLAYER_EFFECT_RECEIPT_CONFLICT');
        }
        const teamA = buildMatchTeamSnapshot(homePlayerData, m.homeName || 'Home', homeId || undefined, String(m.type || 'league'));
        const teamB = buildMatchTeamSnapshot(awayPlayerData, m.awayName || 'Away', awayId || undefined, String(m.type || 'league'));
        const simulation = runMatchEngine({ mode: String(m.matchType || m.type || 'league'), matchId: matchDoc.id, teamA, teamB, bestOf: 2 });
        const [scoreA, scoreB] = String(simulation.seriesScore).split('-').map(Number);
        if (!Number.isInteger(scoreA) || !Number.isInteger(scoreB) || scoreA < 0 || scoreB < 0 || scoreA > 2 || scoreB > 2) {
          throw new Error('SIMULATION_RESULT_INVALID');
        }
        const winnerId = getMatchWinnerId(simulation.winnerSide, homeId || null, awayId || null);
        const homeEconomy = await calculateMatchEconomy(homePlayerData, m, scoreA, scoreB);
        // Manager XP is awarded atomically with the official fixture result.
        // Friendly and trial matches are intentionally excluded from manager progression.
        const homeManagerXpAttempt = homeSnap?.exists && isEligibleManagerProfile(homeId, homePlayerData)
          ? tryCreateManagerXpAward(homePlayerData, Math.round(getManagerMatchXp('league', winnerId === homeId) * getInfrastructureEffects(homePlayerData).managerXpMultiplier), 'league_match')
          : null;
        const awayManagerXpAttempt = awaySnap?.exists && isEligibleManagerProfile(awayId, awayPlayerData)
          ? tryCreateManagerXpAward(awayPlayerData, Math.round(getManagerMatchXp('league', winnerId === awayId) * getInfrastructureEffects(awayPlayerData).managerXpMultiplier), 'league_match')
          : null;
        const homeManagerXp = homeManagerXpAttempt?.award ?? null;
        const awayManagerXp = awayManagerXpAttempt?.award ?? null;
        const managerXpAwards = [
          homeManagerXp ? { userId: homeId, ...homeManagerXp.receipt } : null,
          awayManagerXp ? { userId: awayId, ...awayManagerXp.receipt } : null,
        ].filter(Boolean);
        const managerXpSkipped = [
          homeManagerXpAttempt?.skippedReason ? { userId: homeId, reason: homeManagerXpAttempt.skippedReason } : null,
          awayManagerXpAttempt?.skippedReason ? { userId: awayId, reason: awayManagerXpAttempt.skippedReason } : null,
        ].filter(Boolean);
        const officialClub = true;
        const matchResolvedAtMs = Date.now();

        const updatePostMatchPlayers = (clubData: any, side: 'home' | 'away') => {
          const infrastructure = getInfrastructureEffects(clubData);
          const trainingMultiplier = infrastructure.seniorTrainingMultiplier;
          const lineup = clubData.lineup || {};
          const ids = ['carry', 'mid', 'offlane', 'support', 'full_support'].map(slot => lineup[slot]).filter(Boolean);
          const gamesPlayed = Math.max(1, simulation.games.length);
          const totalMinutes = simulation.games.reduce((sum: number, game: any) => {
            const board = Array.isArray(game.scoreboard) ? game.scoreboard : [];
            const playerCount = board.filter((player: any) => player.team === (side === 'home' ? m.homeName : m.awayName)).length;
            return sum + (playerCount > 0 ? 28 : 0);
          }, 0);
          const minutes = Math.max(0, Math.round((totalMinutes / gamesPlayed) * gamesPlayed));
          return (Array.isArray(clubData.ownedPlayers) ? clubData.ownedPlayers : []).map((player: any) => {
            if (!ids.includes(player.id)) return player;
            let nextPlayer: any = {
              ...player,
              trainingPropensity: Number.isFinite(Number(player.trainingPropensity)) ? Number(player.trainingPropensity) : 50,
              physical: Number.isFinite(Number(player.physical)) ? Number(player.physical) : 50,
              resilience: Number.isFinite(Number(player.resilience)) ? Number(player.resilience) : 50,
            };
            const focus = nextPlayer.trainingFocus || nextPlayer.dailyTrainingFocus;
            if (focus && isPlayerSkillKey(String(focus)) && nextPlayer.proStats && Object.prototype.hasOwnProperty.call(nextPlayer.proStats, focus)) {
              const foundationPlayer: any = {
                id: String(nextPlayer.id),
                role: nextPlayer.currentRole || nextPlayer.role || 'Support',
                currentRole: nextPlayer.currentRole || nextPlayer.role || 'Support',
                overallRating: Number(nextPlayer.overallRating || 0),
                form: clampNumber(Number(nextPlayer.form ?? 100), 0, 100),
                fatigue: clampNumber(Number(nextPlayer.fatigue ?? 100), 0, 100),
                age: Number(nextPlayer.age || nextPlayer.baseAge || 20),
                salary: Number(nextPlayer.salary || 0),
                tilt: Number(nextPlayer.tilt || 0),
                proStats: { ...(nextPlayer.proStats || {}) },
                proTalents: { ...(nextPlayer.proTalents || {}) },
                trainingProgress: { ...(nextPlayer.trainingProgress || {}) },
                skillCaps: { ...(nextPlayer.skillCaps || {}) },
                skillInclinations: { ...(nextPlayer.skillInclinations || {}) },
                trainingPropensity: nextPlayer.trainingPropensity,
                physical: nextPlayer.physical,
                resilience: nextPlayer.resilience,
              };
              const trained = applyTraining(
                foundationPlayer,
                focus as TrainingSkill,
                Math.round(minutes * trainingMultiplier),
              ).player;
              nextPlayer = { ...nextPlayer, proStats: trained.proStats, skillCaps: trained.skillCaps, trainingProgress: trained.trainingProgress };
            }
            const officialMatches = Number(nextPlayer.chemistryMatches || 0) + (officialClub ? 1 : 0);
            const boards = simulation.games.flatMap((game: any) => Array.isArray(game.scoreboard) ? game.scoreboard : []);
            const teamName = side === 'home' ? m.homeName : m.awayName;
            const perf = boards.filter((row:any) => String(row?.name || '') === String(nextPlayer.name || '') && String(row?.team || '') === String(teamName || ''));
            const season = { ...(nextPlayer.seasonStats || {}) };
            const combatStats = aggregatePlayerCombatStats(perf, { coerceValues: true });
            const { kills, deaths, assists } = combatStats;
            season.matches = Number(season.matches || 0) + 1;
            season.wins = Number(season.wins || 0) + (winnerId === (side === 'home' ? homeId : awayId) ? 1 : 0);
            season.kills = Number(season.kills || 0) + kills;
            season.deaths = Number(season.deaths || 0) + deaths;
            season.assists = Number(season.assists || 0) + assists;
            season.successfulActions = Number(season.successfulActions || 0) + Math.max(0, kills + assists);
            season.warnings = Number(season.warnings || 0) + Number(nextPlayer.warningCount || 0);
            season.postMatchRating = Number(season.postMatchRating || 0) + Number(perf[0]?.rating || perf[0]?.performance || 0);
            const injury = resolveMatchInjury(nextPlayer, {
              matchId: matchDoc.id,
              matchType: String(m.matchType || m.type || 'league'),
              minutesPlayed: Math.min(120, Math.max(0, minutes)),
              injuryRiskMultiplier: infrastructure.injuryRiskMultiplier,
              healingSpeedMultiplier: infrastructure.healingSpeedMultiplier,
              tactics: clubData.tactics || clubData.tacticalSettings || {},
              nowMs: matchResolvedAtMs,
            });
            return {
              ...nextPlayer,
              ...(injury || {}),
              seasonStats: season,
              fatigue: Math.max(0, Math.min(100,
                Number(nextPlayer.fatigue ?? 100) - 16 + infrastructure.postMatchFatigueRecovery,
              )),
              form: Math.max(35, Math.min(100, Number(nextPlayer.form ?? 100) + (Number(minutes) >= 45 ? 1 : -1))),
              chemistryMatches: officialMatches,
              lineupMatches: Number(nextPlayer.lineupMatches || 0) + 1,
              lastMatchMinutes: minutes,
              lastMatchId: matchDoc.id,
              lastMatchOfficial: true,
            };
          });
        };

        // All reads are complete before the first transaction write. Build one
        // update per club document so a transaction never queues duplicate writes
        // to the same Firestore document.
        const homeUpdate: Record<string, any> = { updatedAt: FieldValue.serverTimestamp() };
        const awayUpdate: Record<string, any> = { updatedAt: FieldValue.serverTimestamp() };
        if (homeManagerXp) Object.assign(homeUpdate, homeManagerXp.profilePatch);
        if (awayManagerXp) Object.assign(awayUpdate, awayManagerXp.profilePatch);
        if (homeRef && homeSnap?.exists && !homeEffectSnap?.exists) {
          homeUpdate.ownedPlayers = updatePostMatchPlayers(homePlayerData, 'home');
          tx.create(homeEffectRef!, { matchId: matchDoc.id, userId: homeId, clubCreatedAtMs: homeClubCreatedAtMs, effect: 'PLAYER_PROGRESSION', appliedAt: FieldValue.serverTimestamp() });
        }
        if (awayRef && awaySnap?.exists && !awayEffectSnap?.exists) {
          awayUpdate.ownedPlayers = updatePostMatchPlayers(awayPlayerData, 'away');
          tx.create(awayEffectRef!, { matchId: matchDoc.id, userId: awayId, clubCreatedAtMs: awayClubCreatedAtMs, effect: 'PLAYER_PROGRESSION', appliedAt: FieldValue.serverTimestamp() });
        }

        if (homeRef && homeSnap?.exists && economyTxSnap?.exists) {
          if (!isValidMatchEconomyReceipt(economyTxSnap.data(), {
            userId: homeId,
            matchId: matchDoc.id,
            amount: homeEconomy.totalRevenue,
            clubCreatedAtMs: homeClubCreatedAtMs,
          })) {
            throw new Error('MATCH_ECONOMY_RECEIPT_CONFLICT');
          }
        }

        if (homeRef && homeSnap?.exists && !economyTxSnap?.exists) {
          const before = readSafeNonNegativeBalance(homePlayerData.credits, 'INVALID_MATCH_ECONOMY_BALANCE');
          const after = before + homeEconomy.totalRevenue;
          if (!Number.isSafeInteger(after) || after < 0) {
            throw new Error('INVALID_MATCH_ECONOMY_BALANCE');
          }
          Object.assign(homeUpdate, {
            credits: after,
            lastMatchEconomy: homeEconomy,
            lastMatchId: matchDoc.id,
            [`matchEconomy.${matchDoc.id}`]: homeEconomy,
          });
          tx.create(economyTxRef!, {
            userId: homeId,
            amount: homeEconomy.totalRevenue,
            currency: 'credits',
            type: 'MATCH_REVENUE',
            referenceId: matchDoc.id,
            description: 'Official league match revenue',
            matchEconomy: homeEconomy,
            balanceBefore: before,
            balanceAfter: after,
            clubCreatedAtMs: homeClubCreatedAtMs,
            timestamp: FieldValue.serverTimestamp(),
          });
        }

        if (homeRef && homeSnap?.exists) tx.update(homeRef, homeUpdate);
        if (awayRef && awaySnap?.exists) tx.update(awayRef, awayUpdate);

        tx.update(matchDoc.ref, {
          scoreA,
          scoreB,
          winnerId,
          seriesScore: { home: scoreA, away: scoreB },
          bestOf: 2,
          matchFormat: 'BO2',
          status: 'finished',
          isFinished: true,
          isProcessing: false,
          processingStartedAt: FieldValue.delete(),
          processingToken: FieldValue.delete(),
          matchEconomy: homeEconomy,
          managerXpAwards,
          managerXpSkipped,
          sportingEngine: simulation.engineVersion,
          sportingStrength: {
            home: simulation.homeStrength,
            away: simulation.awayStrength,
            homePlayersUsed: simulation.homePlayersUsed,
            awayPlayersUsed: simulation.awayPlayersUsed,
            homeOverall: simulation.homeOverall,
            awayOverall: simulation.awayOverall,
            relativeGap: simulation.relativeGap,
            homeRoles: simulation.homeRoles,
            awayRoles: simulation.awayRoles,
          },
          simulation,
          settlementVersion: 1,
          settlementBlocked: FieldValue.delete(),
          settlementBlockedReason: FieldValue.delete(),
          settlementBlockedAt: FieldValue.delete(),
          lastSettlementError: FieldValue.delete(),
          settledAt: FieldValue.serverTimestamp(),
          resolvedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
      if (settled) count++;
    } catch (err: any) {
      console.error(`[AUTONOMOUS CYCLE] Failed match ${matchDoc.id}:`, err);
      try {
        await db.runTransaction(async (tx: any) => {
          const latestSnap = await tx.get(matchDoc.ref);
          if (!latestSnap.exists) return;
          const latest = latestSnap.data() || {};
          if (isMatchReportFinished(latest) || latest.processingToken !== processingToken) return;
          const settlementErrorCode = String(err?.message || 'MATCH_SETTLEMENT_FAILED').slice(0, 300);
          const generationMismatch = settlementErrorCode === 'MATCH_PARTICIPANT_GENERATION_CHANGED';
          const receiptConflict = settlementErrorCode === 'MATCH_PLAYER_EFFECT_RECEIPT_CONFLICT' ||
            settlementErrorCode === 'MATCH_ECONOMY_RECEIPT_CONFLICT';
          tx.update(matchDoc.ref, {
            isProcessing: false,
            processingStartedAt: FieldValue.delete(),
            processingToken: FieldValue.delete(),
            lastSettlementError: settlementErrorCode,
            ...(generationMismatch ? {
              settlementBlocked: true,
              settlementBlockedReason: 'MATCH_PARTICIPANT_GENERATION_CHANGED',
              settlementBlockedAt: FieldValue.serverTimestamp(),
            } : {}),
            ...(receiptConflict ? {
              settlementBlocked: true,
              settlementBlockedReason: settlementErrorCode,
              settlementBlockedAt: FieldValue.serverTimestamp(),
            } : {}),
          });
        });
      } catch (unlockError) {
        console.error(`[AUTONOMOUS CYCLE] Failed to release match lock ${matchDoc.id}:`, unlockError);
      }
    }
  }

  // Rebuild all league standings from finished BO2 matches so the group table
  // cannot lag behind Match Center/history after catch-up or emulator restart.
  const standingsSync = await rebuildLeagueTablesFromFinishedMatches(db, currentSeason);
  if (!standingsSync.success) {
    return { success: false, code: standingsSync.code, diagnostics: standingsSync.diagnostics, skippedTables: standingsSync.skippedTables, count, salariesPaid };
  }
  logger.info(`Resolved ${count} matches with atomic match/player/economy settlement; rebuilt ${standingsSync.tables} league tables from ${standingsSync.finishedMatches} finished matches; salariesPaid=${salariesPaid}`);
  return { success: true, count, salariesPaid, progress: `Resolved ${count} matches; salaries ${salariesPaid}` };
}




export async function runTransferMarketExpirySweep() {
  return runTransferMarketExpirySweepWithDb(getAdminDb());
}

/** Compatibility endpoint name; settlement is idempotent so overlapping cron
 * schedules cannot sell the same lot twice. */
export async function runPlayerAuctionSettlementSweep() {
  return runTransferMarketExpirySweep();
}
