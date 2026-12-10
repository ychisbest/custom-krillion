import { DurableObject } from 'cloudflare:workers';
import { diveConfigToPufferPacks, getPufferPacksByIds, type PufferCategoryPack } from '../src/data/pufferPacks.ts';
import { MAX_DIVE_CONFIG_JSON_CHARS, normalizeImportedDiveJson } from '../src/lib/codec.ts';
import { normalizeGuess, parseBulkAnswers } from '../src/lib/matcher.ts';
import { containsBlockedContent } from '../src/lib/moderation.ts';
import {
  QUICK_TAUNTS,
  addBotToRoom,
  advanceAfterExplosion,
  applyFuseFloor,
  applyHostOverride,
  beginTurnFromCountdown,
  buildMatchSummary,
  computeNextPufferAlarmMs,
  computeWaveClaimMode,
  createPufferRoomState,
  evaluateRateLimitRules,
  getMatchmakerCoordinatorName,
  isReservedInternalDoName,
  normalizeMatchmakerQueueKey,
  packsToPromptStates,
  planBotTurn,
  pruneDisconnectedHumans,
  pruneExpiredRateLimitBuckets,
  removeOneBotFromRoom,
  resetRoomForMatch,
  resolveFuseExplosion,
  sanitizePufferBuddy,
  sanitizePufferName,
  sanitizePufferRules,
  submitTurnGuess,
  syncFuseDangerStage,
  toPublicRoomSnapshot,
  vetoPlayedWord,
  type BotPersonality,
  type PufferBuddyId,
  type PufferGameStyle,
  type PufferPlayer,
  type PufferPromptState,
  type PufferRoomPhase,
  type PufferRoomState,
  type PufferRules,
  type RateLimitBucketState,
  type RateLimitRule,
} from '../src/lib/pufferEngine.ts';
import type { AnswerEntry } from '../src/lib/types.ts';
import type { Env } from './index.ts';

const MM_STORAGE_KEY = 'mm_slots_v1';
const RL_STORAGE_KEY = 'rl_buckets_v1';
const MM_SLOT_TTL_MS = 12 * 60_000;
const MM_RATE_LIMIT_MAX = 120;
const MM_RATE_LIMIT_WINDOW_MS = 60_000;
const PUBLIC_AUTOSTART_MS = 2_500;
const DIVE_AUTOSTART_MS = 5_000;
const MATCHMADE_REMATCH_MS = 10_000;

const DISCONNECT_GRACE_MS = 15_000;
const KICKED_TOKEN_TTL_MS = 10 * 60_000;
const IDLE_CLEANUP_MS = 10 * 60_000;
const IDLE_SOCKET_CLOSE_MS = IDLE_CLEANUP_MS * 2;
const ROOM_CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export interface PufferRoomMeta {
  ok: true;
  exists: boolean;
  code: string;
  title: string;
  hostName: string;
  phase: string;
  humanCount: number;
  botCount: number;
  maxPlayers: number;
  gameStyle: PufferGameStyle;
  isPublicMatch: boolean;
  isMatchmade: boolean;
  promptCount: number;
  customDiveCode: string | null;
}

interface MmSlotRecord {
  code: string;
  queueKey: string;
  scope: 'public' | 'dive';
  gameStyle: PufferGameStyle;
  diveCode: string | null;
  title: string;
  phase: string;
  humanCount: number;
  maxPlayers: number;
  autoStartAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

function randomToken(len = 24): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

function randomRoomCode(len = 6): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

function computeMidMatchJoinHearts(room: PufferRoomState): number {
  const aliveHearts = room.players
    .filter((p) => p.alive && !p.spectator)
    .map((p) => p.hearts)
    .sort((a, b) => a - b);
  if (aliveHearts.length === 0) {
    return room.rules.startingHearts;
  }
  const mid = aliveHearts[Math.floor(aliveHearts.length / 2)];
  return Math.max(1, Math.min(room.rules.startingHearts, mid));
}

function findClockwiseAlivePlayer(room: PufferRoomState, startIdx: number): PufferPlayer | undefined {
  const len = room.players.length;
  if (len === 0) return undefined;
  for (let offset = 0; offset < len; offset++) {
    const candidate = room.players[(startIdx + offset) % len];
    if (candidate && candidate.alive && !candidate.spectator) {
      return candidate;
    }
  }
  return undefined;
}

function buildMeta(room: PufferRoomState | null, fallbackCode = ''): PufferRoomMeta {
  if (!room) {
    return {
      ok: true,
      exists: false,
      code: fallbackCode,
      title: 'Puffer Party Room',
      hostName: 'Host',
      phase: 'lobby',
      humanCount: 0,
      botCount: 0,
      maxPlayers: 8,
      gameStyle: 'classic',
      isPublicMatch: false,
      isMatchmade: false,
      promptCount: 0,
      customDiveCode: null,
    };
  }
  const host = room.players.find((p) => p.id === room.hostId) || room.players[0];
  return {
    ok: true,
    exists: true,
    code: room.code,
    title: room.title,
    hostName: host?.name || 'Host',
    phase: room.phase,
    humanCount: room.players.filter((p) => !p.isBot && p.connected).length,
    botCount: room.players.filter((p) => p.isBot).length,
    maxPlayers: room.rules.maxPlayers || 8,
    gameStyle: room.rules.gameStyle || 'classic',
    isPublicMatch: Boolean(room.isPublicMatch),
    isMatchmade: Boolean(room.isMatchmade),
    promptCount: room.prompts.length,
    customDiveCode: room.customDiveCode,
  };
}

export class PufferRoom extends DurableObject<Env> {
  private room: PufferRoomState | null = null;
  private typingAtByPlayer = new Map<string, number>();
  private tauntAtByPlayer = new Map<string, number>();

  // Coordinator-only ephemeral state (__mm_v2__:<queueKey>) & sharded rate-limit state (__rl_v1__:<ns>:<bucket>)
  private mmSlots: Record<string, MmSlotRecord> | null = null;
  private queueLocks = new Map<string, Promise<unknown>>();
  private mmIpBuckets = new Map<string, { count: number; resetAtMs: number }>();
  private rlBuckets: RateLimitBucketState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private async withQueueLock<T>(queueKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queueLocks.get(queueKey) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined
    );
    this.queueLocks.set(queueKey, tail);
    try {
      return await run;
    } finally {
      if (this.queueLocks.get(queueKey) === tail) {
        this.queueLocks.delete(queueKey);
      }
    }
  }

  private checkCoordinatorRateLimit(ipKey: string, nowMs: number): boolean {
    if (this.mmIpBuckets.size > 4000) {
      for (const [k, v] of this.mmIpBuckets) {
        if (nowMs >= v.resetAtMs) this.mmIpBuckets.delete(k);
      }
    }
    const existing = this.mmIpBuckets.get(ipKey);
    if (!existing || nowMs >= existing.resetAtMs) {
      this.mmIpBuckets.set(ipKey, { count: 1, resetAtMs: nowMs + MM_RATE_LIMIT_WINDOW_MS });
      return true;
    }
    if (existing.count >= MM_RATE_LIMIT_MAX) {
      return false;
    }
    existing.count += 1;
    return true;
  }

  private async loadMmSlots(nowMs: number): Promise<Record<string, MmSlotRecord>> {
    if (!this.mmSlots) {
      this.mmSlots = (await this.ctx.storage.get<Record<string, MmSlotRecord>>(MM_STORAGE_KEY)) || {};
    }
    let pruned = false;
    for (const [code, slot] of Object.entries(this.mmSlots)) {
      if (nowMs - slot.updatedAtMs > MM_SLOT_TTL_MS || slot.humanCount <= 0 && nowMs - slot.createdAtMs > 45_000) {
        delete this.mmSlots[code];
        pruned = true;
      }
    }
    if (pruned) {
      await this.ctx.storage.put(MM_STORAGE_KEY, this.mmSlots);
    }
    return this.mmSlots;
  }

  private async saveMmSlots(slots: Record<string, MmSlotRecord>): Promise<void> {
    this.mmSlots = slots;
    await this.ctx.storage.put(MM_STORAGE_KEY, slots);
  }

  private async reportToMatchmaker(room: PufferRoomState, closed = false): Promise<void> {
    const pufferNs = this.env.PUFFER_ROOM;
    if (!room.isMatchmade || !room.queueKey || isReservedInternalDoName(room.code) || !pufferNs) return;
    try {
      const normalizedKey = normalizeMatchmakerQueueKey({
        queueKey: room.queueKey,
        scope: room.customDiveCode ? 'dive' : 'public',
        gameStyle: room.rules.gameStyle,
        diveCode: room.customDiveCode,
      });
      const coordName = getMatchmakerCoordinatorName(normalizedKey);
      const stub = pufferNs.get(pufferNs.idFromName(coordName));
      const humanCount = room.players.filter((p) => !p.isBot).length;
      await stub.fetch('https://do.internal/mm/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: room.code,
          queueKey: normalizedKey,
          scope: room.customDiveCode ? 'dive' : 'public',
          gameStyle: room.rules.gameStyle,
          diveCode: room.customDiveCode,
          title: room.title,
          phase: room.phase,
          humanCount: closed ? 0 : humanCount,
          maxPlayers: room.rules.maxPlayers,
          autoStartAtMs: room.autoStartAtMs,
          updatedAtMs: Date.now(),
          closed,
        }),
      });
    } catch {
      // Non-critical coordinator sync failure never blocks active gameplay
    }
  }

  private reconcileSockets(room: PufferRoomState, nowMs: number): void {
    room.rules = sanitizePufferRules(room.rules);
    if (!Array.isArray(room.pendingDisputes)) {
      room.pendingDisputes = room.pendingDispute ? [room.pendingDispute] : [];
    }
    if (!Array.isArray(room.botPlans)) room.botPlans = [];
    if (!room.waveClaimMode) room.waveClaimMode = 'shared_unique';

    for (const p of room.players) {
      if (p.isBot) {
        p.connected = true;
        continue;
      }
      const openSockets = this.ctx.getWebSockets(p.id);
      if (openSockets.length > 0) {
        p.connected = true;
        p.disconnectedAtMs = null;
      } else {
        p.connected = false;
        if (p.disconnectedAtMs === null) {
          p.disconnectedAtMs = nowMs;
        }
      }
    }
  }

  /**
   * Loads slim room state and lazily rehydrates static deck answers from separate 'deck' storage
   * so hot turn/hit mutations do not rewrite 100 KB of immutable custom quiz answer lists.
   */
  private async loadRoom(): Promise<PufferRoomState | null> {
    const nowMs = Date.now();
    if (!this.room) {
      const [storedRoom, storedDeck] = await Promise.all([
        this.ctx.storage.get<PufferRoomState>('room'),
        this.ctx.storage.get<Record<string, AnswerEntry[]>>('deck'),
      ]);
      if (!storedRoom) return null;

      const deckMap = storedDeck || null;
      const fallbackPacks =
        !deckMap && !storedRoom.isCustomDeck && !storedRoom.customDiveCode
          ? getPufferPacksByIds(
              storedRoom.packIds?.length ? storedRoom.packIds : storedRoom.prompts.map((pr) => pr.id),
              storedRoom.rules?.globalOnly
            )
          : null;

      for (const pr of storedRoom.prompts) {
        if (!Array.isArray(pr.dynamicAnswers)) pr.dynamicAnswers = [];
        if (!Array.isArray(pr.usedCanonicals)) pr.usedCanonicals = [];
        if (Array.isArray(pr.answers) && pr.answers.length > 0) continue;
        if (deckMap && Array.isArray(deckMap[pr.id])) {
          pr.answers = deckMap[pr.id];
        } else if (fallbackPacks) {
          const match = fallbackPacks.find((pk) => pk.id === pr.id);
          pr.answers = match ? match.answers : [];
        } else {
          pr.answers = [];
        }
      }

      this.room = storedRoom;
    }

    this.reconcileSockets(this.room, nowMs);
    return this.room;
  }

  private async saveDeck(room: PufferRoomState): Promise<void> {
    const deckMap: Record<string, AnswerEntry[]> = {};
    for (const pr of room.prompts) {
      deckMap[pr.id] = pr.answers || [];
    }
    await this.ctx.storage.put('deck', deckMap);
  }

  private async saveRoom(room: PufferRoomState): Promise<void> {
    this.room = room;
    // Strip immutable static answers when persisting 'room' if already externalized in 'deck'
    const slimPrompts: PufferPromptState[] = room.prompts.map((pr) => ({
      ...pr,
      answers: [],
    }));
    await this.ctx.storage.put('room', {
      ...room,
      prompts: slimPrompts,
    });
  }

  private async flushPromotedWords(room: PufferRoomState): Promise<void> {
    if (!room.customDiveCode || !room.promotedWordsBuffer || room.promotedWordsBuffer.length === 0) {
      return;
    }
    const items = room.promotedWordsBuffer.splice(0, 50);
    try {
      const stmts = items.map((item) =>
        this.env.DB.prepare(
          `INSERT INTO missed_answers (dive_id, prompt_idx, word, display_word, hits)
           VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(dive_id, prompt_idx, word)
           DO UPDATE SET hits = hits + 1, updated_at = datetime('now')`
        ).bind(room.customDiveCode!, item.promptIdx, item.word, item.displayWord)
      );
      await this.env.DB.batch(stmts);
    } catch {
      // Best-effort aggregate telemetry flush
    }
  }

  private broadcast(payload: unknown, excludeWs?: WebSocket): void {
    const raw = JSON.stringify(payload);
    for (const sock of this.ctx.getWebSockets()) {
      if (excludeWs && sock === excludeWs) continue;
      try {
        sock.send(raw);
      } catch {}
    }
  }

  /** Sends an explicit terminal close reason JSON frame before closing so proxies cannot strip the reason code. */
  private closeSocketWithNotice(sock: WebSocket, code: number, reason: string): void {
    try {
      sock.send(JSON.stringify({ type: 'session_closed', code, reason }));
    } catch {}
    try {
      sock.close(code, reason);
    } catch {}
  }

  private async scheduleNextAlarm(room: PufferRoomState): Promise<void> {
    const nextMs = computeNextPufferAlarmMs(room, this.ctx.getWebSockets().length, Date.now(), {
      disconnectGraceMs: DISCONNECT_GRACE_MS,
      idleCleanupMs: IDLE_CLEANUP_MS,
      idleSocketCloseMs: IDLE_SOCKET_CLOSE_MS,
    });
    if (nextMs !== null) {
      await this.ctx.storage.setAlarm(nextMs);
    }
  }

  private async handleCoordinatorFetch(request: Request, url: URL): Promise<Response> {
    const pathname = url.pathname;
    const nowMs = Date.now();

    if (pathname === '/mm/report' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Partial<MmSlotRecord> & { closed?: boolean };
      const code = String(body.code || '').toLowerCase();
      if (!code || isReservedInternalDoName(code)) {
        return Response.json({ ok: true });
      }
      const normalizedKey = normalizeMatchmakerQueueKey({
        queueKey: typeof body.queueKey === 'string' ? body.queueKey : undefined,
        scope: body.scope === 'dive' ? 'dive' : 'public',
        gameStyle: body.gameStyle === 'classic' ? 'classic' : 'blitz',
        diveCode: body.diveCode || undefined,
      });
      return this.withQueueLock(normalizedKey, async () => {
        const innerNow = Date.now();
        const slots = await this.loadMmSlots(innerNow);
        if (body.closed) {
          if (!slots[code]) {
            return Response.json({ ok: true });
          }
          delete slots[code];
        } else {
          slots[code] = {
            code,
            queueKey: normalizedKey,
            scope: body.scope === 'dive' ? 'dive' : 'public',
            gameStyle: body.gameStyle === 'classic' ? 'classic' : 'blitz',
            diveCode: body.diveCode || null,
            title: String(body.title || 'Puffer Arena'),
            phase: String(body.phase || 'lobby'),
            humanCount: Math.max(0, Number(body.humanCount ?? 0)),
            maxPlayers: Math.max(2, Math.min(24, Number(body.maxPlayers ?? 8))),
            autoStartAtMs: Number(body.autoStartAtMs ?? 0),
            createdAtMs: slots[code]?.createdAtMs || innerNow,
            updatedAtMs: innerNow,
          };
        }
        await this.saveMmSlots(slots);
        return Response.json({ ok: true });
      });
    }

    if (pathname === '/mm/status' && request.method === 'GET') {
      const slots = await this.loadMmSlots(nowMs);
      const qKey = url.searchParams.get('queueKey')?.trim() || '';
      const diveCode = url.searchParams.get('diveCode')?.trim().toLowerCase() || '';

      const matching = Object.values(slots).filter((s) => {
        if (qKey) return s.queueKey === qKey;
        if (diveCode) return s.scope === 'dive' && s.diveCode?.toLowerCase() === diveCode;
        return s.scope === 'public';
      });

      const activeHumans = matching.reduce((acc, s) => acc + s.humanCount, 0);
      const openRoomCount = matching.filter(
        (s) => s.phase !== 'finished' && s.humanCount < s.maxPlayers
      ).length;

      return Response.json({
        ok: true,
        queueKey: qKey || undefined,
        diveCode: diveCode || undefined,
        activeHumans,
        roomCount: matching.length,
        openRoomCount,
        rooms: matching.map((s) => ({
          code: s.code,
          title: s.title,
          queueKey: s.queueKey,
          phase: s.phase,
          humanCount: s.humanCount,
          maxPlayers: s.maxPlayers,
          gameStyle: s.gameStyle,
        })),
      });
    }

    if (pathname === '/mm/matchmake' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        scope?: 'public' | 'dive';
        gameStyle?: 'classic' | 'blitz';
        diveCode?: string;
        diveTitle?: string;
        globalOnly?: boolean;
        playerName?: string;
        buddy?: PufferBuddyId;
        ipKey?: string;
      };

      const pufferNs = this.env.PUFFER_ROOM;
      if (!pufferNs) {
        return Response.json({ ok: false, error: 'Live Puffer rooms are unavailable.' }, { status: 503 });
      }
      const ipKey = String(body.ipKey || 'anon');
      if (!this.checkCoordinatorRateLimit(ipKey, nowMs)) {
        return Response.json({ ok: false, error: 'Too many matchmaking requests. Wait a moment.' }, { status: 429 });
      }

      const scope: 'public' | 'dive' = body.scope === 'dive' && body.diveCode ? 'dive' : 'public';
      const diveCodeRaw = scope === 'dive' ? String(body.diveCode || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') : '';
      const diveCode = scope === 'dive' && /^[a-z0-9_-]{4,16}$/.test(diveCodeRaw) && !isReservedInternalDoName(diveCodeRaw) ? diveCodeRaw : null;
      if (scope === 'dive' && !diveCode) {
        return Response.json({ ok: false, error: 'Invalid dive code for matchmaking.' }, { status: 400 });
      }

      const gameStyle: PufferGameStyle =
        scope === 'dive'
          ? body.gameStyle === 'classic'
            ? 'classic'
            : 'blitz'
          : body.gameStyle === 'classic'
            ? 'classic'
            : 'blitz';

      const maxPlayers = scope === 'dive' && gameStyle === 'blitz' ? 24 : 8;
      const queueKey = normalizeMatchmakerQueueKey({ scope, gameStyle, diveCode });

      const rawName = sanitizePufferName(body.playerName || 'Diver', 'Diver');
      const playerName = containsBlockedContent(rawName, scope === 'public') ? 'Diver' : rawName;

      return this.withQueueLock(queueKey, async () => {
        const innerNow = Date.now();
        const slots = await this.loadMmSlots(innerNow);
        let slotsDirty = false;

        // Sort candidate rooms in this strict queue: lobby/countdown first, then active turn/exploding, preferring fullest room to consolidate players
        const candidates = Object.values(slots)
          .filter(
            (s) =>
              s.queueKey === queueKey &&
              s.phase !== 'finished' &&
              s.humanCount < s.maxPlayers
          )
          .sort((a, b) => {
            const aWaiting = a.phase === 'lobby' || a.phase === 'countdown' ? 0 : 1;
            const bWaiting = b.phase === 'lobby' || b.phase === 'countdown' ? 0 : 1;
            if (aWaiting !== bWaiting) return aWaiting - bWaiting;
            return b.humanCount - a.humanCount;
          });

        for (let i = 0; i < candidates.length; i++) {
          const cand = candidates[i];
          try {
            const stub = pufferNs.get(pufferNs.idFromName(cand.code));
            const res = await stub.fetch('https://do.internal/reserve', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: playerName, buddy: body.buddy }),
            });
            const postNow = Date.now();
            const latest = slots[cand.code];
            if (res.ok) {
              const data = (await res.json()) as {
                ok: true;
                code: string;
                playerId: string;
                sessionToken: string;
                humanCount: number;
                maxPlayers: number;
                autoStartAtMs: number;
              };
              const baseSlot = latest || cand;
              slots[cand.code] = {
                ...baseSlot,
                humanCount: data.humanCount,
                autoStartAtMs: data.autoStartAtMs,
                updatedAtMs: postNow,
              };
              await this.saveMmSlots(slots);
              return Response.json({
                ok: true,
                code: data.code,
                playerId: data.playerId,
                sessionToken: data.sessionToken,
                created: false,
                queueKey,
                roomNumber: Object.values(slots).filter((s) => s.queueKey === queueKey).length,
                humanCount: data.humanCount,
                maxPlayers: data.maxPlayers,
                autoStartAtMs: data.autoStartAtMs,
                gameStyle,
                title: baseSlot.title,
              });
            }
            // Expired or full -> evict/update stale candidate
            if (res.status === 404) {
              if (slots[cand.code]) {
                delete slots[cand.code];
                slotsDirty = true;
              }
            } else if (res.status === 409 && latest) {
              slots[cand.code] = { ...latest, humanCount: latest.maxPlayers, updatedAtMs: postNow };
              slotsDirty = true;
            }
          } catch {
            if (slots[cand.code]) {
              delete slots[cand.code];
              slotsDirty = true;
            }
          }
        }

        // Need to spawn a fresh room (either first in queue or overflow spillover Room #2+)
        let customPacks: PufferCategoryPack[] | undefined;
        let roomTitle =
          gameStyle === 'classic' ? 'Public Classic Pass Arena' : 'Public Simultaneous Blitz Arena';

        if (scope === 'dive' && diveCode) {
          let row: { id: string; title: string; config_json: string } | null = null;
          try {
            row = await this.env.DB.prepare('SELECT id, title, config_json FROM dives WHERE id = ?')
              .bind(diveCode)
              .first<{ id: string; title: string; config_json: string }>();
          } catch {
            if (slotsDirty) await this.saveMmSlots(slots);
            return Response.json(
              { ok: false, error: 'Database temporarily unavailable for linked /d/ quiz.' },
              { status: 503 }
            );
          }
          if (!row) {
            if (slotsDirty) await this.saveMmSlots(slots);
            return Response.json({ ok: false, error: `Quiz /d/${diveCode.toUpperCase()}/ was not found.` }, { status: 404 });
          }
          const parsed = normalizeImportedDiveJson(JSON.parse(row.config_json), {
            allowOpenPrompts: true,
          });
          if (!parsed) {
            if (slotsDirty) await this.saveMmSlots(slots);
            return Response.json({ ok: false, error: 'Custom quiz config could not be loaded.' }, { status: 400 });
          }
          customPacks = diveConfigToPufferPacks(parsed, diveCode, true);
          roomTitle = parsed.title || row.title || `Quiz /d/${diveCode.toUpperCase()}/`;
        }

        const existingRoomCount = Object.values(slots).filter((s) => s.queueKey === queueKey).length;
        const autoStartAtMs = innerNow + (scope === 'dive' ? DIVE_AUTOSTART_MS : PUBLIC_AUTOSTART_MS);
        let assignedCode = '';
        let initPayload: {
          code: string;
          playerId: string;
          sessionToken: string;
          meta: PufferRoomMeta;
        } | null = null;

        for (let attempt = 0; attempt < 5; attempt++) {
          const candCode = randomRoomCode(6);
          if (isReservedInternalDoName(candCode) || slots[candCode]) continue;
          const stub = pufferNs.get(pufferNs.idFromName(candCode));
          const initRes = await stub.fetch('https://do.internal/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: candCode,
              hostName: playerName,
              hostBuddy: body.buddy,
              title: roomTitle,
              customDiveCode: diveCode,
              isCustomDeck: scope === 'dive',
              isPublicMatch: scope === 'public',
              isMatchmade: true,
              queueKey,
              reserveHostSeat: true,
              failIfExists: true,
              customPacks,
              rules: {
                gameStyle,
                maxPlayers,
                globalOnly: Boolean(body.globalOnly),
                ...(scope === 'public'
                  ? { allowCrowdPrompts: false, customJudgeMode: 'strict_list' }
                  : { allowCrowdPrompts: true, customJudgeMode: 'host_or_vote' }),
              },
              initialBots: scope === 'public' ? 2 : 0,
              replaceableBots: true,
              autoStartAtMs,
            }),
          });
          if (initRes.status === 409) continue;
          if (!initRes.ok) {
            const errTxt = await initRes.text().catch(() => 'Matchmaker init failed');
            if (slotsDirty) await this.saveMmSlots(slots);
            return Response.json({ ok: false, error: errTxt }, { status: 500 });
          }
          initPayload = (await initRes.json()) as {
            code: string;
            playerId: string;
            sessionToken: string;
            meta: PufferRoomMeta;
          };
          assignedCode = initPayload.code;
          break;
        }

        if (!initPayload || !assignedCode) {
          if (slotsDirty) await this.saveMmSlots(slots);
          return Response.json({ ok: false, error: 'Could not allocate match room. Retry.' }, { status: 503 });
        }

        const roomNumber = existingRoomCount + 1;
        slots[assignedCode] = {
          code: assignedCode,
          queueKey,
          scope,
          gameStyle,
          diveCode,
          title: roomTitle,
          phase: 'lobby',
          humanCount: 1,
          maxPlayers,
          autoStartAtMs,
          createdAtMs: innerNow,
          updatedAtMs: innerNow,
        };
        await this.saveMmSlots(slots);

        return Response.json({
          ok: true,
          code: assignedCode,
          playerId: initPayload.playerId,
          sessionToken: initPayload.sessionToken,
          created: true,
          queueKey,
          roomNumber,
          humanCount: 1,
          maxPlayers,
          autoStartAtMs,
          gameStyle,
          title: roomTitle,
        });
      });
    }

    return new Response('Unknown coordinator endpoint', { status: 404 });
  }

  /** Evaluates sharded fixed-window rate limits with durable storage persistence across hibernation. */
  private async handleRateLimitFetch(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as {
      key?: string;
      rules?: RateLimitRule[];
    };
    const key = String(body.key || 'anon').trim().slice(0, 128);
    if (!key) {
      return Response.json({ ok: false, error: 'Missing rate-limit key' }, { status: 400 });
    }
    const rawRules = Array.isArray(body.rules) ? body.rules.slice(0, 5) : [];
    const rules: RateLimitRule[] = [];
    for (const r of rawRules) {
      const name = String(r?.name || '').trim().slice(0, 24);
      const limit = Math.trunc(Number(r?.limit ?? 0));
      const windowMs = Math.trunc(Number(r?.windowMs ?? 0));
      if (name && limit > 0 && windowMs >= 1000) {
        rules.push({ name, limit, windowMs });
      }
    }
    if (rules.length === 0) {
      return Response.json({ ok: false, error: 'Invalid rate-limit rules' }, { status: 400 });
    }

    if (!this.rlBuckets) {
      this.rlBuckets = (await this.ctx.storage.get<RateLimitBucketState>(RL_STORAGE_KEY)) || {};
    }
    const nowMs = Date.now();
    const pruned = pruneExpiredRateLimitBuckets(this.rlBuckets, nowMs, 2500);
    const result = evaluateRateLimitRules(this.rlBuckets, key, rules, nowMs);
    if (result.allowed || pruned) {
      await this.ctx.storage.put(RL_STORAGE_KEY, this.rlBuckets);
    }
    return Response.json({ ok: true, ...result });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname.startsWith('/mm/')) {
      return this.handleCoordinatorFetch(request, url);
    }

    if (pathname === '/rl/check' && request.method === 'POST') {
      return this.handleRateLimitFetch(request);
    }

    if (pathname === '/init' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        code?: string;
        hostName?: string;
        hostBuddy?: PufferBuddyId;
        title?: string;
        customDiveCode?: string | null;
        isCustomDeck?: boolean;
        isPublicMatch?: boolean;
        isMatchmade?: boolean;
        queueKey?: string | null;
        reserveHostSeat?: boolean;
        failIfExists?: boolean;
        packIds?: string[];
        customPacks?: PufferCategoryPack[];
        rules?: Partial<PufferRules>;
        initialBots?: number;
        replaceableBots?: boolean;
        autoStartAtMs?: number;
      };

      const code = String(body.code || 'room01').toLowerCase();
      if (isReservedInternalDoName(code)) {
        return Response.json({ ok: false, error: 'Invalid room code' }, { status: 400 });
      }

      if (body.failIfExists) {
        const existing = await this.loadRoom();
        if (existing) {
          return Response.json({ ok: false, error: 'Room code already active' }, { status: 409 });
        }
      }
      const isPublicMatch = Boolean(body.isPublicMatch);
      const rawHostName = sanitizePufferName(body.hostName || 'Host', 'Host');
      const hostName = containsBlockedContent(rawHostName, isPublicMatch) ? 'Host' : rawHostName;
      const rules = sanitizePufferRules(body.rules);
      const packs =
        Array.isArray(body.customPacks) && body.customPacks.length > 0
          ? body.customPacks
          : getPufferPacksByIds(body.packIds, rules.globalOnly);
      const rawTitle = String(body.title || packs[0]?.title || 'Puffer Party Arena');
      const cleanTitle = containsBlockedContent(rawTitle, isPublicMatch)
        ? 'Custom Krillion Deck'
        : rawTitle;

      const hostToken = randomToken(24);
      const nowMs = Date.now();

      const room = createPufferRoomState({
        code,
        title: cleanTitle,
        customDiveCode: body.customDiveCode || null,
        isCustomDeck: body.isCustomDeck ?? Boolean(body.customDiveCode || (Array.isArray(body.customPacks) && body.customPacks.length > 0)),
        isPublicMatch,
        isMatchmade: Boolean(body.isMatchmade),
        queueKey: body.queueKey || null,
        packIds: body.packIds,
        hostId: 'p1',
        hostName,
        hostBuddy: body.hostBuddy,
        hostToken,
        // Reserve human seat on /init with 15s grace until WS attaches
        hostConnected: body.reserveHostSeat ? false : false,
        packs,
        rules,
        initialBots: typeof body.initialBots === 'number' ? body.initialBots : 1,
        replaceableBots: Boolean(body.replaceableBots),
        autoStartAtMs: typeof body.autoStartAtMs === 'number' ? body.autoStartAtMs : 0,
        nowMs,
      });

      await this.saveDeck(room);
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);

      return Response.json({
        ok: true,
        code: room.code,
        playerId: room.hostId,
        sessionToken: hostToken,
        snapshot: toPublicRoomSnapshot(room),
        meta: buildMeta(room, code),
      });
    }

    if (pathname === '/reserve' && request.method === 'POST') {
      const room = await this.loadRoom();
      if (!room || room.phase === 'finished') {
        return Response.json({ ok: false, error: 'Room unavailable' }, { status: 404 });
      }
      const nowMs = Date.now();
      pruneDisconnectedHumans(room, nowMs, DISCONNECT_GRACE_MS);

      const humanCount = room.players.filter((p) => !p.isBot).length;
      const cap = room.rules.maxPlayers || 8;
      if (humanCount >= cap) {
        return Response.json({ ok: false, error: 'Room reached max player capacity' }, { status: 409 });
      }

      if (room.players.length >= cap) {
        const replaceable = room.players.find(
          (p) => p.isBot && p.replaceableBot && (room.rules.gameStyle === 'blitz' || p.id !== room.turnPlayerId)
        );
        if (replaceable) {
          removeOneBotFromRoom(room, replaceable.id);
        } else if (room.phase === 'lobby') {
          removeOneBotFromRoom(room);
        } else {
          return Response.json({ ok: false, error: 'Match table full' }, { status: 409 });
        }
      }

      const body = (await request.json().catch(() => ({}))) as { name?: string; buddy?: string };
      const reqName = sanitizePufferName(String(body.name || ''), '');
      const cleanReqName = containsBlockedContent(reqName, room.isPublicMatch) ? '' : reqName;
      const reqBuddy = body.buddy ? sanitizePufferBuddy(body.buddy, '') : undefined;

      let seq = room.players.length + 1;
      while (room.players.some((p) => p.id === `p${seq}`)) seq += 1;
      const playerId = `p${seq}`;
      const sessionToken = randomToken(24);
      room.sessionTokens[playerId] = sessionToken;

      let finalName = cleanReqName || `Diver ${seq}`;
      if (room.players.some((p) => !p.isBot && p.name.toLowerCase() === finalName.toLowerCase())) {
        let suffix = 2;
        while (room.players.some((p) => p.name.toLowerCase() === `${finalName} ${suffix}`.toLowerCase())) {
          suffix += 1;
        }
        finalName = `${finalName.slice(0, 14)} ${suffix}`;
      }

      const isMidMatch = room.phase !== 'lobby';
      const starterHearts = isMidMatch ? computeMidMatchJoinHearts(room) : room.rules.startingHearts;

      room.players.push({
        id: playerId,
        name: finalName,
        buddy: reqBuddy || sanitizePufferBuddy('', playerId),
        isBot: false,
        connected: false,
        disconnectedAtMs: nowMs,
        hearts: starterHearts,
        heartCharge: 0,
        alive: true,
        eliminatedAtMs: null,
        wordsPlayed: 0,
        explosionsTaken: 0,
        extraHeartsEarned: 0,
        bestTier: null,
        bestWord: null,
        safeThisRound: isMidMatch && room.phase === 'turn' && room.dangerStage === 'critical',
        roundWordsCount: 0,
        roundCanonicals: [],
      });

      room.lastActivityMs = nowMs;
      await this.saveRoom(room);
      await this.scheduleNextAlarm(room);

      return Response.json({
        ok: true,
        code: room.code,
        playerId,
        sessionToken,
        humanCount: room.players.filter((p) => !p.isBot).length,
        maxPlayers: cap,
        autoStartAtMs: room.autoStartAtMs,
      });
    }

    if (pathname === '/meta' && request.method === 'GET') {
      const room = await this.loadRoom();
      return Response.json(buildMeta(room, url.searchParams.get('code') || ''));
    }

    if (pathname === '/ws' && request.method === 'GET') {
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }
      const room = await this.loadRoom();
      if (!room) {
        return Response.json({ ok: false, error: 'Room not found or expired' }, { status: 404 });
      }

      const nowMs = Date.now();
      pruneDisconnectedHumans(room, nowMs, DISCONNECT_GRACE_MS);

      const providedToken = (url.searchParams.get('token') || '').trim();
      const revokedAtMs = providedToken ? room.kickedTokens?.[providedToken] : undefined;
      if (revokedAtMs && nowMs - revokedAtMs < KICKED_TOKEN_TTL_MS) {
        return Response.json({ ok: false, error: 'You were removed from this room by the host.' }, { status: 403 });
      }
      const requestedNameRaw = sanitizePufferName(url.searchParams.get('name') || '', '');
      const requestedName = containsBlockedContent(requestedNameRaw, room.isPublicMatch) ? '' : requestedNameRaw;
      const requestedBuddyParam = (url.searchParams.get('buddy') || '').trim();
      const requestedBuddy = requestedBuddyParam ? sanitizePufferBuddy(requestedBuddyParam, '') : undefined;

      let assignedPlayerId = '';
      let assignedToken = '';

      if (providedToken) {
        for (const [pid, tok] of Object.entries(room.sessionTokens)) {
          if (tok === providedToken && room.players.some((p) => p.id === pid)) {
            assignedPlayerId = pid;
            assignedToken = tok;
            break;
          }
        }
      }

      if (assignedPlayerId) {
        const player = room.players.find((p) => p.id === assignedPlayerId)!;
        player.connected = true;
        player.disconnectedAtMs = null;
        if (requestedName && room.phase === 'lobby') {
          player.name = requestedName;
        }
        if (requestedBuddy && room.phase === 'lobby') {
          player.buddy = requestedBuddy;
        }
        for (const oldSock of this.ctx.getWebSockets(assignedPlayerId)) {
          this.closeSocketWithNotice(oldSock, 4001, 'Replaced by reconnected session');
        }
      } else {
        const cap = room.rules.maxPlayers || 8;
        const humanCount = room.players.filter((p) => !p.isBot).length;
        if (humanCount >= cap) {
          return Response.json(
            { ok: false, error: `Room is full (max ${cap} human players).` },
            { status: 409 }
          );
        }

        if (room.players.length >= cap) {
          const replaceable = room.players.find(
            (p) => p.isBot && p.replaceableBot && (room.rules.gameStyle === 'blitz' || p.id !== room.turnPlayerId)
          );
          if (replaceable) {
            removeOneBotFromRoom(room, replaceable.id);
          } else if (room.phase === 'lobby' || room.phase === 'finished') {
            removeOneBotFromRoom(room);
          } else {
            return Response.json(
              { ok: false, error: `Match table full (${cap}/${cap} seats active).` },
              { status: 409 }
            );
          }
        }

        let seq = room.players.length + 1;
        while (room.players.some((p) => p.id === `p${seq}`)) seq += 1;
        assignedPlayerId = `p${seq}`;
        assignedToken = randomToken(24);
        room.sessionTokens[assignedPlayerId] = assignedToken;

        const isFinished = room.phase === 'finished';
        const isMidMatch = !isFinished && room.phase !== 'lobby';
        let finalName = requestedName || `Diver ${seq}`;
        if (room.players.some((p) => !p.isBot && p.name.toLowerCase() === finalName.toLowerCase())) {
          let suffix = 2;
          while (room.players.some((p) => p.name.toLowerCase() === `${finalName} ${suffix}`.toLowerCase())) {
            suffix += 1;
          }
          finalName = `${finalName.slice(0, 14)} ${suffix}`;
        }

        room.players.push({
          id: assignedPlayerId,
          name: finalName,
          buddy: requestedBuddy || sanitizePufferBuddy('', assignedPlayerId),
          isBot: false,
          spectator: isFinished,
          connected: true,
          disconnectedAtMs: null,
          hearts: isFinished ? 0 : isMidMatch ? computeMidMatchJoinHearts(room) : room.rules.startingHearts,
          heartCharge: 0,
          alive: !isFinished,
          eliminatedAtMs: isFinished ? nowMs : null,
          wordsPlayed: 0,
          explosionsTaken: 0,
          extraHeartsEarned: 0,
          bestTier: null,
          bestWord: null,
          safeThisRound: isMidMatch && room.phase === 'turn' && room.dangerStage === 'critical',
          roundWordsCount: 0,
          roundCanonicals: [],
        });

        // Upgrade hostId cleanly if existing host is not connected or disconnected beyond grace
        const curHost = room.players.find((p) => p.id === room.hostId);
        if (!curHost || curHost.isBot) {
          room.hostId = assignedPlayerId;
        }
      }

      room.lastActivityMs = nowMs;
      await this.saveRoom(room);

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, [assignedPlayerId]);
      server.serializeAttachment({ playerId: assignedPlayerId });

      const snapshot = toPublicRoomSnapshot(room);
      server.send(
        JSON.stringify({
          type: 'welcome',
          playerId: assignedPlayerId,
          sessionToken: assignedToken,
          snapshot,
        })
      );
      this.broadcast({ type: 'snapshot', snapshot }, server);
      await this.scheduleNextAlarm(room);

      if (room.isMatchmade) {
        this.ctx.waitUntil(this.reportToMatchmaker(room));
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > MAX_DIVE_CONFIG_JSON_CHARS) return;
    const room = await this.loadRoom();
    if (!room) {
      ws.send(JSON.stringify({ type: 'error', error: 'Room expired' }));
      return;
    }

    const attach = ws.deserializeAttachment() as { playerId?: string } | null;
    const playerId = attach?.playerId || this.ctx.getTags(ws)[0] || '';
    const player = room.players.find((p) => p.id === playerId && !p.isBot);
    if (!player) return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(message);
    } catch {
      return;
    }

    const nowMs = Date.now();
    const type = String(msg.type || '');

    if (type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', t: nowMs }));
      return;
    }

    if (type === 'typing') {
      // Suppress live keystroke broadcast completely in Blitz & Public queues to prevent lag/spoilers
      if (room.rules.gameStyle === 'blitz' || room.isPublicMatch) return;
      if (room.phase !== 'turn' || room.turnPlayerId !== playerId) return;
      const last = this.typingAtByPlayer.get(playerId) || 0;
      if (nowMs - last < 300) return;
      this.typingAtByPlayer.set(playerId, nowMs);

      const rawText = String(msg.text || '').replace(/[\r\n\t]+/g, ' ').slice(0, 42);
      const safeText = containsBlockedContent(rawText, false) ? '...' : rawText;
      this.broadcast(
        { type: 'typing', playerId, text: safeText, turnSeq: room.turnSeq },
        ws
      );
      return;
    }

    if (type === 'taunt') {
      const last = this.tauntAtByPlayer.get(playerId) || 0;
      if (nowMs - last < 1200) return;
      const text = String(msg.text || '').trim();
      if (!(QUICK_TAUNTS as readonly string[]).includes(text)) return;
      this.tauntAtByPlayer.set(playerId, nowMs);
      this.broadcast({ type: 'taunt', playerId, playerName: player.name, text });
      return;
    }

    if (type === 'submit') {
      if (room.phase !== 'turn') return;
      const stageCheck = syncFuseDangerStage(room, nowMs);
      if (stageCheck.exploded) {
        const hasHumans = room.players.some((p) => !p.isBot);
        const boom = resolveFuseExplosion(room, nowMs, hasHumans);
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
        this.broadcast({ type: 'explosion', explosion: boom });
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        if ((room.phase as PufferRoomPhase) === 'finished') {
          this.ctx.waitUntil(this.flushPromotedWords(room));
          if (room.isMatchmade) this.ctx.waitUntil(this.reportToMatchmaker(room));
        }
        return;
      }

      const rawGuess = String(msg.guess || '').slice(0, 48);
      if (containsBlockedContent(rawGuess, room.isPublicMatch)) {
        ws.send(JSON.stringify({ type: 'turn_event', kind: 'miss', playerId, word: '...' }));
        return;
      }

      const turnSeq = typeof msg.turnSeq === 'number' ? msg.turnSeq : undefined;
      const outcome = submitTurnGuess(room, playerId, rawGuess, nowMs, turnSeq);

      if (outcome.kind === 'hit') {
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);

        if (outcome.blindLocked) {
          // Blind wave anti-spoiler: send word details ONLY to submitter, redacted lock status to everyone else
          ws.send(
            JSON.stringify({
              type: 'turn_event',
              kind: 'hit',
              item: outcome.item,
              rotatedPrompt: outcome.rotatedPrompt,
              suddenDeathTriggered: outcome.suddenDeathTriggered,
              squadClear: outcome.squadClear,
              blindLocked: true,
            })
          );
          this.broadcast(
            {
              type: 'turn_event',
              kind: 'locked',
              playerId,
              playerName: player.name,
              tier: outcome.item.tier,
              gainedHeart: outcome.item.gainedHeart,
              squadClear: outcome.squadClear,
            },
            ws
          );
        } else {
          this.broadcast({
            type: 'turn_event',
            kind: 'hit',
            item: outcome.item,
            rotatedPrompt: outcome.rotatedPrompt,
            suddenDeathTriggered: outcome.suddenDeathTriggered,
            squadClear: outcome.squadClear,
          });
        }
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      } else if (outcome.kind === 'duplicate') {
        // Zero DO write + unicast only
        ws.send(JSON.stringify({ type: 'turn_event', kind: 'duplicate', playerId, word: outcome.word }));
      } else if (outcome.kind === 'miss') {
        ws.send(
          JSON.stringify({
            type: 'turn_event',
            kind: 'miss',
            playerId,
            word: outcome.word,
            disputeAdded: Boolean(outcome.disputeAdded),
          })
        );
        if (outcome.disputeAdded) {
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        }
      }
      return;
    }

    if (type === 'host_override') {
      const turnSeq = Number(msg.turnSeq || 0);
      const targetNormWord = typeof msg.targetNormWord === 'string' ? msg.targetNormWord : undefined;
      const outcome = applyHostOverride(room, playerId, turnSeq, nowMs, Math.random, targetNormWord);

      if (outcome.accepted && outcome.item) {
        if (room.customDiveCode && outcome.normalizedWord && outcome.rawWord) {
          if (!room.promotedWordsBuffer) room.promotedWordsBuffer = [];
          if (room.promotedWordsBuffer.length < 50) {
            room.promotedWordsBuffer.push({
              promptIdx: room.currentPromptIdx,
              word: outcome.normalizedWord,
              displayWord: outcome.rawWord,
            });
          }
        }
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
        this.broadcast({
          type: 'override_event',
          accepted: true,
          item: outcome.item,
          byPlayerName: player.name,
          squadClear: Boolean(outcome.squadClear),
          retroactiveSave: Boolean(outcome.retroactiveSave),
        });
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      } else if (outcome.voted) {
        await this.saveRoom(room);
        this.broadcast({
          type: 'override_event',
          accepted: false,
          voted: true,
          voteCount: outcome.voteCount,
          neededVotes: outcome.neededVotes,
        });
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      }
      return;
    }

    if (type === 'rename_self') {
      const nextName = sanitizePufferName(String(msg.name || ''), player.name);
      player.name = containsBlockedContent(nextName, room.isPublicMatch) ? player.name : nextName;
      room.lastActivityMs = nowMs;
      await this.saveRoom(room);
      this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      return;
    }

    if (type === 'set_buddy') {
      if (room.phase !== 'lobby' && room.phase !== 'finished') return;
      player.buddy = sanitizePufferBuddy(msg.buddy, player.id);
      room.lastActivityMs = nowMs;
      await this.saveRoom(room);
      this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      return;
    }

    if (type === 'crowd_submit_prompt') {
      if (room.isPublicMatch || !room.rules.allowCrowdPrompts) {
        ws.send(JSON.stringify({ type: 'error', error: 'Crowd prompts are disabled in this room.' }));
        return;
      }
      if (room.phase !== 'lobby' && room.phase !== 'finished') {
        ws.send(JSON.stringify({ type: 'error', error: 'Prompts can only be added between matches.' }));
        return;
      }
      if (room.prompts.length >= 24) {
        ws.send(JSON.stringify({ type: 'error', error: 'Deck already has max 24 prompts.' }));
        return;
      }
      if (playerId !== room.hostId) {
        const guestCount = room.prompts.filter((pr) => pr.authorId === playerId).length;
        if (guestCount >= 3) {
          ws.send(JSON.stringify({ type: 'error', error: 'You already added 3 crowd prompts this session.' }));
          return;
        }
      }

      const promptText = String(msg.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (promptText.length < 3 || containsBlockedContent(promptText, false)) {
        ws.send(JSON.stringify({ type: 'error', error: 'Please write a clean prompt (3–120 characters).' }));
        return;
      }

      const rawAnswersText = typeof msg.answersText === 'string' ? msg.answersText : '';
      const parsedAnswers = rawAnswersText
        ? parseBulkAnswers(rawAnswersText)
            .filter((a) => !containsBlockedContent(a.text, false))
            .slice(0, 40)
        : [];
      const openJudge = Boolean(msg.openJudge) || parsedAnswers.length === 0;

      const newPrompt: PufferPromptState = {
        id: `crowd-${randomToken(6)}`,
        prompt: promptText,
        badge: `Tossed by ${player.name}`,
        ...(openJudge ? { openJudge: true } : {}),
        authorId: playerId,
        authorName: player.name,
        answers: parsedAnswers,
        usedCanonicals: [],
        dynamicAnswers: [],
      };

      room.prompts.push(newPrompt);
      room.isCustomDeck = true;
      room.lastActivityMs = nowMs;
      await this.saveDeck(room);
      await this.saveRoom(room);
      this.broadcast({
        type: 'crowd_prompt',
        prompt: promptText,
        byPlayerName: player.name,
      });
      this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      return;
    }

    if (type === 'host_action') {
      if (playerId !== room.hostId) {
        ws.send(JSON.stringify({ type: 'error', error: 'Only room host can run that action.' }));
        return;
      }
      const action = String(msg.action || '');

      if (action === 'add_bot' && (room.phase === 'lobby' || room.phase === 'finished')) {
        const style =
          msg.style === 'chill' || msg.style === 'shark' || msg.style === 'varsity'
            ? (msg.style as BotPersonality)
            : undefined;
        addBotToRoom(room, style);
        room.lastActivityMs = nowMs;
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'remove_bot' && (room.phase === 'lobby' || room.phase === 'finished')) {
        removeOneBotFromRoom(room, typeof msg.botId === 'string' ? msg.botId : undefined);
        room.lastActivityMs = nowMs;
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'kick_player' && typeof msg.targetId === 'string' && msg.targetId !== room.hostId) {
        const idx = room.players.findIndex((p) => p.id === msg.targetId);
        if (idx !== -1) {
          const [removed] = room.players.splice(idx, 1);
          const revokedToken = room.sessionTokens[removed.id];
          delete room.sessionTokens[removed.id];
          if (revokedToken) {
            const kickedMap = room.kickedTokens || {};
            for (const [tok, ts] of Object.entries(kickedMap)) {
              if (nowMs - ts >= KICKED_TOKEN_TTL_MS) delete kickedMap[tok];
            }
            const keys = Object.keys(kickedMap);
            if (keys.length >= 50) {
              delete kickedMap[keys[0]];
            }
            kickedMap[revokedToken] = nowMs;
            room.kickedTokens = kickedMap;
          }
          for (const sock of this.ctx.getWebSockets(removed.id)) {
            this.closeSocketWithNotice(sock, 4002, 'Removed by room host');
          }
          if (room.phase === 'turn' && room.rules.gameStyle === 'classic' && room.turnPlayerId === removed.id) {
            const nextAlive = findClockwiseAlivePlayer(room, idx);
            if (nextAlive) {
              room.turnPlayerId = nextAlive.id;
              if (room.fuse) {
                applyFuseFloor(room.fuse, room.rules.fuseSpeed, room.suddenDeathActive, nowMs);
              }
              room.botPlan = nextAlive.isBot ? planBotTurn(room, nextAlive, nowMs) : null;
            }
          }
          const alive = room.players.filter((p) => p.alive && !p.spectator);
          if ((room.phase === 'turn' || room.phase === 'exploding') && alive.length <= 1) {
            room.phase = 'finished';
            room.fuse = null;
            room.botPlan = null;
            room.botPlans = [];
            room.summary = buildMatchSummary(room, nowMs);
          }
          room.lastActivityMs = nowMs;
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
          if (room.isMatchmade) this.ctx.waitUntil(this.reportToMatchmaker(room));
        }
        return;
      }

      if (action === 'veto_word' && room.phase === 'turn') {
        const veto = vetoPlayedWord(room, playerId, Number(msg.seq || 0));
        if (veto.vetoed) {
          await this.saveRoom(room);
          this.broadcast({ type: 'veto_event', seq: Number(msg.seq || 0), playerId: veto.playerId });
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        }
        return;
      }

      if (action === 'update_rules' && (room.phase === 'lobby' || room.phase === 'finished')) {
        const incoming =
          msg.rules && typeof msg.rules === 'object' ? { ...(msg.rules as Partial<PufferRules>) } : {};
        if (room.isPublicMatch) {
          incoming.allowCrowdPrompts = false;
          incoming.customJudgeMode = 'strict_list';
          incoming.maxPlayers = Math.min(8, Number(incoming.maxPlayers || room.rules.maxPlayers || 8));
        }
        if (room.isMatchmade) {
          incoming.gameStyle = room.rules.gameStyle;
        }
        const nextRules = sanitizePufferRules({
          ...room.rules,
          ...incoming,
        });
        const globalChanged = nextRules.globalOnly !== room.rules.globalOnly;
        room.rules = nextRules;
        if (room.phase === 'lobby') {
          for (const p of room.players) {
            p.hearts = nextRules.startingHearts;
            p.heartCharge = 0;
          }
        }
        if (globalChanged && !room.isCustomDeck && !room.customDiveCode) {
          const packs = getPufferPacksByIds(
            room.packIds.length ? room.packIds : room.prompts.map((pr) => pr.id),
            nextRules.globalOnly
          );
          room.prompts = packsToPromptStates(packs);
          room.currentPromptIdx = 0;
          await this.saveDeck(room);
        }
        const cur = room.prompts[room.currentPromptIdx];
        if (cur) room.waveClaimMode = computeWaveClaimMode(room, cur);
        room.lastActivityMs = nowMs;
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'set_packs' && (room.phase === 'lobby' || room.phase === 'finished')) {
        if (room.isPublicMatch || room.isMatchmade) {
          ws.send(JSON.stringify({ type: 'error', error: 'Matchmade arenas use a locked queue deck.' }));
          return;
        }
        const packIds = Array.isArray(msg.packIds) ? msg.packIds.map((x) => String(x)) : [];
        const packs = getPufferPacksByIds(packIds, room.rules.globalOnly);
        room.customDiveCode = null;
        room.isCustomDeck = false;
        room.packIds = packs.map((p) => p.id);
        room.prompts = packsToPromptStates(packs);
        room.currentPromptIdx = 0;
        room.title = packs.length === 1 ? packs[0].title : `Puffer Party (${packs.length} Packs)`;
        room.waveClaimMode = room.prompts[0] ? computeWaveClaimMode(room, room.prompts[0]) : 'shared_unique';
        room.lastActivityMs = nowMs;
        await this.saveDeck(room);
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'set_custom_deck' && !room.isPublicMatch && !room.isMatchmade && (room.phase === 'lobby' || room.phase === 'finished')) {
        const rawPrompts = Array.isArray(msg.prompts) ? msg.prompts.slice(0, 20) : [];
        const preparedPrompts = rawPrompts
          .map((item, idx) => {
            if (typeof item === 'string') {
              return { id: `custom-${idx + 1}`, prompt: item, openJudge: true, answers: [] };
            }
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>;
              const answersText = typeof rec.answersText === 'string' ? rec.answersText : '';
              const parsedBulk = answersText ? parseBulkAnswers(answersText) : null;
              return {
                id: rec.id || `custom-${idx + 1}`,
                prompt: String(rec.prompt || ''),
                openJudge: Boolean(rec.openJudge) || (parsedBulk ? parsedBulk.length === 0 : false),
                answers: parsedBulk ?? rec.answers ?? [],
              };
            }
            return null;
          })
          .filter(Boolean);

        const normalized = normalizeImportedDiveJson(
          { title: typeof msg.title === 'string' ? msg.title : room.title, prompts: preparedPrompts },
          { allowOpenPrompts: true }
        );
        if (!normalized) {
          ws.send(JSON.stringify({ type: 'error', error: 'Add at least 1 prompt question to update the custom deck.' }));
          return;
        }
        if (containsBlockedContent(normalized.title, false)) {
          normalized.title = 'Custom Krillion Deck';
        }
        normalized.prompts = normalized.prompts.filter((pr) => !containsBlockedContent(pr.prompt, false));
        if (normalized.prompts.length === 0) {
          ws.send(JSON.stringify({ type: 'error', error: 'Prompt text contained blocked terms.' }));
          return;
        }

        const diveCode =
          typeof msg.diveCode === 'string' && /^[a-z0-9]{4,12}$/i.test(msg.diveCode.trim())
            ? msg.diveCode.trim().toLowerCase()
            : room.customDiveCode;

        const packs = diveConfigToPufferPacks(normalized, diveCode || undefined, true);
        const dedupedPacks = packs.map((pk, idx) => ({
          ...pk,
          id: `${pk.id}-${idx + 1}`,
        }));
        room.title = sanitizePufferName(normalized.title, 'Custom Krillion Deck', 60);
        room.isCustomDeck = true;
        room.customDiveCode = diveCode || null;
        room.prompts = packsToPromptStates(dedupedPacks);
        room.currentPromptIdx = 0;
        room.waveClaimMode = room.prompts[0] ? computeWaveClaimMode(room, room.prompts[0]) : 'shared_unique';
        room.lastActivityMs = nowMs;
        await this.saveDeck(room);
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'load_dive_code' && !room.isPublicMatch && !room.isMatchmade && (room.phase === 'lobby' || room.phase === 'finished')) {
        const cleanCode = String(msg.diveCode || '')
          .trim()
          .toLowerCase()
          .replace(/^.*\/d\//, '')
          .replace(/[^a-z0-9]/g, '');
        if (!cleanCode) {
          ws.send(JSON.stringify({ type: 'error', error: 'Enter a valid /d/CODE/ quiz code.' }));
          return;
        }
        let row: { id: string; title: string; config_json: string } | null = null;
        try {
          row = await this.env.DB.prepare('SELECT id, title, config_json FROM dives WHERE id = ?')
            .bind(cleanCode)
            .first<{ id: string; title: string; config_json: string }>();
        } catch {
          ws.send(JSON.stringify({ type: 'error', error: 'Database temporarily unavailable. Try again shortly.' }));
          return;
        }
        if (!row) {
          ws.send(JSON.stringify({ type: 'error', error: `Quiz /d/${cleanCode.toUpperCase()}/ was not found.` }));
          return;
        }
        const parsed = normalizeImportedDiveJson(JSON.parse(row.config_json), { allowOpenPrompts: true });
        if (!parsed) {
          ws.send(JSON.stringify({ type: 'error', error: 'Quiz deck has no playable prompts.' }));
          return;
        }

        const packs = diveConfigToPufferPacks(parsed, cleanCode, true);
        const newPrompts = packsToPromptStates(packs);
        const mode = msg.mode === 'mix' ? 'mix' : 'replace';

        if (mode === 'mix' && room.prompts.length > 0) {
          const existingIds = new Set(room.prompts.map((pr) => pr.id));
          const uniqueMixed = newPrompts.map((np, idx) => {
            let candidateId = np.id;
            while (existingIds.has(candidateId)) {
              candidateId = `${np.id}-${idx}-${randomToken(4)}`;
            }
            existingIds.add(candidateId);
            return candidateId === np.id ? np : { ...np, id: candidateId };
          });
          room.prompts = [...room.prompts, ...uniqueMixed].slice(0, 24);
          room.isCustomDeck = true;
        } else {
          room.prompts = newPrompts;
          room.currentPromptIdx = 0;
          room.isCustomDeck = true;
          room.customDiveCode = cleanCode;
          room.title = sanitizePufferName(parsed.title || row.title || `Quiz /d/${cleanCode.toUpperCase()}/`, 'Custom Deck', 60);
        }
        room.waveClaimMode = room.prompts[0] ? computeWaveClaimMode(room, room.prompts[0]) : 'shared_unique';
        room.lastActivityMs = nowMs;
        await this.saveDeck(room);
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'remove_prompt' && !room.isPublicMatch && (room.phase === 'lobby' || room.phase === 'finished')) {
        if (room.prompts.length <= 1) {
          ws.send(JSON.stringify({ type: 'error', error: 'Room must keep at least 1 round prompt.' }));
          return;
        }
        const promptId = typeof msg.promptId === 'string' ? msg.promptId : '';
        const idx = promptId
          ? room.prompts.findIndex((pr) => pr.id === promptId)
          : Number(msg.index ?? -1);
        if (idx >= 0 && idx < room.prompts.length) {
          room.prompts.splice(idx, 1);
          if (room.currentPromptIdx >= room.prompts.length) {
            room.currentPromptIdx = 0;
          }
          room.lastActivityMs = nowMs;
          await this.saveDeck(room);
          await this.saveRoom(room);
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        }
        return;
      }

      if ((action === 'start_match' || action === 'rematch') && (room.phase === 'lobby' || room.phase === 'finished')) {
        if (room.rules.gameStyle === 'classic' && room.players.length < 2) {
          addBotToRoom(room, 'varsity', true);
        }
        if (resetRoomForMatch(room, nowMs, false)) {
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
          if (room.isMatchmade) this.ctx.waitUntil(this.reportToMatchmaker(room));
        }
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const room = await this.loadRoom();
    if (!room) return;
    const attach = ws.deserializeAttachment() as { playerId?: string } | null;
    const playerId = attach?.playerId || this.ctx.getTags(ws)[0] || '';
    const player = room.players.find((p) => p.id === playerId && !p.isBot);
    if (!player) return;

    const remaining = this.ctx.getWebSockets(playerId).filter((s) => s !== ws);
    if (remaining.length > 0) return;

    player.connected = false;
    player.disconnectedAtMs = Date.now();
    await this.saveRoom(room);
    await this.scheduleNextAlarm(room);
    this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const room = await this.loadRoom();
    if (!room) return;
    const nowMs = Date.now();

    const sockets = this.ctx.getWebSockets();
    const activeSockets = sockets.length;
    const idleExpired =
      activeSockets === 0
        ? nowMs - room.lastActivityMs >= IDLE_CLEANUP_MS
        : nowMs - room.lastActivityMs >= IDLE_SOCKET_CLOSE_MS;
    if (idleExpired) {
      await this.flushPromotedWords(room);
      if (room.isMatchmade) await this.reportToMatchmaker(room, true);
      for (const sock of sockets) {
        this.closeSocketWithNotice(sock, 4003, 'Room closed due to inactivity');
      }
      this.room = null;
      await this.ctx.storage.deleteAll();
      return;
    }

    let dirty = false;
    let shouldReportMm = false;
    const prevPhase = room.phase;

    // 1. Prune ALL humans disconnected beyond 15s (prevents stale zombie entries & host/alarm deadlocks)
    const prunedIds = pruneDisconnectedHumans(room, nowMs, DISCONNECT_GRACE_MS);
    if (prunedIds.length > 0) {
      dirty = true;
      shouldReportMm = true;
    }

    const connectedHumans = room.players.filter((p) => !p.isBot && p.connected);
    const anyHumanPending = room.players.some(
      (p) => !p.isBot && (p.connected || (p.disconnectedAtMs !== null && nowMs - p.disconnectedAtMs < DISCONNECT_GRACE_MS))
    );

    // 2. Auto-start matchmade rooms at autoStartAtMs
    if (room.phase === 'lobby' && room.autoStartAtMs > 0 && nowMs >= room.autoStartAtMs) {
      if (connectedHumans.length === 0) {
        room.autoStartAtMs = 0;
        dirty = true;
      } else {
        if (room.players.length < 2) {
          addBotToRoom(room, 'chill', true);
        }
        if (resetRoomForMatch(room, nowMs, false)) {
          dirty = true;
        } else {
          room.autoStartAtMs = 0;
          dirty = true;
        }
      }
    }

    // 3. Auto-rematch finished matchmade rooms after 10s podium celebration
    if (room.phase === 'finished' && room.autoRematchAtMs > 0 && nowMs >= room.autoRematchAtMs) {
      if (connectedHumans.length === 0) {
        room.autoRematchAtMs = 0;
        dirty = true;
      } else {
        if (room.rules.gameStyle === 'classic' && room.players.length < 2) {
          addBotToRoom(room, 'varsity', true);
        }
        if (resetRoomForMatch(room, nowMs, false)) {
          dirty = true;
        } else {
          room.autoRematchAtMs = 0;
          dirty = true;
        }
      }
    }

    // 4. End abandoned live matches where zero connected or reconnecting humans remain
    if (
      (room.phase === 'countdown' || room.phase === 'turn' || room.phase === 'exploding') &&
      !anyHumanPending &&
      room.players.some((p) => p.isBot)
    ) {
      room.phase = 'finished';
      room.fuse = null;
      room.botPlan = null;
      room.botPlans = [];
      room.summary = buildMatchSummary(room, nowMs);
      dirty = true;
    }

    // 5. Countdown -> Turn
    if (room.phase === 'countdown' && nowMs >= room.countdownEndsAtMs) {
      beginTurnFromCountdown(room, nowMs);
      dirty = true;
    }

    // 6. Exploding pause -> Next Wave/Turn or Finished
    const hasHumans = room.players.some((p) => !p.isBot);
    if (room.phase === 'exploding' && nowMs >= room.explodingEndsAtMs) {
      if (advanceAfterExplosion(room, nowMs, Math.random, hasHumans)) {
        dirty = true;
      } else {
        room.explodingEndsAtMs = 0;
        dirty = true;
      }
    }

    // 7. Turn phase handling (Blitz Simultaneous vs Classic Turn-Pass)
    if (room.phase === 'turn' && room.fuse) {
      if (room.rules.gameStyle === 'blitz') {
        const stageInfo = syncFuseDangerStage(room, nowMs);
        if (stageInfo.exploded) {
          const boom = resolveFuseExplosion(room, nowMs, hasHumans);
          if ((room.phase as PufferRoomPhase) === 'finished') {
            if (room.isMatchmade && connectedHumans.length >= 1) {
              room.autoRematchAtMs = nowMs + MATCHMADE_REMATCH_MS;
            }
            this.ctx.waitUntil(this.flushPromotedWords(room));
          }
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'explosion', explosion: boom });
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
          if (room.isMatchmade) this.ctx.waitUntil(this.reportToMatchmaker(room));
          return;
        }

        // Batched Blitz bot submissions
        const duePlans = room.botPlans.filter((pl) => pl.turnSeq === room.turnSeq && nowMs >= pl.submitAtMs);
        if (duePlans.length > 0) {
          room.botPlans = room.botPlans.filter((pl) => pl.turnSeq !== room.turnSeq || nowMs < pl.submitAtMs);
          for (const plan of duePlans) {
            if (room.phase !== 'turn') break;
            const bot = room.players.find((p) => p.id === plan.botId && p.isBot && p.alive && !p.safeThisRound);
            if (!bot) continue;
            const outcome = submitTurnGuess(room, plan.botId, plan.targetWord, nowMs, room.turnSeq);
            if (outcome.kind === 'hit') {
              dirty = true;
              if (outcome.blindLocked) {
                this.broadcast({
                  type: 'turn_event',
                  kind: 'locked',
                  playerId: bot.id,
                  playerName: bot.name,
                  tier: outcome.item.tier,
                  gainedHeart: outcome.item.gainedHeart,
                  squadClear: outcome.squadClear,
                });
              } else {
                this.broadcast({
                  type: 'turn_event',
                  kind: 'hit',
                  item: outcome.item,
                  rotatedPrompt: outcome.rotatedPrompt,
                  suddenDeathTriggered: outcome.suddenDeathTriggered,
                  squadClear: outcome.squadClear,
                });
              }
            }
          }
        }
      } else {
        // Classic Single-Active-Player Turn Phase
        const activePlayer = room.players.find((p) => p.id === room.turnPlayerId);
        const disconnectTimedOut =
          !activePlayer ||
          (!activePlayer.isBot &&
            !activePlayer.connected &&
            activePlayer.disconnectedAtMs !== null &&
            nowMs - activePlayer.disconnectedAtMs >= DISCONNECT_GRACE_MS);

        const stageInfo = syncFuseDangerStage(room, nowMs);
        if (stageInfo.changed) {
          dirty = true;
        }

        if (stageInfo.exploded || disconnectTimedOut) {
          const boom = resolveFuseExplosion(room, nowMs, hasHumans);
          if ((room.phase as PufferRoomPhase) === 'finished') {
            if (room.isMatchmade && connectedHumans.length >= 1) {
              room.autoRematchAtMs = nowMs + MATCHMADE_REMATCH_MS;
            }
            this.ctx.waitUntil(this.flushPromotedWords(room));
          }
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'explosion', explosion: boom });
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
          if (room.isMatchmade) this.ctx.waitUntil(this.reportToMatchmaker(room));
          return;
        }

        // Classic Bot Turn (single submission alarm, zero preview-typing alarms)
        if (room.botPlan && room.botPlan.turnSeq === room.turnSeq && nowMs >= room.botPlan.submitAtMs) {
          const outcome = submitTurnGuess(room, room.botPlan.botId, room.botPlan.targetWord, nowMs, room.turnSeq);
          if (outcome.kind === 'hit') {
            await this.saveRoom(room);
            await this.scheduleNextAlarm(room);
            this.broadcast({
              type: 'turn_event',
              kind: 'hit',
              item: outcome.item,
              rotatedPrompt: outcome.rotatedPrompt,
              suddenDeathTriggered: outcome.suddenDeathTriggered,
            });
            this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
            if (room.isMatchmade && (shouldReportMm || room.phase !== prevPhase)) {
              this.ctx.waitUntil(this.reportToMatchmaker(room));
            }
            return;
          }
        }
      }
    }

    if (room.phase === 'finished' && prevPhase !== 'finished') {
      if (room.isMatchmade && connectedHumans.length >= 1 && room.autoRematchAtMs === 0) {
        room.autoRematchAtMs = nowMs + MATCHMADE_REMATCH_MS;
      }
      this.ctx.waitUntil(this.flushPromotedWords(room));
      shouldReportMm = true;
      dirty = true;
    } else if (room.phase !== prevPhase) {
      shouldReportMm = true;
    }

    if (dirty) {
      await this.saveRoom(room);
      this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
    }
    if (room.isMatchmade && shouldReportMm) {
      this.ctx.waitUntil(this.reportToMatchmaker(room));
    }
    await this.scheduleNextAlarm(room);
  }
}

export function normalizeDisputeWord(word: string): string {
  return normalizeGuess(word, true);
}
