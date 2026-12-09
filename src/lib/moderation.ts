const STEM_BLOCKED_RE =
  /(?:nigg|fagg|fuck|shit|bitch|cunt|whor|slut|porn|pedo|rape|nazi|hitler|childporn)/i;
const BOUNDED_BLOCKED_RE = /\b(?:kys|xxx)\b/i;
const PUBLIC_CONTACT_RE = /(?:https?:\/\/|discord\.gg|\.com\b|\.net\b|\.org\b|@\w|\d{7,})/i;

/**
 * Normalizes common leetspeak & separator obfuscation before moderation checks.
 * Preserves spaces between separate words so bounded checks (\bkys\b) stay accurate,
 * while also scanning a separator-collapsed stream for disguised stems (e.g. "f.u.c.k", "s1ut").
 */
function normalizeModerationText(raw: string): { spaced: string; compact: string } {
  const lowered = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const deLeeted = lowered
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's');

  const spaced = deLeeted.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const compact = deLeeted.replace(/[^\p{L}\p{N}]/gu, '');
  return { spaced, compact };
}

export function containsBlockedContent(raw: string, strictPublic = false): boolean {
  const input = String(raw || '').trim();
  if (!input) return false;

  if (strictPublic && PUBLIC_CONTACT_RE.test(input)) {
    return true;
  }

  const { spaced, compact } = normalizeModerationText(input);
  if (STEM_BLOCKED_RE.test(spaced) || STEM_BLOCKED_RE.test(compact)) {
    return true;
  }
  if (BOUNDED_BLOCKED_RE.test(spaced) || BOUNDED_BLOCKED_RE.test(input)) {
    return true;
  }
  return false;
}
