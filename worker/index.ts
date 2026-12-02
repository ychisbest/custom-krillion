import { normalizeImportedDiveJson } from '../src/lib/codec.ts';
import { normalizeGuess } from '../src/lib/matcher.ts';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const BLOCKED_TERMS_RE = /\b(porn|xxx|nigger|faggot|kys|child\s*porn)\b/i;

let schemaReady = false;

async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS dives (
      id TEXT PRIMARY KEY,
      edit_token_hash TEXT NOT NULL,
      title TEXT NOT NULL,
      creator_name TEXT NOT NULL DEFAULT 'Diver',
      config_json TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'unlisted',
      plays INTEGER NOT NULL DEFAULT 0,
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
  ]);
  schemaReady = true;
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
    .prepare('SELECT hits FROM rate_limits WHERE bucket_key = ?')
    .bind(key)
    .first<{ hits: number }>();

  if (!row) {
    await db
      .prepare('INSERT INTO rate_limits (bucket_key, hits, window_start) VALUES (?, 1, ?)')
      .bind(key, hourBucket)
      .run();
    return true;
  }
  if (row.hits >= maxPerHour) {
    return false;
  }
  await db.prepare('UPDATE rate_limits SET hits = hits + 1 WHERE bucket_key = ?').bind(key).run();
  return true;
}

async function getStatsPayload(db: D1Database, diveId: string) {
  const lbRows = await db
    .prepare(
      `SELECT player_name AS playerName, depth, score, grid_text AS gridText, funny_miss AS funnyMiss, created_at AS createdAt
       FROM scores WHERE dive_id = ?
       ORDER BY depth DESC, score DESC, id ASC
       LIMIT 20`
    )
    .bind(diveId)
    .all();

  const missedRows = await db
    .prepare(
      `SELECT prompt_idx AS promptIdx, word, display_word AS displayWord, hits
       FROM missed_answers WHERE dive_id = ?
       ORDER BY hits DESC, updated_at DESC
       LIMIT 24`
    )
    .bind(diveId)
    .all();

  return {
    leaderboard: lbRows.results || [],
    topMissed: missedRows.results || [],
  };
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // 0. Canonical 301 Redirects
    if (pathname === '/templates/tiktok-reel' || pathname === '/templates/tiktok-reel/') {
      return Response.redirect(`${url.origin}/reel-studio/`, 301);
    }

    // 1. Dynamic OG Card SVG for shared shortlinks (/og/:code.svg)
    const ogMatch = pathname.match(/^\/og\/([A-Za-z0-9_-]{4,16})\.svg$/);
    if (ogMatch && request.method === 'GET') {
      const code = ogMatch[1].toLowerCase();
      let title = 'Custom Krillion Deep-Sea Challenge';
      let promptCount = 5;
      let creator = 'Diver';
      let plays = 0;
      try {
        await ensureSchema(env.DB);
        const row = await env.DB.prepare(
          'SELECT title, creator_name, config_json, plays FROM dives WHERE id = ?'
        )
          .bind(code)
          .first<{ title: string; creator_name: string; config_json: string; plays: number }>();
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
          'X-Robots-Tag': 'noindex',
        },
      });
    }

    // 2. REST API (/api/*)
    if (pathname.startsWith('/api/')) {
      try {
        await ensureSchema(env.DB);
      } catch (err) {
        return jsonResp({ ok: false, error: 'Database unavailable' }, 503);
      }

      if (pathname === '/api/health' && request.method === 'GET') {
        return jsonResp({ ok: true, service: 'customkrillioncom', time: new Date().toISOString() });
      }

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
        const allowed = await checkRateLimit(env.DB, 'create_dive', ip, 20);
        if (!allowed) {
          return jsonResp({ ok: false, error: 'Rate limit reached (max 20 dives/hour). Try again soon.' }, 429);
        }

        const rawText = await request.text();
        if (rawText.length > 36_000) {
          return jsonResp({ ok: false, error: 'Dive configuration exceeds 32KB limit.' }, 413);
        }
        let body: { config?: unknown } = {};
        try {
          body = JSON.parse(rawText);
        } catch {
          return jsonResp({ ok: false, error: 'Invalid JSON body.' }, 400);
        }

        const normalized = normalizeImportedDiveJson(body.config ?? body);
        if (!normalized) {
          return jsonResp({ ok: false, error: 'Dive requires a title and at least 1 valid prompt with answers.' }, 400);
        }

        if (BLOCKED_TERMS_RE.test(normalized.title) || BLOCKED_TERMS_RE.test(normalized.creatorName || '')) {
          return jsonResp({ ok: false, error: 'Title contains blocked terms.' }, 400);
        }

        const configJson = JSON.stringify(normalized);
        if (configJson.length > 32_768) {
          return jsonResp({ ok: false, error: 'Normalized dive config exceeds 32KB.' }, 413);
        }

        let id = randomChars(6);
        for (let attempt = 0; attempt < 5; attempt++) {
          const exists = await env.DB.prepare('SELECT id FROM dives WHERE id = ?').bind(id).first();
          if (!exists) break;
          id = randomChars(7);
        }

        const editToken = randomChars(28);
        const editTokenHash = await sha256Hex(editToken);

        await env.DB.prepare(
          `INSERT INTO dives (id, edit_token_hash, title, creator_name, config_json, visibility)
           VALUES (?, ?, ?, ?, ?, 'unlisted')`
        )
          .bind(id, editTokenHash, normalized.title, normalized.creatorName || 'Diver', configJson)
          .run();

        return jsonResp({
          ok: true,
          id,
          editToken,
          shareUrl: `/d/${id}/`,
        });
      }

      // Match /api/dives/:id, /api/dives/:id/scores, /api/dives/:id/stats
      const diveRoute = pathname.match(/^\/api\/dives\/([A-Za-z0-9_-]{4,16})(?:\/(scores|stats))?$/);
      if (diveRoute) {
        const diveId = diveRoute[1].toLowerCase();
        const subAction = diveRoute[2] || '';

        if (!subAction && request.method === 'GET') {
          const row = await env.DB.prepare(
            'SELECT id, title, creator_name, config_json, plays, created_at FROM dives WHERE id = ?'
          )
            .bind(diveId)
            .first<{
              id: string;
              title: string;
              creator_name: string;
              config_json: string;
              plays: number;
              created_at: string;
            }>();

          if (!row) {
            return jsonResp({ ok: false, error: 'Dive not found' }, 404);
          }

          await env.DB.prepare('UPDATE dives SET plays = plays + 1 WHERE id = ?').bind(diveId).run();

          return jsonResp({
            ok: true,
            dive: {
              id: row.id,
              title: row.title,
              creatorName: row.creator_name,
              plays: row.plays + 1,
              createdAt: row.created_at,
              config: JSON.parse(row.config_json),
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
          if (rawText.length > 36_000) {
            return jsonResp({ ok: false, error: 'Config exceeds 32KB limit' }, 413);
          }

          const body = JSON.parse(rawText) as {
            config?: unknown;
            clearMissed?: { promptIdx?: number; word?: string };
          };
          const normalized = normalizeImportedDiveJson(body.config ?? body);
          if (!normalized) {
            return jsonResp({ ok: false, error: 'Invalid dive configuration' }, 400);
          }

          await env.DB.prepare(
            `UPDATE dives SET title = ?, creator_name = ?, config_json = ?, updated_at = datetime('now')
             WHERE id = ?`
          )
            .bind(
              normalized.title,
              normalized.creatorName || 'Diver',
              JSON.stringify(normalized),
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

          return jsonResp({ ok: true, id: diveId });
        }

        if (subAction === 'stats' && request.method === 'GET') {
          const stats = await getStatsPayload(env.DB, diveId);
          return jsonResp({ ok: true, ...stats });
        }

        if (subAction === 'scores' && request.method === 'POST') {
          const ip = getClientIp(request);
          const allowed = await checkRateLimit(env.DB, 'post_score', ip, 60);
          if (!allowed) {
            return jsonResp({ ok: false, error: 'Too many submissions. Try again later.' }, 429);
          }

          const exists = await env.DB.prepare('SELECT id FROM dives WHERE id = ?').bind(diveId).first();
          if (!exists) {
            return jsonResp({ ok: false, error: 'Dive not found' }, 404);
          }

          const body = (await request.json().catch(() => ({}))) as {
            missedOnly?: boolean;
            playerName?: string;
            depth?: number;
            score?: number;
            gridText?: string;
            funnyMiss?: string;
            missedWords?: Array<{ promptIdx: number; word: string }>;
          };

          // Batch upsert missed answers
          if (Array.isArray(body.missedWords) && body.missedWords.length > 0) {
            const stmts: D1PreparedStatement[] = [];
            for (const item of body.missedWords.slice(0, 30)) {
              const pIdx = Math.max(0, Math.min(29, Math.trunc(Number(item.promptIdx) || 0)));
              const rawWord = String(item.word || '').trim().slice(0, 48);
              const norm = normalizeGuess(rawWord, true);
              if (!norm || norm.length < 2 || BLOCKED_TERMS_RE.test(rawWord)) continue;
              stmts.push(
                env.DB.prepare(
                  `INSERT INTO missed_answers (dive_id, prompt_idx, word, display_word, hits)
                   VALUES (?, ?, ?, ?, 1)
                   ON CONFLICT(dive_id, prompt_idx, word)
                   DO UPDATE SET hits = hits + 1, updated_at = datetime('now')`
                ).bind(diveId, pIdx, norm, rawWord)
              );
            }
            if (stmts.length > 0) {
              await env.DB.batch(stmts);
            }
          }

          let beatPercent: number | null = null;
          if (!body.missedOnly) {
            const countRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM scores WHERE dive_id = ?')
              .bind(diveId)
              .first<{ cnt: number }>();
            const currentCount = Number(countRow?.cnt || 0);

            const cleanName = String(body.playerName || 'Diver')
              .trim()
              .slice(0, 20);
            const safeName = BLOCKED_TERMS_RE.test(cleanName) ? 'Diver' : cleanName || 'Diver';
            const depth = Math.max(0, Math.min(20_000, Math.trunc(Number(body.depth) || 0)));
            const score = Math.max(0, Math.min(5_000, Math.trunc(Number(body.score) || 0)));
            const gridText = String(body.gridText || '').slice(0, 80);
            const funnyMiss = String(body.funnyMiss || '').slice(0, 32);

            if (currentCount < 500) {
              await env.DB.prepare(
                `INSERT INTO scores (dive_id, player_name, depth, score, grid_text, funny_miss)
                 VALUES (?, ?, ?, ?, ?, ?)`
              )
                .bind(diveId, safeName, depth, score, gridText, funnyMiss)
                .run();
            }

            const lowerRow = await env.DB.prepare(
              'SELECT COUNT(*) AS lowerCnt FROM scores WHERE dive_id = ? AND depth < ?'
            )
              .bind(diveId, depth)
              .first<{ lowerCnt: number }>();
            const denom = Math.max(1, currentCount);
            beatPercent = currentCount === 0 ? 100 : Math.min(99, Math.round((Number(lowerRow?.lowerCnt || 0) / denom) * 100));
          }

          const stats = await getStatsPayload(env.DB, diveId);
          return jsonResp({ ok: true, beatPercent, ...stats });
        }
      }

      return jsonResp({ ok: false, error: 'Endpoint not found' }, 404);
    }

    // 3. Dynamic UGC Shortlink Route (/d/:code or /d/) — STRICT NOINDEX, NOFOLLOW!
    const shortMatch = pathname.match(/^\/d\/([A-Za-z0-9_-]{4,16})\/?$/);
    if (pathname === '/d' || pathname === '/d/' || shortMatch) {
      let shellRes = await env.ASSETS.fetch(
        new Request(new URL('/d/', url.origin).toString(), {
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
      let html = await shellRes.text();

      if (shortMatch) {
        const code = shortMatch[1].toLowerCase();
        try {
          await ensureSchema(env.DB);
          const row = await env.DB.prepare(
            'SELECT id, title, creator_name, config_json, plays FROM dives WHERE id = ?'
          )
            .bind(code)
            .first<{
              id: string;
              title: string;
              creator_name: string;
              config_json: string;
              plays: number;
            }>();

          if (row) {
            await env.DB.prepare('UPDATE dives SET plays = plays + 1 WHERE id = ?').bind(code).run();
            const parsedCfg = JSON.parse(row.config_json);
            const pCount = Array.isArray(parsedCfg?.prompts) ? parsedCfg.prompts.length : 5;
            const pageTitle = escapeHtml(`${row.title} – Play Custom Krillion Dive`);
            const pageDesc = escapeHtml(
              `Can you sink deeper than ${row.creator_name || 'your friends'}? ${pCount} custom prompts · Smart Autocorrect · Rarer answers dive deeper!`
            );
            const ogImg = `${url.origin}/og/${encodeURIComponent(code)}.svg`;
            const preloadPayload = safeJsonForScript({
              ...parsedCfg,
              plays: row.plays + 1,
            });

            html = html
              .replace(/<title>[\s\S]*?<\/title>/i, `<title>${pageTitle}</title>`)
              .replace(
                /<meta property="og:title"[^>]*>/i,
                `<meta property="og:title" content="${pageTitle}" />`
              )
              .replace(
                /<meta property="og:description"[^>]*>/i,
                `<meta property="og:description" content="${pageDesc}" />`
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
                '</head>',
                `<script>window.__INITIAL_DIVE_CODE__=${safeJsonForScript(code)};window.__INITIAL_DIVE__=${preloadPayload};</script></head>`
              );
          }
        } catch {}
      }

      return new Response(html, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Robots-Tag': 'noindex, nofollow',
          'Cache-Control': 'no-store',
        },
      });
    }

    // 4. Static SEO Assets & Pages via Cloudflare Assets binding
    return env.ASSETS.fetch(request);
  },
};
