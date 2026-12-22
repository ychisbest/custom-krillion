import { diveConfigToPufferPacks } from '../src/data/pufferPacks.ts';
import {
  createAnalyticsDayAccumulator,
  formatUtcDay,
  listUtcDaysInRange,
  mergeDayRollups,
  nextUtcDay,
  type AnalyticsDayRollup,
  type RawAnalyticsRow,
} from '../src/lib/analyticsSummary.ts';
import {
  classifyRouteGroup,
  isValidEventName,
  normalizeAnalyticsPath,
  sanitizeEventProps,
  sanitizeSessionId,
} from '../src/lib/analyticsCore.ts';
import {
  MAX_DIVE_CONFIG_JSON_CHARS,
  MAX_DIVE_PROMPTS,
  MAX_DIVE_RAW_BODY_CHARS,
  normalizeImportedDiveJson,
} from '../src/lib/codec.ts';
import { formatScoresCsv, type ScoreExportRow } from '../src/lib/csvExport.ts';
import { normalizeGuess } from '../src/lib/matcher.ts';
import { containsBlockedContent } from '../src/lib/moderation.ts';
import {
  computeRateLimitShardName,
  evaluateRateLimitRules,
  getMatchmakerCoordinatorName,
  isReservedInternalDoName,
  normalizeMatchmakerQueueKey,
  pruneExpiredRateLimitBuckets,
  type RateLimitBucketState,
  type RateLimitRule,
} from '../src/lib/pufferEngine.ts';
import { extractDirtyShortCode } from '../src/lib/shareHelpers.ts';
import { renderDynamicOgPng, renderPufferOgPng } from './ogPng.ts';
import { PufferRoom, type PufferRoomMeta } from './pufferRoom.ts';

export { PufferRoom };

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  PUFFER_ROOM?: DurableObjectNamespace;
  ANALYTICS_READ_TOKEN?: string;
  TELEMETRY_FORWARD_URL?: string;
}

interface DiveRow {
  id: string;
  title: string;
  creator_name: string;
  config_json: string;
  plays: number;
  created_at: string;
  parent_dive_id: string | null;
  root_dive_id: string | null;
  gen: number;
  share_channel: string;
}

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const BOT_UA_RE = /bot|crawl|spider|headless|lighthouse|pingdom|curl|python|wget|uptime|slurp|bingpreview|ahrefs|semrush|discordbot|twitterbot|facebookexternalhit|whatsapp|telegrambot|slackbot|applebot|imessage/i;
const ALLOWED_ORIGIN_RE = /^https:\/\/(?:www\.)?customkrillion\.com$|^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;
const MAX_SCORES_PER_DIVE = 10_000;
const EXPORT_CSV_BATCH_SIZE = 2_500;
const POST_SCORE_RATE_LIMIT_PER_HOUR = 600;
const CREATE_DIVE_RATE_LIMIT_PER_HOUR = 30;
const EXPORT_CSV_RATE_LIMIT_PER_HOUR = 60;

const MEMORY_RATE_BUCKETS = new Map<string, { count: number; resetAtMs: number }>();

function checkMemoryRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const nowMs = Date.now();
  if (MEMORY_RATE_BUCKETS.size > 4000) {
    for (const [k, v] of MEMORY_RATE_BUCKETS) {
      if (nowMs >= v.resetAtMs) MEMORY_RATE_BUCKETS.delete(k);
    }
  }
  const cur = MEMORY_RATE_BUCKETS.get(key);
  if (!cur || nowMs >= cur.resetAtMs) {
    MEMORY_RATE_BUCKETS.set(key, { count: 1, resetAtMs: nowMs + windowMs });
    return true;
  }
  if (cur.count >= maxRequests) return false;
  cur.count += 1;
  return true;
}

const ROOM_CREATE_RATE_RULES: RateLimitRule[] = [
  { name: 'burst', limit: 8, windowMs: 60_000 },
  { name: 'hourly', limit: 60, windowMs: 3_600_000 },
];

const MM_POST_RATE_RULES: RateLimitRule[] = [
  { name: 'burst', limit: 20, windowMs: 60_000 },
  { name: 'hourly', limit: 200, windowMs: 3_600_000 },
];

const MEMORY_RL_BUCKETS: RateLimitBucketState = {};

/**
 * Checks global fixed-window rate limits across a 16-way IP-sharded Durable Object pool,
 * falling back atomically to isolate-local multi-rule buckets if the DO RPC transiently fails.
 */
async function checkGlobalRateLimit(
  env: Env,
  namespace: string,
  ip: string,
  rules: RateLimitRule[]
): Promise<{ allowed: boolean; retryAfterSec: number; blockedBy: string | null }> {
  if (env.PUFFER_ROOM) {
    try {
      const shardName = computeRateLimitShardName(namespace, ip, 16);
      const stub = env.PUFFER_ROOM.get(env.PUFFER_ROOM.idFromName(shardName));
      const res = await stub.fetch('https://puffer.internal/rl/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: ip, rules }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          allowed?: boolean;
          retryAfterSec?: number;
          blockedBy?: string | null;
        };
        if (typeof data.allowed === 'boolean') {
          return {
            allowed: data.allowed,
            retryAfterSec: Math.max(0, Number(data.retryAfterSec ?? 60)),
            blockedBy: data.blockedBy ?? null,
          };
        }
      }
    } catch {
      // Fall back to atomic isolate-local multi-rule limiter on unexpected DO RPC failure
    }
  }

  const nowMs = Date.now();
  pruneExpiredRateLimitBuckets(MEMORY_RL_BUCKETS, nowMs, 2500);
  return evaluateRateLimitRules(MEMORY_RL_BUCKETS, `${namespace}:${ip}`, rules, nowMs);
}

function safeStringField(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

async function parseJsonObjectBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  let raw = '';
  try {
    raw = await request.text();
  } catch {
    return { ok: false, status: 400, error: 'Unable to read request body.' };
  }
  if (raw.length > maxBytes) {
    return { ok: false, status: 413, error: 'Request payload too large.' };
  }
  if (!raw.trim()) {
    return { ok: true, data: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON body.' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: 'Expected a JSON object body.' };
  }
  return { ok: true, data: parsed as Record<string, unknown> };
}

const MIRROR_EVENTS = new Set([
  'page_view',
  'ad_rendered',
  'ad_blocked',
  'ad_viewable',
  'smartlink_fire',
  'dive_start',
  'dive_finish',
  'maker_publish_success',
  'reel_play',
  'dive_remix_publish',
  'puffer_start',
  'puffer_finish',
  'puffer_room_create',
  'puffer_room_join',
  'puffer_matchmake',
  'puffer_override',
  'puffer_invite_copy',
  'pro_probe_click',
]);

let schemaReady = false;
let schemaPromise: Promise<void> | null = null;

async function ensureColumn(
  db: D1Database,
  table: string,
  column: string,
  definitionSql: string
): Promise<boolean> {
  const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  const exists = (info.results || []).some((r) => r.name === column);
  if (!exists) {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definitionSql}`).run();
    return true;
  }
  return false;
}

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  if (schemaPromise) return schemaPromise;
  schemaPromise = (async () => {
    try {
      await db.batch([
        db.prepare(`CREATE TABLE IF NOT EXISTS dives (
          id TEXT PRIMARY KEY,
          edit_token_hash TEXT NOT NULL,
          title TEXT NOT NULL,
          creator_name TEXT NOT NULL DEFAULT 'Diver',
          config_json TEXT NOT NULL,
          visibility TEXT NOT NULL DEFAULT 'unlisted',
          plays INTEGER NOT NULL DEFAULT 0,
          parent_dive_id TEXT,
          root_dive_id TEXT,
          gen INTEGER NOT NULL DEFAULT 0,
          share_channel TEXT NOT NULL DEFAULT 'direct',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`),
        db.prepare(`CREATE TABLE IF NOT EXISTS scores (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          dive_id TEXT NOT NULL,
          player_name TEXT NOT NULL,
          depth INTEGER NOT NULL,
          score INTEGER NOT NULL,
          grid_text TEXT NOT NULL DEFAULT '',
          funny_miss TEXT NOT NULL DEFAULT '',
          client_run_id TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_scores_dive_rank ON scores(dive_id, depth DESC, score DESC, id ASC)`),
        db.prepare(`CREATE TABLE IF NOT EXISTS missed_answers (
          dive_id TEXT NOT NULL,
          prompt_idx INTEGER NOT NULL,
          word TEXT NOT NULL,
          display_word TEXT NOT NULL,
          hits INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (dive_id, prompt_idx, word)
        )`),
        db.prepare(`CREATE TABLE IF NOT EXISTS rate_limits (
          bucket_key TEXT PRIMARY KEY,
          hits INTEGER NOT NULL DEFAULT 1,
          window_start INTEGER NOT NULL
        )`),
        db.prepare(`CREATE TABLE IF NOT EXISTS analytics_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          ts_utc TEXT NOT NULL,
          session_id TEXT NOT NULL,
          event TEXT NOT NULL,
          path TEXT NOT NULL DEFAULT '/',
          route_group TEXT NOT NULL DEFAULT 'other',
          source TEXT NOT NULL DEFAULT 'direct',
          device TEXT NOT NULL DEFAULT 'desktop',
          country TEXT NOT NULL DEFAULT 'XX',
          props_json TEXT NOT NULL DEFAULT '{}'
        )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_analytics_ts_event ON analytics_events(ts_utc, event)`),
        db.prepare(`CREATE TABLE IF NOT EXISTS analytics_daily_snapshots (
          day TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          computed_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`),
      ]);

      // Self-heal pre-0004 schemas cleanly on first boot
      await ensureColumn(db, 'dives', 'parent_dive_id', 'TEXT');
      await ensureColumn(db, 'dives', 'root_dive_id', 'TEXT');
      await ensureColumn(db, 'dives', 'gen', 'INTEGER NOT NULL DEFAULT 0');
      await ensureColumn(db, 'dives', 'share_channel', "TEXT NOT NULL DEFAULT 'direct'");
      await ensureColumn(db, 'scores', 'client_run_id', 'TEXT');

      await db.batch([
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_dives_visibility_plays ON dives(visibility, plays DESC)`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_dives_created_at ON dives(created_at)`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_dives_lineage ON dives(root_dive_id, parent_dive_id)`),
        db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS idx_scores_dive_run ON scores(dive_id, client_run_id) WHERE client_run_id IS NOT NULL`),
      ]);

      schemaReady = true;
    } finally {
      schemaPromise = null;
    }
  })();
  return schemaPromise;
}

function randomChars(len: number): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

function jsonResp(body: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function getClientIp(req: Request): string {
  return (
    req.headers.get('CF-Connecting-IP') ||
    req.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    '127.0.0.1'
  );
}

async function checkRateLimit(db: D1Database, action: string, ip: string, maxPerHour: number): Promise<boolean> {
  const hourBucket = Math.floor(Date.now() / 3600_000);
  const ipHash = (await sha256Hex(`rl:${ip}`)).slice(0, 16);
  const key = `${action}:${hourBucket}:${ipHash}`;

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, hits, window_start)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET hits = hits + 1
       RETURNING hits`
    )
    .bind(key, hourBucket)
    .first<{ hits: number }>();

  return Number(row?.hits || 1) <= maxPerHour;
}

function getEdgeCache(): Cache | null {
  try {
    return (caches as unknown as { default?: Cache }).default || null;
  } catch {
    return null;
  }
}

function diveCacheRequest(diveId: string): Request {
  return new Request(`https://cache.internal/v1/dive/${encodeURIComponent(diveId)}`, { method: 'GET' });
}

function statsCacheRequest(diveId: string): Request {
  return new Request(`https://cache.internal/v1/stats/${encodeURIComponent(diveId)}`, { method: 'GET' });
}

async function readDiveCached(
  env: Env,
  ctx: ExecutionContext,
  diveId: string
): Promise<DiveRow | null> {
  const cache = getEdgeCache();
  const cacheKey = diveCacheRequest(diveId);
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        return (await hit.json()) as DiveRow;
      }
    } catch {}
  }

  await ensureSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT id, title, creator_name, config_json, plays, created_at,
            parent_dive_id, root_dive_id, gen, share_channel
     FROM dives WHERE id = ?`
  )
    .bind(diveId)
    .first<DiveRow>();

  if (row && cache) {
    try {
      ctx.waitUntil(
        cache.put(
          cacheKey,
          new Response(JSON.stringify(row), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=60',
            },
          })
        )
      );
    } catch {}
  }
  return row || null;
}

async function invalidateDiveEdgeCaches(diveId: string): Promise<void> {
  const cache = getEdgeCache();
  if (!cache) return;
  try {
    await Promise.all([
      cache.delete(diveCacheRequest(diveId)),
      cache.delete(statsCacheRequest(diveId)),
    ]);
  } catch {}
}

interface RawScoreInput {
  playerName?: unknown;
  depth?: unknown;
  score?: unknown;
  gridText?: unknown;
  funnyMiss?: unknown;
}

/** Sanitizes leaderboard submission or seedScore fields identically across dive creation and score posting. */
function sanitizeScorePayload(raw: RawScoreInput, fallbackName = 'Diver') {
  const cleanName = String(raw.playerName || fallbackName).trim().slice(0, 20);
  const safeName = containsBlockedContent(cleanName, false) ? fallbackName : cleanName || fallbackName;
  const depth = Math.max(0, Math.min(20_000, Math.trunc(Number(raw.depth) || 0)));
  const score = Math.max(0, Math.min(5_000, Math.trunc(Number(raw.score) || 0)));
  const gridText = String(raw.gridText || '').slice(0, 80);
  const rawFunny = String(raw.funnyMiss || '').trim().slice(0, 32);
  const funnyMiss = containsBlockedContent(rawFunny, false) ? '' : rawFunny;
  return { safeName, depth, score, gridText, funnyMiss };
}

function bumpDivePlaysAsync(
  env: Env,
  ctx: ExecutionContext,
  diveId: string,
  currentPlays: number,
  userAgent: string
): number {
  if (!userAgent || BOT_UA_RE.test(userAgent)) {
    return currentPlays;
  }
  if (currentPlays < 200) {
    ctx.waitUntil(
      env.DB.prepare('UPDATE dives SET plays = plays + 1 WHERE id = ?')
        .bind(diveId)
        .run()
        .catch(() => {})
    );
    return currentPlays + 1;
  }
  // Sample 10% at high volume to prevent D1 hot-row write contention
  if (Math.random() < 0.1) {
    ctx.waitUntil(
      env.DB.prepare('UPDATE dives SET plays = plays + 10 WHERE id = ?')
        .bind(diveId)
        .run()
        .catch(() => {})
    );
  }
  return currentPlays;
}

async function getStatsPayload(db: D1Database, diveId: string) {
  const [lbRows, missedRows, countRow] = await Promise.all([
    db
      .prepare(
        `SELECT player_name AS playerName, depth, score, grid_text AS gridText, funny_miss AS funnyMiss, created_at AS createdAt
         FROM scores WHERE dive_id = ?
         ORDER BY depth DESC, score DESC, id ASC
         LIMIT 20`
      )
      .bind(diveId)
      .all<{
        playerName: string;
        depth: number;
        score: number;
        gridText: string;
        funnyMiss?: string;
        createdAt?: string;
      }>(),
    db
      .prepare(
        `SELECT prompt_idx AS promptIdx, word, display_word AS displayWord, hits
         FROM missed_answers WHERE dive_id = ?
         ORDER BY hits DESC, updated_at DESC
         LIMIT 24`
      )
      .bind(diveId)
      .all<{ promptIdx: number; word: string; displayWord: string; hits: number }>(),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM scores WHERE dive_id = ?')
      .bind(diveId)
      .first<{ cnt: number }>(),
  ]);

  const results = lbRows.results || [];
  return {
    leaderboard: results,
    topMissed: missedRows.results || [],
    totalScores: Number(countRow?.cnt ?? results.length),
  };
}

async function getCachedStatsPayload(env: Env, ctx: ExecutionContext, diveId: string) {
  const cache = getEdgeCache();
  const statsKey = statsCacheRequest(diveId);
  if (cache) {
    try {
      const hit = await cache.match(statsKey);
      if (hit) {
        const parsed = (await hit.json()) as {
          ok?: boolean;
          leaderboard?: Array<{ playerName: string; depth: number; score: number; gridText: string; funnyMiss?: string; createdAt?: string }>;
          topMissed?: Array<{ promptIdx: number; word: string; displayWord: string; hits: number }>;
          totalScores?: number;
        };
        if (parsed && Array.isArray(parsed.leaderboard)) {
          return {
            leaderboard: parsed.leaderboard,
            topMissed: parsed.topMissed || [],
            totalScores:
              typeof parsed.totalScores === 'number'
                ? parsed.totalScores
                : parsed.leaderboard.length,
          };
        }
      }
    } catch {}
  }

  await ensureSchema(env.DB);
  const stats = await getStatsPayload(env.DB, diveId);
  if (cache) {
    try {
      ctx.waitUntil(
        cache.put(
          statsKey,
          new Response(JSON.stringify({ ok: true, ...stats }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'public, max-age=15',
            },
          })
        )
      );
    } catch {}
  }
  return stats;
}

function renderDynamicOgSvg(title: string, promptCount: number, creator: string, plays: number): string {
  const safeTitle = escapeHtml(title.slice(0, 46).toUpperCase());
  const safeCreator = escapeHtml(creator.slice(0, 28) || 'CustomKrillion Diver');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0d1e38"/>
      <stop offset="55%" stop-color="#050a14"/>
      <stop offset="100%" stop-color="#020409"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <rect x="44" y="44" width="1112" height="542" fill="#0a1523" stroke="#1b3050" stroke-width="6"/>
  <rect x="56" y="56" width="1088" height="518" fill="none" stroke="#4de3ff" stroke-opacity="0.5" stroke-width="2"/>
  <rect x="92" y="92" width="320" height="44" fill="#101d33" stroke="#ff5d8f" stroke-width="3"/>
  <text x="116" y="122" fill="#ff5d8f" font-family="ui-monospace, monospace" font-size="22" font-weight="700" letter-spacing="2">CUSTOM KRILLION</text>
  <text x="92" y="242" fill="#e8f1ff" font-family="ui-monospace, monospace" font-size="52" font-weight="800">${safeTitle}</text>
  <text x="92" y="314" fill="#7d93b8" font-family="ui-monospace, monospace" font-size="26">${promptCount} PROMPTS · RARER ANSWERS SINK DEEPER · SMART AUTOCORRECT</text>
  <g transform="translate(92, 376)">
    <rect x="0" y="0" width="156" height="46" fill="#0b1526" stroke="#8fa3c4" stroke-width="2"/>
    <text x="18" y="30" fill="#8fa3c4" font-family="ui-monospace, monospace" font-size="19" font-weight="700">PLANKTON +10</text>
    <rect x="172" y="0" width="166" height="46" fill="#0b1526" stroke="#4de3ff" stroke-width="2"/>
    <text x="190" y="30" fill="#4de3ff" font-family="ui-monospace, monospace" font-size="19" font-weight="700">SCHOOLER +30</text>
    <rect x="354" y="0" width="136" height="46" fill="#0b1526" stroke="#ff5252" stroke-width="2"/>
    <text x="374" y="30" fill="#ff5252" font-family="ui-monospace, monospace" font-size="19" font-weight="700">RARE +60</text>
    <rect x="506" y="0" width="290" height="46" fill="#171223" stroke="#ffd166" stroke-width="2"/>
    <text x="526" y="30" fill="#ffd166" font-family="ui-monospace, monospace" font-size="19" font-weight="700">ONE IN A KRILLION +120</text>
  </g>
  <text x="92" y="518" fill="#4de3ff" font-family="ui-monospace, monospace" font-size="24">BY ${safeCreator.toUpperCase()} · ${plays} DIVES · CUSTOMKRILLION.COM</text>
</svg>`;
}

function sanitizeChannel(raw: unknown): string {
  const s = String(raw || 'direct')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  return s || 'direct';
}

function parseVsQueryTarget(
  rawVs: string | null,
  rawDepth: string | null
): { name: string; depth: number; normalized: string } | null {
  const vsStr = String(rawVs || '').trim();
  if (!vsStr) return null;
  let namePart = vsStr;
  let depthPart = String(rawDepth || '').trim();
  if (vsStr.includes(':')) {
    const idx = vsStr.indexOf(':');
    namePart = vsStr.slice(0, idx);
    depthPart = vsStr.slice(idx + 1);
  }
  const cleanName = namePart.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 16);
  const cleanDepth = Math.trunc(Number(depthPart.replace(/[^0-9]/g, '')));
  if (!cleanName || !Number.isFinite(cleanDepth) || cleanDepth <= 0) return null;
  return {
    name: cleanName,
    depth: cleanDepth,
    normalized: `${cleanName}:${cleanDepth}`,
  };
}

function sanitizeCodeParam(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  return /^[a-z0-9_-]{4,16}$/.test(s) ? s : '';
}

function buildMirrorMeta(path: string, props: Record<string, string | number | boolean>): string {
  if (typeof props.meta === 'string' && props.meta) {
    return `${props.meta}:${path}`.slice(0, 120);
  }
  const bits = Object.entries(props)
    .slice(0, 3)
    .map(([k, v]) => `${k}=${v}`);
  return (bits.length > 0 ? `${bits.join(',')}:${path}` : path).slice(0, 120);
}

interface CleanAnalyticsItem {
  ts_utc: string;
  session_id: string;
  event: string;
  path: string;
  route_group: string;
  source: string;
  device: string;
  country: string;
  props_json: string;
  mirror_meta: string;
}

async function mirrorTelemetry(forwardUrl: string, userAgent: string, items: CleanAnalyticsItem[]): Promise<void> {
  const candidates = items.filter((item) => MIRROR_EVENTS.has(item.event));
  if (!forwardUrl || candidates.length === 0) return;

  await Promise.allSettled(
    candidates.map((item) =>
      fetch(forwardUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://customkrillion.com',
          'User-Agent': userAgent || 'Mozilla/5.0',
        },
        body: JSON.stringify({
          site: 'customkrillion.com',
          event: item.event,
          meta: item.mirror_meta,
          locale: 'en',
          device: item.device,
        }),
      })
    )
  );
}

async function fetchHtmlAsset(env: Env, url: URL, targetPath: string): Promise<string> {
  let shellRes = await env.ASSETS.fetch(
    new Request(new URL(targetPath, url.origin).toString(), {
      method: 'GET',
      headers: { Accept: 'text/html' },
    })
  );
  if ((shellRes.status === 307 || shellRes.status === 308) && shellRes.headers.get('Location')) {
    const redirectTarget = new URL(shellRes.headers.get('Location')!, url.origin);
    shellRes = await env.ASSETS.fetch(
      new Request(redirectTarget.toString(), {
        method: 'GET',
        headers: { Accept: 'text/html' },
      })
    );
  }
  return shellRes.text();
}

async function handleAnalyticsIngest(
  request: Request,
  env: Env,
  ctx: ExecutionContext
): Promise<Response> {
  const ua = request.headers.get('User-Agent') || '';
  if (!ua || BOT_UA_RE.test(ua)) {
    return new Response(null, { status: 204 });
  }

  const origin = (request.headers.get('Origin') || '').trim();
  if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
    return new Response(null, { status: 204 });
  }

  const ip = getClientIp(request);
  if (!checkMemoryRateLimit(`ev:${ip}`, 360, 3600_000)) {
    return new Response(null, { status: 204 });
  }

  const rawText = await request.text();
  if (!rawText || rawText.length > 24_000) {
    return new Response(null, { status: 204 });
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawText);
  } catch {
    return new Response(null, { status: 204 });
  }

  const defaultSession = sanitizeSessionId(body.sessionId);
  const defaultSource = sanitizeChannel(body.source);
  const defaultDevice = body.device === 'mobile' ? 'mobile' : 'desktop';
  const defaultPath = normalizeAnalyticsPath(String(body.path || '/'));
  const cfCountry = String((request.cf as { country?: unknown } | undefined)?.country || 'XX')
    .replace(/[^A-Za-z]/g, '')
    .toUpperCase()
    .slice(0, 8) || 'XX';

  const rawList: unknown[] = Array.isArray(body.events)
    ? body.events.slice(0, 25)
    : [body];

  const baseTs = Date.now();
  const rows: CleanAnalyticsItem[] = [];

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const event = String(rec.event || '').trim();
    if (!isValidEventName(event)) continue;

    const path = normalizeAnalyticsPath(String(rec.path || defaultPath));
    const props = sanitizeEventProps(rec.props !== undefined ? rec.props : rec.meta);
    rows.push({
      ts_utc: new Date(baseTs + i).toISOString(),
      session_id: rec.sessionId ? sanitizeSessionId(rec.sessionId) : defaultSession,
      event,
      path,
      route_group: classifyRouteGroup(path),
      source: rec.source ? sanitizeChannel(rec.source) : defaultSource,
      device: rec.device === 'mobile' ? 'mobile' : defaultDevice,
      country: cfCountry,
      props_json: JSON.stringify(props),
      mirror_meta: buildMirrorMeta(path, props),
    });
  }

  if (rows.length === 0) {
    return new Response(null, { status: 204 });
  }

  // Non-blocking D1 batch write + telemetry mirror in waitUntil so beacon never blocks client
  ctx.waitUntil(
    (async () => {
      try {
        await ensureSchema(env.DB);
        await env.DB.batch(
          rows.map((r) =>
            env.DB.prepare(
              `INSERT INTO analytics_events
               (ts_utc, session_id, event, path, route_group, source, device, country, props_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              r.ts_utc,
              r.session_id,
              r.event,
              r.path,
              r.route_group,
              r.source,
              r.device,
              r.country,
              r.props_json
            )
          )
        );
      } catch {}
    })()
  );

  const forwardUrl = (env.TELEMETRY_FORWARD_URL || '').trim();
  if (forwardUrl) {
    ctx.waitUntil(mirrorTelemetry(forwardUrl, ua, rows));
  }

  return new Response(null, { status: 204 });
}

const ANALYTICS_CHUNK_SIZE = 10_000;
const ANALYTICS_MAX_CHUNKS = 10;
const MAX_SNAPSHOT_BACKFILL_DAYS = 14;
const RAW_RETENTION_DAYS = 35;

interface RawAnalyticsCursorRow extends RawAnalyticsRow {
  id: number;
}

/** Fallback SQL aggregator used only when a single UTC day exceeds ANALYTICS_SINGLE_PASS_LIMIT raw rows. */
async function computeRangeRollupSqlFallback(
  db: D1Database,
  startIso: string,
  endIso: string,
  dayLabel: string
): Promise<AnalyticsDayRollup> {
  const [
    sessionSummaryRow,
    eventsRows,
    routeRows,
    sourceRows,
    deviceRows,
    countryRows,
    propsBucketRows,
    scrollRows,
    errorRows,
  ] = await Promise.all([
    db.prepare(
      `SELECT
         COALESCE(SUM(total_cnt), 0) AS total_events,
         COUNT(*) AS unique_sessions,
         COALESCE(SUM(pv_cnt), 0) AS page_views,
         COALESCE(SUM(CASE WHEN non_passive_cnt > 0 THEN 1 ELSE 0 END), 0) AS engaged_sessions,
         COALESCE(SUM(CASE WHEN total_cnt <= 1 THEN 1 ELSE 0 END), 0) AS single_event_sessions,
         COALESCE(SUM(is_ret), 0) AS returning_sessions,
         COALESCE(SUM(is_viral), 0) AS viral_entry_sessions,
         COALESCE(SUM(is_shared_fin), 0) AS shared_finish_sessions
       FROM (
         SELECT
           session_id,
           COUNT(*) AS total_cnt,
           SUM(CASE WHEN event = 'page_view' THEN 1 ELSE 0 END) AS pv_cnt,
           SUM(CASE WHEN event NOT IN ('page_view', 'engaged_time', 'scroll_depth', 'ad_rendered', 'ad_blocked') THEN 1 ELSE 0 END) AS non_passive_cnt,
           MAX(CASE WHEN event = 'page_view' AND json_extract(props_json, '$.is_return') = 1 THEN 1 ELSE 0 END) AS is_ret,
           MAX(CASE WHEN event IN ('page_view', 'shared_dive_load') AND (
             (COALESCE(json_extract(props_json, '$.ch'), '') != '' AND COALESCE(json_extract(props_json, '$.ch'), 'direct') != 'direct')
             OR CAST(COALESCE(json_extract(props_json, '$.gen'), 0) AS INTEGER) >= 1
           ) THEN 1 ELSE 0 END) AS is_viral,
           MAX(CASE WHEN event = 'dive_finish' AND (path = '/d/:code/' OR json_extract(props_json, '$.mode') = 'shared') THEN 1 ELSE 0 END) AS is_shared_fin
         FROM analytics_events
         WHERE ts_utc >= ? AND ts_utc < ?
         GROUP BY session_id
       )`
    )
      .bind(startIso, endIso)
      .first<{
        total_events: number;
        unique_sessions: number;
        page_views: number;
        engaged_sessions: number;
        single_event_sessions: number;
        returning_sessions: number;
        viral_entry_sessions: number;
        shared_finish_sessions: number;
      }>(),

    db.prepare(
      `SELECT event, COUNT(*) AS count, COUNT(DISTINCT session_id) AS sessions
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ?
       GROUP BY event
       ORDER BY count DESC`
    )
      .bind(startIso, endIso)
      .all<{ event: string; count: number; sessions: number }>(),

    db.prepare(
      `SELECT
         route_group,
         COUNT(DISTINCT session_id) AS sessions,
         SUM(CASE WHEN event = 'page_view' THEN 1 ELSE 0 END) AS views
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ?
       GROUP BY route_group
       ORDER BY views DESC`
    )
      .bind(startIso, endIso)
      .all<{ route_group: string; sessions: number; views: number }>(),

    db.prepare(
      `SELECT source, COUNT(DISTINCT session_id) AS sessions, COUNT(*) AS events
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ? AND event = 'page_view'
       GROUP BY source
       ORDER BY sessions DESC`
    )
      .bind(startIso, endIso)
      .all<{ source: string; sessions: number; events: number }>(),

    db.prepare(
      `SELECT device, COUNT(DISTINCT session_id) AS sessions, COUNT(*) AS views
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ? AND event = 'page_view'
       GROUP BY device
       ORDER BY sessions DESC`
    )
      .bind(startIso, endIso)
      .all<{ device: string; sessions: number; views: number }>(),

    db.prepare(
      `SELECT country, COUNT(DISTINCT session_id) AS sessions, COUNT(*) AS views
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ? AND event = 'page_view'
       GROUP BY country
       ORDER BY sessions DESC
       LIMIT 30`
    )
      .bind(startIso, endIso)
      .all<{ country: string; sessions: number; views: number }>(),

    db.prepare(
      `SELECT
         CASE
           WHEN event = 'dive_round_complete' THEN 'outcome'
           WHEN event = 'maker_template_select' THEN 'template'
           ELSE 'pack'
         END AS bucket,
         CASE
           WHEN event = 'dive_round_complete' THEN COALESCE(json_extract(props_json, '$.outcome'), 'unknown')
           WHEN event = 'maker_template_select' THEN COALESCE(json_extract(props_json, '$.template_id'), 'unknown')
           ELSE COALESCE(json_extract(props_json, '$.pack_id'), 'unknown')
         END AS item_key,
         COUNT(*) AS count
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ?
         AND event IN (
           'dive_round_complete',
           'maker_template_select',
           'maker_pack_load',
           'packs_copy_prompt',
           'packs_download_json',
           'packs_spin'
         )
       GROUP BY bucket, item_key
       ORDER BY count DESC`
    )
      .bind(startIso, endIso)
      .all<{ bucket: string; item_key: string; count: number }>(),

    db.prepare(
      `SELECT
         CAST(COALESCE(json_extract(props_json, '$.pct'), 0) AS INTEGER) AS pct,
         COUNT(DISTINCT session_id) AS sessions
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ? AND event = 'scroll_depth'
       GROUP BY pct
       ORDER BY pct ASC`
    )
      .bind(startIso, endIso)
      .all<{ pct: number; sessions: number }>(),

    db.prepare(
      `SELECT ts_utc, path, device, props_json
       FROM analytics_events
       WHERE ts_utc >= ? AND ts_utc < ? AND event = 'client_error'
       ORDER BY id DESC
       LIMIT 20`
    )
      .bind(startIso, endIso)
      .all<{ ts_utc: string; path: string; device: string; props_json: string }>(),
  ]);

  const outcomes: Array<{ outcome: string; count: number }> = [];
  const templates: Array<{ template_id: string; count: number }> = [];
  const packs: Array<{ pack_id: string; count: number }> = [];
  for (const row of propsBucketRows.results || []) {
    const cnt = Number(row.count || 0);
    if (row.bucket === 'outcome') {
      outcomes.push({ outcome: String(row.item_key || 'unknown'), count: cnt });
    } else if (row.bucket === 'template' && templates.length < 15) {
      templates.push({ template_id: String(row.item_key || 'unknown'), count: cnt });
    } else if (row.bucket === 'pack' && packs.length < 20) {
      packs.push({ pack_id: String(row.item_key || 'unknown'), count: cnt });
    }
  }

  return {
    v: 1,
    day: dayLabel,
    overview: {
      total_events: Number(sessionSummaryRow?.total_events || 0),
      unique_sessions: Number(sessionSummaryRow?.unique_sessions || 0),
      page_views: Number(sessionSummaryRow?.page_views || 0),
      engaged_sessions: Number(sessionSummaryRow?.engaged_sessions || 0),
      single_event_sessions: Number(sessionSummaryRow?.single_event_sessions || 0),
      returning_sessions: Number(sessionSummaryRow?.returning_sessions || 0),
      viral_entry_sessions: Number(sessionSummaryRow?.viral_entry_sessions || 0),
      shared_finish_sessions: Number(sessionSummaryRow?.shared_finish_sessions || 0),
    },
    events: eventsRows.results || [],
    routes: routeRows.results || [],
    sources: sourceRows.results || [],
    devices: deviceRows.results || [],
    countries: countryRows.results || [],
    outcomes,
    templates,
    packs,
    scroll: scrollRows.results || [],
    errors: errorRows.results || [],
  };
}

/** Reads a single time window in bounded index-ordered cursor chunks and falls back to SQL only above 100k events. */
async function computeRangeRollup(
  db: D1Database,
  startIso: string,
  endIso: string,
  dayLabel: string
): Promise<AnalyticsDayRollup> {
  const acc = createAnalyticsDayAccumulator(dayLabel);
  let lastTs = '';
  let lastEvent = '';
  let lastId = 0;

  for (let chunk = 0; chunk < ANALYTICS_MAX_CHUNKS; chunk += 1) {
    const res =
      chunk === 0
        ? await db
            .prepare(
              `SELECT id, ts_utc, session_id, event, path, route_group, source, device, country, props_json
               FROM analytics_events
               WHERE ts_utc >= ? AND ts_utc < ?
               ORDER BY ts_utc ASC, event ASC, id ASC
               LIMIT ?`
            )
            .bind(startIso, endIso, ANALYTICS_CHUNK_SIZE)
            .all<RawAnalyticsCursorRow>()
        : await db
            .prepare(
              `SELECT id, ts_utc, session_id, event, path, route_group, source, device, country, props_json
               FROM analytics_events
               WHERE ts_utc >= ? AND ts_utc < ?
                 AND (
                   ts_utc > ?
                   OR (ts_utc = ? AND event > ?)
                   OR (ts_utc = ? AND event = ? AND id > ?)
                 )
               ORDER BY ts_utc ASC, event ASC, id ASC
               LIMIT ?`
            )
            .bind(
              lastTs,
              endIso,
              lastTs,
              lastTs,
              lastEvent,
              lastTs,
              lastEvent,
              lastId,
              ANALYTICS_CHUNK_SIZE
            )
            .all<RawAnalyticsCursorRow>();

    const rows = res.results || [];
    if (rows.length > 0) {
      acc.ingest(rows);
      const last = rows[rows.length - 1];
      lastTs = last.ts_utc;
      lastEvent = last.event;
      lastId = Number(last.id || 0);
    }
    if (rows.length < ANALYTICS_CHUNK_SIZE) {
      return acc.finalize();
    }
  }

  return computeRangeRollupSqlFallback(db, startIso, endIso, dayLabel);
}

async function handleAnalyticsSummary(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL
): Promise<Response> {
  const expected = (env.ANALYTICS_READ_TOKEN || '').trim();
  const auth = request.headers.get('Authorization') || '';
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!expected || !provided) {
    return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
  }
  const [providedHash, expectedHash] = await Promise.all([
    sha256Hex(provided),
    sha256Hex(expected),
  ]);
  if (!timingSafeHexEqual(providedHash, expectedHash)) {
    return jsonResp({ ok: false, error: 'Unauthorized' }, 401);
  }

  const rawDays = Number(url.searchParams.get('days') || '7') || 7;
  const days = Math.min(90, Math.max(1, Math.round(rawDays)));
  const fresh = url.searchParams.get('fresh') === '1';

  const cache = getEdgeCache();
  const cacheKey = new Request(
    `https://cache.internal/v1/analytics-summary/v2/d${days}`,
    { method: 'GET' }
  );
  if (cache && !fresh) {
    try {
      const cached = await cache.match(cacheKey);
      if (cached) {
        return new Response(cached.body, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Analytics-Cache': 'HIT',
          },
        });
      }
    } catch {}
  }

  try {
    await ensureSchema(env.DB);
    const nowMs = Date.now();
    let since: string;
    let agg: AnalyticsDayRollup;
    let cachedDays = 0;
    let backfilledDays = 0;
    let missingDaysRemaining = 0;

    if (days === 1) {
      since = new Date(nowMs - 86_400_000).toISOString();
      const endIso = new Date(nowMs + 60_000).toISOString();
      agg = await computeRangeRollup(env.DB, since, endIso, 'rolling-24h');
    } else {
      const todayDay = formatUtcDay(nowMs);
      const startDay = formatUtcDay(nowMs - (days - 1) * 86_400_000);
      since = `${startDay}T00:00:00.000Z`;

      const firstRow = await env.DB.prepare(
        'SELECT ts_utc FROM analytics_events ORDER BY ts_utc ASC LIMIT 1'
      ).first<{ ts_utc: string }>();
      const earliestDay = firstRow?.ts_utc ? String(firstRow.ts_utc).slice(0, 10) : '';
      const rangeStartDay = earliestDay && earliestDay > startDay ? earliestDay : startDay;
      const completedDays = earliestDay ? listUtcDaysInRange(rangeStartDay, todayDay) : [];

      const snapMap = new Map<string, AnalyticsDayRollup>();
      if (completedDays.length > 0) {
        const snapRows = await env.DB.prepare(
          `SELECT day, payload_json
           FROM analytics_daily_snapshots
           WHERE day >= ? AND day < ?`
        )
          .bind(completedDays[0], todayDay)
          .all<{ day: string; payload_json: string }>();
        for (const sr of snapRows.results || []) {
          try {
            const parsed = JSON.parse(sr.payload_json) as AnalyticsDayRollup;
            if (parsed && parsed.v === 1) {
              snapMap.set(sr.day, parsed);
            }
          } catch {}
        }
      }
      cachedDays = snapMap.size;

      const missingDays = completedDays.filter((d) => !snapMap.has(d));
      for (const d of missingDays.slice(0, MAX_SNAPSHOT_BACKFILL_DAYS)) {
        const dayRollup = await computeRangeRollup(
          env.DB,
          `${d}T00:00:00.000Z`,
          `${nextUtcDay(d)}T00:00:00.000Z`,
          d
        );
        snapMap.set(d, dayRollup);
        backfilledDays += 1;
        await env.DB.prepare(
          `INSERT OR REPLACE INTO analytics_daily_snapshots (day, payload_json, computed_at)
           VALUES (?, ?, ?)`
        )
          .bind(d, JSON.stringify(dayRollup), new Date().toISOString())
          .run();
      }
      missingDaysRemaining = Math.max(0, missingDays.length - backfilledDays);

      const todayRollup = await computeRangeRollup(
        env.DB,
        `${todayDay}T00:00:00.000Z`,
        new Date(nowMs + 60_000).toISOString(),
        todayDay
      );
      const rollups: AnalyticsDayRollup[] = [];
      for (const d of completedDays) {
        const hit = snapMap.get(d);
        if (hit) rollups.push(hit);
      }
      rollups.push(todayRollup);
      agg = mergeDayRollups(rollups, `${startDay}..${todayDay}`);
    }
    const isPartial = missingDaysRemaining > 0;

    const sinceSqlite = since.slice(0, 19).replace('T', ' ');
    const [diveLineageRow, channelRows] = await Promise.all([
      env.DB.prepare(
        `SELECT
           COUNT(*) AS total_dives_created,
           SUM(CASE WHEN parent_dive_id IS NOT NULL THEN 1 ELSE 0 END) AS remix_child_dives,
           COALESCE(MAX(gen), 0) AS max_gen
         FROM dives
         WHERE created_at >= ?`
      )
        .bind(sinceSqlite)
        .first<{ total_dives_created: number; remix_child_dives: number; max_gen: number }>(),

      env.DB.prepare(
        `SELECT COALESCE(share_channel, 'direct') AS share_channel, COUNT(*) AS count
         FROM dives
         WHERE created_at >= ?
         GROUP BY share_channel
         ORDER BY count DESC
         LIMIT 12`
      )
        .bind(sinceSqlite)
        .all<{ share_channel: string; count: number }>(),
    ]);

    const byEventMap = new Map<string, { count: number; sessions: number }>();
    for (const row of agg.events) {
      byEventMap.set(row.event, {
        count: Number(row.count || 0),
        sessions: Number(row.sessions || 0),
      });
    }
    const pickFunnel = (names: string[]) =>
      names.map((name) => {
        const m = byEventMap.get(name) || { count: 0, sessions: 0 };
        return { event: name, count: m.count, sessions: m.sessions };
      });

    const uniqueSessions = agg.overview.unique_sessions;
    const engagedSessions = agg.overview.engaged_sessions;
    const singleEventSessions = agg.overview.single_event_sessions;
    const bounceRatePct =
      uniqueSessions > 0 ? Math.round((singleEventSessions / uniqueSessions) * 1000) / 10 : 0;

    const diveStartSessions = Number(byEventMap.get('dive_start')?.sessions || 0);
    const viralEntrySessions = agg.overview.viral_entry_sessions;
    const sharedFinishSessions = agg.overview.shared_finish_sessions;
    const remixChildDives = Number(diveLineageRow?.remix_child_dives || 0);

    const kPlay =
      diveStartSessions > 0 ? Math.round((viralEntrySessions / diveStartSessions) * 1000) / 1000 : 0;
    const kCreate =
      sharedFinishSessions > 0 ? Math.round((remixChildDives / sharedFinishSessions) * 1000) / 1000 : 0;

    const payload = {
      ok: true,
      window_days: days,
      since_utc: since,
      cache_meta: {
        cached_days: cachedDays,
        backfilled_days: backfilledDays,
        missing_days_remaining: missingDaysRemaining,
        partial: isPartial,
      },
      overview: {
        total_events: agg.overview.total_events,
        unique_sessions: uniqueSessions,
        page_views: agg.overview.page_views,
        engaged_sessions: engagedSessions,
        bounce_rate_pct: bounceRatePct,
        returning_sessions: agg.overview.returning_sessions,
      },
      viral: {
        total_dives_created: Number(diveLineageRow?.total_dives_created || 0),
        remix_child_dives: remixChildDives,
        max_gen: Number(diveLineageRow?.max_gen || 0),
        viral_entry_sessions: viralEntrySessions,
        shared_finish_sessions: sharedFinishSessions,
        k_play: kPlay,
        k_create: kCreate,
        by_share_channel: channelRows.results || [],
      },
      funnels: {
        gameplay: pickFunnel([
          'page_view',
          'dive_start',
          'dive_round_complete',
          'dive_oxygen_bonus',
          'dive_finish',
          'dive_share_copy',
          'dive_native_share',
          'dive_png_download',
          'dive_score_post',
          'dive_done_cta_make',
        ]),
        creator: pickFunnel([
          'creator_manage_open',
          'creator_missed_promote',
          'creator_shoutback_copy',
          'creator_csv_export',
        ]),
        viral: pickFunnel([
          'code_join_submit',
          'dive_share_copy',
          'dive_native_share',
          'dive_png_download',
          'dive_remix_open',
          'dive_remix_publish',
          'dive_missed_nominate',
          'creator_shoutback_copy',
        ]),
        maker: pickFunnel([
          'hero_jump_maker',
          'maker_first_edit',
          'maker_template_select',
          'maker_pack_load',
          'maker_ai_prompt_copy',
          'maker_publish_submit',
          'maker_publish_success',
          'maker_publish_error',
          'maker_share_copy',
        ]),
        reel: pickFunnel([
          'reel_preset_select',
          'reel_play',
          'reel_complete',
          'reel_export_click',
          'reel_export_ok',
          'reel_export_fail',
        ]),
        puffer: pickFunnel([
          'puffer_matchmake',
          'puffer_room_create',
          'puffer_room_join',
          'puffer_invite_copy',
          'puffer_max_seats_select',
          'puffer_start',
          'puffer_finish',
          'puffer_override',
          'puffer_card_png',
        ]),
        packs: pickFunnel([
          'packs_spin',
          'packs_filter',
          'packs_copy_prompt',
          'packs_remix_click',
          'packs_download_json',
        ]),
        monetization: pickFunnel([
          'ad_rendered',
          'ad_blocked',
          'ad_viewable',
          'smartlink_fire',
          'smartlink_blocked',
          'pro_probe_click',
        ]),
      },
      events_breakdown: agg.events,
      by_route_group: agg.routes,
      by_source: agg.sources,
      by_device: agg.devices,
      by_country: agg.countries,
      autocorrect_breakdown: agg.outcomes,
      top_templates: agg.templates,
      top_packs: agg.packs,
      scroll_depth: agg.scroll,
      recent_errors: agg.errors,
    };

    const jsonText = JSON.stringify(payload);
    if (cache && !isPartial) {
      try {
        ctx.waitUntil(
          cache.put(
            cacheKey,
            new Response(jsonText, {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'public, max-age=600',
              },
            })
          )
        );
      } catch {}
    }

    return new Response(jsonText, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Analytics-Cache': isPartial ? 'BYPASS-PARTIAL' : 'MISS',
      },
    });
  } catch (err) {
    return jsonResp(
      {
        ok: false,
        error: 'Analytics database temporarily unavailable',
        detail: err instanceof Error ? err.message.slice(0, 200) : 'D1 query failed',
      },
      503
    );
  }
}

function shortRedirectResponse(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      'X-Robots-Tag': 'noindex, follow',
      'Cache-Control': 'no-store',
    },
  });
}

async function runScheduledMaintenance(env: Env): Promise<void> {
  await ensureSchema(env.DB);

  const nowMs = Date.now();
  const yesterdayDay = formatUtcDay(nowMs - 86_400_000);
  const existingYesterday = await env.DB.prepare(
    'SELECT day FROM analytics_daily_snapshots WHERE day = ?'
  )
    .bind(yesterdayDay)
    .first<{ day: string }>();

  if (!existingYesterday) {
    const rollup = await computeRangeRollup(
      env.DB,
      `${yesterdayDay}T00:00:00.000Z`,
      `${nextUtcDay(yesterdayDay)}T00:00:00.000Z`,
      yesterdayDay
    );
    await env.DB.prepare(
      `INSERT OR REPLACE INTO analytics_daily_snapshots (day, payload_json, computed_at)
       VALUES (?, ?, ?)`
    )
      .bind(yesterdayDay, JSON.stringify(rollup), new Date().toISOString())
      .run();
  }

  const cutoffHourBucket = Math.floor(nowMs / 3600_000) - 48;
  await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?')
    .bind(cutoffHourBucket)
    .run();

  const retentionCutoffDay = formatUtcDay(nowMs - RAW_RETENTION_DAYS * 86_400_000);
  const firstRow = await env.DB.prepare(
    'SELECT ts_utc FROM analytics_events ORDER BY ts_utc ASC LIMIT 1'
  ).first<{ ts_utc: string }>();
  const earliestDay = firstRow?.ts_utc ? String(firstRow.ts_utc).slice(0, 10) : '';

  if (earliestDay && earliestDay < retentionCutoffDay) {
    const candidateDays = listUtcDaysInRange(earliestDay, retentionCutoffDay).slice(0, 7);
    if (candidateDays.length > 0) {
      const snapRows = await env.DB.prepare(
        `SELECT day FROM analytics_daily_snapshots WHERE day >= ? AND day < ?`
      )
        .bind(candidateDays[0], retentionCutoffDay)
        .all<{ day: string }>();
      const snapSet = new Set((snapRows.results || []).map((r) => r.day));

      for (const d of candidateDays) {
        if (!snapSet.has(d)) {
          const dayRollup = await computeRangeRollup(
            env.DB,
            `${d}T00:00:00.000Z`,
            `${nextUtcDay(d)}T00:00:00.000Z`,
            d
          );
          await env.DB.prepare(
            `INSERT OR REPLACE INTO analytics_daily_snapshots (day, payload_json, computed_at)
             VALUES (?, ?, ?)`
          )
            .bind(d, JSON.stringify(dayRollup), new Date().toISOString())
            .run();
          snapSet.add(d);
        }
      }

      let safeDeleteBeforeDay = earliestDay;
      for (const d of candidateDays) {
        if (!snapSet.has(d)) break;
        safeDeleteBeforeDay = nextUtcDay(d);
      }

      if (safeDeleteBeforeDay > earliestDay) {
        const deleteBeforeIso = `${safeDeleteBeforeDay}T00:00:00.000Z`;
        for (let batch = 0; batch < 4; batch += 1) {
          const delRes = await env.DB.prepare(
            `DELETE FROM analytics_events
             WHERE id IN (
               SELECT id FROM analytics_events WHERE ts_utc < ? ORDER BY ts_utc ASC LIMIT 5000
             )`
          )
            .bind(deleteBeforeIso)
            .run();
          const changes = Number(delRes.meta?.changes || 0);
          if (changes < 5000) break;
        }
      }
    }
  }
}

const CANONICAL_301_REDIRECTS: Record<string, string> = {
  '/templates/tiktok-reel': '/reel-studio/',
  '/lawkrillion': '/law-krillion/',
  '/tortsillion': '/law-krillion/',
  '/crimillion': '/law-krillion/',
  '/a-level-law-krillion': '/law-krillion/',
  '/alevellawkrillion': '/law-krillion/',
  '/apgovkrillion': '/ap-gov-krillion/',
  '/govkrillion': '/ap-gov-krillion/',
  '/gov-krillion': '/ap-gov-krillion/',
  '/governillion': '/ap-gov-krillion/',
  '/apgopo-krillion': '/ap-gov-krillion/',
  '/apgopokrillion': '/ap-gov-krillion/',
  '/ap-government-krillion': '/ap-gov-krillion/',
  '/apgovernmentkrillion': '/ap-gov-krillion/',
  '/us-gov-krillion': '/ap-gov-krillion/',
  '/usgovkrillion': '/ap-gov-krillion/',
  '/civics-krillion': '/ap-gov-krillion/',
  '/civicskrillion': '/ap-gov-krillion/',
  '/scotus-krillion': '/ap-gov-krillion/',
  '/scotuskrillion': '/ap-gov-krillion/',
  '/apushkrillion': '/apush-krillion/',
  '/ap-us-history-krillion': '/apush-krillion/',
  '/chemistrykrillion': '/chemistry-krillion/',
  '/chemkrillion': '/chemistry-krillion/',
  '/chem-krillion': '/chemistry-krillion/',
  '/organic-chemistry-krillion': '/chemistry-krillion/',
  '/ochem-krillion': '/chemistry-krillion/',
  '/pokekrillion': '/pokemon-krillion/',
  '/pokemonkrillion': '/pokemon-krillion/',
  '/poke-krillion': '/pokemon-krillion/',
  '/pokemillion': '/pokemon-krillion/',
  '/marvelkrillion': '/marvel-krillion/',
  '/mcukrillion': '/marvel-krillion/',
  '/variantkrillion': '/marvel-krillion/',
  '/musickrillion': '/music-krillion/',
  '/moviekrillion': '/movie-krillion/',
  '/filmkrillion': '/movie-krillion/',
  '/film-krillion': '/movie-krillion/',
  '/cinema-krillion': '/movie-krillion/',
  '/movies-krillion': '/movie-krillion/',
  '/nflkrillion': '/nfl-krillion/',
  '/footballkrillion': '/nfl-krillion/',
  '/football-krillion': '/nfl-krillion/',
  '/biologykrillion': '/biology-krillion/',
  '/biokrillion': '/biology-krillion/',
  '/historykrillion': '/history-krillion/',
  '/munkrillion': '/mun-krillion/',
  '/medkrillion': '/medical-krillion/',
  '/medicalkrillion': '/medical-krillion/',
  '/sciencekrillion': '/science-krillion/',
  '/sportskrillion': '/sports-krillion/',
  '/minecraftkrillion': '/minecraft-krillion/',
  '/geographykrillion': '/geography-krillion/',
  '/geokrillion': '/geography-krillion/',
  '/krilliondiscord': '/discord/',
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 0. Canonical 301 Redirects
    if (request.method === 'GET' || request.method === 'HEAD') {
      const normalizedRedirectKey =
        pathname.length > 1 ? pathname.replace(/\/+$/, '').toLowerCase() : pathname;
      const canonicalTarget = CANONICAL_301_REDIRECTS[normalizedRedirectKey];
      if (canonicalTarget) {
        return Response.redirect(`${url.origin}${canonicalTarget}${url.search}`, 301);
      }
    }

    // 0a. AdSense UGC Isolation: redirect /puffer-party*/?dive=* directly to noindex ad-free /p/?dive=*
    if (
      (pathname === '/puffer-party' ||
        pathname === '/puffer-party/' ||
        pathname === '/puffer-party/classroom' ||
        pathname === '/puffer-party/classroom/') &&
      url.searchParams.has('dive')
    ) {
      return shortRedirectResponse(`${url.origin}/p/${url.search}`);
    }

    // 0a-2. De-cannibalize parameterized Puffer Party playlist URLs (?packs=...) while keeping canonical /puffer-party/ indexable
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      (pathname === '/puffer-party' ||
        pathname === '/puffer-party/' ||
        pathname === '/puffer-party/classroom' ||
        pathname === '/puffer-party/classroom/') &&
      url.searchParams.has('packs')
    ) {
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      headers.set('X-Robots-Tag', 'noindex, follow');
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }

    // 0b. Anti-Link-Blocking Short Code Entry (/c/:code & /c/) — STRICT NOINDEX, FOLLOW
    const codeRedirectMatch = pathname.match(/^\/c\/([A-Za-z0-9_-]{4,16})\/?$/);
    if (codeRedirectMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const code = codeRedirectMatch[1].toLowerCase();
      try {
        const diveRow = await readDiveCached(env, ctx, code);
        if (!diveRow && env.PUFFER_ROOM && !isReservedInternalDoName(code)) {
          const stub = env.PUFFER_ROOM.get(env.PUFFER_ROOM.idFromName(code));
          const mRes = await stub.fetch(`https://puffer.internal/meta?code=${encodeURIComponent(code)}`);
          if (mRes.ok) {
            const meta = (await mRes.json()) as PufferRoomMeta;
            if (meta.exists) {
              return shortRedirectResponse(`${url.origin}/p/${encodeURIComponent(code)}/?ch=code`);
            }
          }
        }
      } catch {}
      return shortRedirectResponse(`${url.origin}/d/${encodeURIComponent(code)}/?ch=code`);
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      const dirtyShortCode = extractDirtyShortCode(pathname, 'c');
      if (dirtyShortCode) {
        return shortRedirectResponse(`${url.origin}/d/${encodeURIComponent(dirtyShortCode)}/?ch=code`);
      }
    }

    if ((pathname === '/c' || pathname === '/c/') && (request.method === 'GET' || request.method === 'HEAD')) {
      const html = await fetchHtmlAsset(env, url, '/c/');
      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Robots-Tag': 'noindex, follow',
          'Cache-Control': 'no-store',
        },
      });
    }

    // 1a. Dynamic Puffer Party Room OG Card PNG (/og/puffer-:code.png) with 60s edge cache
    const pufferOgMatch = pathname.match(/^\/og\/puffer-([A-Za-z0-9_-]{4,16})\.png$/);
    if (pufferOgMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const code = pufferOgMatch[1].toLowerCase();
      if (isReservedInternalDoName(code)) {
        return new Response('Not found', { status: 404 });
      }
      const cache = getEdgeCache();
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      if (cache) {
        try {
          const cached = await cache.match(cacheKey);
          if (cached) {
            return request.method === 'HEAD'
              ? new Response(null, { status: cached.status, headers: cached.headers })
              : cached;
          }
        } catch {}
      }

      let title = 'Custom Puffer Party Live Arena';
      let host = 'Host';
      let humanCount = 1;
      let botCount = 1;
      let promptCount = 5;
      let phase = 'lobby';

      if (env.PUFFER_ROOM) {
        try {
          const stub = env.PUFFER_ROOM.get(env.PUFFER_ROOM.idFromName(code));
          const mRes = await stub.fetch(`https://puffer.internal/meta?code=${encodeURIComponent(code)}`);
          if (mRes.ok) {
            const meta = (await mRes.json()) as PufferRoomMeta;
            if (meta.exists) {
              title = meta.title || title;
              host = meta.hostName || host;
              humanCount = meta.humanCount || 1;
              botCount = meta.botCount || 0;
              promptCount = meta.promptCount || 5;
              phase = meta.phase || 'lobby';
            }
          }
        } catch {}
      }

      const pngBytes = await renderPufferOgPng({
        code,
        title,
        host,
        humanCount,
        botCount,
        promptCount,
        phase,
      });

      const ogHeaders = {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=60',
        'X-Robots-Tag': 'noindex, noimageindex',
      };
      const fullRes = new Response(pngBytes as unknown as BodyInit, {
        status: 200,
        headers: ogHeaders,
      });
      if (cache) {
        try {
          ctx.waitUntil(cache.put(cacheKey, fullRes.clone()));
        } catch {}
      }

      return request.method === 'HEAD' ? new Response(null, { status: 200, headers: ogHeaders }) : fullRes;
    }

    // 1. Dynamic OG Card PNG (/og/:code.png) — Crawler-compatible PNG with Edge Cache
    const ogPngMatch = pathname.match(/^\/og\/([A-Za-z0-9_-]{4,16})\.png$/);
    if (ogPngMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const code = ogPngMatch[1].toLowerCase();
      const cache = getEdgeCache();
      const cacheKey = new Request(url.toString(), { method: 'GET' });
      if (cache) {
        try {
          const cached = await cache.match(cacheKey);
          if (cached) {
            return request.method === 'HEAD'
              ? new Response(null, { status: cached.status, headers: cached.headers })
              : cached;
          }
        } catch {}
      }

      let title = 'Custom Krillion Deep-Sea Challenge';
      let promptCount = 5;
      let creator = 'Diver';
      let plays = 0;
      let topDepth = 0;
      let playerCount = 0;
      let topLeader = '';
      let firstPrompt = '';
      const vsTarget = parseVsQueryTarget(url.searchParams.get('vs'), url.searchParams.get('d'));
      const vsParam = vsTarget ? vsTarget.normalized : '';

      try {
        await ensureSchema(env.DB);
        const [row, stats, countRow] = await Promise.all([
          readDiveCached(env, ctx, code),
          getCachedStatsPayload(env, ctx, code),
          env.DB.prepare('SELECT COUNT(*) AS player_count FROM scores WHERE dive_id = ?')
            .bind(code)
            .first<{ player_count: number }>(),
        ]);

        if (row) {
          title = row.title;
          creator = row.creator_name;
          plays = row.plays;
          const cfg = JSON.parse(row.config_json);
          if (Array.isArray(cfg?.prompts)) {
            promptCount = cfg.prompts.length;
            firstPrompt = String(cfg.prompts[0]?.prompt || '').slice(0, 80);
          }
        }
        if (stats.leaderboard.length > 0) {
          topLeader = String(stats.leaderboard[0].playerName || '');
          topDepth = Number(stats.leaderboard[0].depth || 0);
        }
        playerCount = Number(countRow?.player_count || stats.leaderboard.length || 0);
      } catch {}

      const pngBytes = await renderDynamicOgPng({
        code,
        title,
        creator,
        promptCount,
        plays,
        topDepth,
        playerCount,
        topLeader,
        firstPrompt,
        vsParam,
      });

      const res = new Response(request.method === 'HEAD' ? null : (pngBytes as unknown as BodyInit), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=300',
          'X-Robots-Tag': 'noindex, noimageindex',
        },
      });
      if (cache && request.method === 'GET') {
        try {
          ctx.waitUntil(cache.put(cacheKey, res.clone()));
        } catch {}
      }
      return res;
    }

    // 1b. Legacy Dynamic OG Card SVG (/og/:code.svg)
    const ogMatch = pathname.match(/^\/og\/([A-Za-z0-9_-]{4,16})\.svg$/);
    if (ogMatch && request.method === 'GET') {
      const code = ogMatch[1].toLowerCase();
      let title = 'Custom Krillion Deep-Sea Challenge';
      let promptCount = 5;
      let creator = 'Diver';
      let plays = 0;
      try {
        const row = await readDiveCached(env, ctx, code);
        if (row) {
          title = row.title;
          creator = row.creator_name;
          plays = row.plays;
          const cfg = JSON.parse(row.config_json);
          if (Array.isArray(cfg?.prompts)) promptCount = cfg.prompts.length;
        }
      } catch {}
      return new Response(renderDynamicOgSvg(title, promptCount, creator, plays), {
        status: 200,
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'X-Robots-Tag': 'noindex, noimageindex',
        },
      });
    }

    // 2. REST API (/api/*)
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/ev' && request.method === 'POST') {
        return handleAnalyticsIngest(request, env, ctx);
      }

      if (pathname === '/api/health' && request.method === 'GET') {
        return jsonResp({ ok: true, service: 'customkrillioncom', time: new Date().toISOString() });
      }

      if (pathname === '/api/analytics/summary' && request.method === 'GET') {
        return handleAnalyticsSummary(request, env, ctx, url);
      }

      // Puffer Party Online Matchmaking (/api/puffer/matchmake) — decoupled from D1 availability & sharded per queueKey
      if (pathname === '/api/puffer/matchmake') {
        if (!env.PUFFER_ROOM) {
          return jsonResp({ ok: false, error: 'Live Puffer matchmaking is unavailable.' }, 503);
        }
        const pufferNs = env.PUFFER_ROOM;

        if (request.method === 'GET') {
          const rawDiveParam = (url.searchParams.get('diveCode') || '').trim().toLowerCase();
          if (rawDiveParam && (isReservedInternalDoName(rawDiveParam) || !sanitizeCodeParam(rawDiveParam))) {
            return jsonResp({ ok: false, error: 'Invalid dive code.' }, 400);
          }
          const diveCodeParam = rawDiveParam ? sanitizeCodeParam(rawDiveParam) : '';

          const qKeyParam = (url.searchParams.get('queueKey') || '').trim().slice(0, 48).toLowerCase();
          if (
            qKeyParam &&
            !/^(?:public:(?:blitz|classic)|dive:(?!__)[a-z0-9_-]{4,16}:(?:blitz|classic))$/.test(qKeyParam)
          ) {
            return jsonResp({ ok: false, error: 'Invalid queueKey.' }, 400);
          }

          let targetQueueKeys: string[];
          let effectiveDiveCode = '';
          if (qKeyParam) {
            targetQueueKeys = [qKeyParam];
            const diveMatch = qKeyParam.match(/^dive:([a-z0-9_-]{4,16}):(?:blitz|classic)$/);
            if (diveMatch) effectiveDiveCode = diveMatch[1];
          } else if (diveCodeParam) {
            targetQueueKeys = [`dive:${diveCodeParam}:blitz`, `dive:${diveCodeParam}:classic`];
            effectiveDiveCode = diveCodeParam;
          } else {
            targetQueueKeys = ['public:blitz', 'public:classic'];
          }

          const cache = getEdgeCache();
          const cacheKey = new Request(
            `https://cache.internal/v2/mm-status?k=${encodeURIComponent(targetQueueKeys.join(','))}`,
            { method: 'GET' }
          );
          if (cache) {
            try {
              const cached = await cache.match(cacheKey);
              if (cached) {
                return new Response(cached.body, {
                  status: 200,
                  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
                });
              }
            } catch {}
          }

          // Avoid instantiating orphan dive coordinator DOs for nonexistent /d/ quiz codes
          if (effectiveDiveCode) {
            try {
              const diveRow = await readDiveCached(env, ctx, effectiveDiveCode);
              if (!diveRow) {
                return jsonResp({
                  ok: true,
                  ...(qKeyParam ? { queueKey: targetQueueKeys[0] } : {}),
                  diveCode: effectiveDiveCode,
                  activeHumans: 0,
                  roomCount: 0,
                  openRoomCount: 0,
                  rooms: [],
                });
              }
            } catch {
              // If D1 is temporarily unavailable, proceed cleanly to query any already-live shard DO
            }
          }

          const shardResponses = await Promise.all(
            targetQueueKeys.map(async (qk) => {
              try {
                const coordName = getMatchmakerCoordinatorName(qk);
                const stub = pufferNs.get(pufferNs.idFromName(coordName));
                const res = await stub.fetch(
                  `https://puffer.internal/mm/status?queueKey=${encodeURIComponent(qk)}${effectiveDiveCode ? `&diveCode=${encodeURIComponent(effectiveDiveCode)}` : ''}`
                );
                if (!res.ok) return null;
                return (await res.json()) as {
                  ok?: boolean;
                  activeHumans?: number;
                  openRoomCount?: number;
                  rooms?: Array<{
                    code: string;
                    title: string;
                    queueKey: string;
                    phase: string;
                    humanCount: number;
                    maxPlayers: number;
                    gameStyle: string;
                  }>;
                };
              } catch {
                return null;
              }
            })
          );

          const validShards = shardResponses.filter((s): s is NonNullable<typeof s> => Boolean(s && s.ok));
          if (validShards.length === 0) {
            return jsonResp({ ok: false, error: 'Matchmaking unavailable.' }, 503);
          }

          let activeHumans = 0;
          let openRoomCount = 0;
          const mergedRooms: Array<{
            code: string;
            title: string;
            queueKey: string;
            phase: string;
            humanCount: number;
            maxPlayers: number;
            gameStyle: string;
          }> = [];
          const seenCodes = new Set<string>();
          for (const shard of validShards) {
            activeHumans += Number(shard.activeHumans ?? 0);
            openRoomCount += Number(shard.openRoomCount ?? 0);
            if (Array.isArray(shard.rooms)) {
              for (const rm of shard.rooms) {
                if (rm?.code && !seenCodes.has(rm.code)) {
                  seenCodes.add(rm.code);
                  mergedRooms.push(rm);
                }
              }
            }
          }
          mergedRooms.sort((a, b) => b.humanCount - a.humanCount);

          const statusText = JSON.stringify({
            ok: true,
            ...(qKeyParam ? { queueKey: targetQueueKeys[0] } : {}),
            ...(effectiveDiveCode ? { diveCode: effectiveDiveCode } : {}),
            activeHumans,
            roomCount: mergedRooms.length,
            openRoomCount,
            rooms: mergedRooms,
          });
          if (cache && validShards.length === targetQueueKeys.length) {
            try {
              ctx.waitUntil(
                cache.put(
                  cacheKey,
                  new Response(statusText, {
                    status: 200,
                    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=5' },
                  })
                )
              );
            } catch {}
          }
          return new Response(statusText, {
            status: 200,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
          });
        }

        if (request.method === 'POST') {
          const origin = (request.headers.get('Origin') || '').trim();
          if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
            return jsonResp({ ok: false, error: 'Origin rejected' }, 403);
          }

          const parsedBody = await parseJsonObjectBody(request, 16_384);
          if (!parsedBody.ok) {
            return jsonResp({ ok: false, error: parsedBody.error }, parsedBody.status);
          }
          const body = parsedBody.data as {
            scope?: 'public' | 'dive';
            gameStyle?: 'classic' | 'blitz';
            diveCode?: unknown;
            globalOnly?: unknown;
            playerName?: unknown;
            buddy?: unknown;
          };

          const ip = getClientIp(request);
          const mmRl = await checkGlobalRateLimit(env, 'mm', ip, MM_POST_RATE_RULES);
          if (!mmRl.allowed) {
            const msg =
              mmRl.blockedBy === 'burst'
                ? 'Too many matchmaking requests at once (max 20/minute). Please wait a moment.'
                : 'Hourly matchmaking request limit reached (max 200/hour).';
            return jsonResp(
              { ok: false, error: msg, retryAfterSec: mmRl.retryAfterSec },
              429,
              { 'Retry-After': String(Math.max(1, mmRl.retryAfterSec)) }
            );
          }

          const scope: 'public' | 'dive' = body.scope === 'dive' ? 'dive' : 'public';
          const cleanDiveCode = scope === 'dive' ? sanitizeCodeParam(body.diveCode) : null;
          if (scope === 'dive' && (!cleanDiveCode || isReservedInternalDoName(cleanDiveCode))) {
            return jsonResp({ ok: false, error: 'Invalid dive code for matchmaking.' }, 400);
          }

          // Verify dive exists BEFORE instantiating any dive coordinator DO
          if (scope === 'dive' && cleanDiveCode) {
            let diveRow: DiveRow | null = null;
            try {
              diveRow = await readDiveCached(env, ctx, cleanDiveCode);
            } catch {
              return jsonResp({ ok: false, error: 'Database temporarily unavailable for linked /d/ quiz.' }, 503);
            }
            if (!diveRow) {
              return jsonResp({ ok: false, error: `Quiz /d/${cleanDiveCode.toUpperCase()}/ was not found.` }, 404);
            }
          }

          const gameStyle: 'classic' | 'blitz' = body.gameStyle === 'classic' ? 'classic' : 'blitz';
          const queueKey = normalizeMatchmakerQueueKey({
            scope,
            gameStyle,
            diveCode: cleanDiveCode || undefined,
          });
          const coordName = getMatchmakerCoordinatorName(queueKey);
          const stub = pufferNs.get(pufferNs.idFromName(coordName));
          const mmRes = await stub.fetch('https://puffer.internal/mm/matchmake', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              scope,
              gameStyle,
              diveCode: cleanDiveCode || undefined,
              globalOnly: Boolean(body.globalOnly),
              playerName: safeStringField(body.playerName, 'Diver').slice(0, 20),
              buddy: typeof body.buddy === 'string' ? body.buddy : undefined,
              ipKey: ip,
            }),
          });
          const mmData = (await mmRes.json().catch(() => ({ ok: false, error: 'Matchmaking error' }))) as Record<string, unknown>;
          if (!mmRes.ok || !mmData.ok) {
            return jsonResp(mmData, mmRes.status);
          }
          return jsonResp({
            ...mmData,
            roomUrl: `/p/${safeStringField(mmData.code)}/`,
          });
        }

        return jsonResp({ ok: false, error: 'Method not allowed' }, 405);
      }

      // Puffer Party Multiplayer DO Endpoints (/api/puffer/*)
      if (pathname === '/api/puffer/rooms' && request.method === 'POST') {
        if (!env.PUFFER_ROOM) {
          return jsonResp({ ok: false, error: 'Live Puffer rooms are unavailable in this runtime.' }, 503);
        }
        const parsedBody = await parseJsonObjectBody(request, MAX_DIVE_RAW_BODY_CHARS);
        if (!parsedBody.ok) {
          return jsonResp({ ok: false, error: parsedBody.error }, parsedBody.status);
        }
        const ip = getClientIp(request);
        const rl = await checkGlobalRateLimit(env, 'room', ip, ROOM_CREATE_RATE_RULES);
        if (!rl.allowed) {
          const msg =
            rl.blockedBy === 'burst'
              ? 'Too many rooms created at once (max 8/minute). Please wait a moment.'
              : 'Room rate limit reached (max 60/hour).';
          return jsonResp(
            { ok: false, error: msg, retryAfterSec: rl.retryAfterSec },
            429,
            { 'Retry-After': String(Math.max(1, rl.retryAfterSec)) }
          );
        }

        const body = parsedBody.data as {
          hostName?: unknown;
          hostBuddy?: unknown;
          title?: unknown;
          diveCode?: unknown;
          packIds?: unknown;
          customDeck?: unknown;
          rules?: unknown;
          initialBots?: unknown;
        };

        let customPacks = undefined;
        let customDiveCode: string | null = null;
        let resolvedTitle = safeStringField(body.title, '').trim().slice(0, 60);

        const requestedDiveCode = sanitizeCodeParam(body.diveCode);
        if (requestedDiveCode) {
          let diveRow: DiveRow | null = null;
          try {
            diveRow = await readDiveCached(env, ctx, requestedDiveCode);
          } catch {
            return jsonResp({ ok: false, error: 'Database temporarily unavailable for linked /d/ quiz.' }, 503);
          }
          if (!diveRow) {
            return jsonResp({ ok: false, error: 'Linked /d/ quiz not found.' }, 404);
          }
          const normalized = normalizeImportedDiveJson(JSON.parse(diveRow.config_json), {
            allowOpenPrompts: true,
          });
          if (!normalized) {
            return jsonResp({ ok: false, error: 'Linked quiz has no playable rounds.' }, 400);
          }
          customDiveCode = requestedDiveCode;
          customPacks = diveConfigToPufferPacks(normalized, requestedDiveCode, true);
          if (!resolvedTitle) resolvedTitle = `${normalized.title} · Puffer Party`.slice(0, 60);
        } else if (body.customDeck && typeof body.customDeck === 'object' && !Array.isArray(body.customDeck)) {
          const normalized = normalizeImportedDiveJson(body.customDeck, { allowOpenPrompts: true });
          if (normalized) {
            customPacks = diveConfigToPufferPacks(normalized, undefined, true);
            if (!resolvedTitle) resolvedTitle = normalized.title.slice(0, 60);
          }
        }

        const isCustomDeck = Boolean(customDiveCode || customPacks);
        const defaultBots = 1;

        let initData: Record<string, unknown> | null = null;
        let finalCode = randomChars(6);

        const cleanHostName = safeStringField(body.hostName, 'Host') || 'Host';
        const cleanRules =
          body.rules && typeof body.rules === 'object' && !Array.isArray(body.rules) ? body.rules : undefined;
        const cleanPackIds = Array.isArray(body.packIds) ? body.packIds : undefined;

        for (let attempt = 0; attempt < 5; attempt += 1) {
          const code = randomChars(6);
          const stub = env.PUFFER_ROOM.get(env.PUFFER_ROOM.idFromName(code));
          const initRes = await stub.fetch('https://puffer.internal/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code,
              hostName: cleanHostName,
              hostBuddy: typeof body.hostBuddy === 'string' ? body.hostBuddy : undefined,
              title: resolvedTitle,
              customDiveCode,
              isCustomDeck,
              reserveHostSeat: true,
              failIfExists: true,
              packIds: cleanPackIds,
              customPacks,
              rules: cleanRules,
              initialBots: typeof body.initialBots === 'number' ? body.initialBots : defaultBots,
              replaceableBots: true,
            }),
          });
          if (initRes.status === 409) continue;
          if (initRes.ok) {
            initData = (await initRes.json()) as Record<string, unknown>;
            finalCode = code;
            break;
          }
        }

        if (!initData) {
          return jsonResp({ ok: false, error: 'Could not allocate room code. Retry.' }, 503);
        }

        return jsonResp({
          ...initData,
          roomUrl: `/p/${finalCode}/`,
        });
      }

      const pufferRoomRoute = pathname.match(/^\/api\/puffer\/rooms\/([A-Za-z0-9_-]{4,16})(?:\/(ws))?$/);
      if (pufferRoomRoute) {
        if (!env.PUFFER_ROOM) {
          return jsonResp({ ok: false, error: 'Live Puffer rooms are unavailable.' }, 503);
        }
        const code = pufferRoomRoute[1].toLowerCase();
        if (isReservedInternalDoName(code)) {
          return jsonResp({ ok: false, error: 'Invalid room code.' }, 400);
        }
        const isWs = pufferRoomRoute[2] === 'ws';
        const stub = env.PUFFER_ROOM.get(env.PUFFER_ROOM.idFromName(code));

        if (!isWs && request.method === 'GET') {
          const mRes = await stub.fetch(`https://puffer.internal/meta?code=${encodeURIComponent(code)}`);
          const mData = (await mRes.json()) as Record<string, unknown>;
          return jsonResp(mData, mRes.status);
        }

        if (isWs && request.method === 'GET') {
          const origin = (request.headers.get('Origin') || '').trim();
          if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
            return jsonResp({ ok: false, error: 'Origin rejected' }, 403);
          }
          const doUrl = new URL(`https://puffer.internal/ws${url.search}`);
          return stub.fetch(new Request(doUrl.toString(), request));
        }

        return jsonResp({ ok: false, error: 'Method not allowed' }, 405);
      }

      try {
        await ensureSchema(env.DB);

        if (pathname === '/api/featured' && request.method === 'GET') {
          const rows = await env.DB.prepare(
            `SELECT id, title, creator_name AS creatorName, plays, created_at AS createdAt
             FROM dives WHERE visibility = 'featured' ORDER BY plays DESC LIMIT 12`
          ).all();
          return jsonResp(
            { ok: true, items: rows.results || [] },
            200,
            { 'Cache-Control': 'public, max-age=300' }
          );
        }

        // POST /api/dives
        if (pathname === '/api/dives' && request.method === 'POST') {
          const ip = getClientIp(request);
          const allowed = await checkRateLimit(env.DB, 'create_dive', ip, CREATE_DIVE_RATE_LIMIT_PER_HOUR);
          if (!allowed) {
            return jsonResp({ ok: false, error: 'Rate limit reached (max 30 dives/hour). Try again soon.' }, 429);
          }

          const rawText = await request.text();
          if (rawText.length > MAX_DIVE_RAW_BODY_CHARS) {
            return jsonResp({ ok: false, error: 'Dive configuration exceeds 256KB limit.' }, 413);
          }
          let body: {
            config?: unknown;
            parentDiveId?: unknown;
            shareChannel?: unknown;
            seedScore?: RawScoreInput;
          } = {};
          try {
            body = JSON.parse(rawText);
          } catch {
            return jsonResp({ ok: false, error: 'Invalid JSON body.' }, 400);
          }

          const normalized = normalizeImportedDiveJson(body.config ?? body);
          if (!normalized) {
            return jsonResp({ ok: false, error: 'Dive requires a title and at least 1 valid prompt with answers.' }, 400);
          }

          if (containsBlockedContent(normalized.title, false) || containsBlockedContent(normalized.creatorName || '', false)) {
            return jsonResp({ ok: false, error: 'Title contains blocked terms.' }, 400);
          }

          const configJson = JSON.stringify(normalized);
          if (configJson.length > MAX_DIVE_CONFIG_JSON_CHARS) {
            return jsonResp({ ok: false, error: 'Normalized dive config exceeds 256KB limit.' }, 413);
          }

          let id = randomChars(6);
          for (let attempt = 0; attempt < 5; attempt++) {
            const exists = await env.DB.prepare('SELECT id FROM dives WHERE id = ?').bind(id).first();
            if (!exists) break;
            id = randomChars(7);
          }

          // Server-verified viral lineage resolution (prevents client spoofing)
          const reqParentId = sanitizeCodeParam(body.parentDiveId);
          const shareChannel = sanitizeChannel(body.shareChannel || 'direct');
          let parentId: string | null = null;
          let rootId = id;
          let gen = 0;

          if (reqParentId && reqParentId !== id) {
            const parentRow = await env.DB.prepare(
              'SELECT id, root_dive_id, gen FROM dives WHERE id = ?'
            )
              .bind(reqParentId)
              .first<{ id: string; root_dive_id: string | null; gen: number }>();
            if (parentRow) {
              parentId = parentRow.id;
              rootId = parentRow.root_dive_id || parentRow.id;
              gen = Math.min(10, Math.max(0, Number(parentRow.gen || 0)) + 1);
            }
          }

          const editToken = randomChars(28);
          const editTokenHash = await sha256Hex(editToken);

          await env.DB.prepare(
            `INSERT INTO dives (
               id, edit_token_hash, title, creator_name, config_json, visibility,
               parent_dive_id, root_dive_id, gen, share_channel
             )
             VALUES (?, ?, ?, ?, ?, 'unlisted', ?, ?, ?, ?)`
          )
            .bind(
              id,
              editTokenHash,
              normalized.title,
              normalized.creatorName || 'Diver',
              configJson,
              parentId,
              rootId,
              gen,
              shareChannel
            )
            .run();

          if (body.seedScore && typeof body.seedScore === 'object') {
            const seeded = sanitizeScorePayload(body.seedScore, normalized.creatorName || 'Challenger');
            if (seeded.depth > 0) {
              await env.DB.prepare(
                `INSERT OR IGNORE INTO scores (dive_id, player_name, depth, score, grid_text, funny_miss, client_run_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`
              )
                .bind(id, seeded.safeName, seeded.depth, seeded.score, seeded.gridText, seeded.funnyMiss, `seed_${id}`)
                .run();
            }
          }

          return jsonResp({
            ok: true,
            id,
            editToken,
            shareUrl: `/d/${id}/`,
            lineage: {
              diveId: id,
              parentId,
              rootId,
              gen,
              ch: shareChannel,
            },
          });
        }

        // Match /api/dives/:id, /api/dives/:id/scores, /api/dives/:id/stats, /api/dives/:id/export.csv
        const diveRoute = pathname.match(/^\/api\/dives\/([A-Za-z0-9_-]{4,16})(?:\/(scores|stats|export\.csv))?$/);
        if (diveRoute) {
          const diveId = diveRoute[1].toLowerCase();
          const subAction = diveRoute[2] || '';

          if (!subAction && request.method === 'GET') {
            const row = await readDiveCached(env, ctx, diveId);
            if (!row) {
              return jsonResp({ ok: false, error: 'Dive not found' }, 404);
            }

            const ua = request.headers.get('User-Agent') || '';
            const nextPlays = bumpDivePlaysAsync(env, ctx, diveId, row.plays, ua);

            return jsonResp({
              ok: true,
              dive: {
                id: row.id,
                title: row.title,
                creatorName: row.creator_name,
                plays: nextPlays,
                createdAt: row.created_at,
                config: JSON.parse(row.config_json),
                lineage: {
                  diveId: row.id,
                  parentId: row.parent_dive_id || null,
                  rootId: row.root_dive_id || row.id,
                  gen: Number(row.gen || 0),
                  ch: row.share_channel || 'direct',
                },
              },
            });
          }

          if (!subAction && request.method === 'PATCH') {
            const providedToken = (request.headers.get('X-Edit-Token') || '').trim();
            if (!providedToken) {
              return jsonResp({ ok: false, error: 'Missing X-Edit-Token header' }, 401);
            }

            const row = await env.DB.prepare('SELECT edit_token_hash FROM dives WHERE id = ?')
              .bind(diveId)
              .first<{ edit_token_hash: string }>();

            if (!row) {
              return jsonResp({ ok: false, error: 'Dive not found' }, 404);
            }

            const providedHash = await sha256Hex(providedToken);
            if (!timingSafeHexEqual(providedHash, row.edit_token_hash)) {
              return jsonResp({ ok: false, error: 'Invalid creator edit token' }, 403);
            }

            const rawText = await request.text();
            if (rawText.length > MAX_DIVE_RAW_BODY_CHARS) {
              return jsonResp({ ok: false, error: 'Config exceeds 256KB limit.' }, 413);
            }

            let body: {
              config?: unknown;
              clearMissed?: { promptIdx?: number; word?: string };
            } = {};
            try {
              body = JSON.parse(rawText);
            } catch {
              return jsonResp({ ok: false, error: 'Invalid JSON body.' }, 400);
            }
            const normalized = normalizeImportedDiveJson(body.config ?? body);
            if (!normalized) {
              return jsonResp({ ok: false, error: 'Invalid dive configuration' }, 400);
            }
            if (containsBlockedContent(normalized.title, false) || containsBlockedContent(normalized.creatorName || '', false)) {
              return jsonResp({ ok: false, error: 'Title contains blocked terms.' }, 400);
            }

            const configJson = JSON.stringify(normalized);
            if (configJson.length > MAX_DIVE_CONFIG_JSON_CHARS) {
              return jsonResp({ ok: false, error: 'Normalized dive config exceeds 256KB limit.' }, 413);
            }

            await env.DB.prepare(
              `UPDATE dives SET title = ?, creator_name = ?, config_json = ?, updated_at = datetime('now')
               WHERE id = ?`
            )
              .bind(
                normalized.title,
                normalized.creatorName || 'Diver',
                configJson,
                diveId
              )
              .run();

            if (
              body.clearMissed &&
              typeof body.clearMissed.promptIdx === 'number' &&
              typeof body.clearMissed.word === 'string'
            ) {
              await env.DB.prepare(
                'DELETE FROM missed_answers WHERE dive_id = ? AND prompt_idx = ? AND word = ?'
              )
                .bind(diveId, body.clearMissed.promptIdx, body.clearMissed.word)
                .run();
            }

            await invalidateDiveEdgeCaches(diveId);
            return jsonResp({ ok: true, id: diveId });
          }

          if (subAction === 'export.csv' && request.method === 'GET') {
            const providedToken = (request.headers.get('X-Edit-Token') || '').trim();
            if (!providedToken) {
              return jsonResp({ ok: false, error: 'Missing X-Edit-Token header' }, 401);
            }

            const ip = getClientIp(request);
            const allowed = await checkRateLimit(env.DB, 'export_csv', ip, EXPORT_CSV_RATE_LIMIT_PER_HOUR);
            if (!allowed) {
              return jsonResp(
                { ok: false, error: 'Rate limit reached (max 60 exports/hour). Try again soon.' },
                429
              );
            }

            const row = await env.DB.prepare('SELECT id, edit_token_hash FROM dives WHERE id = ?')
              .bind(diveId)
              .first<{ id: string; edit_token_hash: string }>();
            if (!row) {
              return jsonResp({ ok: false, error: 'Dive not found' }, 404);
            }

            const providedHash = await sha256Hex(providedToken);
            if (!timingSafeHexEqual(providedHash, row.edit_token_hash)) {
              return jsonResp({ ok: false, error: 'Invalid creator edit token' }, 403);
            }

            const allRows: ScoreExportRow[] = [];
            for (let offset = 0; offset < MAX_SCORES_PER_DIVE; offset += EXPORT_CSV_BATCH_SIZE) {
              const batchLimit = Math.min(EXPORT_CSV_BATCH_SIZE, MAX_SCORES_PER_DIVE - offset);
              const batch = await env.DB.prepare(
                `SELECT player_name AS playerName, depth, score, grid_text AS gridText, funny_miss AS funnyMiss, created_at AS createdAt
                 FROM scores WHERE dive_id = ?
                 ORDER BY depth DESC, score DESC, id ASC
                 LIMIT ? OFFSET ?`
              )
                .bind(diveId, batchLimit, offset)
                .all<ScoreExportRow>();
              const rows = batch.results || [];
              allRows.push(...rows);
              if (rows.length < batchLimit) break;
            }

            const csvBody = formatScoresCsv(allRows);
            const safeFilename = `krillion-${diveId.replace(/[^a-z0-9_-]/gi, '')}-scores.csv`;
            return new Response(csvBody, {
              status: 200,
              headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': `attachment; filename="${safeFilename}"`,
                'Cache-Control': 'no-store',
                'X-Robots-Tag': 'noindex, nofollow',
                'X-Total-Scores': String(allRows.length),
              },
            });
          }

          if (subAction === 'stats' && request.method === 'GET') {
            const bypassCache = url.searchParams.get('fresh') === '1';
            const cache = getEdgeCache();
            const statsKey = statsCacheRequest(diveId);
            if (!bypassCache && cache) {
              try {
                const hit = await cache.match(statsKey);
                if (hit) {
                  return new Response(hit.body, {
                    status: 200,
                    headers: {
                      'Content-Type': 'application/json; charset=utf-8',
                      'Cache-Control': 'no-store',
                    },
                  });
                }
              } catch {}
            }

            const stats = await getStatsPayload(env.DB, diveId);
            const payloadJson = JSON.stringify({ ok: true, ...stats });
            if (cache) {
              try {
                ctx.waitUntil(
                  cache.put(
                    statsKey,
                    new Response(payloadJson, {
                      status: 200,
                      headers: {
                        'Content-Type': 'application/json; charset=utf-8',
                        'Cache-Control': 'public, max-age=15',
                      },
                    })
                  )
                );
              } catch {}
            }
            return new Response(payloadJson, {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              },
            });
          }

          if (subAction === 'scores' && request.method === 'POST') {
            const ip = getClientIp(request);
            const allowed = await checkRateLimit(env.DB, 'post_score', ip, POST_SCORE_RATE_LIMIT_PER_HOUR);
            if (!allowed) {
              return jsonResp({ ok: false, error: 'Too many submissions. Try again later.' }, 429);
            }

            const exists = await env.DB.prepare('SELECT id FROM dives WHERE id = ?').bind(diveId).first();
            if (!exists) {
              return jsonResp({ ok: false, error: 'Dive not found' }, 404);
            }

            const body = (await request.json().catch(() => ({}))) as {
              missedOnly?: boolean;
              clientRunId?: string;
              playerName?: string;
              depth?: number;
              score?: number;
              gridText?: string;
              funnyMiss?: string;
              missedWords?: Array<{ promptIdx: number; word: string }>;
            };

            // Build upserts for missed words (max 10 on score post to reduce D1 writes, synchronous when missedOnly nomination)
            const rawMissed = Array.isArray(body.missedWords)
              ? body.missedWords.slice(0, body.missedOnly ? 5 : 10)
              : [];
            const missedStmts: D1PreparedStatement[] = [];
            for (const item of rawMissed) {
              const pIdx = Math.max(0, Math.min(MAX_DIVE_PROMPTS - 1, Math.trunc(Number(item.promptIdx) || 0)));
              const rawWord = String(item.word || '').trim().slice(0, 48);
              const norm = normalizeGuess(rawWord, true);
              if (!norm || (norm.length < 2 && !/[^\u0000-\u024f]/.test(norm)) || containsBlockedContent(rawWord, false)) continue;
              missedStmts.push(
                env.DB.prepare(
                  `INSERT INTO missed_answers (dive_id, prompt_idx, word, display_word, hits)
                   VALUES (?, ?, ?, ?, 1)
                   ON CONFLICT(dive_id, prompt_idx, word)
                   DO UPDATE SET hits = hits + 1, updated_at = datetime('now')`
                ).bind(diveId, pIdx, norm, rawWord)
              );
            }

            if (missedStmts.length > 0) {
              if (body.missedOnly) {
                await env.DB.batch(missedStmts);
              } else {
                ctx.waitUntil(env.DB.batch(missedStmts).catch(() => {}));
              }
            }

            let beatPercent: number | null = null;
            if (!body.missedOnly) {
              const { safeName, depth, score, gridText, funnyMiss } = sanitizeScorePayload(body, 'Diver');
              const rawRunId = String(body.clientRunId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
              const clientRunId = rawRunId.length >= 6 ? rawRunId : null;

              const preRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM scores WHERE dive_id = ?')
                .bind(diveId)
                .first<{ cnt: number }>();
              const preCount = Number(preRow?.cnt || 0);

              if (preCount < MAX_SCORES_PER_DIVE) {
                await env.DB.prepare(
                  `INSERT OR IGNORE INTO scores (dive_id, player_name, depth, score, grid_text, funny_miss, client_run_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`
                )
                  .bind(diveId, safeName, depth, score, gridText, funnyMiss, clientRunId)
                  .run();
              }

              const rankRow = await env.DB.prepare(
                `SELECT
                   COUNT(*) AS totalCnt,
                   SUM(CASE WHEN depth < ? THEN 1 ELSE 0 END) AS lowerCnt
                 FROM scores WHERE dive_id = ?`
              )
                .bind(depth, diveId)
                .first<{ totalCnt: number; lowerCnt: number }>();

              const totalCnt = Number(rankRow?.totalCnt || 0);
              const lowerCnt = Number(rankRow?.lowerCnt || 0);
              beatPercent =
                totalCnt <= 1
                  ? 100
                  : Math.min(99, Math.round((lowerCnt / Math.max(1, totalCnt - 1)) * 100));
            }

            await invalidateDiveEdgeCaches(diveId);
            const stats = await getStatsPayload(env.DB, diveId);
            return jsonResp({ ok: true, beatPercent, ...stats });
          }
        }
      } catch (err) {
        return jsonResp(
          {
            ok: false,
            error: 'Database temporarily unavailable',
            detail: err instanceof Error ? err.message.slice(0, 160) : 'D1 error',
          },
          503
        );
      }

      return jsonResp({ ok: false, error: 'Endpoint not found' }, 404);
    }

    // 3. Dynamic UGC Shortlink Route (/d/:code or /d/) — STRICT NOINDEX, FOLLOW!
    if (request.method === 'GET' || request.method === 'HEAD') {
      const dirtyDiveCode = extractDirtyShortCode(pathname, 'd');
      if (dirtyDiveCode) {
        let dest = `${url.origin}/d/${encodeURIComponent(dirtyDiveCode)}/`;
        if (url.searchParams.has('ch')) {
          const firstToken = (url.searchParams.get('ch') || '').trim().split(/\s+/)[0] || '';
          const cleanCh = sanitizeChannel(firstToken);
          if (cleanCh) dest += `?ch=${encodeURIComponent(cleanCh)}`;
        }
        return shortRedirectResponse(dest);
      }
    }

    const shortMatch = pathname.match(/^\/d\/([A-Za-z0-9_-]{4,16})\/?$/);
    if (pathname === '/d' || pathname === '/d/' || shortMatch) {
      let html = await fetchHtmlAsset(env, url, '/d/');

      if (shortMatch) {
        const code = shortMatch[1].toLowerCase();
        const ua = request.headers.get('User-Agent') || '';
        const ch = sanitizeChannel(url.searchParams.get('ch') || 'direct');
        const vsTarget = parseVsQueryTarget(url.searchParams.get('vs'), url.searchParams.get('d'));
        const rawVs = vsTarget ? vsTarget.normalized : '';
        try {
          const [row, stats] = await Promise.all([
            readDiveCached(env, ctx, code),
            getCachedStatsPayload(env, ctx, code).catch(() => ({ leaderboard: [], topMissed: [], totalScores: 0 })),
          ]);
          if (row) {
            const nextPlays = bumpDivePlaysAsync(env, ctx, code, row.plays, ua);
            const parsedCfg = JSON.parse(row.config_json);
            const pCount = Array.isArray(parsedCfg?.prompts) ? parsedCfg.prompts.length : 5;
            const rawRpg = Number(parsedCfg?.roundsPerGame ?? 0);
            const isSampled = Number.isFinite(rawRpg) && rawRpg >= 1 && Math.trunc(rawRpg) < pCount;
            const isShuffled = Boolean(parsedCfg?.shufflePrompts);
            const promptSummary = isSampled
              ? `${Math.trunc(rawRpg)} ${isShuffled ? 'random ' : ''}of ${pCount} prompts`
              : `${pCount} ${isShuffled && pCount > 1 ? 'shuffled ' : ''}${pCount === 1 ? 'prompt' : 'prompts'}`;
            const firstPromptText =
              !isShuffled && Array.isArray(parsedCfg?.prompts) && parsedCfg.prompts[0]?.prompt
                ? String(parsedCfg.prompts[0].prompt).slice(0, 72)
                : '';
            const topLeader = stats.leaderboard[0];
            const pageTitle = escapeHtml(`${row.title} – Play Custom Krillion Dive`);
            const targetHook = vsTarget
              ? `Beat ${vsTarget.name}'s ${vsTarget.depth.toLocaleString()}m!`
              : topLeader
                ? `Beat ${topLeader.playerName}'s ${Number(topLeader.depth || 0).toLocaleString()}m!`
                : `Can you sink deeper than ${row.creator_name || 'your friends'}?`;
            const pageDesc = escapeHtml(
              `${targetHook} ${firstPromptText ? `Q1: "${firstPromptText}" · ` : ''}${promptSummary} · Code ${code.toUpperCase()}`
            );
            const ogVersion = topLeader
              ? `${Number(topLeader.depth || 0)}-${stats.leaderboard.length}`
              : String(Math.floor((row.plays || 0) / 5));
            const ogImg = `${url.origin}/og/${encodeURIComponent(code)}.png?v=${encodeURIComponent(ogVersion)}${rawVs ? `&vs=${encodeURIComponent(rawVs)}` : ''}`;
            const preloadPayload = safeJsonForScript({
              ...parsedCfg,
              plays: nextPlays,
            });
            const statsPayload = safeJsonForScript(stats);
            const lineagePayload = safeJsonForScript({
              diveId: code,
              parentId: row.parent_dive_id || null,
              rootId: row.root_dive_id || code,
              gen: Number(row.gen || 0),
              ch,
            });

            html = html
              .replace(/<title>[\s\S]*?<\/title>/i, `<title>${pageTitle}</title>`)
              .replace(
                /<meta property="og:title"[^>]*>/i,
                `<meta property="og:title" content="${pageTitle}" />`
              )
              .replace(
                /<meta name="twitter:title"[^>]*>/i,
                `<meta name="twitter:title" content="${pageTitle}" />`
              )
              .replace(
                /<meta property="og:description"[^>]*>/i,
                `<meta property="og:description" content="${pageDesc}" />`
              )
              .replace(
                /<meta name="twitter:description"[^>]*>/i,
                `<meta name="twitter:description" content="${pageDesc}" />`
              )
              .replace(
                /<meta name="description"[^>]*>/i,
                `<meta name="description" content="${pageDesc}" />`
              )
              .replace(
                /<meta property="og:image"[^>]*>/i,
                `<meta property="og:image" content="${ogImg}" />`
              )
              .replace(
                /<meta name="twitter:image"[^>]*>/i,
                `<meta name="twitter:image" content="${ogImg}" />`
              )
              .replace(
                '</head>',
                `<script>window.__INITIAL_DIVE_CODE__=${safeJsonForScript(code)};window.__INITIAL_DIVE__=${preloadPayload};window.__INITIAL_STATS__=${statsPayload};window.__LINEAGE__=${lineagePayload};</script></head>`
              );
          }
        } catch {
          // Graceful D1 outage fallback: keep serving static /d/ HTML shell without 503
        }
      }

      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Robots-Tag': 'noindex, follow',
          'Cache-Control': 'no-store',
        },
      });
    }

    // 3b. Dynamic Puffer Party Room Route (/p/:code or /p/) — STRICT NOINDEX, FOLLOW!
    if (request.method === 'GET' || request.method === 'HEAD') {
      const dirtyPufferCode = extractDirtyShortCode(pathname, 'p');
      if (dirtyPufferCode) {
        return shortRedirectResponse(`${url.origin}/p/${encodeURIComponent(dirtyPufferCode)}/`);
      }
    }

    const pufferMatch = pathname.match(/^\/p\/([A-Za-z0-9_-]{4,16})\/?$/);
    if (pathname === '/p' || pathname === '/p/' || pufferMatch) {
      let html = await fetchHtmlAsset(env, url, '/p/');

      if (pufferMatch) {
        const code = pufferMatch[1].toLowerCase();
        let meta: PufferRoomMeta | null = null;
        if (env.PUFFER_ROOM && !isReservedInternalDoName(code)) {
          try {
            const stub = env.PUFFER_ROOM.get(env.PUFFER_ROOM.idFromName(code));
            const mRes = await stub.fetch(`https://puffer.internal/meta?code=${encodeURIComponent(code)}`);
            if (mRes.ok) meta = (await mRes.json()) as PufferRoomMeta;
          } catch {}
        }

        const roomTitle = meta?.exists ? meta.title : `Puffer Party Room ${code.toUpperCase()}`;
        const hostName = meta?.exists ? meta.hostName : 'Host';
        const maxCap = meta?.maxPlayers || 8;
        const seatText = meta?.exists ? `${meta.humanCount + meta.botCount}/${maxCap} seats` : 'Join live';
        const modeLabel = meta?.gameStyle === 'blitz' ? 'Simultaneous Blitz — everyone answers together' : 'Pass the swelling pufferfish before it explodes';
        const pageTitle = escapeHtml(`${roomTitle} – Puffer Party Room ${code.toUpperCase()}`);
        const pageDesc = escapeHtml(
          `${hostName} invited you to Puffer Party (${seatText})! ${modeLabel}. Room ${code.toUpperCase()}.`
        );
        const ogImg = `${url.origin}/og/puffer-${encodeURIComponent(code)}.png`;

        html = html
          .replace(/<title>[\s\S]*?<\/title>/i, `<title>${pageTitle}</title>`)
          .replace(
            /<meta property="og:title"[^>]*>/i,
            `<meta property="og:title" content="${pageTitle}" />`
          )
          .replace(
            /<meta name="twitter:title"[^>]*>/i,
            `<meta name="twitter:title" content="${pageTitle}" />`
          )
          .replace(
            /<meta property="og:description"[^>]*>/i,
            `<meta property="og:description" content="${pageDesc}" />`
          )
          .replace(
            /<meta name="twitter:description"[^>]*>/i,
            `<meta name="twitter:description" content="${pageDesc}" />`
          )
          .replace(
            /<meta name="description"[^>]*>/i,
            `<meta name="description" content="${pageDesc}" />`
          )
          .replace(
            /<meta property="og:image"[^>]*>/i,
            `<meta property="og:image" content="${ogImg}" />`
          )
          .replace(
            /<meta name="twitter:image"[^>]*>/i,
            `<meta name="twitter:image" content="${ogImg}" />`
          )
          .replace(
            '</head>',
            `<script>window.__INITIAL_PUFFER_CODE__=${safeJsonForScript(code)};window.__INITIAL_PUFFER_META__=${safeJsonForScript(meta)};</script></head>`
          );
      }

      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Robots-Tag': 'noindex, follow',
          'Cache-Control': 'no-store',
        },
      });
    }

    // 4. Static SEO Assets & Pages via Cloudflare Assets binding
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    try {
      await runScheduledMaintenance(env);
    } catch (err) {
      console.error('scheduled maintenance failed', err);
    }
  },
};
