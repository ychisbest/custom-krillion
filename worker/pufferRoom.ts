import { DurableObject } from 'cloudflare:workers';
import { getPufferPacksByIds, type PufferCategoryPack } from '../src/data/pufferPacks.ts';
import {
  QUICK_TAUNTS,
  addBotToRoom,
  advanceAfterExplosion,
  applyHostOverride,
  beginTurnFromCountdown,
  createPufferRoomState,
  packsToPromptStates,
  removeOneBotFromRoom,
  resetRoomForMatch,
  resolveFuseExplosion,
  sanitizePufferName,
  sanitizePufferRules,
  submitTurnGuess,
  syncFuseDangerStage,
  toPublicRoomSnapshot,
  type BotPersonality,
  type PufferRoomState,
  type PufferRules,
} from '../src/lib/pufferEngine.ts';
import { normalizeGuess } from '../src/lib/matcher.ts';
import type { Env } from './index.ts';

const BLOCKED_TERMS_RE = /\b(porn|xxx|nigger|faggot|kys|child\s*porn|fuck|shit|bitch|cunt|whore|slut)\b/i;
const DISCONNECT_GRACE_MS = 15_000;
const IDLE_CLEANUP_MS = 10 * 60_000;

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
  promptCount: number;
  customDiveCode: string | null;
}

function randomToken(len = 24): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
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
    maxPlayers: 8,
    promptCount: room.prompts.length,
    customDiveCode: room.customDiveCode,
  };
}

export class PufferRoom extends DurableObject<Env> {
  private room: PufferRoomState | null = null;
  private typingAtByPlayer = new Map<string, number>();
  private tauntAtByPlayer = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private async loadRoom(): Promise<PufferRoomState | null> {
    if (!this.room) {
      this.room = (await this.ctx.storage.get<PufferRoomState>('room')) || null;
      if (this.room) {
        // Reconcile connected flags against currently attached hibernatable sockets
        for (const p of this.room.players) {
          if (p.isBot) {
            p.connected = true;
            continue;
          }
          const openSockets = this.ctx.getWebSockets(p.id);
          p.connected = openSockets.length > 0;
          if (!p.connected && p.disconnectedAtMs === null) {
            p.disconnectedAtMs = Date.now();
          }
        }
      }
    }
    return this.room;
  }

  private async saveRoom(room: PufferRoomState): Promise<void> {
    this.room = room;
    await this.ctx.storage.put('room', room);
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

  private async scheduleNextAlarm(room: PufferRoomState): Promise<void> {
    const nowMs = Date.now();
    const candidates: number[] = [];

    if (room.phase === 'countdown' && room.countdownEndsAtMs > 0) {
      candidates.push(room.countdownEndsAtMs);
    } else if (room.phase === 'exploding' && room.explodingEndsAtMs > 0) {
      candidates.push(room.explodingEndsAtMs);
    } else if (room.phase === 'turn' && room.fuse) {
      candidates.push(room.fuse.explodeAtMs);
      if (nowMs < room.fuse.swellingAtMs) candidates.push(room.fuse.swellingAtMs);
      if (nowMs < room.fuse.criticalAtMs) candidates.push(room.fuse.criticalAtMs);

      if (room.botPlan && room.botPlan.turnSeq === room.turnSeq) {
        const nextIdx = room.botPlan.dispatchedPreviewIdx ?? 0;
        if (nextIdx < room.botPlan.previewStages.length) {
          candidates.push(room.botPlan.previewStages[nextIdx].atMs);
        } else {
          candidates.push(room.botPlan.submitAtMs);
        }
      }
    }

    for (const p of room.players) {
      if (p.isBot || p.connected || p.disconnectedAtMs === null) continue;
      if (p.id === room.hostId || (room.phase === 'turn' && p.id === room.turnPlayerId)) {
        candidates.push(p.disconnectedAtMs + DISCONNECT_GRACE_MS);
      }
    }

    const activeSockets = this.ctx.getWebSockets().length;
    candidates.push(room.lastActivityMs + (activeSockets === 0 ? IDLE_CLEANUP_MS : IDLE_CLEANUP_MS * 2));

    const earliest = Math.min(...candidates);
    if (Number.isFinite(earliest)) {
      await this.ctx.storage.setAlarm(Math.max(nowMs + 40, earliest));
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === '/init' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        code?: string;
        hostName?: string;
        title?: string;
        customDiveCode?: string | null;
        packIds?: string[];
        customPacks?: PufferCategoryPack[];
        rules?: Partial<PufferRules>;
        initialBots?: number;
      };
      const code = String(body.code || 'room01').toLowerCase();
      const rawHostName = sanitizePufferName(body.hostName || 'Host', 'Host');
      const hostName = BLOCKED_TERMS_RE.test(rawHostName) ? 'Host' : rawHostName;
      const rules = sanitizePufferRules(body.rules);
      const packs =
        Array.isArray(body.customPacks) && body.customPacks.length > 0
          ? body.customPacks
          : getPufferPacksByIds(body.packIds, rules.globalOnly);
      const hostToken = randomToken(24);
      const nowMs = Date.now();

      const room = createPufferRoomState({
        code,
        title: body.title || packs[0]?.title || 'Puffer Party Arena',
        customDiveCode: body.customDiveCode || null,
        hostId: 'p1',
        hostName,
        hostToken,
        packs,
        rules,
        initialBots: typeof body.initialBots === 'number' ? body.initialBots : 1,
        nowMs,
      });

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

      const providedToken = (url.searchParams.get('token') || '').trim();
      const requestedNameRaw = sanitizePufferName(url.searchParams.get('name') || '', '');
      const requestedName = BLOCKED_TERMS_RE.test(requestedNameRaw) ? '' : requestedNameRaw;
      const nowMs = Date.now();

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
        // Close any lingering duplicate socket for the same playerId cleanly
        for (const oldSock of this.ctx.getWebSockets(assignedPlayerId)) {
          try {
            oldSock.close(4001, 'Replaced by reconnected session');
          } catch {}
        }
      } else {
        const humanCount = room.players.filter((p) => !p.isBot).length;
        if (humanCount >= 8) {
          return Response.json({ ok: false, error: 'Room is full (max 8 human players).' }, { status: 409 });
        }
        if (room.players.length >= 8) {
          if (room.phase === 'lobby') {
            removeOneBotFromRoom(room);
          } else {
            return Response.json({ ok: false, error: 'Match table full (8/8 seats active).' }, { status: 409 });
          }
        }

        let seq = room.players.length + 1;
        while (room.players.some((p) => p.id === `p${seq}`)) seq += 1;
        assignedPlayerId = `p${seq}`;
        assignedToken = randomToken(24);
        room.sessionTokens[assignedPlayerId] = assignedToken;

        const isMidMatch = room.phase !== 'lobby' && room.phase !== 'finished';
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
          isBot: false,
          connected: true,
          disconnectedAtMs: null,
          hearts: isMidMatch ? 0 : room.rules.startingHearts,
          heartCharge: 0,
          alive: !isMidMatch,
          eliminatedAtMs: isMidMatch ? nowMs : null,
          wordsPlayed: 0,
          explosionsTaken: 0,
          extraHeartsEarned: 0,
          bestTier: null,
          bestWord: null,
        });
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

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string' || message.length > 8192) return;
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
      if (room.phase !== 'turn' || room.turnPlayerId !== playerId) return;
      const last = this.typingAtByPlayer.get(playerId) || 0;
      if (nowMs - last < 140) return;
      this.typingAtByPlayer.set(playerId, nowMs);

      const rawText = String(msg.text || '').replace(/[\r\n\t]+/g, ' ').slice(0, 42);
      const safeText = BLOCKED_TERMS_RE.test(rawText) ? '...' : rawText;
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
        const boom = resolveFuseExplosion(room, nowMs);
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
        this.broadcast({ type: 'explosion', explosion: boom });
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      const rawGuess = String(msg.guess || '').slice(0, 48);
      if (BLOCKED_TERMS_RE.test(rawGuess)) {
        ws.send(JSON.stringify({ type: 'turn_event', kind: 'miss', playerId, word: '...' }));
        return;
      }
      const turnSeq = typeof msg.turnSeq === 'number' ? msg.turnSeq : undefined;
      const outcome = submitTurnGuess(room, playerId, rawGuess, nowMs, turnSeq);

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
      } else if (outcome.kind === 'duplicate') {
        room.lastActivityMs = nowMs;
        await this.saveRoom(room);
        this.broadcast({ type: 'turn_event', kind: 'duplicate', playerId, word: outcome.word });
      } else if (outcome.kind === 'miss') {
        await this.saveRoom(room);
        this.broadcast({ type: 'turn_event', kind: 'miss', playerId, word: outcome.word });
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
      }
      return;
    }

    if (type === 'host_override') {
      const turnSeq = Number(msg.turnSeq || 0);
      const outcome = applyHostOverride(room, playerId, turnSeq, nowMs);
      if (outcome.accepted && outcome.item) {
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
        if (room.customDiveCode && outcome.normalizedWord && outcome.rawWord) {
          const norm = outcome.normalizedWord;
          const rawWord = outcome.rawWord;
          const promptIdx = room.currentPromptIdx;
          const diveCode = room.customDiveCode;
          this.ctx.waitUntil(
            this.env.DB.prepare(
              `INSERT INTO missed_answers (dive_id, prompt_idx, word, display_word, hits)
               VALUES (?, ?, ?, ?, 1)
               ON CONFLICT(dive_id, prompt_idx, word)
               DO UPDATE SET hits = hits + 1, updated_at = datetime('now')`
            )
              .bind(diveCode, promptIdx, norm, rawWord)
              .run()
              .catch(() => {})
          );
        }
        this.broadcast({
          type: 'override_event',
          accepted: true,
          item: outcome.item,
          byPlayerName: player.name,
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
      player.name = BLOCKED_TERMS_RE.test(nextName) ? player.name : nextName;
      room.lastActivityMs = nowMs;
      await this.saveRoom(room);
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
          delete room.sessionTokens[removed.id];
          for (const sock of this.ctx.getWebSockets(removed.id)) {
            try {
              sock.close(4002, 'Removed by room host');
            } catch {}
          }
          if (room.phase === 'turn' && room.turnPlayerId === removed.id) {
            const nextAlive = room.players.find((p) => p.alive);
            if (nextAlive) room.turnPlayerId = nextAlive.id;
          }
          room.lastActivityMs = nowMs;
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        }
        return;
      }

      if (action === 'update_rules' && (room.phase === 'lobby' || room.phase === 'finished')) {
        const nextRules = sanitizePufferRules({
          ...room.rules,
          ...(msg.rules && typeof msg.rules === 'object' ? (msg.rules as Partial<PufferRules>) : {}),
        });
        const globalChanged = nextRules.globalOnly !== room.rules.globalOnly;
        room.rules = nextRules;
        if (room.phase === 'lobby') {
          for (const p of room.players) {
            p.hearts = nextRules.startingHearts;
            p.heartCharge = 0;
          }
        }
        if (globalChanged && !room.customDiveCode) {
          const packs = getPufferPacksByIds(
            room.prompts.map((pr) => pr.id),
            nextRules.globalOnly
          );
          room.prompts = packsToPromptStates(packs);
          room.currentPromptIdx = 0;
        }
        room.lastActivityMs = nowMs;
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if (action === 'set_packs' && (room.phase === 'lobby' || room.phase === 'finished')) {
        const packIds = Array.isArray(msg.packIds) ? msg.packIds.map((x) => String(x)) : [];
        const packs = getPufferPacksByIds(packIds, room.rules.globalOnly);
        room.customDiveCode = null;
        room.prompts = packsToPromptStates(packs);
        room.currentPromptIdx = 0;
        room.title =
          packs.length === 1 ? packs[0].title : `Puffer Party (${packs.length} Packs)`;
        room.lastActivityMs = nowMs;
        await this.saveRoom(room);
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      if ((action === 'start_match' || action === 'rematch') && (room.phase === 'lobby' || room.phase === 'finished')) {
        if (room.players.length < 2) {
          addBotToRoom(room, 'varsity');
        }
        if (resetRoomForMatch(room, nowMs, false)) {
          await this.saveRoom(room);
          await this.scheduleNextAlarm(room);
          this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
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

    // Wait for remaining open sockets (in case user refreshed and new socket attached before old closed)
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

    const activeSockets = this.ctx.getWebSockets().length;
    if (activeSockets === 0 && nowMs - room.lastActivityMs >= IDLE_CLEANUP_MS) {
      this.room = null;
      await this.ctx.storage.deleteAll();
      return;
    }

    let dirty = false;

    // 1. Handle 15s disconnected host migration or active turn grace expiration
    const host = room.players.find((p) => p.id === room.hostId);
    if (
      host &&
      !host.isBot &&
      !host.connected &&
      host.disconnectedAtMs !== null &&
      nowMs - host.disconnectedAtMs >= DISCONNECT_GRACE_MS
    ) {
      const nextHost = room.players.find((p) => !p.isBot && p.connected);
      if (nextHost) {
        room.hostId = nextHost.id;
        dirty = true;
      }
    }

    // 2. Countdown -> Turn
    if (room.phase === 'countdown' && nowMs >= room.countdownEndsAtMs) {
      beginTurnFromCountdown(room, nowMs);
      dirty = true;
    }

    // 3. Exploding pause -> Next Turn or Finished
    if (room.phase === 'exploding' && nowMs >= room.explodingEndsAtMs) {
      advanceAfterExplosion(room, nowMs);
      dirty = true;
    }

    // 4. Turn phase: Fuse explosion, disconnected turn timeout, Danger stage transition, or Bot actions
    if (room.phase === 'turn' && room.fuse) {
      const activePlayer = room.players.find((p) => p.id === room.turnPlayerId);
      const disconnectTimedOut =
        activePlayer &&
        !activePlayer.isBot &&
        !activePlayer.connected &&
        activePlayer.disconnectedAtMs !== null &&
        nowMs - activePlayer.disconnectedAtMs >= DISCONNECT_GRACE_MS;

      const stageInfo = syncFuseDangerStage(room, nowMs);
      if (stageInfo.changed) {
        dirty = true;
      }

      if (stageInfo.exploded || disconnectTimedOut) {
        const boom = resolveFuseExplosion(room, nowMs);
        await this.saveRoom(room);
        await this.scheduleNextAlarm(room);
        this.broadcast({ type: 'explosion', explosion: boom });
        this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
        return;
      }

      // Bot live typing previews + bot submission
      if (room.botPlan && room.botPlan.turnSeq === room.turnSeq) {
        const plan = room.botPlan;
        let idx = plan.dispatchedPreviewIdx ?? 0;
        let lastPreviewText = '';
        while (idx < plan.previewStages.length && nowMs >= plan.previewStages[idx].atMs) {
          lastPreviewText = plan.previewStages[idx].text;
          idx += 1;
        }
        if (idx > (plan.dispatchedPreviewIdx ?? 0)) {
          plan.dispatchedPreviewIdx = idx;
          dirty = true;
          this.broadcast({
            type: 'typing',
            playerId: plan.botId,
            text: lastPreviewText,
            turnSeq: room.turnSeq,
          });
        }

        if (nowMs >= plan.submitAtMs) {
          const outcome = submitTurnGuess(room, plan.botId, plan.targetWord, nowMs, room.turnSeq);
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
            return;
          }
        }
      }
    }

    if (dirty) {
      await this.saveRoom(room);
      this.broadcast({ type: 'snapshot', snapshot: toPublicRoomSnapshot(room) });
    }
    await this.scheduleNextAlarm(room);
  }
}

export function normalizeDisputeWord(word: string): string {
  return normalizeGuess(word, true);
}
