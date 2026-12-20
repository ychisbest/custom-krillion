export type RarityTier =
  | 'plankton'
  | 'too_clever'
  | 'schooler'
  | 'rare'
  | 'deep_cut'
  | 'krillion';

export interface TierMeta {
  id: RarityTier;
  label: string;
  shortLabel: string;
  points: number;
  baseMeters: number;
  emoji: string;
  color: string;
  bg: string;
  border: string;
  tagline: string;
}

export const TIER_ORDER: RarityTier[] = [
  'plankton',
  'too_clever',
  'schooler',
  'rare',
  'deep_cut',
  'krillion',
];

export const TIER_META: Record<RarityTier, TierMeta> = {
  plankton: {
    id: 'plankton',
    label: 'PLANKTON',
    shortLabel: 'Plankton',
    points: 10,
    baseMeters: 120,
    emoji: '🟦',
    color: '#8fa3c4',
    bg: 'rgba(143, 163, 196, 0.14)',
    border: 'rgba(143, 163, 196, 0.45)',
    tagline: 'Everyone thought of this first — shallow waters',
  },
  too_clever: {
    id: 'too_clever',
    label: 'TOO CLEVER',
    shortLabel: 'Too Clever',
    points: 15,
    baseMeters: 210,
    emoji: '🟧',
    color: '#ff9f43',
    bg: 'rgba(255, 159, 67, 0.14)',
    border: 'rgba(255, 159, 67, 0.45)',
    tagline: 'The pick that feels clever? The school thought of it too',
  },
  schooler: {
    id: 'schooler',
    label: 'SCHOOLER',
    shortLabel: 'Schooler',
    points: 30,
    baseMeters: 440,
    emoji: '🩵',
    color: '#4de3ff',
    bg: 'rgba(77, 227, 255, 0.14)',
    border: 'rgba(77, 227, 255, 0.45)',
    tagline: 'Solid mid-water answer — past the sunlit reef',
  },
  rare: {
    id: 'rare',
    label: 'RARE',
    shortLabel: 'Rare',
    points: 60,
    baseMeters: 860,
    emoji: '🟥',
    color: '#ff5252',
    bg: 'rgba(255, 82, 82, 0.14)',
    border: 'rgba(255, 82, 82, 0.45)',
    tagline: 'Sharp recall — plunging into the Midnight Zone',
  },
  deep_cut: {
    id: 'deep_cut',
    label: 'DEEP CUT',
    shortLabel: 'Deep Cut',
    points: 90,
    baseMeters: 1260,
    emoji: '🟪',
    color: '#9d7bff',
    bg: 'rgba(157, 123, 255, 0.15)',
    border: 'rgba(157, 123, 255, 0.45)',
    tagline: 'Abyssal territory — almost nobody pulls this one',
  },
  krillion: {
    id: 'krillion',
    label: 'ONE IN A KRILLION',
    shortLabel: '1 in a Krillion',
    points: 120,
    baseMeters: 1560,
    emoji: '🟨',
    color: '#ffd166',
    bg: 'rgba(255, 209, 102, 0.16)',
    border: 'rgba(255, 209, 102, 0.55)',
    tagline: 'Legendary trench-floor pull — pure bioluminescent gold',
  },
};

export interface DepthMilestone {
  meters: number;
  zone: string;
  landmark: string;
  caption: string;
  accent: string;
}

export const DEPTH_MILESTONES: DepthMilestone[] = [
  {
    meters: 0,
    zone: 'THE SUNLIGHT ZONE',
    landmark: '0m · Ocean Surface',
    caption: 'Warm waves ripple overhead — dive begins',
    accent: '#4de3ff',
  },
  {
    meters: 200,
    zone: 'THE TWILIGHT ZONE',
    landmark: '200m · Fading Light',
    caption: 'Sunlight begins to fade into deep sapphire',
    accent: '#8fa3c4',
  },
  {
    meters: 332,
    zone: 'SCUBA LIMIT',
    landmark: '332m · Deepest Scuba Dive Ever',
    caption: 'Beyond human endurance',
    accent: '#ff9f43',
  },
  {
    meters: 1000,
    zone: 'THE MIDNIGHT ZONE',
    landmark: '1,000m · Anglerfish Territory',
    caption: 'Zero sunlight — only bioluminescent lures glow here',
    accent: '#9d7bff',
  },
  {
    meters: 2200,
    zone: 'LEVIATHAN DEPTHS',
    landmark: '2,200m · Sperm Whales vs. Giant Squid',
    caption: 'Echoes rumble across the bathypelagic canyon',
    accent: '#ff5252',
  },
  {
    meters: 3800,
    zone: 'THE ABYSSAL ZONE',
    landmark: '3,800m · RMS Titanic Rests Here',
    caption: 'Freezing abyssal plains — elite divers only',
    accent: '#ffd166',
  },
  {
    meters: 6000,
    zone: 'THE HADAL GATEWAY',
    landmark: '6,000m · Subduction Trench Rim',
    caption: 'Crushing pressure at the lip of the ocean trench',
    accent: '#ff5d8f',
  },
  {
    meters: 10900,
    zone: 'CHALLENGER DEEP',
    landmark: '10,900m · Trench Floor',
    caption: 'True One-in-a-Krillion legend — bottom of Earth’s ocean',
    accent: '#ffd166',
  },
];

export interface AnswerEntry {
  text: string;
  tier: RarityTier;
  aliases?: string[];
  note?: string; // <= 60 chars Answer Note (inside joke / memory / trivia fact)
}

export type MatchMode = 'smart' | 'strict' | 'puffer';

export interface PromptConfig {
  id: string;
  prompt: string;
  matchMode?: MatchMode;
  packId?: string;
  openJudge?: boolean;
  answers: AnswerEntry[];
}

export interface GiftEnvelope {
  enabled: boolean;
  recipientName?: string;
  senderName?: string;
  introMessage?: string;
  finaleMessage?: string;
}

export type TimerSeconds = 0 | 15 | 25 | 40 | 60;

export interface DiveConfig {
  title: string;
  subtitle?: string;
  creatorName?: string;
  timerSeconds: TimerSeconds;
  defaultMatchMode: MatchMode;
  revealBestAfterRound?: boolean;
  shufflePrompts?: boolean;
  roundsPerGame?: number; // 0 / undefined = play all prompts; 1..30 = sample N prompts per dive
  gift?: GiftEnvelope;
  prompts: PromptConfig[];
}

export interface RoundResult {
  promptIdx: number;
  promptText: string;
  rawInput: string;
  matchedAnswer: AnswerEntry | null;
  fuzzyCorrected: boolean;
  points: number;
  metersGained: number;
  missedGuesses: string[];
  timedOut: boolean;
}

export interface LeaderboardEntry {
  id?: number;
  playerName: string;
  depth: number;
  score: number;
  gridText: string;
  funnyMiss?: string;
  createdAt?: string;
}

export interface MissedWordStat {
  promptIdx: number;
  word: string;
  displayWord: string;
  hits: number;
}

export interface OwnedDiveRecord {
  id: string;
  title: string;
  editToken: string;
  createdAt: string;
}

export interface ReelAttempt {
  typedText: string;
  outcome: 'no_echo' | 'hit';
  tier?: RarityTier;
  resolvedLabel?: string;
  note?: string;
}

export interface ReelScene {
  id: string;
  prompt: string;
  attempts: ReelAttempt[];
}

export interface ReelScript {
  title: string;
  typingSpeed: 'fast' | 'natural' | 'dramatic';
  showSafeZone: boolean;
  watermarkOpacity: number;
  ctaHeadline: string;
  ctaSubline: string;
  ctaHandle: string;
  liveDiveCode?: string;
  cliffhangerCutoff?: boolean;
  scenes: ReelScene[];
}

export function getDepthMilestone(meters: number): DepthMilestone {
  let current = DEPTH_MILESTONES[0];
  for (const m of DEPTH_MILESTONES) {
    if (meters >= m.meters) {
      current = m;
    } else {
      break;
    }
  }
  return current;
}

export function getNextDepthMilestone(meters: number): DepthMilestone | null {
  for (const m of DEPTH_MILESTONES) {
    if (m.meters > meters) return m;
  }
  return null;
}

export function computeMetersForTier(tier: RarityTier, totalPrompts: number): number {
  const safeCount = Math.max(1, totalPrompts);
  // Scale so acing all prompts with One in a Krillion reaches ~10,920m regardless of prompt count (3 to 30)
  const scale = 7 / safeCount;
  return Math.round(TIER_META[tier].baseMeters * scale);
}

/**
 * Selects the ordered pool indices to play for a single dive session.
 * - Preserves sequential order unless `shufflePrompts` is true (Fisher-Yates shuffle).
 * - When `roundsPerGame` is a positive integer smaller than `promptsLength`, caps the session to that many prompts.
 * - Always returns unique valid indices in [0, promptsLength - 1].
 */
export function selectSessionPromptIndices(
  promptsLength: number,
  config: Pick<DiveConfig, 'shufflePrompts' | 'roundsPerGame'>,
  rng: () => number = Math.random
): number[] {
  const safeLen = Math.max(0, Math.trunc(promptsLength));
  if (safeLen === 0) return [];

  const indices = Array.from({ length: safeLen }, (_, i) => i);
  if (config.shufflePrompts) {
    for (let i = indices.length - 1; i > 0; i--) {
      const r = rng();
      const clamped = Number.isFinite(r) ? Math.min(0.9999999999, Math.max(0, r)) : 0;
      const j = Math.floor(clamped * (i + 1));
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }
  }

  const rawCap = Number(config.roundsPerGame ?? 0);
  if (Number.isFinite(rawCap) && rawCap >= 1) {
    const cap = Math.min(safeLen, Math.trunc(rawCap));
    return indices.slice(0, cap);
  }
  return indices;
}

/**
 * Formats a concise human-readable round-pool summary (e.g. "7 random of 12 prompts").
 */
export function formatPromptPoolSummary(
  promptsLength: number,
  config: Pick<DiveConfig, 'shufflePrompts' | 'roundsPerGame'>,
  noun: { singular: string; plural: string } = { singular: 'prompt', plural: 'prompts' }
): string {
  const safeLen = Math.max(0, Math.trunc(promptsLength));
  const rawCap = Number(config.roundsPerGame ?? 0);
  const cap = Number.isFinite(rawCap) && rawCap >= 1 ? Math.trunc(rawCap) : 0;

  if (cap > 0 && cap < safeLen) {
    return config.shufflePrompts
      ? `${cap} random of ${safeLen} ${noun.plural}`
      : `${cap} of ${safeLen} ${noun.plural}`;
  }
  const word = safeLen === 1 ? noun.singular : noun.plural;
  return config.shufflePrompts && safeLen > 1 ? `${safeLen} shuffled ${word}` : `${safeLen} ${word}`;
}
