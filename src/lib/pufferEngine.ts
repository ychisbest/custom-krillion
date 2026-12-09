import { getPufferPacksByIds, type PufferCategoryPack } from '../data/pufferPacks.ts';
import { matchPufferGuess, normalizeGuess } from './matcher.ts';
import { TIER_ORDER, type AnswerEntry, type RarityTier } from './types.ts';

export type FuseSpeedPreset = 'chill' | 'standard' | 'chaos';
export type DangerStage = 'calm' | 'swelling' | 'critical' | 'exploded';
export type PufferRoomPhase = 'lobby' | 'countdown' | 'turn' | 'exploding' | 'finished';
export type BotPersonality = 'chill' | 'varsity' | 'shark';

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

export interface PufferRules {
  startingHearts: 1 | 2 | 3;
  maxHearts: number;
  fuseSpeed: FuseSpeedPreset;
  suddenDeathSec: 0 | 120 | 180;
  strictSpelling: boolean;
  globalOnly: boolean;
  rotateOnExplosion: boolean;
}

export const DEFAULT_PUFFER_RULES: PufferRules = {
  startingHearts: 2,
  maxHearts: 3,
  fuseSpeed: 'standard',
  suddenDeathSec: 180,
  strictSpelling: false,
  globalOnly: false,
  rotateOnExplosion: true,
};

export interface PufferPlayer {
  id: string;
  name: string;
  isBot: boolean;
  botStyle?: BotPersonality;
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
}

export interface PufferPromptState {
  id: string;
  prompt: string;
  badge: string;
  answers: AnswerEntry[];
  usedCanonicals: string[];
  dynamicAnswers: AnswerEntry[];
}

export interface PlayedWordItem {
  seq: number;
  playerId: string;
  playerName: string;
  word: string;
  tier: RarityTier;
  promptId: string;
  fuzzyCorrected: boolean;
  hostAccepted?: boolean;
  gainedHeart?: boolean;
  chargeAdded: number;
  tsMs: number;
}

export interface PendingDispute {
  turnSeq: number;
  playerId: string;
  playerName: string;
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

export interface PufferExplosionSummary {
  victimId: string;
  victimName: string;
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
  hostId: string;
  phase: PufferRoomPhase;
  rules: PufferRules;
  players: PufferPlayer[];
  sessionTokens: Record<string, string>;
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
  suddenDeathActive: boolean;
  dangerStage: DangerStage;
  fuse: PufferFuseInternal | null;
  pendingDispute: PendingDispute | null;
  lastExplosion: PufferExplosionSummary | null;
  botPlan: BotTurnPlan | null;
  summary: PufferMatchSummary | null;
  lastActivityMs: number;
}

export interface PublicPromptView {
  id: string;
  prompt: string;
  badge: string;
  index: number;
  totalPrompts: number;
  totalAnswers: number;
  remainingAnswers: number;
}

export interface PublicPufferSnapshot {
  code: string;
  title: string;
  customDiveCode: string | null;
  hostId: string;
  phase: PufferRoomPhase;
  rules: PufferRules;
  players: PufferPlayer[];
  currentPrompt: PublicPromptView;
  turnPlayerId: string;
  turnSeq: number;
  rallyCount: number;
  longestRally: number;
  totalWordsPlayed: number;
  recentWords: PlayedWordItem[];
  countdownEndsAtMs: number;
  explodingEndsAtMs: number;
  suddenDeathActive: boolean;
  dangerStage: DangerStage;
  pendingDispute: PendingDispute | null;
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

export function sanitizePufferName(raw: string, fallback = 'Diver'): string {
  const clean = String(raw || '')
    .replace(/[\r\n\t<>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18);
  return clean || fallback;
}

export function sanitizePufferRules(partial?: Partial<PufferRules> | null): PufferRules {
  const p = partial || {};
  const startingHearts = p.startingHearts === 1 || p.startingHearts === 3 ? p.startingHearts : 2;
  const fuseSpeed: FuseSpeedPreset =
    p.fuseSpeed === 'chill' || p.fuseSpeed === 'chaos' ? p.fuseSpeed : 'standard';
  const suddenDeathSec: 0 | 120 | 180 =
    p.suddenDeathSec === 0 || p.suddenDeathSec === 120 ? p.suddenDeathSec : 180;
  return {
    startingHearts,
    maxHearts: 3,
    fuseSpeed,
    suddenDeathSec,
    strictSpelling: Boolean(p.strictSpelling),
    globalOnly: Boolean(p.globalOnly),
    rotateOnExplosion: p.rotateOnExplosion !== false,
  };
}

export function packsToPromptStates(packs: PufferCategoryPack[]): PufferPromptState[] {
  const list = packs.length > 0 ? packs : getPufferPacksByIds();
  return list.map((p) => ({
    id: p.id,
    prompt: p.prompt,
    badge: p.badge,
    answers: p.answers,
    usedCanonicals: [],
    dynamicAnswers: [],
  }));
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
  options?: { isBot?: boolean; botStyle?: BotPersonality }
): PufferPlayer {
  return {
    id,
    name: sanitizePufferName(name, options?.isBot ? 'Bot' : 'Diver'),
    isBot: Boolean(options?.isBot),
    ...(options?.botStyle ? { botStyle: options.botStyle } : {}),
    connected: true,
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
  };
}

export function createPufferRoomState(opts: {
  code: string;
  title?: string;
  customDiveCode?: string | null;
  hostId?: string;
  hostName?: string;
  hostToken?: string;
  packs?: PufferCategoryPack[];
  rules?: Partial<PufferRules>;
  initialBots?: number;
  nowMs?: number;
}): PufferRoomState {
  const nowMs = opts.nowMs ?? Date.now();
  const rules = sanitizePufferRules(opts.rules);
  const packs =
    opts.packs && opts.packs.length > 0 ? opts.packs : getPufferPacksByIds(undefined, rules.globalOnly);
  const hostId = opts.hostId || 'p1';
  const hostToken = opts.hostToken || '';
  const hostPlayer = makePlayerRecord(hostId, opts.hostName || 'Host', rules.startingHearts);

  const players: PufferPlayer[] = [hostPlayer];
  const sessionTokens: Record<string, string> = hostToken ? { [hostId]: hostToken } : {};

  const botCount = Math.max(0, Math.min(7, Math.trunc(opts.initialBots ?? 0)));
  for (let i = 0; i < botCount; i++) {
    const profile = BOT_PROFILES[i % BOT_PROFILES.length];
    players.push(
      makePlayerRecord(`bot-${i + 1}`, profile.name, rules.startingHearts, {
        isBot: true,
        botStyle: profile.style,
      })
    );
  }

  return {
    code: opts.code.toLowerCase(),
    title: sanitizePufferName(opts.title || packs[0]?.title || 'Puffer Party Arena', 'Puffer Party Arena').slice(0, 60),
    customDiveCode: opts.customDiveCode || null,
    hostId,
    phase: 'lobby',
    rules,
    players,
    sessionTokens,
    prompts: packsToPromptStates(packs),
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
    suddenDeathActive: false,
    dangerStage: 'calm',
    fuse: null,
    pendingDispute: null,
    lastExplosion: null,
    botPlan: null,
    summary: null,
    lastActivityMs: nowMs,
  };
}

export function addBotToRoom(state: PufferRoomState, style?: BotPersonality): PufferPlayer | null {
  if (state.players.length >= 8) return null;
  const usedNames = new Set(state.players.map((p) => p.name));
  const picked =
    (style ? BOT_PROFILES.find((b) => b.style === style && !usedNames.has(b.name)) : null) ||
    BOT_PROFILES.find((b) => !usedNames.has(b.name)) ||
    BOT_PROFILES[state.players.length % BOT_PROFILES.length];
  let idx = state.players.length + 1;
  while (state.players.some((p) => p.id === `bot-${idx}`)) idx += 1;
  const bot = makePlayerRecord(`bot-${idx}`, picked.name, state.rules.startingHearts, {
    isBot: true,
    botStyle: style || picked.style,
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

export function resetRoomForMatch(state: PufferRoomState, nowMs: number, skipCountdown = false): boolean {
  if (state.players.length < 2) return false;
  for (const p of state.players) {
    p.hearts = state.rules.startingHearts;
    p.heartCharge = 0;
    p.alive = true;
    p.eliminatedAtMs = null;
    p.wordsPlayed = 0;
    p.explosionsTaken = 0;
    p.extraHeartsEarned = 0;
    p.bestTier = null;
    p.bestWord = null;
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
  state.pendingDispute = null;
  state.lastExplosion = null;
  state.summary = null;
  state.botPlan = null;
  state.turnPlayerId = state.players[0].id;
  state.lastActivityMs = nowMs;

  if (skipCountdown) {
    state.phase = 'turn';
    state.matchStartedAtMs = nowMs;
    state.countdownEndsAtMs = nowMs;
    state.explodingEndsAtMs = 0;
    state.fuse = createHiddenFuse(state.rules.fuseSpeed, false, nowMs);
    state.dangerStage = 'calm';
    const first = state.players[0];
    state.botPlan = first.isBot ? planBotTurn(state, first, nowMs) : null;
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

export function beginTurnFromCountdown(state: PufferRoomState, nowMs: number): void {
  if (state.phase !== 'countdown') return;
  state.phase = 'turn';
  state.matchStartedAtMs = nowMs;
  state.fuse = createHiddenFuse(state.rules.fuseSpeed, false, nowMs);
  state.dangerStage = 'calm';
  const active = state.players.find((p) => p.id === state.turnPlayerId && p.alive) || state.players.find((p) => p.alive);
  if (active) {
    state.turnPlayerId = active.id;
    state.botPlan = active.isBot ? planBotTurn(state, active, nowMs) : null;
  }
  state.lastActivityMs = nowMs;
}

function getAllPromptAnswers(prompt: PufferPromptState): AnswerEntry[] {
  return prompt.dynamicAnswers.length > 0 ? [...prompt.answers, ...prompt.dynamicAnswers] : prompt.answers;
}

function countRemainingAnswers(prompt: PufferPromptState): number {
  const used = new Set(prompt.usedCanonicals);
  let remaining = 0;
  for (const a of getAllPromptAnswers(prompt)) {
    const canon = normalizeGuess(a.text, true);
    if (canon && !used.has(canon)) remaining += 1;
  }
  return remaining;
}

function rotatePromptIfNeeded(state: PufferRoomState, reason: 'hit' | 'explosion'): boolean {
  if (state.prompts.length <= 1) {
    const only = state.prompts[0];
    if (only && countRemainingAnswers(only) < 3) {
      only.usedCanonicals = [];
    }
    return false;
  }
  const cur = state.prompts[state.currentPromptIdx];
  const total = getAllPromptAnswers(cur).length;
  const remaining = countRemainingAnswers(cur);
  const lowThreshold = Math.max(4, Math.ceil(total * 0.15));
  const shouldRotate =
    reason === 'explosion'
      ? state.rules.rotateOnExplosion || remaining < 15
      : remaining < lowThreshold;

  if (!shouldRotate) return false;

  state.currentPromptIdx = (state.currentPromptIdx + 1) % state.prompts.length;
  const nextPrompt = state.prompts[state.currentPromptIdx];
  if (countRemainingAnswers(nextPrompt) < 4) {
    nextPrompt.usedCanonicals = [];
  }
  return true;
}

function findNextAlivePlayer(state: PufferRoomState, afterPlayerId: string): PufferPlayer {
  const alive = state.players.filter((p) => p.alive);
  if (alive.length === 0) return state.players[0];
  const idx = state.players.findIndex((p) => p.id === afterPlayerId);
  const len = state.players.length;
  for (let offset = 1; offset <= len; offset++) {
    const candidate = state.players[(Math.max(0, idx) + offset) % len];
    if (candidate?.alive) return candidate;
  }
  return alive[0];
}

function isBetterTier(candidate: RarityTier, current: RarityTier | null): boolean {
  if (!current) return true;
  return TIER_ORDER.indexOf(candidate) > TIER_ORDER.indexOf(current);
}

function awardPlayerProgress(
  state: PufferRoomState,
  player: PufferPlayer,
  wordText: string,
  tier: RarityTier
): { chargeAdded: number; gainedHeart: boolean } {
  const chargeAdded = HEART_CHARGE_BY_TIER[tier] || 10;
  player.heartCharge += chargeAdded;
  player.wordsPlayed += 1;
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

  if (isBetterTier(tier, player.bestTier)) {
    player.bestTier = tier;
    player.bestWord = wordText;
  }
  return { chargeAdded, gainedHeart };
}

function completeSuccessPass(
  state: PufferRoomState,
  player: PufferPlayer,
  prompt: PufferPromptState,
  canonical: string,
  displayText: string,
  tier: RarityTier,
  fuzzyCorrected: boolean,
  hostAccepted: boolean,
  nowMs: number,
  rng: () => number = Math.random
): { item: PlayedWordItem; rotatedPrompt: boolean; floorApplied: boolean; suddenDeathTriggered: boolean } {
  if (!prompt.usedCanonicals.includes(canonical)) {
    prompt.usedCanonicals.push(canonical);
  }
  const { chargeAdded, gainedHeart } = awardPlayerProgress(state, player, displayText, tier);

  state.rallyCount += 1;
  if (state.rallyCount > state.longestRally) state.longestRally = state.rallyCount;
  state.totalWordsPlayed += 1;

  const item: PlayedWordItem = {
    seq: state.turnSeq,
    playerId: player.id,
    playerName: player.name,
    word: displayText,
    tier,
    promptId: prompt.id,
    fuzzyCorrected,
    ...(hostAccepted ? { hostAccepted: true } : {}),
    ...(gainedHeart ? { gainedHeart: true } : {}),
    chargeAdded,
    tsMs: nowMs,
  };
  state.playedWords = [...state.playedWords.slice(-29), item];
  state.pendingDispute = null;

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

  const rotatedPrompt = rotatePromptIfNeeded(state, 'hit');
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

export type GuessOutcome =
  | {
      kind: 'hit';
      item: PlayedWordItem;
      rotatedPrompt: boolean;
      floorApplied: boolean;
      suddenDeathTriggered: boolean;
    }
  | { kind: 'duplicate'; word: string }
  | { kind: 'miss'; word: string }
  | { kind: 'ignored'; reason: string };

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
  if (playerId !== state.turnPlayerId) {
    return { kind: 'ignored', reason: 'not_active_player' };
  }
  if (typeof expectedTurnSeq === 'number' && expectedTurnSeq !== state.turnSeq) {
    return { kind: 'ignored', reason: 'stale_turn_seq' };
  }
  if (state.fuse && nowMs >= state.fuse.explodeAtMs) {
    return { kind: 'ignored', reason: 'fuse_expired' };
  }

  const player = state.players.find((p) => p.id === playerId && p.alive);
  if (!player) {
    return { kind: 'ignored', reason: 'player_eliminated' };
  }

  const prompt = state.prompts[state.currentPromptIdx];
  const allAnswers = getAllPromptAnswers(prompt);
  const usedSet = new Set(prompt.usedCanonicals);
  const res = matchPufferGuess(rawGuess, allAnswers, usedSet, state.rules.strictSpelling);

  if (res.status === 'duplicate' && res.entry) {
    state.lastActivityMs = nowMs;
    return { kind: 'duplicate', word: res.entry.text };
  }

  if (res.status === 'hit' && res.entry) {
    const pass = completeSuccessPass(
      state,
      player,
      prompt,
      res.canonical,
      res.entry.text,
      res.entry.tier,
      res.matchKind === 'fuzzy',
      false,
      nowMs,
      rng
    );
    return { kind: 'hit', ...pass };
  }

  const cleanDisplay = String(rawGuess || '').trim().slice(0, 42);
  const norm = normalizeGuess(cleanDisplay, true);
  if (cleanDisplay && norm.length >= 2) {
    state.pendingDispute = {
      turnSeq: state.turnSeq,
      playerId: player.id,
      playerName: player.name,
      rawWord: cleanDisplay,
      normalizedWord: norm,
      votes: [],
    };
  }
  state.lastActivityMs = nowMs;
  return { kind: 'miss', word: cleanDisplay };
}

export interface OverrideOutcome {
  accepted: boolean;
  voted: boolean;
  voteCount: number;
  neededVotes: number;
  item?: PlayedWordItem;
  normalizedWord?: string;
  rawWord?: string;
}

export function applyHostOverride(
  state: PufferRoomState,
  actorId: string,
  turnSeq: number,
  nowMs: number,
  rng: () => number = Math.random
): OverrideOutcome {
  if (state.phase !== 'turn' || !state.pendingDispute) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }
  if (state.pendingDispute.turnSeq !== turnSeq || state.turnSeq !== turnSeq) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }
  const dispute = state.pendingDispute;
  const activePlayer = state.players.find((p) => p.id === dispute.playerId && p.alive);
  if (!activePlayer) {
    return { accepted: false, voted: false, voteCount: 0, neededVotes: 1 };
  }

  const connectedOtherHumans = state.players.filter(
    (p) => !p.isBot && p.connected && p.id !== dispute.playerId
  );
  const neededVotes = Math.max(1, Math.ceil(connectedOtherHumans.length / 2));
  const isHost = actorId === state.hostId;

  if (!isHost) {
    if (actorId === dispute.playerId || !connectedOtherHumans.some((p) => p.id === actorId)) {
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
  const pass = completeSuccessPass(
    state,
    activePlayer,
    prompt,
    canon,
    rawWord,
    'schooler',
    false,
    true,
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

export function buildMatchSummary(state: PufferRoomState, nowMs: number): PufferMatchSummary {
  const alive = [...state.players]
    .filter((p) => p.alive)
    .sort((a, b) => b.hearts - a.hearts || b.wordsPlayed - a.wordsPlayed);
  const winner =
    alive[0] ||
    [...state.players].sort((a, b) => (b.eliminatedAtMs || 0) - (a.eliminatedAtMs || 0))[0] ||
    null;

  const casualty = [...state.players].sort(
    (a, b) => b.explosionsTaken - a.explosionsTaken || (a.eliminatedAtMs || Infinity) - (b.eliminatedAtMs || Infinity)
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

export function resolveFuseExplosion(state: PufferRoomState, nowMs: number): PufferExplosionSummary | null {
  if (state.phase !== 'turn') return null;
  const victim = state.players.find((p) => p.id === state.turnPlayerId) || state.players.find((p) => p.alive);
  if (!victim) return null;

  victim.hearts = Math.max(0, victim.hearts - 1);
  victim.heartCharge = 0;
  victim.explosionsTaken += 1;
  const eliminated = victim.hearts <= 0;
  if (eliminated) {
    victim.alive = false;
    victim.eliminatedAtMs = nowMs;
  }

  const prompt = state.prompts[state.currentPromptIdx];
  const usedSet = new Set(prompt.usedCanonicals);
  const missedGems: Array<{ text: string; tier: RarityTier }> = [];
  for (const preferredTier of ['krillion', 'deep_cut', 'rare'] as RarityTier[]) {
    for (const entry of prompt.answers) {
      if (missedGems.length >= 3) break;
      if (entry.tier !== preferredTier) continue;
      const canon = normalizeGuess(entry.text, true);
      if (canon && !usedSet.has(canon)) {
        missedGems.push({ text: entry.text, tier: entry.tier });
      }
    }
  }

  const promptText = prompt.prompt;
  const rotatedPrompt = rotatePromptIfNeeded(state, 'explosion');
  const nextAlive = findNextAlivePlayer(state, victim.id);
  const aliveCount = state.players.filter((p) => p.alive).length;

  const summaryInfo: PufferExplosionSummary = {
    victimId: victim.id,
    victimName: victim.name,
    prompt: promptText,
    heartsRemaining: victim.hearts,
    eliminated,
    missedGems,
    rotatedPrompt,
  };

  state.lastExplosion = summaryInfo;
  state.pendingDispute = null;
  state.botPlan = null;
  state.fuse = null;
  state.dangerStage = 'exploded';
  state.turnPlayerId = nextAlive.id;
  state.lastActivityMs = nowMs;

  if (aliveCount <= 1) {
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
  const alive = state.players.filter((p) => p.alive);
  const aliveHumans = alive.filter((p) => !p.isBot);
  if (alive.length <= 1 || (endIfNoAliveHumans && aliveHumans.length === 0)) {
    state.phase = 'finished';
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
  state.rallyCount = 0;
  state.turnSeq += 1;
  state.dangerStage = 'calm';
  state.fuse = createHiddenFuse(state.rules.fuseSpeed, state.suddenDeathActive, nowMs, rng);

  const active = state.players.find((p) => p.id === state.turnPlayerId && p.alive) || alive[0];
  state.turnPlayerId = active.id;
  state.botPlan = active.isBot ? planBotTurn(state, active, nowMs, rng) : null;
  state.lastActivityMs = nowMs;
  return true;
}

const BOT_TIER_WEIGHTS: Record<BotPersonality, Record<RarityTier, number>> = {
  chill: { plankton: 6, too_clever: 5, schooler: 4, rare: 1, deep_cut: 0.4, krillion: 0.1 },
  varsity: { plankton: 2, too_clever: 3, schooler: 6, rare: 4, deep_cut: 2, krillion: 0.6 },
  shark: { plankton: 1, too_clever: 1.5, schooler: 3, rare: 5, deep_cut: 4, krillion: 2.5 },
};

export function planBotTurn(
  state: PufferRoomState,
  bot: PufferPlayer,
  nowMs: number,
  rng: () => number = Math.random
): BotTurnPlan {
  const prompt = state.prompts[state.currentPromptIdx];
  const used = new Set(prompt.usedCanonicals);
  let unused = getAllPromptAnswers(prompt).filter((a) => {
    const canon = normalizeGuess(a.text, true);
    return canon && !used.has(canon);
  });
  if (unused.length === 0) {
    prompt.usedCanonicals = [];
    unused = getAllPromptAnswers(prompt);
  }

  const style: BotPersonality = bot.botStyle || 'varsity';
  const weights = BOT_TIER_WEIGHTS[style];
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

  const targetWord = chosen?.text || 'Pass';
  const thinkMs =
    style === 'chill'
      ? Math.round(1_350 + rng() * 1_150)
      : style === 'shark'
        ? Math.round(620 + rng() * 680)
        : Math.round(850 + rng() * 820);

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

  return {
    code: state.code,
    title: state.title,
    customDiveCode: state.customDiveCode,
    hostId: state.hostId,
    phase: state.phase,
    rules: { ...state.rules },
    players: state.players.map((p) => ({ ...p })),
    currentPrompt: {
      id: prompt.id,
      prompt: prompt.prompt,
      badge: prompt.badge,
      index: state.currentPromptIdx,
      totalPrompts: state.prompts.length,
      totalAnswers,
      remainingAnswers,
    },
    turnPlayerId: state.turnPlayerId,
    turnSeq: state.turnSeq,
    rallyCount: state.rallyCount,
    longestRally: state.longestRally,
    totalWordsPlayed: state.totalWordsPlayed,
    recentWords: state.playedWords.slice(-12),
    countdownEndsAtMs: state.countdownEndsAtMs,
    explodingEndsAtMs: state.explodingEndsAtMs,
    suddenDeathActive: state.suddenDeathActive,
    dangerStage: state.dangerStage,
    pendingDispute: state.pendingDispute ? { ...state.pendingDispute, votes: [...state.pendingDispute.votes] } : null,
    lastExplosion: state.lastExplosion ? { ...state.lastExplosion, missedGems: [...state.lastExplosion.missedGems] } : null,
    summary: state.summary ? { ...state.summary } : null,
  };
}
