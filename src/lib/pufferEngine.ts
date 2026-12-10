import { getPufferPacksByIds, type PufferCategoryPack } from '../data/pufferPacks.ts';
import { matchPufferGuess, normalizeGuess } from './matcher.ts';
import { containsBlockedContent } from './moderation.ts';
import { TIER_ORDER, type AnswerEntry, type RarityTier } from './types.ts';

export type FuseSpeedPreset = 'chill' | 'standard' | 'chaos';
export type DangerStage = 'calm' | 'swelling' | 'critical' | 'exploded';
export type PufferRoomPhase = 'lobby' | 'countdown' | 'turn' | 'exploding' | 'finished';
export type BotPersonality = 'chill' | 'varsity' | 'shark';
export type PufferGameStyle = 'classic' | 'blitz';
export type CustomJudgeMode = 'host_or_vote' | 'trust_open' | 'strict_list';
export type BlitzWaveClaimMode = 'shared_unique' | 'independent_blind' | 'trust_open';

export const PUFFER_BUDDIES = ['krill', 'schooler', 'squid', 'angler', 'jelly', 'mantis'] as const;
export type PufferBuddyId = (typeof PUFFER_BUDDIES)[number];

export function sanitizePufferBuddy(raw: unknown, fallbackSeed = ''): PufferBuddyId {
  const s = String(raw || '').trim().toLowerCase();
  if ((PUFFER_BUDDIES as readonly string[]).includes(s)) {
    return s as PufferBuddyId;
  }
  let hash = 0;
  for (let i = 0; i < fallbackSeed.length; i++) {
    hash = (hash * 31 + fallbackSeed.charCodeAt(i)) | 0;
  }
  return PUFFER_BUDDIES[Math.abs(hash) % PUFFER_BUDDIES.length];
}

export const QUICK_TAUNTS = [
  'STOLEN!',
  'TOO CLOSE!',
  'CLUTCH!',
  'NO WAY!',
  'DEEP CUT!',
  'UH OH...',
] as const;

export const HEART_CHARGE_BY_TIER: Record<RarityTier, number> = {
  plankton: 10,
  too_clever: 15,
  schooler: 28,
  rare: 50,
  deep_cut: 75,
  krillion: 100,
};

export interface FuseTimingRange {
  minMs: number;
  maxMs: number;
  floorMs: number;
}

export function getFuseTimingRange(speed: FuseSpeedPreset, suddenDeath: boolean): FuseTimingRange {
  if (speed === 'chill') {
    return suddenDeath
      ? { minMs: 9_500, maxMs: 17_000, floorMs: 5_500 }
      : { minMs: 14_000, maxMs: 30_000, floorMs: 9_500 };
  }
  if (speed === 'chaos') {
    return suddenDeath
      ? { minMs: 5_000, maxMs: 10_000, floorMs: 3_500 }
      : { minMs: 7_000, maxMs: 18_000, floorMs: 5_500 };
  }
  return suddenDeath
    ? { minMs: 7_000, maxMs: 13_500, floorMs: 4_500 }
    : { minMs: 10_000, maxMs: 28_000, floorMs: 8_000 };
}

export function getBlitzWaveRange(speed: FuseSpeedPreset, suddenDeath: boolean): FuseTimingRange {
  const mult = suddenDeath ? 0.75 : 1;
  if (speed === 'chill') {
    return {
      minMs: Math.round(19_000 * mult),
      maxMs: Math.round(23_000 * mult),
      floorMs: 4_500,
    };
  }
  if (speed === 'chaos') {
    return {
      minMs: Math.round(9_500 * mult),
      maxMs: Math.round(12_500 * mult),
      floorMs: 2_800,
    };
  }
  return {
    minMs: Math.round(14_000 * mult),
    maxMs: Math.round(17_000 * mult),
    floorMs: 3_500,
  };
}

export interface PufferRules {
  gameStyle: PufferGameStyle;
  maxPlayers: number;
  startingHearts: 1 | 2 | 3;
  maxHearts: number;
  fuseSpeed: FuseSpeedPreset;
  suddenDeathSec: 0 | 120 | 180;
  strictSpelling: boolean;
  globalOnly: boolean;
  rotateOnExplosion: boolean;
  allowCrowdPrompts: boolean;
  customJudgeMode: CustomJudgeMode;
}

export const DEFAULT_PUFFER_RULES: PufferRules = {
  gameStyle: 'classic',
  maxPlayers: 8,
  startingHearts: 2,
  maxHearts: 3,
  fuseSpeed: 'standard',
  suddenDeathSec: 180,
  strictSpelling: false,
  globalOnly: false,
  rotateOnExplosion: true,
  allowCrowdPrompts: true,
  customJudgeMode: 'host_or_vote',
};

export interface PufferPlayer {
  id: string;
  name: string;
  buddy?: PufferBuddyId;
  isBot: boolean;
  botStyle?: BotPersonality;
  replaceableBot?: boolean;
  spectator?: boolean;
  connected: boolean;
  disconnectedAtMs: number | null;
  hearts: number;
  heartCharge: number;
  alive: boolean;
  eliminatedAtMs: number | null;
  wordsPlayed: number;
  explosionsTaken: number;
  extraHeartsEarned: number;
  bestTier: RarityTier | null;
  bestWord: string | null;
  bestWordWaveSeq?: number;
  safeThisRound?: boolean;
  roundWordsCount?: number;
  roundCanonicals?: string[];
}

export interface PufferPromptState {
  id: string;
  prompt: string;
  badge: string;
  openJudge?: boolean;
  authorId?: string;
  authorName?: string;
  answers: AnswerEntry[];
  usedCanonicals: string[];
  dynamicAnswers: AnswerEntry[];
}

export interface PlayedWordItem {
  seq: number;
  waveSeq?: number;
  playerId: string;
  playerName: string;
  word: string;
  tier: RarityTier;
  promptId: string;
  fuzzyCorrected: boolean;
  hostAccepted?: boolean;
  gainedHeart?: boolean;
  overdrive?: boolean;
  note?: string;
  chargeAdded: number;
  tsMs: number;
}

export interface PendingDispute {
  turnSeq: number;
  playerId: string;
  playerName: string;
  playerIds?: string[];
  rawWord: string;
  normalizedWord: string;
  votes: string[];
}

export interface PufferFuseInternal {
  startedAtMs: number;
  explodeAtMs: number;
  swellingAtMs: number;
  criticalAtMs: number;
  minFloorMs: number;
}

export interface BotTurnPlan {
  botId: string;
  turnSeq: number;
  targetWord: string;
  previewStages: Array<{ atMs: number; text: string }>;
  dispatchedPreviewIdx?: number;
  submitAtMs: number;
}

export interface PufferExplosionVictim {
  id: string;
  name: string;
  heartsRemaining: number;
  eliminated: boolean;
}

export interface PufferExplosionSummary {
  victimId: string;
  victimName: string;
  victims?: PufferExplosionVictim[];
  squadClear?: boolean;
  prompt: string;
  heartsRemaining: number;
  eliminated: boolean;
  missedGems: Array<{ text: string; tier: RarityTier }>;
  rotatedPrompt: boolean;
}

export interface PufferMatchSummary {
  winnerId: string | null;
  winnerName: string;
  biggestCasualtyName: string;
  biggestCasualtyHits: number;
  clutchPlayerName: string;
  clutchWord: string;
  clutchTier: RarityTier | null;
  longestRally: number;
  totalWordsPlayed: number;
  durationSec: number;
}

export interface PufferRoomState {
  code: string;
  title: string;
  customDiveCode: string | null;
  isCustomDeck: boolean;
  isPublicMatch: boolean;
  isMatchmade: boolean;
  queueKey: string | null;
  packIds: string[];
  hostId: string;
  phase: PufferRoomPhase;
  rules: PufferRules;
  players: PufferPlayer[];
  sessionTokens: Record<string, string>;
  kickedTokens?: Record<string, number>;
  prompts: PufferPromptState[];
  currentPromptIdx: number;
  turnPlayerId: string;
  turnSeq: number;
  rallyCount: number;
  longestRally: number;
  playedWords: PlayedWordItem[];
  totalWordsPlayed: number;
  matchStartedAtMs: number;
  countdownEndsAtMs: number;
  explodingEndsAtMs: number;
  autoStartAtMs: number;
  autoRematchAtMs: number;
  suddenDeathActive: boolean;
  overtimeUsed: boolean;
  dangerStage: DangerStage;
  waveClaimMode: BlitzWaveClaimMode;
  fuse: PufferFuseInternal | null;
  pendingDispute: PendingDispute | null;
  pendingDisputes: PendingDispute[];
  disputeCushionTurnSeq: number;
  lastExplosion: PufferExplosionSummary | null;
  botPlan: BotTurnPlan | null;
  botPlans: BotTurnPlan[];
  summary: PufferMatchSummary | null;
  lastActivityMs: number;
  promotedWordsBuffer?: Array<{ promptIdx: number; word: string; displayWord: string }>;
}

export interface PublicPromptView {
  id: string;
  prompt: string;
  badge: string;
  index: number;
  totalPrompts: number;
  totalAnswers: number;
  remainingAnswers: number;
  openJudge: boolean;
  authorName?: string;
}

export interface LobbyPromptSummary {
  id: string;
  prompt: string;
  badge: string;
  totalAnswers: number;
  openJudge: boolean;
  authorName?: string;
}

export interface PublicPufferSnapshot {
  code: string;
  title: string;
  customDiveCode: string | null;
  isCustomDeck: boolean;
  isPublicMatch: boolean;
  isMatchmade: boolean;
  queueKey: string | null;
  packIds: string[];
  hostId: string;
  phase: PufferRoomPhase;
  rules: PufferRules;
  players: PufferPlayer[];
  currentPrompt: PublicPromptView;
  lobbyPrompts: LobbyPromptSummary[];
  turnPlayerId: string;
  turnSeq: number;
  rallyCount: number;
  longestRally: number;
  totalWordsPlayed: number;
  recentWords: PlayedWordItem[];
  countdownEndsAtMs: number;
  explodingEndsAtMs: number;
  autoStartAtMs: number;
  autoRematchAtMs: number;
  roundEndsAtMs: number;
  suddenDeathActive: boolean;
  dangerStage: DangerStage;
  waveClaimMode: BlitzWaveClaimMode;
  safeCount: number;
  aliveCount: number;
  pendingDispute: PendingDispute | null;
  pendingDisputes: PendingDispute[];
  lastExplosion: PufferExplosionSummary | null;
  summary: PufferMatchSummary | null;
}

const BOT_PROFILES: Array<{ name: string; style: BotPersonality }> = [
  { name: 'Finley (Bot)', style: 'chill' },
  { name: 'Mako (Bot)', style: 'varsity' },
  { name: 'Kraken (Bot)', style: 'shark' },
  { name: 'Coral (Bot)', style: 'chill' },
  { name: 'Nori (Bot)', style: 'varsity' },
  { name: 'Vesper (Bot)', style: 'shark' },
  { name: 'Pico (Bot)', style: 'chill' },
];

export function sanitizePufferName(raw: string, fallback = 'Diver', maxLen = 18): string {
  const clean = String(raw || '')
    .replace(/[\r\n\t<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return clean || fallback;
}

export function sanitizePufferRules(partial?: Partial<PufferRules> | null): PufferRules {
  const p = partial || {};
  const gameStyle: PufferGameStyle = p.gameStyle === 'blitz' ? 'blitz' : 'classic';
  const defaultMax = gameStyle === 'blitz' ? 24 : 8;
  const maxAllowedCap = gameStyle === 'blitz' ? 24 : 8;
  const rawMax = Number(p.maxPlayers);
  const maxPlayers = Number.isFinite(rawMax)
    ? Math.max(2, Math.min(maxAllowedCap, Math.trunc(rawMax)))
    : defaultMax;
  const startingHearts = p.startingHearts === 1 || p.startingHearts === 3 ? p.startingHearts : 2;
  const fuseSpeed: FuseSpeedPreset =
    p.fuseSpeed === 'chill' || p.fuseSpeed === 'chaos' ? p.fuseSpeed : 'standard';
  const suddenDeathSec: 0 | 120 | 180 =
    p.suddenDeathSec === 0 || p.suddenDeathSec === 120 ? p.suddenDeathSec : 180;
  const customJudgeMode: CustomJudgeMode =
    p.customJudgeMode === 'trust_open' || p.customJudgeMode === 'strict_list'
      ? p.customJudgeMode
      : 'host_or_vote';
  return {
    gameStyle,
    maxPlayers,
    startingHearts,
    maxHearts: 3,
    fuseSpeed,
    suddenDeathSec,
    strictSpelling: Boolean(p.strictSpelling),
    globalOnly: Boolean(p.globalOnly),
    rotateOnExplosion: p.rotateOnExplosion !== false,
    allowCrowdPrompts: p.allowCrowdPrompts !== false,
    customJudgeMode,
  };
}

export function packsToPromptStates(packs: PufferCategoryPack[]): PufferPromptState[] {
  const list = packs.length > 0 ? packs : getPufferPacksByIds();
  return list.map((p) => {
    const uniqueAnswers = p.answers || [];
    const isOpen = Boolean(p.openJudge) || uniqueAnswers.length === 0;
    return {
      id: p.id,
      prompt: p.prompt,
      badge: p.badge,
      ...(isOpen ? { openJudge: true } : {}),
      ...(p.authorId ? { authorId: p.authorId } : {}),
      ...(p.authorName ? { authorName: p.authorName } : {}),
      answers: uniqueAnswers,
      usedCanonicals: [],
      dynamicAnswers: [],
    };
  });
}

export function createHiddenFuse(
  speed: FuseSpeedPreset,
  suddenDeath: boolean,
  nowMs: number,
  rng: () => number = Math.random
): PufferFuseInternal {
  const range = getFuseTimingRange(speed, suddenDeath);
  const totalMs = Math.round(range.minMs + rng() * (range.maxMs - range.minMs));
  const explodeAtMs = nowMs + totalMs;
  const swellingOffset = Math.min(
    Math.round(totalMs * 0.72),
    Math.round(6_500 + (rng() * 2 - 1) * 700)
  );
  const criticalOffset = Math.min(
    Math.max(1_200, swellingOffset - 800),
    Math.round(2_500 + (rng() * 2 - 1) * 400)
  );
  return {
    startedAtMs: nowMs,
    explodeAtMs,
    swellingAtMs: explodeAtMs - swellingOffset,
    criticalAtMs: explodeAtMs - criticalOffset,
    minFloorMs: range.floorMs,
  };
}

export function createBlitzWaveFuse(
  speed: FuseSpeedPreset,
  suddenDeath: boolean,
  nowMs: number,
  rng: () => number = Math.random
): PufferFuseInternal {
  const range = getBlitzWaveRange(speed, suddenDeath);
  const totalMs = Math.round(range.minMs + rng() * (range.maxMs - range.minMs));
  const explodeAtMs = nowMs + totalMs;
  const swellingAtMs = nowMs + Math.round(totalMs * 0.52);
  const criticalAtMs = explodeAtMs - Math.min(4_500, Math.round(totalMs * 0.3));
  return {
    startedAtMs: nowMs,
    explodeAtMs,
    swellingAtMs,
    criticalAtMs,
    minFloorMs: range.floorMs,
  };
}

export function createWaveFuseForState(
  state: PufferRoomState,
  nowMs: number,
  rng: () => number = Math.random
): PufferFuseInternal {
  return state.rules.gameStyle === 'blitz'
    ? createBlitzWaveFuse(state.rules.fuseSpeed, state.suddenDeathActive, nowMs, rng)
    : createHiddenFuse(state.rules.fuseSpeed, state.suddenDeathActive, nowMs, rng);
}

export function applyFuseFloor(
  fuse: PufferFuseInternal,
  speed: FuseSpeedPreset,
  suddenDeath: boolean,
  nowMs: number
): boolean {
  const range = getFuseTimingRange(speed, suddenDeath);
  fuse.minFloorMs = range.floorMs;
  if (fuse.explodeAtMs - nowMs < range.floorMs) {
    fuse.explodeAtMs = nowMs + range.floorMs;
    const swellingOffset = Math.min(Math.round(range.floorMs * 0.78), 6_500);
    const criticalOffset = Math.min(Math.round(range.floorMs * 0.35), 2_500);
    fuse.swellingAtMs = fuse.explodeAtMs - swellingOffset;
    fuse.criticalAtMs = fuse.explodeAtMs - criticalOffset;
    return true;
  }
  return false;
}

export function computeDangerStage(fuse: PufferFuseInternal | null, nowMs: number): DangerStage {
  if (!fuse) return 'calm';
  if (nowMs >= fuse.explodeAtMs) return 'exploded';
  if (nowMs >= fuse.criticalAtMs) return 'critical';
  if (nowMs >= fuse.swellingAtMs) return 'swelling';
  return 'calm';
}

export function syncFuseDangerStage(
  state: PufferRoomState,
  nowMs: number
): { changed: boolean; stage: DangerStage; exploded: boolean } {
  if (state.phase !== 'turn' || !state.fuse) {
    return { changed: false, stage: state.dangerStage, exploded: false };
  }
  const next = computeDangerStage(state.fuse, nowMs);
  const changed = next !== state.dangerStage;
  state.dangerStage = next;
  return { changed, stage: next, exploded: nowMs >= state.fuse.explodeAtMs };
}

function makePlayerRecord(
  id: string,
  name: string,
  hearts: number,
  options?: {
    buddy?: PufferBuddyId;
    isBot?: boolean;
    botStyle?: BotPersonality;
    replaceableBot?: boolean;
    connected?: boolean;
  }
): PufferPlayer {
  return {
    id,
    name: sanitizePufferName(name, options?.isBot ? 'Bot' : 'Diver'),
    buddy: sanitizePufferBuddy(options?.buddy, id),
    isBot: Boolean(options?.isBot),
    ...(options?.botStyle ? { botStyle: options.botStyle } : {}),
    ...(options?.replaceableBot ? { replaceableBot: true } : {}),
    spectator: false,
    connected: options?.connected ?? true,
    disconnectedAtMs: null,
    hearts,
    heartCharge: 0,
    alive: true,
    eliminatedAtMs: null,
    wordsPlayed: 0,
    explosionsTaken: 0,
    extraHeartsEarned: 0,
    bestTier: null,
    bestWord: null,
    safeThisRound: false,
    roundWordsCount: 0,
    roundCanonicals: [],
  };
}

export function getAllPromptAnswers(prompt: PufferPromptState): AnswerEntry[] {
  return prompt.dynamicAnswers.length > 0 ? [...prompt.answers, ...prompt.dynamicAnswers] : prompt.answers;
}

export function countRemainingAnswers(prompt: PufferPromptState): number {
  const used = new Set(prompt.usedCanonicals);
  let remaining = 0;
  for (const a of getAllPromptAnswers(prompt)) {
    const canon = normalizeGuess(a.text, true);
    if (canon && !used.has(canon)) remaining += 1;
  }
  return remaining;
}

export function computeWaveClaimMode(state: PufferRoomState, prompt: PufferPromptState): BlitzWaveClaimMode {
  const all = getAllPromptAnswers(prompt);
  if (all.length === 0 || prompt.openJudge || state.rules.customJudgeMode === 'trust_open') {
    return 'trust_open';
  }
  if (state.rules.gameStyle === 'classic') {
    return 'shared_unique';
  }
  const aliveCount = state.players.filter((p) => p.alive && !p.spectator).length;
  if (all.length < Math.max(8, aliveCount * 2)) {
    return 'independent_blind';
  }
  return 'shared_unique';
}

export function createPufferRoomState(opts: {
  code: string;
  title?: string;
  customDiveCode?: string | null;
  isCustomDeck?: boolean;
  isPublicMatch?: boolean;
  isMatchmade?: boolean;
  queueKey?: string | null;
  packIds?: string[];
  hostId?: string;
  hostName?: string;
  hostBuddy?: PufferBuddyId;
  hostToken?: string;
  hostConnected?: boolean;
  packs?: PufferCategoryPack[];
  rules?: Partial<PufferRules>;
  initialBots?: number;
  replaceableBots?: boolean;
  autoStartAtMs?: number;
  nowMs?: number;
}): PufferRoomState {
  const nowMs = opts.nowMs ?? Date.now();
  const isPublicMatch = Boolean(opts.isPublicMatch);
  const rules = sanitizePufferRules(
    isPublicMatch
      ? {
          ...opts.rules,
          allowCrowdPrompts: false,
          customJudgeMode: 'strict_list',
          maxPlayers: Math.min(8, Number(opts.rules?.maxPlayers || 8)),
        }
      : opts.rules
  );
  const packs =
    opts.packs && opts.packs.length > 0 ? opts.packs : getPufferPacksByIds(opts.packIds, rules.globalOnly);
  const hostId = opts.hostId || 'p1';
  const hostToken = opts.hostToken || '';
  const hostConnected = opts.hostConnected ?? true;
  const hostPlayer = makePlayerRecord(hostId, opts.hostName || 'Host', rules.startingHearts, {
    buddy: opts.hostBuddy ? sanitizePufferBuddy(opts.hostBuddy, hostId) : 'krill',
    connected: hostConnected,
  });
  if (!hostConnected) {
    hostPlayer.disconnectedAtMs = nowMs;
  }

  const players: PufferPlayer[] = [hostPlayer];
  const sessionTokens: Record<string, string> = hostToken ? { [hostId]: hostToken } : {};

  const botCount = Math.max(0, Math.min(7, Math.trunc(opts.initialBots ?? 0)));
  for (let i = 0; i < botCount; i++) {
    const profile = BOT_PROFILES[i % BOT_PROFILES.length];
    const usedBuddies = new Set(players.map((p) => p.buddy));
    const botBuddy =
      PUFFER_BUDDIES.find((b) => !usedBuddies.has(b)) || PUFFER_BUDDIES[(i + 1) % PUFFER_BUDDIES.length];
    players.push(
      makePlayerRecord(`bot-${i + 1}`, profile.name, rules.startingHearts, {
        buddy: botBuddy,
        isBot: true,
        botStyle: profile.style,
        replaceableBot: Boolean(opts.replaceableBots),
      })
    );
  }

  const prompts = packsToPromptStates(packs);
  const derivedPackIds =
    opts.packIds && opts.packIds.length > 0
      ? [...opts.packIds]
      : packs.map((p) => p.id).filter((id) => !id.startsWith('custom-'));

  return {
    code: opts.code.toLowerCase(),
    title: sanitizePufferName(opts.title || packs[0]?.title || 'Puffer Party Arena', 'Puffer Party Arena', 60),
    customDiveCode: opts.customDiveCode || null,
    isCustomDeck: Boolean(opts.isCustomDeck ?? opts.customDiveCode),
    isPublicMatch,
    isMatchmade: Boolean(opts.isMatchmade),
    queueKey: opts.queueKey || null,
    packIds: derivedPackIds,
    hostId,
    phase: 'lobby',
    rules,
    players,
    sessionTokens,
    prompts,
    currentPromptIdx: 0,
    turnPlayerId: hostId,
    turnSeq: 1,
    rallyCount: 0,
    longestRally: 0,
    playedWords: [],
    totalWordsPlayed: 0,
    matchStartedAtMs: 0,
    countdownEndsAtMs: 0,
    explodingEndsAtMs: 0,
    autoStartAtMs: opts.autoStartAtMs || 0,
    autoRematchAtMs: 0,
    suddenDeathActive: false,
    overtimeUsed: false,
    dangerStage: 'calm',
    waveClaimMode: 'shared_unique',
    fuse: null,
    pendingDispute: null,
    pendingDisputes: [],
    disputeCushionTurnSeq: 0,
    lastExplosion: null,
    botPlan: null,
    botPlans: [],
    summary: null,
    lastActivityMs: nowMs,
  };
}

export function addBotToRoom(
  state: PufferRoomState,
  style?: BotPersonality,
  replaceable = false
): PufferPlayer | null {
  if (state.players.length >= Math.min(8, state.rules.maxPlayers)) return null;
  const usedNames = new Set(state.players.map((p) => p.name));
  const picked =
    (style ? BOT_PROFILES.find((b) => b.style === style && !usedNames.has(b.name)) : null) ||
    BOT_PROFILES.find((b) => !usedNames.has(b.name)) ||
    BOT_PROFILES[state.players.length % BOT_PROFILES.length];
  let idx = state.players.length + 1;
  while (state.players.some((p) => p.id === `bot-${idx}`)) idx += 1;
  const usedBuddies = new Set(state.players.map((p) => p.buddy));
  const botBuddy =
    PUFFER_BUDDIES.find((b) => !usedBuddies.has(b)) || PUFFER_BUDDIES[idx % PUFFER_BUDDIES.length];
  const bot = makePlayerRecord(`bot-${idx}`, picked.name, state.rules.startingHearts, {
    buddy: botBuddy,
    isBot: true,
    botStyle: style || picked.style,
    replaceableBot: replaceable,
  });
  state.players.push(bot);
  return bot;
}

export function removeOneBotFromRoom(state: PufferRoomState, targetBotId?: string): boolean {
  const idx = targetBotId
    ? state.players.findIndex((p) => p.id === targetBotId && p.isBot)
    : [...state.players].reverse().findIndex((p) => p.isBot);
  if (idx === -1) return false;
  const actualIdx = targetBotId ? idx : state.players.length - 1 - idx;
  state.players.splice(actualIdx, 1);
  return true;
}

export function pruneDisconnectedHumans(
  state: PufferRoomState,
  nowMs: number,
  graceMs = 15_000
): string[] {
  const removedIds: string[] = [];
  state.players = state.players.filter((p) => {
    if (p.isBot || p.connected) return true;
    if (p.disconnectedAtMs !== null && nowMs - p.disconnectedAtMs >= graceMs) {
      removedIds.push(p.id);
      delete state.sessionTokens[p.id];
      return false;
    }
    return true;
  });
  if (removedIds.length > 0 && !state.players.some((p) => p.id === state.hostId)) {
    const nextHost =
      state.players.find((p) => !p.isBot && p.connected) || state.players.find((p) => !p.isBot);
    if (nextHost) state.hostId = nextHost.id;
  }
  return removedIds;
}

function clearPerWavePlayerFlags(state: PufferRoomState): void {
  for (const p of state.players) {
    p.safeThisRound = false;
    p.roundWordsCount = 0;
    p.roundCanonicals = [];
  }
}

export function resetRoomForMatch(
  state: PufferRoomState,
  nowMs: number,
  skipCountdown = false,
  rng: () => number = Math.random
): boolean {
  pruneDisconnectedHumans(state, nowMs);
  if (state.players.length < 2 && !(state.rules.gameStyle === 'blitz' && state.players.length >= 1)) {
    return false;
  }
  for (const p of state.players) {
    p.hearts = state.rules.startingHearts;
    p.heartCharge = 0;
    p.spectator = false;
    p.alive = true;
    p.eliminatedAtMs = null;
    p.wordsPlayed = 0;
    p.explosionsTaken = 0;
    p.extraHeartsEarned = 0;
    p.bestTier = null;
    p.bestWord = null;
    p.bestWordWaveSeq = undefined;
    p.safeThisRound = false;
    p.roundWordsCount = 0;
    p.roundCanonicals = [];
  }
  for (const pr of state.prompts) {
    pr.usedCanonicals = [];
  }
  state.currentPromptIdx = 0;
  state.turnSeq = 1;
  state.rallyCount = 0;
  state.longestRally = 0;
  state.playedWords = [];
  state.totalWordsPlayed = 0;
  state.suddenDeathActive = false;
  state.overtimeUsed = false;
  state.pendingDispute = null;
  state.pendingDisputes = [];
  state.disputeCushionTurnSeq = 0;
  state.lastExplosion = null;
  state.summary = null;
  state.botPlan = null;
  state.botPlans = [];
  state.autoRematchAtMs = 0;
  state.autoStartAtMs = 0;
  state.turnPlayerId = state.players[0]?.id || state.hostId;
  state.lastActivityMs = nowMs;

  const activePrompt = state.prompts[0];
  state.waveClaimMode = activePrompt ? computeWaveClaimMode(state, activePrompt) : 'shared_unique';

  if (skipCountdown) {
    state.phase = 'turn';
    state.matchStartedAtMs = nowMs;
    state.countdownEndsAtMs = nowMs;
    state.explodingEndsAtMs = 0;
    state.fuse = createWaveFuseForState(state, nowMs, rng);
    state.dangerStage = 'calm';
    if (state.rules.gameStyle === 'blitz') {
      state.botPlans = planBlitzBots(state, nowMs, rng);
    } else {
      const first = state.players[0];
      state.botPlan = first?.isBot ? planBotTurn(state, first, nowMs, rng) : null;
    }
  } else {
    state.phase = 'countdown';
    state.countdownEndsAtMs = nowMs + 2_400;
    state.explodingEndsAtMs = 0;
    state.matchStartedAtMs = 0;
    state.fuse = null;
    state.dangerStage = 'calm';
  }
  return true;
}

export function beginTurnFromCountdown(
  state: PufferRoomState,
  nowMs: number,
  rng: () => number = Math.random
): void {
  if (state.phase !== 'countdown') return;
  state.phase = 'turn';
  state.matchStartedAtMs = nowMs;
  clearPerWavePlayerFlags(state);
  const prompt = state.prompts[state.currentPromptIdx];
  state.waveClaimMode = prompt ? computeWaveClaimMode(state, prompt) : 'shared_unique';
  state.fuse = createWaveFuseForState(state, nowMs, rng);
  state.dangerStage = 'calm';
  state.pendingDispute = null;
  state.pendingDisputes = [];

  if (state.rules.gameStyle === 'blitz') {
    state.botPlan = null;
    state.botPlans = planBlitzBots(state, nowMs, rng);
  } else {
    state.botPlans = [];
    const active =
      state.players.find((p) => p.id === state.turnPlayerId && p.alive) ||
      state.players.find((p) => p.alive);
    if (active) {
      state.turnPlayerId = active.id;
      state.botPlan = active.isBot ? planBotTurn(state, active, nowMs, rng) : null;
    }
  }
  state.lastActivityMs = nowMs;
}

function rotatePromptIfNeeded(
  state: PufferRoomState,
  reason: 'hit' | 'explosion',
  lastCanonical?: string
): boolean {
  const prompts = state.prompts;
  if (prompts.length === 0) return false;

  const cur = prompts[state.currentPromptIdx];
  const total = getAllPromptAnswers(cur).length;
  const remaining = countRemainingAnswers(cur);

  // Open-judge (0 pre-listed answers) rotates between waves/explosions, never mid-hit
  if (total === 0 || cur.openJudge) {
    if (prompts.length <= 1 || reason === 'hit') return false;
    state.currentPromptIdx = (state.currentPromptIdx + 1) % prompts.length;
    return true;
  }

  // Independent blind waves reveal all answers at wave end -> advance to next prompt if available
  if (reason === 'explosion' && state.waveClaimMode === 'independent_blind' && prompts.length > 1) {
    state.currentPromptIdx = (state.currentPromptIdx + 1) % prompts.length;
    return true;
  }

  if (prompts.length <= 1) {
    // Only reset a 1-prompt deck when 100% exhausted! Never reset on turn 1 when total < 3.
    if (remaining === 0) {
      const humanCount = state.players.filter((p) => !p.isBot && p.connected).length;
      if (humanCount < 2 || state.rules.customJudgeMode === 'strict_list' || state.rules.gameStyle === 'blitz') {
        cur.usedCanonicals = total >= 2 && lastCanonical ? [lastCanonical] : [];
      }
    }
    return false;
  }

  // Small custom pools (<=12 answers) only rotate when completely exhausted (lowThreshold = 1)
  const lowThreshold = total <= 12 ? 1 : Math.max(4, Math.ceil(total * 0.15));
  const shouldRotate =
    reason === 'explosion'
      ? state.rules.rotateOnExplosion || remaining < 15 || remaining === 0
      : remaining < lowThreshold;

  if (!shouldRotate) return false;

  // Find next prompt that still has unused answers
  let pickedIdx = -1;
  for (let step = 1; step <= prompts.length; step++) {
    const candidateIdx = (state.currentPromptIdx + step) % prompts.length;
    const cand = prompts[candidateIdx];
    const candTotal = getAllPromptAnswers(cand).length;
    if (candTotal === 0 || cand.openJudge || countRemainingAnswers(cand) > 0) {
      pickedIdx = candidateIdx;
      break;
    }
  }

  if (pickedIdx === -1) {
    // Every prompt in the deck is exhausted -> recycle next prompt while blocking immediate duplicate
    pickedIdx = (state.currentPromptIdx + 1) % prompts.length;
    const nextPrompt = prompts[pickedIdx];
    const humanCount = state.players.filter((p) => !p.isBot && p.connected).length;
    if (humanCount < 2 || state.rules.customJudgeMode === 'strict_list' || state.rules.gameStyle === 'blitz') {
      nextPrompt.usedCanonicals = [];
    }
  }

  state.currentPromptIdx = pickedIdx;
  return true;
}

export function findNextAlivePlayer(state: PufferRoomState, afterPlayerId: string): PufferPlayer {
  const alive = state.players.filter((p) => p.alive && !p.spectator);
  if (alive.length === 0) return state.players[0];
  const idx = state.players.findIndex((p) => p.id === afterPlayerId);
  const len = state.players.length;
  for (let offset = 1; offset <= len; offset++) {
    const candidate = state.players[(Math.max(0, idx) + offset) % len];
    if (candidate?.alive && !candidate.spectator) return candidate;
  }
  return alive[0];
}

function isBetterTier(candidate: RarityTier, current: RarityTier | null): boolean {
  if (!current) return true;
  return TIER_ORDER.indexOf(candidate) > TIER_ORDER.indexOf(current);
}

function applyChargeWithHeartGain(state: PufferRoomState, player: PufferPlayer, chargeAdded: number): boolean {
  player.heartCharge += chargeAdded;
  let gainedHeart = false;
  while (player.heartCharge >= 100 && player.hearts < state.rules.maxHearts) {
    player.heartCharge -= 100;
    player.hearts += 1;
    player.extraHeartsEarned += 1;
    gainedHeart = true;
  }
  if (player.hearts >= state.rules.maxHearts && player.heartCharge >= 100) {
    player.heartCharge = 99;
  }
  return gainedHeart;
}

function awardPlayerProgress(
  state: PufferRoomState,
  player: PufferPlayer,
  wordText: string,
  tier: RarityTier,
  chargeMultiplier = 1
): { chargeAdded: number; gainedHeart: boolean } {
  const chargeAdded = Math.max(5, Math.round((HEART_CHARGE_BY_TIER[tier] || 10) * chargeMultiplier));
  const gainedHeart = applyChargeWithHeartGain(state, player, chargeAdded);
  player.wordsPlayed += 1;

  if (isBetterTier(tier, player.bestTier)) {
    player.bestTier = tier;
    player.bestWord = wordText;
    player.bestWordWaveSeq = state.turnSeq;
  }
  return { chargeAdded, gainedHeart };
}

function maybeTriggerSquadClear(
  state: PufferRoomState,
  nowMs: number
): { squadClear: boolean; rotatedPrompt: boolean } {
  if (state.rules.gameStyle !== 'blitz' || state.phase !== 'turn') {
    return { squadClear: false, rotatedPrompt: false };
  }
  const alive = state.players.filter((p) => p.alive && !p.spectator);
  if (alive.length === 0 || !alive.every((p) => p.safeThisRound)) {
    return { squadClear: false, rotatedPrompt: false };
  }

  // Instant Squad Clear celebration — no waiting out remaining 10–15s!
  for (const p of alive) {
    applyChargeWithHeartGain(state, p, 10);
  }
  state.rallyCount += 1;
  if (state.rallyCount > state.longestRally) state.longestRally = state.rallyCount;

  const prompt = state.prompts[state.currentPromptIdx];
  const promptText = prompt?.prompt || 'Category Round';
  const rotatedPrompt = rotatePromptIfNeeded(state, 'explosion');

  state.phase = 'exploding';
  state.explodingEndsAtMs = nowMs + 1_200;
  state.fuse = null;
  state.botPlan = null;
  state.botPlans = [];
  state.dangerStage = 'calm';
  state.lastExplosion = {
    victimId: '',
    victimName: 'PERFECT SQUAD CLEAR!',
    victims: [],
    squadClear: true,
    prompt: promptText,
    heartsRemaining: 3,
    eliminated: false,
    missedGems: [],
    rotatedPrompt,
  };
  state.lastActivityMs = nowMs;
  return { squadClear: true, rotatedPrompt };
}

function completeClassicSuccessPass(
  state: PufferRoomState,
  player: PufferPlayer,
  prompt: PufferPromptState,
  canonical: string,
  displayText: string,
  tier: RarityTier,
  fuzzyCorrected: boolean,
  hostAccepted: boolean,
  note: string | undefined,
  nowMs: number,
  rng: () => number = Math.random
): { item: PlayedWordItem; rotatedPrompt: boolean; floorApplied: boolean; suddenDeathTriggered: boolean } {
  if (canonical && !prompt.usedCanonicals.includes(canonical)) {
    prompt.usedCanonicals.push(canonical);
  }
  const { chargeAdded, gainedHeart } = awardPlayerProgress(state, player, displayText, tier);

  state.rallyCount += 1;
  if (state.rallyCount > state.longestRally) state.longestRally = state.rallyCount;
  state.totalWordsPlayed += 1;

  const item: PlayedWordItem = {
    seq: state.turnSeq,
    waveSeq: state.turnSeq,
    playerId: player.id,
    playerName: player.name,
    word: displayText,
    tier,
    promptId: prompt.id,
    fuzzyCorrected,
    ...(hostAccepted ? { hostAccepted: true } : {}),
    ...(gainedHeart ? { gainedHeart: true } : {}),
    ...(note ? { note } : {}),
    chargeAdded,
    tsMs: nowMs,
  };
  state.playedWords = [...state.playedWords.slice(-29), item];
  state.pendingDispute = null;
  state.pendingDisputes = [];

  let suddenDeathTriggered = false;
  if (
    !state.suddenDeathActive &&
    state.rules.suddenDeathSec > 0 &&
    state.matchStartedAtMs > 0 &&
    nowMs - state.matchStartedAtMs >= state.rules.suddenDeathSec * 1000
  ) {
    state.suddenDeathActive = true;
    suddenDeathTriggered = true;
  }

  const rotatedPrompt = rotatePromptIfNeeded(state, 'hit', canonical);
  const floorApplied = state.fuse
    ? applyFuseFloor(state.fuse, state.rules.fuseSpeed, state.suddenDeathActive, nowMs)
    : false;
  if (state.fuse) {
    state.dangerStage = computeDangerStage(state.fuse, nowMs);
  }

  const nextPlayer = findNextAlivePlayer(state, player.id);
  state.turnPlayerId = nextPlayer.id;
  state.turnSeq += 1;
  state.botPlan = nextPlayer.isBot ? planBotTurn(state, nextPlayer, nowMs, rng) : null;
  state.lastActivityMs = nowMs;

  return { item, rotatedPrompt, floorApplied, suddenDeathTriggered };
}

function completeBlitzHit(
  state: PufferRoomState,
  player: PufferPlayer,
  prompt: PufferPromptState,
  canonical: string,
  displayText: string,
  tier: RarityTier,
  fuzzyCorrected: boolean,
  hostAccepted: boolean,
  overdrive: boolean,
  note: string | undefined,
  nowMs: number
): {
  item: PlayedWordItem;
  rotatedPrompt: boolean;
  floorApplied: boolean;
  suddenDeathTriggered: boolean;
  squadClear: boolean;
  blindLocked: boolean;
} {
  const blindLocked = state.waveClaimMode === 'independent_blind';
  if (blindLocked) {
    if (!player.roundCanonicals) player.roundCanonicals = [];
    if (canonical && !player.roundCanonicals.includes(canonical)) {
      player.roundCanonicals.push(canonical);
    }
  } else if (canonical && !prompt.usedCanonicals.includes(canonical)) {
    prompt.usedCanonicals.push(canonical);
  }

  player.safeThisRound = true;
  player.roundWordsCount = (player.roundWordsCount || 0) + 1;

  const { chargeAdded, gainedHeart } = awardPlayerProgress(
    state,
    player,
    displayText,
    tier,
    overdrive ? 0.5 : 1
  );

  if (overdrive && state.fuse) {
    const shaveMs = blindLocked ? 1_000 : 1_200;
    const minRemaining = blindLocked ? 2_800 : 2_500;
    state.fuse.explodeAtMs = Math.max(nowMs + minRemaining, state.fuse.explodeAtMs - shaveMs);
    state.fuse.criticalAtMs = Math.min(state.fuse.criticalAtMs, state.fuse.explodeAtMs - 2_200);
    state.dangerStage = computeDangerStage(state.fuse, nowMs);
  }

  state.totalWordsPlayed += 1;

  // Clear any pending disputes created by this player once they successfully lock in
  if (state.pendingDisputes.length > 0) {
    state.pendingDisputes = state.pendingDisputes.filter((d) => {
      if (d.playerIds) {
        d.playerIds = d.playerIds.filter((pid) => pid !== player.id);
        return d.playerIds.length > 0;
      }
      return d.playerId !== player.id;
    });
    state.pendingDispute = state.pendingDisputes[0] || null;
  }

  const item: PlayedWordItem = {
    seq: state.totalWordsPlayed,
    waveSeq: state.turnSeq,
    playerId: player.id,
    playerName: player.name,
    word: displayText,
    tier,
    promptId: prompt.id,
    fuzzyCorrected,
    ...(hostAccepted ? { hostAccepted: true } : {}),
    ...(gainedHeart ? { gainedHeart: true } : {}),
    ...(overdrive ? { overdrive: true } : {}),
    ...(note ? { note } : {}),
    chargeAdded,
    tsMs: nowMs,
  };
  state.playedWords = [...state.playedWords.slice(-29), item];

  const clearOutcome = maybeTriggerSquadClear(state, nowMs);
  let rotatedPrompt = clearOutcome.rotatedPrompt;
  let floorApplied = false;

  // Mid-wave scarcity rotation for shared_unique multi-prompt decks when answers hit 0 before squad clears
  if (!clearOutcome.squadClear && state.waveClaimMode === 'shared_unique' && countRemainingAnswers(prompt) === 0) {
    if (state.prompts.length > 1) {
      rotatedPrompt = rotatePromptIfNeeded(state, 'hit', canonical);
      if (state.fuse) {
        state.fuse.explodeAtMs = Math.max(state.fuse.explodeAtMs, nowMs + 5_500);
        floorApplied = true;
      }
    } else if (state.fuse) {
      // Musical-chairs scarcity wave on single-prompt deck: remaining unsafed take explosion shortly
      state.fuse.explodeAtMs = Math.min(state.fuse.explodeAtMs, nowMs + 850);
    }
  }

  state.lastActivityMs = nowMs;
  return {
    item,
    rotatedPrompt,
    floorApplied,
    suddenDeathTriggered: false,
    squadClear: clearOutcome.squadClear,
    blindLocked,
  };
}

export type GuessOutcome =
  | {
      kind: 'hit';
      item: PlayedWordItem;
      rotatedPrompt: boolean;
      floorApplied: boolean;
      suddenDeathTriggered: boolean;
      squadClear?: boolean;
      blindLocked?: boolean;
    }
  | { kind: 'duplicate'; word: string }
  | { kind: 'miss'; word: string; disputeAdded?: boolean }
  | { kind: 'ignored'; reason: string };

function isValidOpenWord(norm: string, rawGuess: string, strictPublic: boolean): boolean {
  if (!norm) return false;
  if (containsBlockedContent(rawGuess, strictPublic)) return false;
  return norm.length >= 2 || /[^\u0000-\u024f]/.test(norm);
}

export function submitTurnGuess(
  state: PufferRoomState,
  playerId: string,
  rawGuess: string,
  nowMs: number,
  expectedTurnSeq?: number,
  rng: () => number = Math.random
): GuessOutcome {
  if (state.phase !== 'turn') {
    return { kind: 'ignored', reason: 'not_turn_phase' };
  }
  const isBlitz = state.rules.gameStyle === 'blitz';
  if (!isBlitz && playerId !== state.turnPlayerId) {
    return { kind: 'ignored', reason: 'not_active_player' };
  }
  if (typeof expectedTurnSeq === 'number' && expectedTurnSeq !== state.turnSeq) {
    return { kind: 'ignored', reason: 'stale_turn_seq' };
  }
  if (state.fuse && nowMs >= state.fuse.explodeAtMs) {
    return { kind: 'ignored', reason: 'fuse_expired' };
  }

  const player = state.players.find((p) => p.id === playerId && p.alive && !p.spectator);
  if (!player) {
    return { kind: 'ignored', reason: 'player_eliminated' };
  }

  const prompt = state.prompts[state.currentPromptIdx];
  const allAnswers = getAllPromptAnswers(prompt);
  const cleanDisplay = String(rawGuess || '').trim().slice(0, 48);
  const norm = normalizeGuess(cleanDisplay, true);

  if (containsBlockedContent(cleanDisplay, state.isPublicMatch)) {
    return { kind: 'miss', word: '...' };
  }

  // Handle Blitz Mode
  if (isBlitz) {
    if (state.waveClaimMode === 'trust_open' || prompt.openJudge || state.rules.customJudgeMode === 'trust_open') {
      if (player.safeThisRound) {
        return { kind: 'ignored', reason: 'already_safe' };
      }
      if (!isValidOpenWord(norm, cleanDisplay, state.isPublicMatch)) {
        return { kind: 'miss', word: cleanDisplay };
      }
      if (prompt.usedCanonicals.includes(norm)) {
        return { kind: 'duplicate', word: cleanDisplay };
      }
      // Bonus: if it matches a pre-listed seed answer, award that tier & note!
      const seedRes =
        allAnswers.length > 0
          ? matchPufferGuess(cleanDisplay, allAnswers, new Set(prompt.usedCanonicals), state.rules.strictSpelling)
          : null;
      const tier: RarityTier = seedRes?.status === 'hit' && seedRes.entry ? seedRes.entry.tier : 'schooler';
      const display = seedRes?.status === 'hit' && seedRes.entry ? seedRes.entry.text : cleanDisplay;
      const canon = seedRes?.status === 'hit' && seedRes.canonical ? seedRes.canonical : norm;
      const note = seedRes?.status === 'hit' ? seedRes.entry?.note : undefined;
      const res = completeBlitzHit(
        state,
        player,
        prompt,
        canon,
        display,
        tier,
        seedRes?.status === 'hit' && seedRes.matchKind === 'fuzzy',
        false,
        false,
        note,
        nowMs
      );
      return { kind: 'hit', ...res };
    }

    const usedSet =
      state.waveClaimMode === 'independent_blind'
        ? new Set(player.roundCanonicals || [])
        : new Set(prompt.usedCanonicals);
    const res = matchPufferGuess(cleanDisplay, allAnswers, usedSet, state.rules.strictSpelling);

    if (res.status === 'duplicate' && res.entry) {
      state.lastActivityMs = nowMs;
      return { kind: 'duplicate', word: res.entry.text };
    }

    if (res.status === 'hit' && res.entry) {
      const alreadySafe = Boolean(player.safeThisRound);
      if (alreadySafe) {
        if ((player.roundWordsCount || 0) >= 2) {
          return { kind: 'ignored', reason: 'overdrive_locked' };
        }
        if (state.waveClaimMode === 'independent_blind') {
          if (allAnswers.length < 2) {
            return { kind: 'ignored', reason: 'overdrive_locked' };
          }
        } else {
          const unsafedCount = state.players.filter(
            (p) => p.alive && !p.spectator && !p.safeThisRound
          ).length;
          if (countRemainingAnswers(prompt) <= unsafedCount + 2) {
            return { kind: 'ignored', reason: 'overdrive_locked' };
          }
        }
      }

      const hit = completeBlitzHit(
        state,
        player,
        prompt,
        res.canonical,
        res.entry.text,
        res.entry.tier,
        res.matchKind === 'fuzzy',
        false,
        alreadySafe,
        res.entry.note,
        nowMs
      );
      return { kind: 'hit', ...hit };
    }

    // Blitz Miss -> optional non-blocking dispute queue (only in private host_or_vote rooms)
    let disputeAdded = false;
    if (
      !state.isPublicMatch &&
      state.rules.customJudgeMode === 'host_or_vote' &&
      !player.safeThisRound &&
      isValidOpenWord(norm, cleanDisplay, false)
    ) {
      const existing = state.pendingDisputes.find((d) => d.normalizedWord === norm);
      if (existing) {
        if (!existing.playerIds) existing.playerIds = [existing.playerId];
        if (!existing.playerIds.includes(player.id)) existing.playerIds.push(player.id);
        disputeAdded = true;
      } else if (state.pendingDisputes.length < 5) {
        state.pendingDisputes.push({
          turnSeq: state.turnSeq,
          playerId: player.id,
          playerName: player.name,
          playerIds: [player.id],
          rawWord: cleanDisplay.slice(0, 42),
          normalizedWord: norm,
          votes: [],
        });
        disputeAdded = true;
      }
      state.pendingDispute = state.pendingDisputes[0] || null;
    }
    state.lastActivityMs = nowMs;
    return { kind: 'miss', word: cleanDisplay, disputeAdded };
  }

  // Handle Classic Turn-Pass Mode
  if (state.rules.customJudgeMode === 'trust_open' || prompt.openJudge || allAnswers.length === 0) {
    if (!isValidOpenWord(norm, cleanDisplay, state.isPublicMatch)) {
      return { kind: 'miss', word: cleanDisplay };
    }
    if (prompt.usedCanonicals.includes(norm)) {
      return { kind: 'duplicate', word: cleanDisplay };
    }
    const seedRes =
      allAnswers.length > 0
        ? matchPufferGuess(cleanDisplay, allAnswers, new Set(prompt.usedCanonicals), state.rules.strictSpelling)
        : null;
    const tier: RarityTier = seedRes?.status === 'hit' && seedRes.entry ? seedRes.entry.tier : 'schooler';
    const display = seedRes?.status === 'hit' && seedRes.entry ? seedRes.entry.text : cleanDisplay;
    const canon = seedRes?.status === 'hit' && seedRes.canonical ? seedRes.canonical : norm;
    const note = seedRes?.status === 'hit' ? seedRes.entry?.note : undefined;
    const pass = completeClassicSuccessPass(
      state,
      player,
      prompt,
      canon,
      display,
      tier,
      seedRes?.status === 'hit' && seedRes.matchKind === 'fuzzy',
      false,
      note,
      nowMs,
      rng
    );
    return { kind: 'hit', ...pass };
  }

  const usedSet = new Set(prompt.usedCanonicals);
  const res = matchPufferGuess(cleanDisplay, allAnswers, usedSet, state.rules.strictSpelling);

  if (res.status === 'duplicate' && res.entry) {
    state.lastActivityMs = nowMs;
    return { kind: 'duplicate', word: res.entry.text };
  }

  if (res.status === 'hit' && res.entry) {
    const pass = completeClassicSuccessPass(
      state,
      player,
      prompt,
      res.canonical,
      res.entry.text,
      res.entry.tier,
      res.matchKind === 'fuzzy',
      false,
      res.entry.note,
      nowMs,
      rng
    );
    return { kind: 'hit', ...pass };
  }

  // Classic Miss
  let disputeAdded = false;
  if (
    !state.isPublicMatch &&
    state.rules.customJudgeMode === 'host_or_vote' &&
    isValidOpenWord(norm, cleanDisplay, false)
  ) {
    const dispute: PendingDispute = {
      turnSeq: state.turnSeq,
      playerId: player.id,
      playerName: player.name,
      playerIds: [player.id],
      rawWord: cleanDisplay.slice(0, 42),
      normalizedWord: norm,
      votes: [],
    };
    state.pendingDispute = dispute;
    state.pendingDisputes = [dispute];
    disputeAdded = true;

    // One-time +3.5s judge cushion per turnSeq so the Host has time to tap Accept Anyway
    if (state.disputeCushionTurnSeq !== state.turnSeq && state.fuse) {
      state.fuse.explodeAtMs = Math.max(state.fuse.explodeAtMs, nowMs + 3_500);
      state.disputeCushionTurnSeq = state.turnSeq;
      state.dangerStage = computeDangerStage(state.fuse, nowMs);
    }
  }
  state.lastActivityMs = nowMs;
  return { kind: 'miss', word: cleanDisplay, disputeAdded };
}

export interface OverrideOutcome {
  accepted: boolean;
  voted: boolean;
  voteCount: number;
  neededVotes: number;
  item?: PlayedWordItem;
  normalizedWord?: string;
  rawWord?: string;
  squadClear?: boolean;
  retroactiveSave?: boolean;
}

export function applyHostOverride(
  state: PufferRoomState,
  actorId: string,
  turnSeq: number,
  nowMs: number,
  rng: () => number = Math.random,
  targetNormWord?: string
): OverrideOutcome {
  if (state.isPublicMatch || state.rules.customJudgeMode === 'strict_list') {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }
  const canRecapRescue = state.rules.gameStyle === 'blitz' && state.phase === 'exploding';
  if (state.phase !== 'turn' && !canRecapRescue) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }
  const list = state.pendingDisputes.length > 0
    ? state.pendingDisputes
    : state.pendingDispute
      ? [state.pendingDispute]
      : [];
  if (list.length === 0) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }
  const dispute = targetNormWord
    ? list.find((d) => d.normalizedWord === targetNormWord)
    : list[0];
  if (!dispute) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }
  if (dispute.turnSeq !== turnSeq || state.turnSeq !== turnSeq) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }

  const targetIds = dispute.playerIds?.length ? dispute.playerIds : [dispute.playerId];
  const connectedOtherHumans = state.players.filter(
    (p) => !p.isBot && p.connected && !targetIds.includes(p.id)
  );
  const neededVotes = Math.max(1, Math.min(3, Math.ceil(connectedOtherHumans.length / 3)));
  const isHost = actorId === state.hostId;

  if (!isHost) {
    if (targetIds.includes(actorId) || !connectedOtherHumans.some((p) => p.id === actorId)) {
      return { accepted: false, voted: false, voteCount: dispute.votes.length, neededVotes };
    }
    if (!dispute.votes.includes(actorId)) {
      dispute.votes.push(actorId);
    }
    if (dispute.votes.length < neededVotes) {
      return {
        accepted: false,
        voted: true,
        voteCount: dispute.votes.length,
        neededVotes,
      };
    }
  }

  const prompt = state.prompts[state.currentPromptIdx];
  const canon = dispute.normalizedWord;
  const exists = getAllPromptAnswers(prompt).some((a) => normalizeGuess(a.text, true) === canon);
  if (!exists) {
    prompt.dynamicAnswers.push({ text: dispute.rawWord, tier: 'schooler' });
  }
  const rawWord = dispute.rawWord;

  // Remove dispute from queues
  state.pendingDisputes = state.pendingDisputes.filter((d) => d.normalizedWord !== canon);
  state.pendingDispute = state.pendingDisputes[0] || null;

  if (state.rules.gameStyle === 'blitz') {
    let firstItem: PlayedWordItem | undefined;
    let anyRetroactive = false;
    let anySquadClear = false;

    for (const pid of targetIds) {
      const p = state.players.find((pl) => pl.id === pid);
      if (!p) continue;
      if (canRecapRescue) {
        // Refund -1 heart from this wave's explosion if they took damage
        const victimRec = state.lastExplosion?.victims?.find((v) => v.id === pid);
        if (victimRec) {
          p.hearts = Math.min(state.rules.maxHearts, p.hearts + 1);
          p.alive = true;
          p.eliminatedAtMs = null;
          p.explosionsTaken = Math.max(0, p.explosionsTaken - 1);
          anyRetroactive = true;
          if (state.lastExplosion?.victims) {
            state.lastExplosion.victims = state.lastExplosion.victims.filter((v) => v.id !== pid);
          }
        }
      }
      if (!p.alive || p.safeThisRound) continue;
      const hit = completeBlitzHit(
        state,
        p,
        prompt,
        canon,
        rawWord,
        'schooler',
        false,
        true,
        false,
        undefined,
        nowMs
      );
      if (!firstItem) firstItem = hit.item;
      if (hit.squadClear) anySquadClear = true;
    }

    return {
      accepted: true,
      voted: true,
      voteCount: Math.max(neededVotes, dispute.votes.length),
      neededVotes,
      item: firstItem,
      normalizedWord: canon,
      rawWord,
      squadClear: anySquadClear,
      retroactiveSave: anyRetroactive,
    };
  }

  // Classic single-player override
  const activePlayer = state.players.find((p) => p.id === dispute.playerId && p.alive);
  if (!activePlayer) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes };
  }
  const pass = completeClassicSuccessPass(
    state,
    activePlayer,
    prompt,
    canon,
    rawWord,
    'schooler',
    false,
    true,
    undefined,
    nowMs,
    rng
  );
  return {
    accepted: true,
    voted: true,
    voteCount: Math.max(neededVotes, dispute.votes.length),
    neededVotes,
    item: pass.item,
    normalizedWord: canon,
    rawWord,
  };
}

export function vetoPlayedWord(
  state: PufferRoomState,
  actorId: string,
  seq: number
): { vetoed: boolean; playerId?: string } {
  if (actorId !== state.hostId || state.rules.gameStyle !== 'blitz' || state.phase !== 'turn') {
    return { vetoed: false };
  }
  const itemIdx = state.playedWords.findIndex((w) => w.seq === seq && w.waveSeq === state.turnSeq);
  if (itemIdx === -1) return { vetoed: false };
  const [removed] = state.playedWords.splice(itemIdx, 1);
  const target = state.players.find((p) => p.id === removed.playerId);
  if (target) {
    target.safeThisRound = false;
    target.roundWordsCount = Math.max(0, (target.roundWordsCount || 1) - 1);
    target.wordsPlayed = Math.max(0, target.wordsPlayed - 1);
  }
  return { vetoed: true, playerId: removed.playerId };
}

export function buildMatchSummary(state: PufferRoomState, nowMs: number): PufferMatchSummary {
  const contenders = state.players.filter((p) => !p.spectator);
  const pool = contenders.length > 0 ? contenders : state.players;

  const sorted = [...pool].sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (b.hearts !== a.hearts) return b.hearts - a.hearts;
    const aElim = a.eliminatedAtMs || 0;
    const bElim = b.eliminatedAtMs || 0;
    if (bElim !== aElim) return bElim - aElim;
    if (b.wordsPlayed !== a.wordsPlayed) return b.wordsPlayed - a.wordsPlayed;
    const aTier = a.bestTier ? TIER_ORDER.indexOf(a.bestTier) : -1;
    const bTier = b.bestTier ? TIER_ORDER.indexOf(b.bestTier) : -1;
    if (bTier !== aTier) return bTier - aTier;
    if (b.extraHeartsEarned !== a.extraHeartsEarned) return b.extraHeartsEarned - a.extraHeartsEarned;
    if (a.isBot !== b.isBot) return a.isBot ? 1 : -1;
    return 0;
  });

  const winner = sorted[0] || null;
  const casualty = [...pool].sort(
    (a, b) =>
      b.explosionsTaken - a.explosionsTaken ||
      (a.eliminatedAtMs || Infinity) - (b.eliminatedAtMs || Infinity)
  )[0];

  let clutchPlayerName = winner?.name || 'Diver';
  let clutchWord = '';
  let clutchTier: RarityTier | null = null;
  for (const w of state.playedWords) {
    if (isBetterTier(w.tier, clutchTier)) {
      clutchTier = w.tier;
      clutchWord = w.word;
      clutchPlayerName = w.playerName;
    }
  }

  return {
    winnerId: winner?.id || null,
    winnerName: winner?.name || 'Survivor',
    biggestCasualtyName: casualty?.name || 'Victim',
    biggestCasualtyHits: casualty?.explosionsTaken || 0,
    clutchPlayerName,
    clutchWord,
    clutchTier,
    longestRally: state.longestRally,
    totalWordsPlayed: state.totalWordsPlayed,
    durationSec: state.matchStartedAtMs > 0 ? Math.max(1, Math.round((nowMs - state.matchStartedAtMs) / 1000)) : 0,
  };
}

export function resolveFuseExplosion(
  state: PufferRoomState,
  nowMs: number,
  endIfNoAliveHumans = false
): PufferExplosionSummary | null {
  if (state.phase !== 'turn') return null;

  const prompt = state.prompts[state.currentPromptIdx];
  const promptText = prompt?.prompt || 'Category Round';
  const usedSet = new Set(prompt?.usedCanonicals || []);
  const missedGems: Array<{ text: string; tier: RarityTier }> = [];
  if (prompt) {
    for (const preferredTier of ['krillion', 'deep_cut', 'rare'] as RarityTier[]) {
      for (const entry of getAllPromptAnswers(prompt)) {
        if (missedGems.length >= 3) break;
        if (entry.tier !== preferredTier) continue;
        const canon = normalizeGuess(entry.text, true);
        if (canon && !usedSet.has(canon)) {
          missedGems.push({ text: entry.text, tier: entry.tier });
        }
      }
    }
  }

  // Blitz Simultaneous Multi-Victim Wave Explosion
  if (state.rules.gameStyle === 'blitz') {
    const aliveBefore = state.players.filter((p) => p.alive && !p.spectator);
    const unsafed = aliveBefore.filter((p) => !p.safeThisRound);
    const allMissed = unsafed.length === aliveBefore.length;

    // 1-time Sudden-Death Overtime reprieve if >=2 finalists ALL miss on their final heart simultaneously
    const wouldWipeOutAll =
      aliveBefore.length >= 2 &&
      allMissed &&
      aliveBefore.every((p) => p.hearts <= 1);
    const hasConnectedHuman = state.players.some((p) => !p.isBot && p.connected);

    if (wouldWipeOutAll && !state.overtimeUsed && hasConnectedHuman) {
      state.overtimeUsed = true;
      state.suddenDeathActive = true;
      for (const p of aliveBefore) {
        p.hearts = 1;
        p.heartCharge = 0;
        p.explosionsTaken += 1;
      }
      const rotatedPrompt = rotatePromptIfNeeded(state, 'explosion');
      state.lastExplosion = {
        victimId: aliveBefore[0].id,
        victimName: 'DOUBLE KO — OVERTIME!',
        victims: aliveBefore.map((p) => ({
          id: p.id,
          name: p.name,
          heartsRemaining: 1,
          eliminated: false,
        })),
        squadClear: false,
        prompt: promptText,
        heartsRemaining: 1,
        eliminated: false,
        missedGems,
        rotatedPrompt,
      };
      state.pendingDispute = null;
      state.pendingDisputes = [];
      state.botPlan = null;
      state.botPlans = [];
      state.fuse = null;
      state.dangerStage = 'exploded';
      state.phase = 'exploding';
      state.explodingEndsAtMs = nowMs + 2_200;
      state.lastActivityMs = nowMs;
      return state.lastExplosion;
    }

    const victims: PufferExplosionVictim[] = [];
    for (const v of unsafed) {
      v.hearts = Math.max(0, v.hearts - 1);
      v.heartCharge = 0;
      v.explosionsTaken += 1;
      const elim = v.hearts <= 0;
      if (elim) {
        v.alive = false;
        v.eliminatedAtMs = nowMs;
      }
      victims.push({
        id: v.id,
        name: v.name,
        heartsRemaining: v.hearts,
        eliminated: elim,
      });
    }

    const rotatedPrompt = rotatePromptIfNeeded(state, 'explosion');
    const aliveAfter = state.players.filter((p) => p.alive && !p.spectator);
    const aliveHumansAfter = aliveAfter.filter((p) => !p.isBot);

    const firstVictim = victims[0];
    const victimLabel =
      victims.length === 0
        ? 'EVERYONE SURVIVED!'
        : victims.length === 1
          ? firstVictim.name
          : victims.length === 2
            ? `${victims[0].name} & ${victims[1].name}`
            : `${victims[0].name} +${victims.length - 1} others`;

    const summaryInfo: PufferExplosionSummary = {
      victimId: firstVictim?.id || '',
      victimName: victimLabel,
      victims,
      squadClear: false,
      prompt: promptText,
      heartsRemaining: firstVictim?.heartsRemaining ?? 1,
      eliminated: Boolean(firstVictim?.eliminated),
      missedGems,
      rotatedPrompt,
    };

    state.lastExplosion = summaryInfo;
    state.botPlan = null;
    state.botPlans = [];
    state.fuse = null;
    state.dangerStage = 'exploded';
    state.lastActivityMs = nowMs;

    if (aliveAfter.length <= 1 || (endIfNoAliveHumans && aliveHumansAfter.length === 0)) {
      state.phase = 'finished';
      state.explodingEndsAtMs = nowMs;
      state.pendingDispute = null;
      state.pendingDisputes = [];
      state.summary = buildMatchSummary(state, nowMs);
    } else {
      // Keep pendingDisputes clickable during the 2.2s exploding recap window for batch rescue!
      state.phase = 'exploding';
      state.explodingEndsAtMs = nowMs + 2_200;
    }
    return summaryInfo;
  }

  // Classic Single-Victim Explosion
  const victim =
    state.players.find((p) => p.id === state.turnPlayerId && !p.spectator) ||
    state.players.find((p) => p.alive && !p.spectator);
  if (!victim) return null;

  victim.hearts = Math.max(0, victim.hearts - 1);
  victim.heartCharge = 0;
  victim.explosionsTaken += 1;
  const eliminated = victim.hearts <= 0;
  if (eliminated) {
    victim.alive = false;
    victim.eliminatedAtMs = nowMs;
  }

  const rotatedPrompt = rotatePromptIfNeeded(state, 'explosion');
  const nextAlive = findNextAlivePlayer(state, victim.id);
  const alivePlayers = state.players.filter((p) => p.alive && !p.spectator);
  const aliveHumans = alivePlayers.filter((p) => !p.isBot);

  const summaryInfo: PufferExplosionSummary = {
    victimId: victim.id,
    victimName: victim.name,
    victims: [
      {
        id: victim.id,
        name: victim.name,
        heartsRemaining: victim.hearts,
        eliminated,
      },
    ],
    squadClear: false,
    prompt: promptText,
    heartsRemaining: victim.hearts,
    eliminated,
    missedGems,
    rotatedPrompt,
  };

  state.lastExplosion = summaryInfo;
  state.pendingDispute = null;
  state.pendingDisputes = [];
  state.botPlan = null;
  state.botPlans = [];
  state.fuse = null;
  state.dangerStage = 'exploded';
  state.turnPlayerId = nextAlive.id;
  state.lastActivityMs = nowMs;

  if (alivePlayers.length <= 1 || (endIfNoAliveHumans && aliveHumans.length === 0)) {
    state.phase = 'finished';
    state.explodingEndsAtMs = nowMs;
    state.summary = buildMatchSummary(state, nowMs);
  } else {
    state.phase = 'exploding';
    state.explodingEndsAtMs = nowMs + 2_200;
  }

  return summaryInfo;
}

export function advanceAfterExplosion(
  state: PufferRoomState,
  nowMs: number,
  rng: () => number = Math.random,
  endIfNoAliveHumans = false
): boolean {
  if (state.phase !== 'exploding') return false;
  const alive = state.players.filter((p) => p.alive && !p.spectator);
  const aliveHumans = alive.filter((p) => !p.isBot);
  if (alive.length <= 1 || (endIfNoAliveHumans && aliveHumans.length === 0)) {
    state.phase = 'finished';
    state.pendingDispute = null;
    state.pendingDisputes = [];
    state.summary = buildMatchSummary(state, nowMs);
    return true;
  }

  if (
    !state.suddenDeathActive &&
    state.rules.suddenDeathSec > 0 &&
    state.matchStartedAtMs > 0 &&
    nowMs - state.matchStartedAtMs >= state.rules.suddenDeathSec * 1000
  ) {
    state.suddenDeathActive = true;
  }

  state.phase = 'turn';
  if (state.rules.gameStyle === 'classic') {
    state.rallyCount = 0;
  }
  state.turnSeq += 1;
  state.dangerStage = 'calm';
  state.pendingDispute = null;
  state.pendingDisputes = [];
  clearPerWavePlayerFlags(state);

  const curPrompt = state.prompts[state.currentPromptIdx];
  state.waveClaimMode = curPrompt ? computeWaveClaimMode(state, curPrompt) : 'shared_unique';
  state.fuse = createWaveFuseForState(state, nowMs, rng);

  if (state.rules.gameStyle === 'blitz') {
    state.botPlan = null;
    state.botPlans = planBlitzBots(state, nowMs, rng);
  } else {
    state.botPlans = [];
    const active = state.players.find((p) => p.id === state.turnPlayerId && p.alive && !p.spectator) || alive[0];
    state.turnPlayerId = active.id;
    state.botPlan = active.isBot ? planBotTurn(state, active, nowMs, rng) : null;
  }
  state.lastActivityMs = nowMs;
  return true;
}

const BOT_TIER_WEIGHTS: Record<BotPersonality, Record<RarityTier, number>> = {
  chill: { plankton: 6, too_clever: 5, schooler: 4, rare: 1, deep_cut: 0.4, krillion: 0.1 },
  varsity: { plankton: 2, too_clever: 3, schooler: 6, rare: 4, deep_cut: 2, krillion: 0.6 },
  shark: { plankton: 1, too_clever: 1.5, schooler: 3, rare: 5, deep_cut: 4, krillion: 2.5 },
};

const BLITZ_BOT_WEIGHTS: Record<BotPersonality, Record<RarityTier, number>> = {
  chill: { plankton: 1.5, too_clever: 4, schooler: 5, rare: 1.2, deep_cut: 0.4, krillion: 0.1 },
  varsity: { plankton: 0.5, too_clever: 2, schooler: 6, rare: 4, deep_cut: 1.8, krillion: 0.4 },
  shark: { plankton: 0.25, too_clever: 1, schooler: 3.5, rare: 5, deep_cut: 4, krillion: 2 },
};

function pickBotTargetWord(
  state: PufferRoomState,
  bot: PufferPlayer,
  rng: () => number,
  blitzMode = false,
  reservedCanonicals?: Set<string>
): string | null {
  const prompt = state.prompts[state.currentPromptIdx];
  if (!prompt) return null;
  const all = getAllPromptAnswers(prompt);
  if (all.length === 0 || prompt.openJudge || state.waveClaimMode === 'trust_open') {
    return null;
  }

  const used = new Set(prompt.usedCanonicals);
  let unused = all.filter((a) => {
    const canon = normalizeGuess(a.text, true);
    return canon && !used.has(canon) && (!reservedCanonicals || !reservedCanonicals.has(canon));
  });

  if (unused.length === 0) {
    if (state.waveClaimMode === 'independent_blind') {
      unused = all;
    } else if (!state.isCustomDeck) {
      prompt.usedCanonicals = [];
      unused = all;
    } else {
      // Respect custom quiz exhaustion (do not wipe custom used words)
      return null;
    }
  }

  const aliveHumans = state.players.filter((p) => !p.isBot && p.alive && !p.spectator).length;
  const isSmallCustom = all.length <= 8 && aliveHumans >= 1;
  const style: BotPersonality = isSmallCustom ? 'chill' : bot.botStyle || 'varsity';
  const weights = blitzMode ? BLITZ_BOT_WEIGHTS[style] : BOT_TIER_WEIGHTS[style];

  let totalW = 0;
  for (const item of unused) {
    totalW += weights[item.tier] || 1;
  }
  let pickRoll = rng() * Math.max(1, totalW);
  let chosen = unused[0];
  for (const item of unused) {
    pickRoll -= weights[item.tier] || 1;
    if (pickRoll <= 0) {
      chosen = item;
      break;
    }
  }
  if (reservedCanonicals && chosen) {
    const c = normalizeGuess(chosen.text, true);
    if (c) reservedCanonicals.add(c);
  }
  return chosen?.text || null;
}

export function planBotTurn(
  state: PufferRoomState,
  bot: PufferPlayer,
  nowMs: number,
  rng: () => number = Math.random
): BotTurnPlan {
  const targetWord = pickBotTargetWord(state, bot, rng, false);
  const prompt = state.prompts[state.currentPromptIdx];
  const all = prompt ? getAllPromptAnswers(prompt) : [];
  const aliveHumans = state.players.filter((p) => !p.isBot && p.alive && !p.spectator).length;
  const isSmallCustom = all.length <= 8 && aliveHumans >= 1;

  if (!targetWord) {
    // Open judge or exhausted custom list -> bot stalls gracefully beyond fuse
    const stallMs = (state.fuse?.explodeAtMs || nowMs + 15_000) + 5_000;
    return {
      botId: bot.id,
      turnSeq: state.turnSeq,
      targetWord: '',
      previewStages: [],
      dispatchedPreviewIdx: 0,
      submitAtMs: stallMs,
    };
  }

  const style: BotPersonality = bot.botStyle || 'varsity';
  const extraDelay = isSmallCustom ? 900 : 0;
  const thinkMs =
    extraDelay +
    (style === 'chill'
      ? Math.round(1_350 + rng() * 1_150)
      : style === 'shark'
        ? Math.round(620 + rng() * 680)
        : Math.round(850 + rng() * 820));

  const msPerChar =
    style === 'chill'
      ? 120 + rng() * 55
      : style === 'shark'
        ? 62 + rng() * 35
        : 85 + rng() * 42;

  const typingMs = Math.max(950, Math.round(targetWord.length * msPerChar));
  const submitAtMs = nowMs + thinkMs + typingMs;

  const c1 = Math.max(1, Math.floor(targetWord.length * 0.3));
  const c2 = Math.max(c1 + 1, Math.floor(targetWord.length * 0.65));
  const c3 = Math.max(c2, targetWord.length - 1);

  const previewStages: Array<{ atMs: number; text: string }> = [
    { atMs: nowMs + thinkMs, text: targetWord.slice(0, c1) },
    { atMs: nowMs + thinkMs + Math.round(typingMs * 0.42), text: targetWord.slice(0, c2) },
    { atMs: nowMs + thinkMs + Math.round(typingMs * 0.78), text: targetWord.slice(0, c3) },
  ];

  return {
    botId: bot.id,
    turnSeq: state.turnSeq,
    targetWord,
    previewStages,
    dispatchedPreviewIdx: 0,
    submitAtMs,
  };
}

export function planBlitzBots(
  state: PufferRoomState,
  nowMs: number,
  rng: () => number = Math.random
): BotTurnPlan[] {
  if (state.waveClaimMode === 'trust_open') return [];
  const aliveBots = state.players.filter((p) => p.isBot && p.alive && !p.spectator && !p.safeThisRound);
  if (aliveBots.length === 0) return [];

  const fuse = state.fuse;
  const waveDur = fuse ? Math.max(8_000, fuse.explodeAtMs - nowMs) : 15_000;
  const waveIndex = Math.max(0, (state.turnSeq || 1) - 1);
  const reserved = new Set<string>();
  const plans: BotTurnPlan[] = [];

  for (const bot of aliveBots) {
    const word = pickBotTargetWord(state, bot, rng, true, state.waveClaimMode === 'shared_unique' ? reserved : undefined);
    if (!word) continue;

    const style: BotPersonality = bot.botStyle || 'varsity';
    const missProb =
      style === 'shark'
        ? Math.min(0.30, 0.15 + waveIndex * 0.03)
        : Math.min(0.45, 0.25 + waveIndex * 0.05);

    const willMiss = rng() < missProb;
    const frac = willMiss
      ? 1.05 + rng() * 0.15
      : style === 'shark'
        ? 0.42 + rng() * 0.22
        : style === 'varsity'
          ? 0.55 + rng() * 0.28
          : 0.65 + rng() * 0.26;
    // Cluster into ~2 DO wakeups so DO alarm usage stays low
    const rawOffset = Math.max(3_600, Math.round(waveDur * frac));
    const bucketOffset = frac > 1.0 ? waveDur + 2_500 : Math.round(rawOffset / 1_500) * 1_500;
    plans.push({
      botId: bot.id,
      turnSeq: state.turnSeq,
      targetWord: word,
      previewStages: [],
      dispatchedPreviewIdx: 0,
      submitAtMs: nowMs + bucketOffset,
    });
  }

  return plans.sort((a, b) => a.submitAtMs - b.submitAtMs);
}

export function toPublicRoomSnapshot(state: PufferRoomState): PublicPufferSnapshot {
  const prompt = state.prompts[state.currentPromptIdx] || {
    id: 'default',
    prompt: 'Name a Country',
    badge: 'Puffer Party',
    answers: [],
    usedCanonicals: [],
    dynamicAnswers: [],
  };
  const totalAnswers = getAllPromptAnswers(prompt).length;
  const remainingAnswers = countRemainingAnswers(prompt);
  const hideBlindWords =
    state.phase === 'turn' && state.rules.gameStyle === 'blitz' && state.waveClaimMode === 'independent_blind';

  const alivePlayers = state.players.filter((p) => p.alive && !p.spectator);
  const safeCount = alivePlayers.filter((p) => p.safeThisRound).length;

  const recentWords = state.playedWords.slice(-12).map((w) => {
    if (hideBlindWords && w.waveSeq === state.turnSeq) {
      return {
        ...w,
        word: '🔒 LOCKED',
        note: undefined,
      };
    }
    return { ...w };
  });

  const publicPlayers: PufferPlayer[] = state.players.map((p) => {
    const hidePlayerBest = hideBlindWords && p.bestWordWaveSeq === state.turnSeq;
    return {
      id: p.id,
      name: p.name,
      buddy: sanitizePufferBuddy(p.buddy, p.id),
      isBot: p.isBot,
      ...(p.botStyle ? { botStyle: p.botStyle } : {}),
      ...(p.replaceableBot ? { replaceableBot: true } : {}),
      ...(p.spectator ? { spectator: true } : {}),
      connected: p.connected,
      disconnectedAtMs: p.disconnectedAtMs,
      hearts: p.hearts,
      heartCharge: p.heartCharge,
      alive: p.alive,
      eliminatedAtMs: p.eliminatedAtMs,
      wordsPlayed: p.wordsPlayed,
      explosionsTaken: p.explosionsTaken,
      extraHeartsEarned: p.extraHeartsEarned,
      bestTier: p.bestTier,
      bestWord: hidePlayerBest ? '🔒 LOCKED' : p.bestWord,
      safeThisRound: Boolean(p.safeThisRound),
      roundWordsCount: p.roundWordsCount || 0,
    };
  });

  return {
    code: state.code,
    title: state.title,
    customDiveCode: state.customDiveCode,
    isCustomDeck: state.isCustomDeck,
    isPublicMatch: state.isPublicMatch,
    isMatchmade: state.isMatchmade,
    queueKey: state.queueKey,
    packIds: [...state.packIds],
    hostId: state.hostId,
    phase: state.phase,
    rules: { ...state.rules },
    players: publicPlayers,
    currentPrompt: {
      id: prompt.id,
      prompt: prompt.prompt,
      badge: prompt.badge,
      index: state.currentPromptIdx,
      totalPrompts: state.prompts.length,
      totalAnswers,
      remainingAnswers,
      openJudge: Boolean(prompt.openJudge) || totalAnswers === 0,
      ...(prompt.authorName ? { authorName: prompt.authorName } : {}),
    },
    lobbyPrompts: state.prompts.map((pr) => ({
      id: pr.id,
      prompt: pr.prompt,
      badge: pr.badge,
      totalAnswers: getAllPromptAnswers(pr).length,
      openJudge: Boolean(pr.openJudge) || getAllPromptAnswers(pr).length === 0,
      ...(pr.authorName ? { authorName: pr.authorName } : {}),
    })),
    turnPlayerId: state.turnPlayerId,
    turnSeq: state.turnSeq,
    rallyCount: state.rallyCount,
    longestRally: state.longestRally,
    totalWordsPlayed: state.totalWordsPlayed,
    recentWords,
    countdownEndsAtMs: state.countdownEndsAtMs,
    explodingEndsAtMs: state.explodingEndsAtMs,
    autoStartAtMs: state.autoStartAtMs,
    autoRematchAtMs: state.autoRematchAtMs,
    // Security rule: NEVER expose fuse timestamp in classic hidden-fuse mode; only expose round clock in simultaneous Blitz mode
    roundEndsAtMs: state.rules.gameStyle === 'blitz' && state.fuse ? state.fuse.explodeAtMs : 0,
    suddenDeathActive: state.suddenDeathActive,
    dangerStage: state.dangerStage,
    waveClaimMode: state.waveClaimMode,
    safeCount,
    aliveCount: alivePlayers.length,
    pendingDispute: state.pendingDispute ? { ...state.pendingDispute, votes: [...state.pendingDispute.votes] } : null,
    pendingDisputes: state.pendingDisputes.map((d) => ({
      ...d,
      votes: [...d.votes],
      ...(d.playerIds ? { playerIds: [...d.playerIds] } : {}),
    })),
    lastExplosion: state.lastExplosion
      ? {
          ...state.lastExplosion,
          missedGems: [...state.lastExplosion.missedGems],
          ...(state.lastExplosion.victims ? { victims: [...state.lastExplosion.victims] } : {}),
        }
      : null,
    summary: state.summary ? { ...state.summary } : null,
  };
}

/**
 * Computes the next Durable Object alarm timestamp (ms) while guaranteeing a past idle
 * deadline never causes a 40ms spin loop.
 */
export function computeNextPufferAlarmMs(
  room: PufferRoomState,
  activeSockets: number,
  nowMs: number,
  opts?: {
    disconnectGraceMs?: number;
    idleCleanupMs?: number;
    idleSocketCloseMs?: number;
  }
): number | null {
  const disconnectGraceMs = opts?.disconnectGraceMs ?? 15_000;
  const idleCleanupMs = opts?.idleCleanupMs ?? 10 * 60_000;
  const idleSocketCloseMs = opts?.idleSocketCloseMs ?? idleCleanupMs * 2;
  const candidates: number[] = [];

  if (room.phase === 'lobby' && room.autoStartAtMs > 0) {
    candidates.push(room.autoStartAtMs);
  } else if (room.phase === 'countdown' && room.countdownEndsAtMs > 0) {
    candidates.push(room.countdownEndsAtMs);
  } else if (room.phase === 'exploding' && room.explodingEndsAtMs > 0) {
    candidates.push(room.explodingEndsAtMs);
  } else if (room.phase === 'finished' && room.autoRematchAtMs > 0) {
    candidates.push(room.autoRematchAtMs);
  } else if (room.phase === 'turn' && room.fuse) {
    candidates.push(room.fuse.explodeAtMs);
    if (room.rules.gameStyle === 'classic') {
      if (nowMs < room.fuse.swellingAtMs) candidates.push(room.fuse.swellingAtMs);
      if (nowMs < room.fuse.criticalAtMs) candidates.push(room.fuse.criticalAtMs);
      if (room.botPlan && room.botPlan.turnSeq === room.turnSeq && nowMs < room.botPlan.submitAtMs) {
        candidates.push(room.botPlan.submitAtMs);
      }
    } else if (room.botPlans.length > 0) {
      for (const plan of room.botPlans) {
        if (plan.turnSeq === room.turnSeq && nowMs < plan.submitAtMs && plan.submitAtMs < room.fuse.explodeAtMs) {
          candidates.push(plan.submitAtMs);
        }
      }
    }
  }

  for (const p of room.players) {
    if (p.isBot || p.connected || p.disconnectedAtMs === null) continue;
    const deadline = p.disconnectedAtMs + disconnectGraceMs;
    if (deadline > nowMs) {
      candidates.push(deadline);
    }
  }

  const idleDeadline = room.lastActivityMs + (activeSockets === 0 ? idleCleanupMs : idleSocketCloseMs);
  candidates.push(idleDeadline <= nowMs ? nowMs + disconnectGraceMs : idleDeadline);

  if (candidates.length === 0) return null;
  const earliest = Math.min(...candidates);
  return Number.isFinite(earliest) ? Math.max(nowMs + 40, earliest) : null;
}

export interface RingSeatLayout {
  id: string;
  x: number;
  y: number;
  faceLeft: boolean;
  scale: number;
  zIndex: number;
  overflow: boolean;
}

export interface RingLayoutResult {
  seats: RingSeatLayout[];
  centerX: number;
  centerY: number;
  rx: number;
  ry: number;
  crowded: boolean;
  tight: boolean;
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Computes 360-degree elliptical coral-perch placement inside the safe reef clearing,
 * avoiding top prompt cards, bottom input dock, and desktop right sidebar.
 * Places up to 10 seats in the primary amphitheater oval and flags overflow seats cleanly.
 */
export function computeRingLayout(
  seatIds: string[],
  width: number,
  height: number,
  opts: {
    hasRightSidebar: boolean;
    kbOpen: boolean;
    isLobby: boolean;
  }
): RingLayoutResult {
  const safeWTotal = Math.max(320, width);
  const safeHTotal = opts.kbOpen ? Math.max(240, height) : Math.max(380, height);
  const isDesktop = safeWTotal >= 1100;

  const leftPad = isDesktop ? 64 : 44;
  const rightPad = opts.hasRightSidebar && isDesktop ? 286 : isDesktop ? 64 : 44;
  const topPad = opts.kbOpen
    ? safeHTotal <= 360
      ? 80
      : 94
    : opts.isLobby
      ? isDesktop
        ? 188
        : 164
      : isDesktop
        ? 214
        : 204;
  const bottomPad = opts.kbOpen
    ? safeHTotal <= 360
      ? 58
      : 66
    : opts.isLobby
      ? isDesktop
        ? 142
        : 130
      : isDesktop
        ? 138
        : 122;

  const availW = Math.max(210, safeWTotal - leftPad - rightPad);
  const availH = opts.kbOpen
    ? Math.max(84, safeHTotal - topPad - bottomPad)
    : Math.max(160, safeHTotal - topPad - bottomPad);
  const centerX = leftPad + availW * 0.5;
  const centerY = topPad + availH * 0.5;

  const rx = clampNum(availW * 0.41, 92, isDesktop ? 410 : 210);
  const ry = opts.kbOpen
    ? clampNum(availH * 0.36, 32, 118)
    : clampNum(availH * 0.39, 72, isDesktop ? 210 : 170);

  const ringCount = Math.min(seatIds.length, 10);
  const crowded = ringCount >= 7 || (!isDesktop && ringCount >= 6);
  const tight = !isDesktop && ringCount >= 5;
  let seatScale = ringCount >= 9 ? 0.86 : ringCount >= 7 ? 0.92 : 1;
  if (opts.kbOpen) {
    seatScale = Math.min(seatScale, safeHTotal <= 360 ? 0.72 : 0.82);
  }

  // Offset start angles so no seat sits directly dead-top (270deg) beneath the floating .ds-card prompt box
  const startAngle =
    ringCount === 2
      ? Math.PI * 0.94
      : ringCount === 3
        ? Math.PI * 0.78
        : ringCount === 4
          ? Math.PI * 0.75
          : ringCount === 5
            ? Math.PI * 0.72
            : ringCount === 6
              ? (Math.PI * 2) / 3
              : Math.PI * 0.72;

  const seats: RingSeatLayout[] = seatIds.map((id, i) => {
    if (i >= 10) {
      return {
        id,
        x: centerX,
        y: centerY,
        faceLeft: false,
        scale: seatScale,
        zIndex: 10,
        overflow: true,
      };
    }

    const frac = ringCount <= 1 ? 0 : i / ringCount;
    const ang = startAngle + frac * Math.PI * 2;
    const x = Math.round(centerX + Math.cos(ang) * rx);
    const y = Math.round(centerY + Math.sin(ang) * ry);
    const faceLeft = x > centerX + 8;

    return {
      id,
      x,
      y,
      faceLeft,
      scale: seatScale,
      zIndex: Math.max(10, Math.round(y)),
      overflow: false,
    };
  });

  return { seats, centerX, centerY, rx, ry, crowded, tight };
}

// ============================================================================
// WebSocket Auto-Reconnect, Sharded Matchmaking & DO Rate-Limit Helpers
// ============================================================================

export const WS_RECONNECT_DELAYS_MS = [500, 1000, 1800, 3000, 4500, 6000] as const;

/**
 * Returns true for WebSocket close codes that should NOT auto-reconnect
 * (intentional clean close, superseded tab session, host kick, or room idle TTL).
 */
export function isTerminalWsCloseCode(code: number): boolean {
  return code === 1000 || code === 4001 || code === 4002 || code === 4003;
}

/**
 * Returns the backoff delay in milliseconds for a 0-based reconnect attempt index,
 * or null once automatic retries are exhausted. First 5 delays total 10.8s (< 15s grace TTL).
 */
export function computeWsReconnectDelayMs(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt >= WS_RECONNECT_DELAYS_MS.length) {
    return null;
  }
  return WS_RECONNECT_DELAYS_MS[attempt];
}

/**
 * Canonicalizes a matchmaking queue key so public/dive Blitz & Classic shards use deterministic names.
 */
export function normalizeMatchmakerQueueKey(input: {
  scope?: 'public' | 'dive';
  gameStyle?: 'classic' | 'blitz';
  diveCode?: string | null;
  queueKey?: string | null;
}): string {
  const rawQueue = typeof input.queueKey === 'string' ? input.queueKey.trim().toLowerCase() : '';
  if (/^(?:public:(?:blitz|classic)|dive:(?!__)[a-z0-9_-]{4,16}:(?:blitz|classic))$/.test(rawQueue)) {
    return rawQueue;
  }
  const style: PufferGameStyle = input.gameStyle === 'classic' ? 'classic' : 'blitz';
  const cleanDive = String(input.diveCode || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  if (input.scope === 'dive' && cleanDive.length >= 4 && cleanDive.length <= 16 && !cleanDive.startsWith('__')) {
    return `dive:${cleanDive}:${style}`;
  }
  return `public:${style}`;
}

/** Maps a canonical queueKey to its dedicated sharded Durable Object coordinator name. */
export function getMatchmakerCoordinatorName(queueKey: string): string {
  return `__mm_v2__:${normalizeMatchmakerQueueKey({ queueKey })}`;
}

/**
 * Returns true if a room code / identifier looks like a reserved internal Durable Object name
 * (coordinator or rate-limit shard) that must never be reachable from public room routes.
 */
export function isReservedInternalDoName(code: string): boolean {
  const trimmed = String(code || '').trim();
  return trimmed.startsWith('__') || trimmed.includes(':');
}

/** Deterministically maps an IP/client key onto N sharded Durable Object rate-limiter instances. */
export function computeRateLimitShardName(namespace: string, key: string, shardCount = 16): string {
  const ns =
    String(namespace || 'default')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '') || 'default';
  const shards = Math.max(1, Math.min(64, Math.trunc(shardCount) || 16));
  const composite = `${ns}:${String(key || 'anon')}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < composite.length; i += 1) {
    hash ^= composite.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const bucket = (hash >>> 0) % shards;
  return `__rl_v1__:${ns}:${bucket}`;
}

export interface RateLimitRule {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

export type RateLimitBucketState = Record<string, RateLimitBucket>;

/** Removes expired rate-limit windows and caps stored entries to keep DO storage compact. */
export function pruneExpiredRateLimitBuckets(
  buckets: RateLimitBucketState,
  nowMs: number,
  maxEntries = 2500
): boolean {
  let changed = false;
  for (const [k, entry] of Object.entries(buckets)) {
    if (!entry || nowMs >= entry.resetAtMs) {
      delete buckets[k];
      changed = true;
    }
  }
  const remaining = Object.entries(buckets);
  if (remaining.length > maxEntries) {
    // Evict lowest-count passersby first so high-hit active burst/hourly entries are preserved during surges
    remaining.sort((a, b) => a[1].count - b[1].count || a[1].resetAtMs - b[1].resetAtMs);
    const excess = remaining.length - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      delete buckets[remaining[i][0]];
      changed = true;
    }
  }
  return changed;
}

/**
 * Evaluates multiple fixed-window rate limit rules atomically for a key:
 * rejects before mutating any window so burst-blocked calls do not burn hourly quota,
 * and returns the longest retryAfterSec when multiple rules are simultaneously saturated.
 */
export function evaluateRateLimitRules(
  buckets: RateLimitBucketState,
  key: string,
  rules: RateLimitRule[],
  nowMs: number
): { allowed: boolean; retryAfterSec: number; blockedBy: string | null } {
  let blockedResult: { allowed: false; retryAfterSec: number; blockedBy: string } | null = null;
  for (const rule of rules) {
    const bucketKey = `${key}:${rule.name}`;
    const existing = buckets[bucketKey];
    if (existing && nowMs < existing.resetAtMs && existing.count >= rule.limit) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAtMs - nowMs) / 1000));
      if (!blockedResult || retryAfterSec > blockedResult.retryAfterSec) {
        blockedResult = {
          allowed: false,
          retryAfterSec,
          blockedBy: rule.name,
        };
      }
    }
  }
  if (blockedResult) {
    return blockedResult;
  }

  for (const rule of rules) {
    const bucketKey = `${key}:${rule.name}`;
    const existing = buckets[bucketKey];
    if (!existing || nowMs >= existing.resetAtMs) {
      buckets[bucketKey] = { count: 1, resetAtMs: nowMs + rule.windowMs };
    } else {
      existing.count += 1;
    }
  }

  return { allowed: true, retryAfterSec: 0, blockedBy: null };
}

