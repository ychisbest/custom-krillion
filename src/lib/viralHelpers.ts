export type CrownPromptVariant =
  | 'beat_record'
  | 'tied_top'
  | 'host_target'
  | 'open_crown'
  | 'ranked';

export interface CrownPromptState {
  variant: CrownPromptVariant;
  kicker: string;
  ctaLabel: string;
  placeholder: string;
  rank: number;
  didBeatLeader: boolean;
  margin: number;
}

export interface QuickTrapSuggestion {
  word: string;
  roundIdx: number;
  badge: 'YOUR MISS' | 'TOP MISS';
}

export function buildCrownPromptState(params: {
  totalDepth: number;
  leaderboard: Array<{ playerName: string; depth: number }>;
  isCreator: boolean;
  hostLabel: string;
}): CrownPromptState {
  const { totalDepth, leaderboard, isCreator, hostLabel } = params;
  const topLeader = leaderboard[0] ?? null;
  const ahead = leaderboard.filter((e) => e.depth > totalDepth);
  const nearestAhead = ahead.length > 0 ? ahead[ahead.length - 1] : null;
  const depthText = `${totalDepth.toLocaleString()}m`;

  if (leaderboard.length === 0) {
    if (isCreator) {
      return {
        variant: 'host_target',
        kicker: `👑 HOST BENCHMARK: Lock ${depthText} as #1 target for friends`,
        ctaLabel: 'SET #1 TARGET →',
        placeholder: 'your host name...',
        rank: 1,
        didBeatLeader: false,
        margin: 0,
      };
    }
    return {
      variant: 'open_crown',
      kicker: `👑 #1 CROWN IS OPEN — lock ${depthText} before ${hostLabel ? `${hostLabel}'s squad` : 'anyone else'}!`,
      ctaLabel: 'CLAIM #1 CROWN →',
      placeholder: 'your name to claim #1...',
      rank: 1,
      didBeatLeader: false,
      margin: 0,
    };
  }

  if (ahead.length === 0 && topLeader) {
    if (totalDepth > topLeader.depth) {
      const margin = totalDepth - topLeader.depth;
      return {
        variant: 'beat_record',
        kicker: `🏆 NEW #1 RECORD! Beat ${topLeader.playerName} (${topLeader.depth.toLocaleString()}m) by +${margin.toLocaleString()}m`,
        ctaLabel: 'STEAL #1 CROWN →',
        placeholder: 'your name to steal #1...',
        rank: 1,
        didBeatLeader: true,
        margin,
      };
    }
    return {
      variant: 'tied_top',
      kicker: `🏆 TIED #1 (${topLeader.depth.toLocaleString()}m) with ${topLeader.playerName} — claim your spot!`,
      ctaLabel: 'CLAIM #1 TIE →',
      placeholder: 'your name to claim #1...',
      rank: 1,
      didBeatLeader: false,
      margin: 0,
    };
  }

  const rank = ahead.length + 1;
  const gap = nearestAhead ? nearestAhead.depth - totalDepth : 0;
  return {
    variant: 'ranked',
    kicker: `⚡ RANK #${rank} · ${gap.toLocaleString()}m behind #${ahead.length} ${nearestAhead?.playerName || '#1'}`,
    ctaLabel: `LOG #${rank} SCORE →`,
    placeholder: 'your nickname...',
    rank,
    didBeatLeader: false,
    margin: 0,
  };
}

export function buildQuickTrapSuggestions(params: {
  rounds: Array<{ promptIdx: number; missedGuesses: string[] }>;
  topMissed: Array<{ promptIdx: number; displayWord: string; hits: number }>;
  maxRounds?: number;
  limit?: number;
}): QuickTrapSuggestion[] {
  const maxRounds = params.maxRounds ?? 3;
  const limit = params.limit ?? 4;
  const out: QuickTrapSuggestion[] = [];
  const seen = new Set<string>();

  let ownAdded = 0;
  for (const r of params.rounds) {
    if (r.promptIdx < 0 || r.promptIdx >= maxRounds) continue;
    for (const raw of r.missedGuesses) {
      if (ownAdded >= 2 || out.length >= limit) break;
      const word = raw.trim().slice(0, 36);
      const key = word.toLowerCase();
      if (!word || seen.has(key)) continue;
      seen.add(key);
      out.push({ word, roundIdx: r.promptIdx, badge: 'YOUR MISS' });
      ownAdded++;
    }
    if (ownAdded >= 2 || out.length >= limit) break;
  }

  for (const stat of params.topMissed) {
    if (out.length >= limit) break;
    if (stat.promptIdx < 0 || stat.promptIdx >= maxRounds) continue;
    const word = stat.displayWord.trim().slice(0, 36);
    const key = word.toLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    out.push({ word, roundIdx: stat.promptIdx, badge: 'TOP MISS' });
  }

  return out;
}
