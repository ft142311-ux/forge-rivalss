
'use client';

/**
 * Р“Р»РѕР±Р°Р»СЊРЅРѕРµ Р»РѕРєР°Р»СЊРЅРѕРµ С…СЂР°РЅРёР»РёС‰Рµ v245 (SERVER AUTHORITATIVE).
 * РџСЂСЏРјС‹Рµ Р·Р°РїРёСЃРё updateDoc СѓРґР°Р»РµРЅС‹ Рё Р·Р°РјРµРЅРµРЅС‹ РЅР° Server Actions.
 */

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode, useMemo, useRef } from 'react';
import { Player, StaffMember, StaffRole, generateScoutedPlayer, getRandomStartingSquad } from './moba-data';
import { getMoscowTime, getGlobalSeasonInfo, getMoscowDateString, getLevelThreshold } from './time-utils';
import { normalizeManagerProgress } from '@/app/lib/manager-progression';
import { useUser, initializeFirebase } from '@/firebase';
import { doc, onSnapshot, setDoc, serverTimestamp } from 'firebase/firestore';
import { claimDailyRewardAction, purchasePremiumAction } from '@/app/actions/economy';
import { markMatchViewedAction } from '@/app/actions/match-report';
import { getCanonicalMatchReportCollection, getMatchReportCopyKey, getMatchReportScopedId, isMatchReportCollectionName, MATCH_COLLECTIONS, upsertMatchReportHistoryEntry } from './match-storage';
import { claimFriendGiftAction, generateDailyFriendGiftAction, sendFriendGiftAction } from '@/app/actions/social';
import { createTrialMatchAction } from '@/app/actions/trial-match-resolver';
import { startConstructionAction, startCapacityExpansionAction, accelerateConstructionAction, finalizeConstructionsAction } from '@/app/actions/infrastructure';
import { updateLineupAction, startDailyTrainingAction, listPlayerOnMarketAction } from '@/app/actions/gameplay';
import { setFoundationTrainingFocusAction } from '@/app/actions/foundation-management';
import { scoutYouthCandidatesAction, recruitYouthCandidateAction, clearYouthScoutingReportAction, promoteYouthPlayerAction, completeDailyYouthTrainingAction } from '@/app/actions/youth-academy';
import { useToast } from '@/hooks/use-toast';
import { createDeterministicBotSquad, buildMatchTeamSnapshot } from './match-simulation';
import { runMatchEngine } from './match-engine';
import { hash32 } from './hash-utils';
import { ARENA_BASE_CAPACITY } from './arena-expansion';


export { getLevelThreshold };

export { STAT_KEYS } from './player-stats';

export type LineupSlot = 
  | 'carry' | 'mid' | 'offlane' | 'support' | 'full_support' 
  | 'sub_carry' | 'sub_mid' | 'sub_offlane' | 'sub_support' | 'sub_full_support'
  | 'res1' | 'res2' | 'res3' | 'res4' | 'res5' | 'res6' | 'res7' | 'res8';

export interface Gift {
  id: string;
  type: 'architect' | 'teambuilding' | 'grant' | 'shard' | 'curse' | 'secret';
  value: number;
  label: string;
  senderId?: string;
  senderName?: string;
  createdAt: string;
  claimed: boolean;
}

export interface GiftHistoryEntry {
  giftId: string;
  giftType: Gift['type'];
  label: string;
  value: number;
  senderId: string;
  senderName: string;
  recipientId: string;
  recipientName: string;
  direction: 'sent' | 'received';
  status: 'sent' | 'received' | 'claimed';
  createdAt: string;
  claimedAt?: string;
  effect?: Record<string, any>;
}

interface TrophyRecord {
  id: string;
  name: string;
  type: string;
  date: string;
  reward?: number;
}

interface GameState {
  credits: number; crystals: number; experiencePoints: number; managerLevel: number;
  leagueLevel: number; groupId: number; selectedLeagueId: string | null;
  displayName: string; id: string; numericId: number | null; isLoaded: boolean;
  clubName: string | null; clubLogo: string | null;
  lineup: Record<LineupSlot, string | null>;
  ownedPlayers: Player[]; youthAcademyPlayers: Player[];
  youthAcademyDepartureHistory: Array<{ id: string; name: string; date: string; age: number }>;
  scoutingCandidates: Player[]; lastScoutDate: string | null;
  staff: Record<StaffRole, StaffMember | null>;
  strategy: string; lineSettings: any;
  tactics?: Record<string, any>;
  salaryLedger?: any | null;
  salaryPayments?: any[];
  rewardDay: number; lastRewardClaimDate: string | null;
  matchHistory: any[]; lastSeenMatchDay: number;
  managerSkills: { sponsors: number; agents: number; training: number; medical: number };
  arena: any; hq: any; bootcamp: any; academy: any; medical: any;
  country: string | null; isPremium: boolean; premiumUntil: string | null;
  activeSeasonNumber: number; activeLicenseTier: number | null;
  rank: number; seasonDay: number; seasonNumber: number;
  isSyncing: boolean; language: string;
  isDataReady: boolean; isTeamLoaded: boolean; isInitialSyncDone: boolean; allSeasonMatches: any[]; nextMatch: any | null; isMatchesLoading: boolean;
  lastProcessedSeason: number;
  trophies: TrophyRecord[];
  version: number;
  
  availableGiftsToSend: Gift[];
  receivedGifts: Gift[];
  lastGiftGenDate: string | null;
  giftLootInventory: Array<{ id: string; name: string; type: string; rarity: string; receivedAt: string }>;
  giftHistory: GiftHistoryEntry[];

  addCrystals: (amount: number) => void;
  addCredits: (amount: number) => void;
  updatePlayer: (id: string, data: Partial<Player>, costCredits?: number, costCrystals?: number) => void;
  removePlayer: (id: string, refund: number) => void;
  assignToRole: (role: LineupSlot, playerId: string | null) => void;
  updateLineup: (updates: Partial<Record<LineupSlot, string | null>>) => void;
  updateTactics: (strategy: string, lineSettings: any) => void;
  claimReward: () => Promise<boolean>;
  setLanguage: (lang: string) => void;
  purchaseLicense: (tier: number, cost: number) => boolean;
  purchasePremium: () => boolean;
  setTrainingFocus: (playerId: string, focus: string | null) => void;
  startDailyPlayerTraining: (playerId: string, focus: string) => Promise<boolean>;
  claimDailyPlayerTraining: (playerId: string) => Promise<boolean>;
  recoverAllFatigue: (type: 'credits' | 'crystals') => boolean;
  hireStaffMember: (member: StaffMember) => void;
  trainStaffSkill: (role: StaffRole, skillKey: 'primary' | 'secondary', cost: number) => boolean;
  trainHeroSkill: (heroId: string, skillKey: string, amount: number) => Promise<boolean>;
  addPlayerDirectly: (player: Player) => void;
  addYouthPlayerDirectly: (player: Player) => void;
  promoteYouthPlayer: (playerId: string) => Promise<boolean>;
  updateProfileName: (name: string) => void;
  updateProfileCountry: (country: string) => void;
  recordMatch: (winner: string, result: any, reward: number, opponentName: string, type: string, playedAt: string, matchId?: string, extraData?: any) => void;
  markMatchIdAsSeen: (id: string, collectionName?: string) => Promise<boolean>;
  deleteMatchHistoryEntry: (id: string) => void;
  clearMatchHistory: () => void;
  upgradeManagerSkill: (skillKey: keyof GameState['managerSkills']) => void;
  startArenaConstruction: (id: string, cost?: number) => Promise<boolean>;
  startHQConstruction: (id: string, cost?: number) => Promise<boolean>;
  startBootcampConstruction: (id: string, cost?: number) => Promise<boolean>;
  startAcademyConstruction: (id: string, cost?: number) => Promise<boolean>;
  startMedicalConstruction: (id: string, cost?: number) => Promise<boolean>;
  startCapacityExpansion: (seats: number) => Promise<boolean>;
  accelerateConstruction: (type: string, id: string, multiplier: number, price: number) => Promise<boolean>;
  checkConstructions: () => void;
  scoutCandidates: () => Promise<boolean>;
  recruitCandidate: (playerId: string) => Promise<boolean>;
  clearScoutingReport: () => Promise<boolean>;
  payStaffSalaries: () => Promise<void>;
  healPlayer: (playerId: string, type: 'credits' | 'crystals', cost: number) => void;
  launchFanCampaign: (type: 'open_day' | 'autograph' | 'ultras_trip', cost: number, fans: number, loyalty: number) => void;
  addTrophy: (trophy: TrophyRecord) => void;
  setWorldReady: (isReady: boolean) => void;
  resetProfile: () => Promise<void>;
  
  sendGift: (gift: Gift, friendId: string, friendName: string) => Promise<boolean>;
  claimGift: (gift: Gift) => Promise<boolean>;
  generateDailyGifts: () => Promise<boolean>;
  
  runTrialMatch: () => Promise<string | null>;
  saveToLocal: (state: Partial<GameState>) => void;
}

const STORAGE_KEY = 'lote_game_state_v245';
const VIEWED_MATCH_IDS_KEY = `${STORAGE_KEY}:viewed-match-ids`;

function rememberViewedMatchId(id: string, collectionName?: string) {
  if (typeof window === 'undefined' || !id) return;
  try {
    const scopedId = collectionName ? getMatchReportScopedId(collectionName, id) : id;
    const current = JSON.parse(localStorage.getItem(VIEWED_MATCH_IDS_KEY) || '[]');
    const ids = Array.isArray(current) ? current.map(String).filter(Boolean) : [];
    if (!ids.includes(scopedId)) ids.push(scopedId);
    localStorage.setItem(VIEWED_MATCH_IDS_KEY, JSON.stringify(ids.slice(-2000)));
  } catch {
    // Counter must never depend on localStorage being available.
  }
}

const DEFAULT_STATE: GameState = {
  credits: 1000000, crystals: 50, experiencePoints: 0, managerLevel: 1,
  leagueLevel: 9, groupId: 1, selectedLeagueId: null,
  displayName: 'Local Manager', id: '', numericId: null, isLoaded: false, isTeamLoaded: false, isInitialSyncDone: false,
  clubName: null, clubLogo: null,
  lineup: { 
    carry: null, mid: null, offlane: null, support: null, full_support: null, 
    sub_carry: null, sub_mid: null, sub_offlane: null, sub_support: null, sub_full_support: null,
    res1: null, res2: null, res3: null, res4: null, res5: null, res6: null, res7: null, res8: null 
  },
  ownedPlayers: [], youthAcademyPlayers: [], youthAcademyDepartureHistory: [], scoutingCandidates: [], lastScoutDate: null,
  staff: { coach: null, analyst: null, scout: null, doctor: null, financier: null },
  strategy: 'Balanced Play', lineSettings: { carry: 'standard', mid: 'standard', offlane: 'standard' },
  tactics: { direction: 'mid', style: 'control', pressing: 'medium', rigidity: 'medium', tempo: 'balanced', aggression: 'medium', range: 'medium' },
  activeLicenseTier: null, rank: 0, salaryLedger: null, salaryPayments: [],
  rewardDay: 1, lastRewardClaimDate: null, matchHistory: [], lastSeenMatchDay: 0,
  managerSkills: { sponsors: 0, agents: 0, training: 0, medical: 0 },
  arena: { capacity: ARENA_BASE_CAPACITY }, hq: {}, bootcamp: {}, academy: {}, medical: {},
  country: null, isPremium: false, premiumUntil: null, activeSeasonNumber: 1, seasonNumber: 1, seasonDay: 1, isSyncing: false, language: 'ru',
  isDataReady: false, allSeasonMatches: [], nextMatch: null, isMatchesLoading: true,
  lastProcessedSeason: 0, trophies: [], version: 245,
  availableGiftsToSend: [], receivedGifts: [], lastGiftGenDate: null, giftLootInventory: [],
  giftHistory: [],
  addCrystals: () => {}, addCredits: () => {}, updatePlayer: () => {}, removePlayer: () => {}, assignToRole: () => {}, updateLineup: () => {}, updateTactics: () => {},
  claimReward: async () => false, setLanguage: () => {}, purchaseLicense: () => false, purchasePremium: () => false,
  setTrainingFocus: () => {}, startDailyPlayerTraining: async () => false, claimDailyPlayerTraining: async () => false,
  recoverAllFatigue: () => false, hireStaffMember: () => {}, trainStaffSkill: () => false, trainHeroSkill: async () => false,
  addPlayerDirectly: () => {}, addYouthPlayerDirectly: () => {}, promoteYouthPlayer: async () => false,
  updateProfileName: () => {}, updateProfileCountry: () => {}, recordMatch: () => {},
  markMatchIdAsSeen: async () => false, deleteMatchHistoryEntry: () => {}, clearMatchHistory: () => {},
  upgradeManagerSkill: () => {},
  startArenaConstruction: async () => false, startHQConstruction: async () => false, startBootcampConstruction: async () => false,
  startAcademyConstruction: async () => false, startMedicalConstruction: async () => false, startCapacityExpansion: async () => false,
  accelerateConstruction: async () => false, checkConstructions: () => {},
  scoutCandidates: async () => false, recruitCandidate: async () => false, clearScoutingReport: async () => false,
  payStaffSalaries: async () => {}, healPlayer: () => {}, launchFanCampaign: () => {},
  addTrophy: () => {}, setWorldReady: () => {}, resetProfile: async () => {},
  sendGift: async () => false, claimGift: async () => false, generateDailyGifts: async () => false,
  runTrialMatch: async () => null,
  saveToLocal: () => {}
};

const GameStateContext = createContext<GameState | undefined>(undefined);

export function GameStateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GameState>(DEFAULT_STATE);
  const { user, isUserLoading } = useUser();
  const { toast } = useToast();
  const managerLevelSnapshotRef = useRef<{ uid: string; level: number } | null>(null);
  const pendingTrialMatchRequestRef = useRef<{ uid: string; requestId: string } | null>(null);
  const staticSeasonInfo = useMemo(() => getGlobalSeasonInfo(), []);

  const saveToLocal = useCallback((updates: Partial<GameState>) => {
    setState(prev => {
      const newState = { ...prev, ...updates };
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(newState));
        } catch (error) {
          // Browser storage is a cache, not a prerequisite for committed game actions.
          console.warn('[STORE] Local persistence unavailable; keeping in-memory state:', error);
        }
      }
      return newState;
    });
  }, []);

  useEffect(() => {
    if (isUserLoading) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(STORAGE_KEY);
    } catch (error) {
      console.warn('[STORE] Could not read local cache; continuing with server hydration:', error);
    }
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (user && parsed.id && parsed.id !== user.uid) {
          setState(prev => ({ ...DEFAULT_STATE, id: user.uid, isLoaded: true, language: parsed.language || 'ru' }));
          return;
        }
        const migratedHistory = Array.isArray(parsed.matchHistory)
          ? parsed.matchHistory.map((m: any) => {
              // Legacy report records from pre-v1 match core are the source of
              // the stuck unread badge. They are historical records, not new
              // reports, so close them once during the migration.
              if (m && m.seen !== true && m.reportStatus !== 'viewed' && !String(m.engineVersion || '').startsWith('forge-match-core')) {
                return { ...m, seen: true, reportStatus: 'viewed', viewedAt: new Date().toISOString(), legacyMigrated: true };
              }
              return m;
            })
          : [];
        setState(prev => ({ ...DEFAULT_STATE, ...parsed, matchHistory: migratedHistory, id: user?.uid || parsed.id || '', isLoaded: true }));
      } catch (e) { setState(prev => ({ ...prev, isLoaded: true })); }
    } else { setState(prev => ({ ...prev, id: user?.uid || '', isLoaded: true })); }
  }, [isUserLoading, user]);

  // РЎРРќРҐР РћРќРР—РђР¦РРЇ РЎ FIRESTORE
  useEffect(() => {
    if (!user?.uid || !state.isLoaded) {
      if (!user?.uid) managerLevelSnapshotRef.current = null;
      if (state.isLoaded && !user) setState(prev => ({ ...prev, isInitialSyncDone: true }));
      return;
    }
    const { firestore: db } = initializeFirebase();
    const playerRef = doc(db, 'players_v14', user.uid);
    console.info('[PLAYER SYNC] subscribing', {
      uid: user.uid,
      projectId: db.app.options.projectId || 'unknown',
      path: `players_v14/${user.uid}`,
    });
    const unsubscribe = onSnapshot(playerRef, (snapshot) => {
      if (snapshot.exists()) {
        const d = snapshot.data();
        const normalizedManagerProgress = normalizeManagerProgress(d);
        const incomingManagerLevel = normalizedManagerProgress.managerLevel;
        const previousManagerLevel = managerLevelSnapshotRef.current;
        if (previousManagerLevel?.uid === user.uid && Number.isSafeInteger(incomingManagerLevel) && incomingManagerLevel > previousManagerLevel.level) {
          toast({
            title: state.language === 'ru' ? 'НОВЫЙ УРОВЕНЬ МЕНЕДЖЕРА' : 'MANAGER LEVEL UP',
            description: state.language === 'ru' ? `Теперь ваш уровень: ${incomingManagerLevel}` : `You reached manager level ${incomingManagerLevel}`,
          });
        }
        managerLevelSnapshotRef.current = {
          uid: user.uid,
          level: normalizedManagerProgress.managerLevel,
        };
        console.info('[PLAYER SYNC] profile snapshot received', {
          uid: user.uid,
          projectId: db.app.options.projectId || 'unknown',
          exists: true,
        });
        saveToLocal({
          ...d,
          managerLevel: normalizedManagerProgress.managerLevel,
          experiencePoints: normalizedManagerProgress.experiencePoints,
          isTeamLoaded: true,
          isInitialSyncDone: true,
          credits: Number(d.credits),
          crystals: Number(d.crystals)
        } as any);
      } else {
        console.error('[PLAYER SYNC] profile document is missing', {
          uid: user.uid,
          projectId: db.app.options.projectId || 'unknown',
          path: `players_v14/${user.uid}`,
        });
        setState(prev => {
          // A missing realtime document must not erase a profile already
          // verified and hydrated by the authenticated server bootstrap.
          // Keep the current session usable; AuthGuard can still redirect a
          // genuinely new account when no matching profile is present.
          const hasVerifiedLocalProfile =
            prev.id === user.uid && Array.isArray(prev.ownedPlayers) && prev.ownedPlayers.length > 0;
          return {
            ...prev,
            isTeamLoaded: hasVerifiedLocalProfile,
            isInitialSyncDone: true,
          };
        });
      }
    }, (error) => {
      console.error('[PLAYER SYNC] Firestore subscription failed', {
        uid: user.uid,
        projectId: db.app.options.projectId || 'unknown',
        path: `players_v14/${user.uid}`,
        code: error?.code || 'unknown',
        message: error?.message || 'unknown',
        name: error?.name || 'unknown',
      });
      setState(prev => {
        // A transient listener/permission/network failure is not proof that
        // the authenticated profile was deleted. Preserve a server-hydrated
        // profile for this UID and let realtime retry in the background.
        const hasVerifiedLocalProfile =
          prev.id === user.uid && Array.isArray(prev.ownedPlayers) && prev.ownedPlayers.length > 0;
        return {
          ...prev,
          isTeamLoaded: hasVerifiedLocalProfile,
          isInitialSyncDone: true,
        };
      });
    });
    return () => unsubscribe();
  }, [user?.uid, state.isLoaded, state.language, saveToLocal, toast]);

  // Р—РђР©РР©Р•РќРќР«Р• Р”Р•Р™РЎРўР’РРЇ (SERVER ACTIONS)
  
  const claimReward = useCallback(async (): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const res = await claimDailyRewardAction(await user.getIdToken());
      if (res.success) {
        saveToLocal({
          lastRewardClaimDate: res.claimedDate || getMoscowDateString(),
          rewardDay: Number(res.rewardDay || state.rewardDay),
        });
        const rewardDescription = res.alreadyClaimed ? undefined : state.language === 'ru'
          ? `Получено +${Number(res.credits || 0).toLocaleString('ru-RU')} € и +${Number(res.crystals || 0).toLocaleString('ru-RU')} 💎${Number(res.licenseBonus || 0) > 0 ? ' (включая бонус S-Tier)' : ''}${Number(res.premiumBonus || 0) > 0 ? ' (включая VIP-бонус)' : ''}`
          : `Received +${Number(res.credits || 0).toLocaleString('en-US')} credits and +${Number(res.crystals || 0).toLocaleString('en-US')} 💎${Number(res.licenseBonus || 0) > 0 ? ' (including S-Tier stipend)' : ''}${Number(res.premiumBonus || 0) > 0 ? ' (including VIP bonus)' : ''}`;
        toast({
          title: res.alreadyClaimed ? (state.language === 'ru' ? "Награда уже получена сегодня" : "Reward already claimed today") : (state.language === 'ru' ? "Награда получена!" : "Reward Claimed!"),
          description: rewardDescription,
        });
        return true;
      }
      toast({ variant: "destructive", title: ('error' in res ? String(res.error) : 'REWARD_CLAIM_FAILED') });
      return false;
    } catch (error: any) {
      toast({ variant: "destructive", title: String(error?.message || 'REWARD_CLAIM_FAILED') });
      return false;
    }
  }, [user?.uid, state.language, state.rewardDay, toast, saveToLocal]);

  const purchasePremium = useCallback(() => {
    if (!user?.uid) return false;
    user.getIdToken().then(purchasePremiumAction).then(res => {
      if (!res.success) toast({ variant: "destructive", title: ('error' in res ? String(res.error) : 'PREMIUM_PURCHASE_FAILED') });
    });
    return true;
  }, [user?.uid, toast]);

  const updateLineup = useCallback((updates: any) => {
    if (!user?.uid) return;
    user.getIdToken().then((idToken) => updateLineupAction(idToken, updates));
  }, [user?.uid]);

  const setTrainingFocus = useCallback(async (pId: string, focus: string | null) => {
    if (!user?.uid) return;
    try {
      const result = await setFoundationTrainingFocusAction(await user.getIdToken(true), pId, focus);
      if (!result.success) toast({ variant: 'destructive', title: result.error || 'TRAINING_FOCUS_FAILED' });
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'TRAINING_FOCUS_FAILED' });
    }
  }, [user?.uid, toast]);

  const startDailyPlayerTraining = useCallback(async (pId: string, focus: string): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const result = await startDailyTrainingAction(await user.getIdToken(true), pId, focus);
      if (!result.success) {
        toast({ variant: 'destructive', title: result.error || 'YOUTH_TRAINING_START_FAILED' });
        return false;
      }
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'YOUTH_TRAINING_START_FAILED' });
      return false;
    }
  }, [user?.uid, user, toast]);

  const claimDailyPlayerTraining = useCallback(async (pId: string): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const result = await completeDailyYouthTrainingAction(await user.getIdToken(true), pId);
      if (!result.success) {
        toast({ variant: 'destructive', title: ('error' in result ? result.error : 'YOUTH_TRAINING_COMPLETE_FAILED') || 'YOUTH_TRAINING_COMPLETE_FAILED' });
        return false;
      }
      const gained = 'gained' in result ? result.gained : 0;
      toast({ title: state.language === 'ru' ? 'Тренировка завершена' : 'Training completed', description: gained > 0 ? (state.language === 'ru' ? 'Получено +' + gained + ' к навыку' : '+' + gained + ' skill points') : undefined });
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'YOUTH_TRAINING_COMPLETE_FAILED' });
      return false;
    }
  }, [user?.uid, user, state.language, toast]);

  const scoutCandidates = useCallback(async (): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const result = await scoutYouthCandidatesAction(await user.getIdToken(true));
      if (!result.success) throw new Error(('error' in result ? result.error : 'YOUTH_SCOUTING_FAILED') || 'YOUTH_SCOUTING_FAILED');
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'YOUTH_SCOUTING_FAILED' });
      return false;
    }
  }, [user?.uid, user, toast]);

  const recruitCandidate = useCallback(async (playerId: string): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const result = await recruitYouthCandidateAction(await user.getIdToken(true), playerId);
      if (!result.success) throw new Error(('error' in result ? result.error : 'YOUTH_RECRUITMENT_FAILED') || 'YOUTH_RECRUITMENT_FAILED');
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'YOUTH_RECRUITMENT_FAILED' });
      return false;
    }
  }, [user?.uid, user, toast]);

  const clearScoutingReport = useCallback(async (): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const result = await clearYouthScoutingReportAction(await user.getIdToken(true));
      if (!result.success) throw new Error(('error' in result ? result.error : 'YOUTH_SCOUTING_CLEAR_FAILED') || 'YOUTH_SCOUTING_CLEAR_FAILED');
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'YOUTH_SCOUTING_CLEAR_FAILED' });
      return false;
    }
  }, [user?.uid, user, toast]);

  const promoteYouthPlayer = useCallback(async (playerId: string): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const result = await promoteYouthPlayerAction(await user.getIdToken(true), playerId);
      if (!result.success) throw new Error(('error' in result ? result.error : 'YOUTH_PROMOTION_FAILED') || 'YOUTH_PROMOTION_FAILED');
      return true;
    } catch (error: any) {
      const code = String(error?.message || 'YOUTH_PROMOTION_FAILED');
      const message = code === 'SQUAD_LIMIT_REACHED'
        ? (state.language === 'ru' ? 'Достигнут лимит игроков вашей лицензии. Повысите лицензию или активируйте VIP.' : 'Your license roster limit is reached. Upgrade your license or activate VIP.')
        : code;
      toast({ variant: 'destructive', title: message });
      return false;
    }
  }, [user?.uid, user, toast, state.language]);

  const startConstruction = useCallback(async (section: 'arena' | 'hq' | 'bootcamp' | 'academy' | 'medical', id: string): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const idToken = await user.getIdToken(true);
      const res = await startConstructionAction(idToken, section, id);
      if (!res.success) {
        toast({ variant: 'destructive', title: ('error' in res ? String(res.error) : 'CONSTRUCTION_FAILED') });
        return false;
      }
      return true;
    } catch {
      toast({ variant: 'destructive', title: 'CONSTRUCTION_FAILED' });
      return false;
    }
  }, [user?.uid, toast]);

  const startArenaConstruction = useCallback((id: string, _cost?: number) => startConstruction('arena', id), [startConstruction]);
  const startCapacityExpansion = useCallback(async (seats: number): Promise<boolean> => {
    if (!user?.uid) return false;
    try {
      const idToken = await user.getIdToken(true);
      const res = await startCapacityExpansionAction(idToken, seats);
      if (!res.success) {
        toast({ variant: 'destructive', title: ('error' in res ? String(res.error) : 'CAPACITY_EXPANSION_FAILED') });
        return false;
      }
      return true;
    } catch {
      toast({ variant: 'destructive', title: 'CAPACITY_EXPANSION_FAILED' });
      return false;
    }
  }, [user?.uid, toast]);

  const startHQConstruction = useCallback((id: string, _cost?: number) => startConstruction('hq', id), [startConstruction]);
  const startBootcampConstruction = useCallback((id: string, _cost?: number) => startConstruction('bootcamp', id), [startConstruction]);
  const startAcademyConstruction = useCallback((id: string, _cost?: number) => startConstruction('academy', id), [startConstruction]);
  const startMedicalConstruction = useCallback((id: string, _cost?: number) => startConstruction('medical', id), [startConstruction]);

  const accelerateConstruction = useCallback(async (type: string, id: string, multiplier: number, price: number) => {
    if (!user?.uid) return false;
    try {
      const idToken = await user.getIdToken(true);
      const res = await accelerateConstructionAction(idToken, type, id, multiplier);
      if (!res.success) {
        toast({ variant: 'destructive', title: ('error' in res ? String(res.error) : 'ACCELERATION_FAILED') });
        return false;
      }
      return true;
    } catch {
      toast({ variant: 'destructive', title: 'ACCELERATION_FAILED' });
      return false;
    }
  }, [user?.uid, toast]);

  const checkConstructions = useCallback(() => {
    if (!user?.uid) return;
    const sections = [state.arena, state.hq, state.bootcamp, state.academy, state.medical];
    const nowMs = Date.now();
    const hasDue = sections.some((section: any) => Object.values(section?.constructionFinishes || {}).some((v: any) => {
      const finishMs = new Date(String(v)).getTime();
      return Number.isFinite(finishMs) && finishMs <= nowMs;
    }));
    if (!hasDue) return;
    void user.getIdToken(true).then((idToken) => finalizeConstructionsAction(idToken));
  }, [user?.uid, user, state.arena, state.hq, state.bootcamp, state.academy, state.medical]);

  const assignToRole = useCallback((role: LineupSlot, pId: string | null) => {
    updateLineup({ [role]: pId });
  }, [updateLineup]);

  const markMatchIdAsSeen = useCallback(async (id: string, collectionName?: string): Promise<boolean> => {
    const matchId = String(id || '').trim();
    const reportCollection = String(collectionName || '').trim() || undefined;
    if (!matchId || !user?.uid) return false;

    try {
      const idToken = await user.getIdToken(true);
      const result = await markMatchViewedAction(idToken, matchId, reportCollection);
      if (!result?.success || !('persisted' in result) || result.persisted !== true) {
        console.warn('[MATCH REPORT] Server acknowledgement failed:', result?.error || 'ACKNOWLEDGEMENT_NOT_PERSISTED');
        return false;
      }

      const acknowledgedCollections = Array.isArray(result.collections)
        ? Array.from(new Set(result.collections.filter(isMatchReportCollectionName)))
        : reportCollection
          ? [reportCollection]
          : [];
      if (
        acknowledgedCollections.length === 0 ||
        (reportCollection && !acknowledgedCollections.includes(reportCollection))
      ) {
        console.warn('[MATCH REPORT] Server acknowledgement omitted its collection identity.');
        return false;
      }
      const acknowledgedCollectionSet = new Set(acknowledgedCollections);
      const viewedAt = new Date().toISOString();
      const markSeen = (m: any) => {
        if (!m || String(m.id || '') !== matchId) return m;
        const candidateCollection = String(m.reportCollection || getCanonicalMatchReportCollection(m) || '');
        if (!acknowledgedCollectionSet.has(candidateCollection)) return m;
        if (!getMatchReportCopyKey(candidateCollection, matchId, m)) return m;
        return { ...m, seen: true, reportStatus: 'viewed', viewedAt };
      };

      // Only the exact collection copies acknowledged by the server may leave
      // the local unread queue. Never write an unscoped bare ID on ambiguity.
      for (const collection of acknowledgedCollections) {
        rememberViewedMatchId(matchId, collection);
      }
      setState(prev => {
        const nextState = {
          ...prev,
          matchHistory: (prev.matchHistory || []).map(markSeen),
          allSeasonMatches: (prev.allSeasonMatches || []).map(markSeen),
        };
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(nextState));
          } catch {
            // Firestore remains authoritative if local storage is unavailable.
          }
        }
        return nextState;
      });
      return true;
    } catch (error) {
      console.warn('[MATCH REPORT] Could not persist viewed state:', error);
      return false;
    }
  }, [user]);

  const sendGift = useCallback(async (gift: Gift, friendId: string, _friendName: string): Promise<boolean> => {
    if (!user?.uid || !gift?.id || !friendId) return false;
    try {
      const result = await sendFriendGiftAction(await user.getIdToken(true), gift.id, friendId, state.language === 'ru' ? 'ru' : 'en');
      if (!result.success) {
        toast({ variant: 'destructive', title: ('error' in result ? result.error : undefined) || 'GIFT_SEND_FAILED' });
        return false;
      }
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'GIFT_SEND_FAILED' });
      return false;
    }
  }, [user, toast, state.language]);

  const claimGift = useCallback(async (gift: Gift): Promise<boolean> => {
    if (!user?.uid || !gift?.id) return false;
    try {
      const result = await claimFriendGiftAction(
        await user.getIdToken(true),
        gift.id,
        state.language === 'ru' ? 'ru' : 'en',
      );
      if (!result.success) {
        const code = ('error' in result ? result.error : undefined) || 'GIFT_CLAIM_FAILED';
        const ruMessages: Record<string, string> = {
          NO_ACTIVE_CONSTRUCTION: 'Нет активного строительства. Подарок сохранён — попробуйте забрать его позже.',
          ROSTER_EMPTY: 'В составе пока нет игроков. Подарок сохранён.',
          GIFT_NOT_FOUND: 'Подарок уже недоступен или был использован.',
          STAGING_SEASON_ONE_RESET_IN_PROGRESS: 'Мир обновляется. Повторите попытку немного позже.',
          GIFT_CLAIM_FAILED: 'Не удалось активировать подарок. Попробуйте ещё раз.',
        };
        toast({
          variant: 'destructive',
          title: state.language === 'ru' ? (ruMessages[code] || code) : code,
        });
        return false;
      }
      toast({
        title: state.language === 'ru' ? 'Подарок активирован!' : 'Gift claimed!',
        description: gift.label,
      });
      return true;
    } catch (error: any) {
      toast({ variant: 'destructive', title: error?.message || 'GIFT_CLAIM_FAILED' });
      return false;
    }
  }, [user, state.language, toast]);

  const generateDailyGifts = useCallback(async (): Promise<boolean> => {
    if (!user?.uid || Number(state.activeLicenseTier) !== 1) return false;
    try {
      const result = await generateDailyFriendGiftAction(
        await user.getIdToken(true),
        state.language === 'ru' ? 'ru' : 'en',
      );
      if (!result.success) {
        const errorCode = 'error' in result ? result.error : undefined;
        if (errorCode !== 'S_TIER_REQUIRED') {
          console.warn('[GIFTS] Daily gift generation failed:', errorCode || 'GIFT_GENERATION_FAILED');
        }
        return false;
      }
      return true;
    } catch (error) {
      console.warn('[GIFTS] Daily gift generation failed:', error);
      return false;
    }
  }, [user, state.activeLicenseTier, state.language]);

  const recordMatch = useCallback(async (
    _winner: string,
    _result: any,
    _reward: number,
    opponentName: string,
    type: string,
    playedAt: string,
    matchId?: string,
    extraData?: any
  ) => {
    if (!user?.uid || !state.ownedPlayers?.length) return;

    const starterSlots: LineupSlot[] = ['carry', 'mid', 'offlane', 'support', 'full_support'];
    const starters = starterSlots
      .map(slot => state.lineup?.[slot])
      .filter((id): id is string => Boolean(id))
      .map(id => state.ownedPlayers.find(player => player.id === id))
      .filter(Boolean) as Player[];
    if (starters.length !== 5) return;

    const id = matchId || `${type}_${user.uid}_${Date.now()}`;
    const botOverall = 23 + (hash32(`${id}:bot-ovr`) % 5);
    const botPlayers = createDeterministicBotSquad(`${id}:${opponentName}`, botOverall);
    const homeName = state.clubName || state.displayName || 'РњРѕР№ РєР»СѓР±';
    const simulation = _result?.engineVersion === 'forge-match-core-v1'
      ? _result
      : runMatchEngine({
          mode: type,
          matchId: id,
          home: buildMatchTeamSnapshot({ ...state, ownedPlayers: starters }, homeName, user.uid),
          away: buildMatchTeamSnapshot({ clubName: opponentName || 'Bot', ownedPlayers: botPlayers, strategy: 'Balanced Play' }, opponentName || 'Bot', `bot_${id}`),
          bestOf: 2,
        });

    const [scoreA, scoreB] = simulation.seriesScore.split('-').map(Number);
    const report = {
      id,
      type,
      matchType: type,
      status: 'finished',
      isFinished: true,
      bestOf: simulation.bestOf || 2,
      matchFormat: `BO${simulation.bestOf || 2}`,
      homeId: user.uid,
      awayId: `bot_${id}`,
      homeName,
      awayName: opponentName || 'Bot',
      homeLogo: state.clubLogo || null,
      awayLogo: null,
      scoreA, scoreB,
      homeScore: scoreA,
      awayScore: scoreB,
      seriesScore: `${scoreA}-${scoreB}`,
      score: `${scoreA}-${scoreB}`,
      winner: simulation.winner,
      winnerId: simulation.winnerSide === 'home' ? user.uid : simulation.winnerSide === 'away' ? `bot_${id}` : null,
      playedAt,
      resolvedAt: playedAt,
      homeStrength: simulation.homeStrength,
      awayStrength: simulation.awayStrength,
      homeOverall: simulation.homeOverall,
      awayOverall: simulation.awayOverall,
      simulation,
      games: simulation.games,
      opponentOverall: botOverall,
      reportStatus: 'new',
      seen: false,
      engineVersion: simulation.engineVersion,
      source: 'history',
      ...(extraData || {}),
    };

    const db = initializeFirebase().firestore;
    await setDoc(doc(db, 'matches_v2', id), { ...report, createdAt: serverTimestamp() }, { merge: true });
    saveToLocal({ matchHistory: [report, ...(state.matchHistory || []).filter((m: any) => m?.id !== id)] });
  }, [user?.uid, state, saveToLocal]);

  const runTrialMatch = useCallback(async (): Promise<string | null> => {
    if (!user?.uid) return null;
    try {
      const pendingKey = `forge-rivals:pending-trial-match:${user.uid}`;
      let requestId = pendingTrialMatchRequestRef.current?.uid === user.uid
        ? pendingTrialMatchRequestRef.current.requestId
        : '';
      if (!requestId) {
        try { requestId = localStorage.getItem(pendingKey) || ''; } catch { /* Storage may be disabled; the in-memory request ref still protects this session. */ }
      }
      if (!/^[A-Za-z0-9_-]{16,80}$/.test(requestId)) {
        requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `trial_${Date.now()}_${Math.random().toString(36).slice(2, 14)}`;
        try { localStorage.setItem(pendingKey, requestId); } catch { /* Server idempotency still protects concurrent retries in this session. */ }
      }
      pendingTrialMatchRequestRef.current = { uid: user.uid, requestId };
      const idToken = await user.getIdToken(true);
      const result = await createTrialMatchAction(idToken, requestId);
      if (!result.success) {
        // A definitive server rejection is not a transport timeout; a future
        // user-initiated attempt should receive a fresh request identity.
        pendingTrialMatchRequestRef.current = null;
        try { localStorage.removeItem(pendingKey); } catch { /* Ignore unavailable browser storage. */ }
        console.warn('[TRIAL MATCH] Server action rejected:', result.error || 'TRIAL_MATCH_FAILED');
        return null;
      }
      if (!result.matchId || !result.report) return null;
      pendingTrialMatchRequestRef.current = null;
      try { localStorage.removeItem(pendingKey); } catch { /* Ignore unavailable browser storage. */ }

      const trialReport = {
        ...result.report,
        reportCollection: MATCH_COLLECTIONS.trial,
      };
      saveToLocal({
        matchHistory: upsertMatchReportHistoryEntry(
          state.matchHistory,
          trialReport,
          MATCH_COLLECTIONS.trial,
        ),
      });
      return result.matchId;
    } catch (error) {
      console.error('[TRIAL MATCH] Could not create trial match:', error);
      return null;
    }
  }, [user?.uid, user, state.matchHistory, saveToLocal]);

  // Keep world-sync callbacks referentially stable. AutoMatchManager has a
  // Firestore listener whose effect depends on setWorldReady; defining this
  // callback inline makes it change on every state update and causes the
  // listener to be torn down/recreated in a loop.
  const setWorldReady = useCallback((isReady: boolean) => {
    saveToLocal({ isDataReady: isReady });
  }, [saveToLocal]);

  const setLanguage = useCallback((lang: string) => {
    saveToLocal({ language: lang });
  }, [saveToLocal]);

  const value = useMemo(() => ({
    ...state, 
    recordMatch, runTrialMatch, markMatchIdAsSeen, claimReward, purchasePremium, sendGift, claimGift, generateDailyGifts, updateLineup, setTrainingFocus, startDailyPlayerTraining, claimDailyPlayerTraining, scoutCandidates, recruitCandidate, clearScoutingReport, promoteYouthPlayer, assignToRole,
    startArenaConstruction, startCapacityExpansion, startHQConstruction, startBootcampConstruction, startAcademyConstruction,
    startMedicalConstruction, accelerateConstruction, checkConstructions,
    addCrystals: () => console.warn("Client-side state write blocked by security policy."),
    addCredits: () => console.warn("Client-side state write blocked by security policy."),
    updatePlayer: () => console.warn("Client-side state write blocked by security policy."),
    setLanguage,
    setWorldReady,
    saveToLocal,
    resetProfile: async () => { if (typeof window !== 'undefined') localStorage.removeItem(STORAGE_KEY); window.location.reload(); }
  }), [state, claimReward, purchasePremium, updateLineup, setTrainingFocus, startDailyPlayerTraining, claimDailyPlayerTraining, scoutCandidates, recruitCandidate, clearScoutingReport, promoteYouthPlayer, assignToRole,
    startArenaConstruction, startCapacityExpansion, startHQConstruction, startBootcampConstruction, startAcademyConstruction,
    startMedicalConstruction, accelerateConstruction, checkConstructions, setLanguage, setWorldReady, saveToLocal, recordMatch, runTrialMatch, markMatchIdAsSeen, sendGift, claimGift, generateDailyGifts]);

  return <GameStateContext.Provider value={value}>{children}</GameStateContext.Provider>;
}

export function useGameState() {
  const context = useContext(GameStateContext);
  if (context === undefined) throw new Error('useGameState must be used within a GameStateProvider');
  return context;
}


