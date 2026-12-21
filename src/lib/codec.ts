import { parseBulkAnswers, parseTierToken } from './matcher.ts';
import type { AnswerEntry, DiveConfig, PromptConfig, RarityTier } from './types.ts';

export const MAX_DIVE_PROMPTS = 100;
export const MAX_DIVE_RAW_BODY_CHARS = 280_000;
export const MAX_DIVE_CONFIG_JSON_CHARS = 262_144;

export interface PublishPromptAudit {
  validPrompts: PromptConfig[];
  invalidIndices: number[];
  completelyBlankIndices: number[];
  partialInvalidIndices: number[];
}

export function partitionPromptsForPublish(prompts: PromptConfig[]): PublishPromptAudit {
  const validPrompts: PromptConfig[] = [];
  const invalidIndices: number[] = [];
  const completelyBlankIndices: number[] = [];
  const partialInvalidIndices: number[] = [];

  for (let i = 0; i < prompts.length; i++) {
    const p = prompts[i];
    const hasQuestion = Boolean(p.prompt.trim());
    const hasAnswers = p.answers.length > 0 || Boolean(p.openJudge);
    if (hasQuestion && hasAnswers) {
      validPrompts.push(p);
    } else {
      invalidIndices.push(i);
      if (!hasQuestion && !hasAnswers) {
        completelyBlankIndices.push(i);
      } else {
        partialInvalidIndices.push(i);
      }
    }
  }

  return {
    validPrompts,
    invalidIndices,
    completelyBlankIndices,
    partialInvalidIndices,
  };
}

export function describeIncompletePrompt(p: PromptConfig): string {
  const hasQuestion = Boolean(p.prompt.trim());
  const hasAnswers = p.answers.length > 0 || Boolean(p.openJudge);
  if (!hasQuestion && !hasAnswers) return 'a prompt question and at least 1 answer';
  if (!hasQuestion) return 'a prompt question';
  if (!hasAnswers) return 'at least 1 answer';
  return 'valid content';
}

const AUTO_TITLE_FILLER_RE = /^(?:name|list|guess|type)\s+(?:a|an|one|any|some|the)\s+/i;

/**
 * Derives a clean, readable fallback dive title from the first valid round prompt
 * when a creator leaves the optional Title field empty at publish time.
 */
export function deriveAutoDiveTitle(prompts: PromptConfig[]): string {
  const sourcePrompt =
    prompts.find((p) => p.prompt.trim().length > 0 && p.answers.length > 0) ||
    prompts.find((p) => p.prompt.trim().length > 0);
  if (!sourcePrompt) return 'Custom Krillion Dive';

  const normalized = sourcePrompt.prompt
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[?!.:;,\s]+$/, '');
  if (!normalized) return 'Custom Krillion Dive';

  const stripped = normalized.replace(AUTO_TITLE_FILLER_RE, '').trim();
  let title = stripped.length >= 6 ? stripped : normalized;
  title = title.replace(/^[a-z]/, (c) => c.toUpperCase());

  if (title.length > 56) {
    const sliced = title.slice(0, 56);
    const lastSpace = sliced.lastIndexOf(' ');
    title = (lastSpace >= 30 ? sliced.slice(0, lastSpace) : sliced).replace(/[?!.:;,\s]+$/, '');
  }

  return title || 'Custom Krillion Dive';
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function encodeDiveFallbackPayload(config: DiveConfig): string {
  const json = JSON.stringify(config);
  const bytes = new TextEncoder().encode(json);
  return toBase64Url(bytes);
}

export function decodeDiveFallbackPayload(encoded: string): DiveConfig | null {
  try {
    const bytes = fromBase64Url(encoded.trim());
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    return normalizeImportedDiveJson(parsed);
  } catch {
    return null;
  }
}

/**
 * Supports importing:
 * 1. Native CustomKrillion DiveConfig JSON
 * 2. GitHub Lionel-Messi-10/deep-dive JSON ({ title, questions/prompts: [{ question/prompt, answers: [...] }] })
 * 3. everythingle-style JSON exports
 */
export function normalizeImportedDiveJson(
  raw: unknown,
  options?: { allowEmptyDraft?: boolean; allowOpenPrompts?: boolean }
): DiveConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const allowEmptyDraft = Boolean(options?.allowEmptyDraft);
  const allowOpenPrompts = Boolean(options?.allowOpenPrompts);
  const obj = raw as Record<string, unknown>;

  const rawPrompts = Array.isArray(obj.prompts)
    ? obj.prompts
    : Array.isArray(obj.questions)
      ? obj.questions
      : Array.isArray(obj.rounds)
        ? obj.rounds
        : null;

  if (!rawPrompts || rawPrompts.length === 0) return null;

  const prompts: PromptConfig[] = [];

  for (let i = 0; i < Math.min(MAX_DIVE_PROMPTS, rawPrompts.length); i++) {
    const p = rawPrompts[i] as Record<string, unknown>;
    if (!p || typeof p !== 'object') continue;
    const rawPromptText = String(p.prompt ?? p.question ?? p.category ?? p.title ?? '').trim();
    const promptText = allowEmptyDraft ? rawPromptText : rawPromptText || `Round ${i + 1}`;
    const rawAnswers = p.answers || p.words || p.options;
    let answers: AnswerEntry[] = [];

    if (typeof rawAnswers === 'string') {
      answers = parseBulkAnswers(rawAnswers);
    } else if (Array.isArray(rawAnswers)) {
      answers = rawAnswers
        .map((a, idx): AnswerEntry | null => {
          if (typeof a === 'string') {
            return { text: a.trim(), tier: idx === 0 ? 'plankton' : 'schooler' };
          }
          if (a && typeof a === 'object') {
            const rec = a as Record<string, unknown>;
            const text = String(rec.text || rec.word || rec.answer || rec.value || '').trim();
            if (!text) return null;
            let tier: RarityTier =
              parseTierToken(String(rec.tier || rec.rarity || rec.rank || '')) || 'schooler';
            if (typeof rec.points === 'number') {
              if (rec.points >= 110) tier = 'krillion';
              else if (rec.points >= 80) tier = 'deep_cut';
              else if (rec.points >= 50) tier = 'rare';
              else if (rec.points >= 25) tier = 'schooler';
              else if (rec.points >= 14) tier = 'too_clever';
              else tier = 'plankton';
            }
            const note = rec.note || rec.description ? String(rec.note || rec.description).slice(0, 60) : undefined;
            const aliases = Array.isArray(rec.aliases)
              ? rec.aliases.map((x) => String(x).trim()).filter(Boolean)
              : undefined;
            return {
              text,
              tier,
              ...(note ? { note } : {}),
              ...(aliases?.length ? { aliases } : {}),
            };
          }
          return null;
        })
        .filter((x): x is AnswerEntry => x !== null);
    } else if (rawAnswers && typeof rawAnswers === 'object') {
      // Map of { word: tierOrPoints } in some deep-dive exports
      for (const [word, val] of Object.entries(rawAnswers as Record<string, unknown>)) {
        const cleanWord = word.trim();
        if (!cleanWord) continue;
        const tier = parseTierToken(String(val)) || 'schooler';
        answers.push({ text: cleanWord, tier });
      }
    }

    const isOpenJudge = Boolean(p.openJudge);
    if (answers.length > 0 || allowEmptyDraft || ((allowOpenPrompts || isOpenJudge) && promptText.length > 0)) {
      prompts.push({
        id: String(p.id || `p-${i + 1}`),
        prompt: promptText.slice(0, 140),
        matchMode: p.matchMode === 'strict' ? 'strict' : 'smart',
        ...(isOpenJudge || (allowOpenPrompts && answers.length === 0) ? { openJudge: true } : {}),
        answers: answers.slice(0, 250),
      });
    }
  }

  if (prompts.length === 0) return null;

  const rawTimer = Number(obj.timerSeconds ?? obj.timer ?? 25);
  const allowedTimers = [0, 15, 25, 40, 60];
  const timerSeconds = (allowedTimers.includes(rawTimer) ? rawTimer : 25) as DiveConfig['timerSeconds'];

  const rawRoundsPerGame = Number(obj.roundsPerGame ?? 0);
  const roundsPerGame =
    Number.isFinite(rawRoundsPerGame) && rawRoundsPerGame >= 1
      ? Math.min(MAX_DIVE_PROMPTS, Math.trunc(rawRoundsPerGame))
      : undefined;
  const shufflePrompts = Boolean(obj.shufflePrompts);

  const giftObj = obj.gift && typeof obj.gift === 'object' ? (obj.gift as Record<string, unknown>) : null;
  const cleanTitle = String(obj.title ?? obj.name ?? '').trim().slice(0, 80);

  return {
    title: allowEmptyDraft ? cleanTitle : cleanTitle || 'Custom Krillion Dive',
    subtitle: obj.subtitle ? String(obj.subtitle).slice(0, 140) : undefined,
    creatorName: obj.creatorName ? String(obj.creatorName).slice(0, 32) : undefined,
    timerSeconds,
    defaultMatchMode: obj.defaultMatchMode === 'strict' ? 'strict' : 'smart',
    revealBestAfterRound: obj.revealBestAfterRound !== false,
    ...(shufflePrompts ? { shufflePrompts: true } : {}),
    ...(roundsPerGame ? { roundsPerGame } : {}),
    gift: giftObj
      ? {
          enabled: Boolean(giftObj.enabled),
          recipientName: giftObj.recipientName ? String(giftObj.recipientName).slice(0, 40) : undefined,
          senderName: giftObj.senderName ? String(giftObj.senderName).slice(0, 40) : undefined,
          introMessage: giftObj.introMessage ? String(giftObj.introMessage).slice(0, 240) : undefined,
          finaleMessage: giftObj.finaleMessage ? String(giftObj.finaleMessage).slice(0, 240) : undefined,
        }
      : undefined,
    prompts,
  };
}
