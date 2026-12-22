export type RouteGroup =
  | 'home'
  | 'shared_dive'
  | 'code_entry'
  | 'puffer_party'
  | 'puffer_room'
  | 'prompts'
  | 'reel_studio'
  | 'friends'
  | 'discord'
  | 'template'
  | 'vertical'
  | 'guide'
  | 'legal'
  | 'not_found'
  | 'other';

export type AnalyticsPrimitive = string | number | boolean;

const EVENT_NAME_RE = /^[a-z][a-z0-9_]{1,47}$/;
const SENSITIVE_KEY_RE = /(email|e-mail|pass(word)?|pwd|secret|token|auth|cookie|phone|mobile|ssn|credit|card)/i;

const SOURCE_RULES: Array<[RegExp, string]> = [
  [/(^|\.)google\./i, 'google'],
  [/(^|\.)bing\.com$/i, 'bing'],
  [/(^|\.)duckduckgo\.com$/i, 'duckduckgo'],
  [/(^|\.)yahoo\.com$/i, 'yahoo'],
  [/(^|\.)tiktok\.com$/i, 'tiktok'],
  [/(^|\.)snapchat\.com$/i, 'snapchat'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/i, 'whatsapp'],
  [/(^|\.)(t\.me|telegram\.org)$/i, 'telegram'],
  [/(^|\.)reddit\.com$|redd\.it$/i, 'reddit'],
  [/(^|\.)discord\.(com|gg)$/i, 'discord'],
  [/(^|\.)github\.(com|io)$/i, 'github'],
  [/^(t\.co|(www\.|mobile\.)?(twitter|x)\.com)$/i, 'twitter'],
  [/(^|\.)(youtube\.com|youtu\.be)$/i, 'youtube'],
  [/(^|\.)instagram\.com$/i, 'instagram'],
];

export function normalizeAnalyticsPath(rawPath: string): string {
  const input = String(rawPath || '/').trim();
  if (!input) return '/';
  const withoutOrigin = input.replace(/^https?:\/\/[^/]+/i, '');
  const pathOnly = (withoutOrigin.split(/[?#]/)[0] || '/').trim();
  let normalized = pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`;
  if (/^\/d\/[A-Za-z0-9_-]{4,16}\/?$/i.test(normalized)) {
    return '/d/:code/';
  }
  if (/^\/p\/[A-Za-z0-9_-]{4,16}\/?$/i.test(normalized)) {
    return '/p/:code/';
  }
  if (/^\/p\/?$/i.test(normalized)) {
    return '/p/';
  }
  if (/^\/c\/[A-Za-z0-9_-]{4,16}\/?$/i.test(normalized)) {
    return '/c/:code/';
  }
  if (/^\/c\/?$/i.test(normalized)) {
    return '/c/';
  }
  if (!normalized.endsWith('/') && !/\.[a-z0-9]{1,8}$/i.test(normalized)) {
    normalized = `${normalized}/`;
  }
  return normalized.slice(0, 80) || '/';
}

export function classifyRouteGroup(rawPath: string): RouteGroup {
  const p = normalizeAnalyticsPath(rawPath);
  if (p === '/') return 'home';
  if (p === '/d/' || p === '/d/:code/' || p.startsWith('/d/')) return 'shared_dive';
  if (p === '/p/' || p === '/p/:code/' || p.startsWith('/p/')) return 'puffer_room';
  if (p === '/puffer-party/' || p.startsWith('/puffer-party/')) return 'puffer_party';
  if (p === '/c/' || p === '/c/:code/' || p.startsWith('/c/')) return 'code_entry';
  if (p === '/prompts/' || p.startsWith('/prompts/')) return 'prompts';
  if (p === '/reel-studio/' || p.startsWith('/reel-studio/')) return 'reel_studio';
  if (p === '/friends/' || p.startsWith('/friends/')) return 'friends';
  if (p === '/discord/' || p.startsWith('/discord/')) return 'discord';
  if (p.startsWith('/templates/')) return 'template';
  if (
    p === '/medical-krillion/' ||
    p === '/sports-krillion/' ||
    p === '/geography-krillion/' ||
    p === '/minecraft-krillion/' ||
    p === '/mun-krillion/' ||
    p === '/law-krillion/' ||
    p === '/ap-gov-krillion/' ||
    p === '/science-krillion/' ||
    p === '/biology-krillion/' ||
    p === '/history-krillion/' ||
    p === '/apush-krillion/' ||
    p === '/chemistry-krillion/' ||
    p === '/pokemon-krillion/' ||
    p === '/marvel-krillion/' ||
    p === '/music-krillion/' ||
    p === '/movie-krillion/' ||
    p === '/nfl-krillion/' ||
    p === '/christmas-krillion/'
  ) {
    return 'vertical';
  }
  if (p === '/guides/' || p.startsWith('/guides/')) {
    return 'guide';
  }
  if (
    p === '/about/' ||
    p === '/changelog/' ||
    p === '/contact/' ||
    p === '/privacy-policy/' ||
    p === '/terms/'
  ) {
    return 'legal';
  }
  if (p.includes('404')) return 'not_found';
  return 'other';
}

export function classifyTrafficSource(
  referrer: string,
  utmSource: string,
  currentHost = ''
): string {
  const utm = String(utmSource || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  if (utm) return utm;

  const ref = String(referrer || '').trim();
  if (!ref) return 'direct';
  let refHost = '';
  try {
    refHost = new URL(ref).hostname.toLowerCase();
  } catch {
    refHost = ref.toLowerCase().replace(/^https?:\/\//, '').split('/')[0] || '';
  }
  if (!refHost) return 'direct';

  const cur = String(currentHost || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
  if (cur && refHost.replace(/^www\./, '') === cur) {
    return 'internal';
  }

  for (const [re, label] of SOURCE_RULES) {
    if (re.test(refHost)) return label;
  }
  return 'other';
}

export function isValidEventName(name: string): boolean {
  return EVENT_NAME_RE.test(String(name || '').trim());
}

export function sanitizeSessionId(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 24);
  return cleaned.length >= 4 ? cleaned : 'anon';
}

export function sanitizeEventProps(props: unknown): Record<string, AnalyticsPrimitive> {
  if (typeof props === 'string') {
    const clean = props.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 120);
    return clean ? { meta: clean } : {};
  }
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    return {};
  }

  const out: Record<string, AnalyticsPrimitive> = {};
  let keys = 0;
  for (const [rawKey, rawVal] of Object.entries(props as Record<string, unknown>)) {
    if (keys >= 12) break;
    const key = rawKey
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 32);
    if (!key || SENSITIVE_KEY_RE.test(key)) continue;

    if (typeof rawVal === 'string') {
      const val = rawVal.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
      if (val !== '') {
        out[key] = val;
        keys += 1;
      }
    } else if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      out[key] = Math.round(rawVal * 100) / 100;
      keys += 1;
    } else if (typeof rawVal === 'boolean') {
      out[key] = rawVal;
      keys += 1;
    }
  }

  let json = JSON.stringify(out);
  if (json.length > 512) {
    const entries = Object.entries(out);
    while (entries.length > 0 && json.length > 512) {
      entries.pop();
      json = JSON.stringify(Object.fromEntries(entries));
    }
    return Object.fromEntries(entries);
  }
  return out;
}
