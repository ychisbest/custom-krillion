/**
 * Pure helpers for Remix challenge naming and rescuing malformed shortlinks.
 * Shared across browser UI components, Cloudflare Worker, and unit tests.
 */

const ASSET_TAIL_RE =
  /^\/?[^/%?#\s]+\.(?:js|mjs|css|map|html|htm|png|jpg|jpeg|webp|gif|svg|ico|json|xml|txt|woff2?)$/i;
const DIRECT_ASSET_EXT_RE =
  /^\.(?:js|mjs|css|map|html|htm|png|jpg|jpeg|webp|gif|svg|ico|json|xml|txt|woff2?)$/i;
const PLACEHOLDER_PLAYER_RE =
  /^(my|me|i|anonymous|anonymous diver|challenger|diver #\d+)$/i;
const EXISTING_REVENGE_PREFIX_RE =
  /^(?:[^:]{1,24}(?:'s|'|\u2019s|\u2019)\s+|my\s+)?revenge:\s*/i;

/**
 * Formats a grammatical Remix challenge title that avoids placeholder possessives
 * like "My's Revenge" and strips stacked "X's Revenge:" prefixes on Gen-2+ chains.
 */
export function buildDefaultRemixTitle(rawPlayerName: string, baseTitle: string): string {
  const trimmedTitle = baseTitle.trim();
  const cleanBase = trimmedTitle.replace(EXISTING_REVENGE_PREFIX_RE, '').trim() || trimmedTitle || 'Dive';
  const trimmedName = rawPlayerName.trim();

  if (!trimmedName || PLACEHOLDER_PLAYER_RE.test(trimmedName)) {
    return `Revenge: ${cleanBase}`.slice(0, 56);
  }

  const who = trimmedName.slice(0, 14);
  const possessive = /s$/i.test(who) ? `${who}'` : `${who}'s`;
  return `${possessive} Revenge: ${cleanBase}`.slice(0, 56);
}

/**
 * Extracts a short dive code when messaging/share clients append share copy or
 * punctuation onto `/d/:code` or `/c/:code`, returning `null` for clean canonical
 * routes, long non-code paths, or static asset requests.
 */
export function extractDirtyShortCode(pathname: string, prefix: 'd' | 'c' | 'p'): string | null {
  const match = pathname.match(new RegExp(`^/${prefix}/([A-Za-z0-9_-]{4,16})(.+)$`));
  if (!match) return null;

  const code = match[1];
  const tail = match[2];

  if (tail === '/') return null;
  if (code.toLowerCase() === 'index') return null;
  if (/^[A-Za-z0-9_-]/.test(tail)) return null;
  if (ASSET_TAIL_RE.test(tail)) return null;
  if (DIRECT_ASSET_EXT_RE.test(tail)) return null;

  return code.toLowerCase();
}

/**
 * Prevents creators testing or re-opening their own dives from accidentally
 * linking a brand-new Maker deck as a Remix child of their own dive.
 */
export function shouldAttachLineageAsParent(
  lineageDiveId: string | null | undefined,
  ownedDiveIds: readonly string[]
): boolean {
  const normalizedLineageId = String(lineageDiveId || '').trim().toLowerCase();
  if (!normalizedLineageId) return false;

  const ownedSet = new Set(
    ownedDiveIds.map((id) => String(id || '').trim().toLowerCase()).filter(Boolean)
  );
  return !ownedSet.has(normalizedLineageId);
}
