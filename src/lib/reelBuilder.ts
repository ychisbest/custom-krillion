import {
  TIER_ORDER,
  type AnswerEntry,
  type DiveConfig,
  type PromptConfig,
  type RarityTier,
  type ReelAttempt,
  type ReelScene,
  type ReelScript,
} from './types.ts';

function pickWinningAnswer(answers: AnswerEntry[]): AnswerEntry | null {
  if (!answers.length) return null;
  let best = answers[0];
  let bestRank = TIER_ORDER.indexOf(best.tier);
  let bestHasNote = Boolean(best.note);
  for (let i = 1; i < answers.length; i += 1) {
    const candidate = answers[i];
    const rank = TIER_ORDER.indexOf(candidate.tier);
    const hasNote = Boolean(candidate.note);
    if (rank > bestRank || (rank === bestRank && hasNote && !bestHasNote)) {
      best = candidate;
      bestRank = rank;
      bestHasNote = hasNote;
    }
  }
  return best;
}

function scorePromptForReel(prompt: PromptConfig): number {
  if (!prompt.prompt.trim()) return -1;
  const hasTop = prompt.answers.some((a) => a.tier === 'krillion' || a.tier === 'deep_cut');
  const hasCommon = prompt.answers.some((a) => a.tier === 'plankton' || a.tier === 'too_clever' || a.tier === 'schooler');
  const hasNote = prompt.answers.some((a) => Boolean(a.note));
  return (
    (hasTop ? 10 : 0) +
    (hasCommon ? 4 : 0) +
    (hasNote ? 3 : 0) +
    Math.min(5, prompt.answers.length)
  );
}

function buildSceneFromPrompt(prompt: PromptConfig, idx: number, includeFakeMiss: boolean): ReelScene {
  const winner = pickWinningAnswer(prompt.answers);
  const attempts: ReelAttempt[] = [];
  if (includeFakeMiss) {
    const commonWord =
      prompt.answers.find((a) => a.tier === 'plankton')?.text ||
      prompt.answers.find((a) => a.tier === 'too_clever')?.text ||
      'first guess';
    const teaserMiss = commonWord.toLowerCase() === 'first guess' ? 'wild guess' : `${commonWord.toLowerCase()}?`;
    attempts.push({
      typedText: teaserMiss.slice(0, 32),
      outcome: 'no_echo',
    });
  }

  if (winner) {
    const tier: RarityTier = winner.tier || 'krillion';
    attempts.push({
      typedText: winner.text.slice(0, 44),
      outcome: 'hit',
      tier,
      resolvedLabel: winner.text.toUpperCase().slice(0, 44),
      ...(winner.note ? { note: winner.note.slice(0, 60) } : {}),
    });
  } else {
    const fallbackWord = 'Insider Pick';
    attempts.push({
      typedText: fallbackWord.slice(0, 44),
      outcome: 'hit',
      tier: 'krillion',
      resolvedLabel: fallbackWord.toUpperCase().slice(0, 44),
      note: 'Open party pick — beat my score!',
    });
  }

  return {
    id: `reel-${prompt.id || idx + 1}`,
    prompt: prompt.prompt.trim().slice(0, 90) || `Round ${idx + 1}`,
    attempts,
  };
}

/**
 * Converts any DiveConfig into a ready-to-record 9:16 Promo ReelScript, prioritizing the prompt
 * with the deepest rarity pull and preserving any creator Answer Note or 6-character /c/ code.
 */
export function diveConfigToReelScript(
  config: DiveConfig,
  opts?: { code?: string | null; handle?: string }
): ReelScript {
  const validPrompts = config.prompts.filter((p) => p.prompt.trim().length > 0);
  const sorted = [...validPrompts].sort((a, b) => scorePromptForReel(b) - scorePromptForReel(a));
  const selectedPrompts = sorted.slice(0, 2);

  const scenes: ReelScene[] =
    selectedPrompts.length > 0
      ? selectedPrompts.map((p, idx) => buildSceneFromPrompt(p, idx, idx === 0))
      : [
          {
            id: 'reel-fallback',
            prompt: config.title || 'Name our deepest inside joke',
            attempts: [
              { typedText: 'regular pick', outcome: 'no_echo' },
              {
                typedText: 'One in a Krillion',
                outcome: 'hit',
                tier: 'krillion',
                resolvedLabel: 'ONE IN A KRILLION',
              },
            ],
          },
        ];

  const cleanCode = (opts?.code || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 16)
    .toUpperCase();
  const cleanTitle = (config.title || 'Custom Krillion').trim();
  const roundsLabel = `${Math.max(1, validPrompts.length)} ${validPrompts.length === 1 ? 'round' : 'rounds'}`;
  const timerLabel = config.timerSeconds === 0 ? 'untimed' : `${config.timerSeconds}s timer`;

  return {
    title: cleanTitle.slice(0, 36).toUpperCase(),
    typingSpeed: 'natural',
    showSafeZone: true,
    watermarkOpacity: 0.65,
    scenes,
    ctaHeadline: cleanTitle.slice(0, 60) || 'Think you can dive deeper?',
    ctaSubline: `${roundsLabel} · ${timerLabel} · Play free`,
    ctaHandle: cleanCode ? `customkrillion.com/c · ${cleanCode}` : opts?.handle || '@customkrillion',
    ...(cleanCode ? { liveDiveCode: cleanCode } : {}),
  };
}
