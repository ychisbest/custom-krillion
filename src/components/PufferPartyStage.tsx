import { useEffect, useId, useRef, useState } from 'preact/hooks';
import {
  DEFAULT_PUFFER_PACK_IDS,
  PUFFER_PACKS,
  diveConfigToPufferPacks,
  getPufferPacksByIds,
  type PufferCategoryPack,
} from '../data/pufferPacks.ts';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { renderPufferCardPng } from '../lib/canvasCard.ts';
import { copyTextSafe, formatVoiceOverSafeStatus } from '../lib/clipboard.ts';
import { normalizeImportedDiveJson } from '../lib/codec.ts';
import { parseBulkAnswers } from '../lib/matcher.ts';
import {
  DEFAULT_PUFFER_RULES,
  QUICK_TAUNTS,
  advanceAfterExplosion,
  applyHostOverride,
  beginTurnFromCountdown,
  createPufferRoomState,
  resetRoomForMatch,
  resolveFuseExplosion,
  sanitizePufferName,
  sanitizePufferRules,
  submitTurnGuess,
  syncFuseDangerStage,
  toPublicRoomSnapshot,
  type FuseSpeedPreset,
  type PublicPufferSnapshot,
  type PufferPlayer,
  type PufferRoomPhase,
  type PufferRoomState,
  type PufferRules,
} from '../lib/pufferEngine.ts';
import { TIER_META, type DiveConfig, type RarityTier } from '../lib/types.ts';
import { Icon } from './Icons.tsx';
import { PufferMascot, TierSprite } from './PixelSprites.tsx';

type LocalOrLiveMode = 'bots' | 'pass' | 'live';

interface Props {
  initialMode?: LocalOrLiveMode;
  initialPackIds?: string[];
  initialFuseSpeed?: FuseSpeedPreset;
  classroomPreset?: boolean;
}

const LAST_PLAYER_NAME_KEY = 'ck_last_player_name';
const PUFFER_TOKEN_PREFIX = 'ck_puffer_tok_';

function loadSavedName(fallback = 'Diver'): string {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = (window.localStorage.getItem(LAST_PLAYER_NAME_KEY) || '').trim();
    return val ? val.slice(0, 18) : fallback;
  } catch {
    return fallback;
  }
}

function savePlayerName(name: string): void {
  if (typeof window === 'undefined' || !name.trim()) return;
  try {
    window.localStorage.setItem(LAST_PLAYER_NAME_KEY, name.trim().slice(0, 18));
  } catch {}
}

function extractRoomCodeFromLocation(): string {
  if (typeof window === 'undefined') return '';
  if (window.__INITIAL_PUFFER_CODE__) {
    return String(window.__INITIAL_PUFFER_CODE__).toLowerCase();
  }
  const m = window.location.pathname.match(/^\/p\/([A-Za-z0-9_-]{4,16})\/?$/);
  return m ? m[1].toLowerCase() : '';
}

function makePassPlayers(names: string[], hearts: 1 | 2 | 3): PufferPlayer[] {
  return names.map((n, i) => ({
    id: `p${i + 1}`,
    name: sanitizePufferName(n, `Player ${i + 1}`),
    isBot: false,
    connected: true,
    disconnectedAtMs: null,
    hearts,
    heartCharge: 0,
    alive: true,
    eliminatedAtMs: null,
    wordsPlayed: 0,
    explosionsTaken: 0,
    extraHeartsEarned: 0,
    bestTier: null,
    bestWord: null,
  }));
}

export default function PufferPartyStage({
  initialMode = 'bots',
  initialPackIds,
  initialFuseSpeed = 'standard',
  classroomPreset = false,
}: Props) {
  const uid = useId();
  const initialRoomCode = extractRoomCodeFromLocation();

  const [mode, setMode] = useState<LocalOrLiveMode>(initialRoomCode ? 'live' : initialMode);
  const [selectedPackIds, setSelectedPackIds] = useState<string[]>(
    initialPackIds && initialPackIds.length > 0 ? initialPackIds : DEFAULT_PUFFER_PACK_IDS
  );
  const [rules, setRules] = useState<PufferRules>(() =>
    sanitizePufferRules({
      ...DEFAULT_PUFFER_RULES,
      fuseSpeed: initialFuseSpeed,
    })
  );
  const [customDiveConfig, setCustomDiveConfig] = useState<DiveConfig | null>(null);
  const [customDiveCode, setCustomDiveCode] = useState<string | null>(null);
  const [deckLabel, setDeckLabel] = useState<string>(
    classroomPreset ? 'Classroom Safe Atlas' : 'Starter Mix (5 Packs)'
  );

  // Authoritative local room state for 'bots' & 'pass' modes
  const localRoomRef = useRef<PufferRoomState | null>(null);
  const [warmStandby, setWarmStandby] = useState<boolean>(!initialRoomCode && initialMode === 'bots');
  const [snapshot, setSnapshot] = useState<PublicPufferSnapshot>(() => {
    const packs = getPufferPacksByIds(
      initialPackIds && initialPackIds.length > 0 ? initialPackIds : DEFAULT_PUFFER_PACK_IDS,
      false
    );
    const room = createPufferRoomState({
      code: 'local1',
      title: classroomPreset ? 'Classroom Puffer Party' : 'Custom Puffer Party',
      hostId: 'p1',
      hostName: 'You',
      packs,
      rules: { ...DEFAULT_PUFFER_RULES, fuseSpeed: initialFuseSpeed },
      initialBots: 3,
    });
    resetRoomForMatch(room, 1000, true);
    localRoomRef.current = room;
    return toPublicRoomSnapshot(room);
  });

  // Live multiplayer DO WebSocket state
  const [roomCode, setRoomCode] = useState<string>(initialRoomCode);
  const [liveMeta, setLiveMeta] = useState<PufferInitialMeta | null>(() =>
    typeof window !== 'undefined' ? window.__INITIAL_PUFFER_META__ || null : null
  );
  const [myPlayerId, setMyPlayerId] = useState<string>('p1');
  const [joinName, setJoinName] = useState<string>('You');
  const [passNamesText, setPassNamesText] = useState<string>('Player 1, Player 2, Player 3');
  const [wsStatus, setWsStatus] = useState<'idle' | 'connecting' | 'open' | 'closed' | 'error'>('idle');
  const [liveError, setLiveError] = useState<string>('');
  const [creatingRoom, setCreatingRoom] = useState<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<string>('');
  const lastTypingSentMsRef = useRef<number>(0);

  // Arena interaction UI state
  const [guessText, setGuessText] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'idle' | 'hit' | 'dup' | 'miss' | 'boom' | 'heart'; text: string }>({
    kind: 'idle',
    text: '',
  });
  const [liveTypingByPlayer, setLiveTypingByPlayer] = useState<Record<string, string>>({});
  const [floatingTaunt, setFloatingTaunt] = useState<{ playerName: string; text: string; seq: number } | null>(null);
  const [passRevealBanner, setPassRevealBanner] = useState<string>('');
  const [showDeckDrawer, setShowDeckDrawer] = useState<boolean>(false);
  const [showCustomBuilder, setShowCustomBuilder] = useState<boolean>(false);
  const [customPromptInput, setCustomPromptInput] = useState<string>('Name an inside joke or favorite hangout spot');
  const [customAnswersInput, setCustomAnswersInput] = useState<string>(
    'Pizza, plankton\nLate Night Tacos, schooler\nRooftop Diner, rare\nHidden Pier | krillion | Where we watched the meteor shower'
  );
  const [inviteCopied, setInviteCopied] = useState<boolean>(false);
  const [inviteCopyStatus, setInviteCopyStatus] = useState<string>('');
  const [cardPreviewUrl, setCardPreviewUrl] = useState<string>('');
  const [cardStatus, setCardStatus] = useState<string>('');
  const [joinDiveCodeInput, setJoinDiveCodeInput] = useState<string>('');
  const [liveCodeInput, setLiveCodeInput] = useState<string>('');

  // Mobile keyboard & visualViewport resilience (matching DivePlayer.tsx)
  const stageRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputFocusedRef = useRef<boolean>(false);
  const baselineHeightRef = useRef<number>(0);
  const lastWidthRef = useRef<number>(0);
  const [kbOpen, setKbOpen] = useState<boolean>(false);
  const [kbTight, setKbTight] = useState<boolean>(false);
  const syncKbRef = useRef<(() => void) | null>(null);

  const prevDangerRef = useRef<string>('calm');
  const prevPhaseRef = useRef<string>(snapshot.phase);
  const lastHeartbeatMsRef = useRef<number>(0);
  const warmStandbyRef = useRef<boolean>(warmStandby);
  warmStandbyRef.current = warmStandby;
  const modeRef = useRef<LocalOrLiveMode>(mode);
  modeRef.current = mode;

  // Helpers to build active packs
  function resolveActivePacks(
    nextPackIds = selectedPackIds,
    nextRules = rules,
    nextDive = customDiveConfig,
    nextDiveCode = customDiveCode
  ): PufferCategoryPack[] {
    if (nextDive) {
      return diveConfigToPufferPacks(nextDive, nextDiveCode || undefined);
    }
    return getPufferPacksByIds(nextPackIds, nextRules.globalOnly);
  }

  function rebuildLocalMatch(opts: {
    targetMode: 'bots' | 'pass';
    packIds?: string[];
    nextRules?: PufferRules;
    dive?: DiveConfig | null;
    diveCode?: string | null;
    standby?: boolean;
    playerDisplayName?: string;
    passNamesCsv?: string;
  }) {
    const nextRules = opts.nextRules ?? rules;
    const nextDive = opts.dive !== undefined ? opts.dive : customDiveConfig;
    const nextDiveCode = opts.diveCode !== undefined ? opts.diveCode : customDiveCode;
    const nextPackIds = opts.packIds ?? selectedPackIds;
    const packs = resolveActivePacks(nextPackIds, nextRules, nextDive, nextDiveCode);
    const nowMs = Date.now();

    const hostLabel = sanitizePufferName(opts.playerDisplayName || joinName || 'You', 'You');
    const room = createPufferRoomState({
      code: 'local1',
      title: nextDive?.title || (packs.length === 1 ? packs[0].title : 'Custom Puffer Party'),
      customDiveCode: nextDiveCode || null,
      hostId: 'p1',
      hostName: hostLabel,
      packs,
      rules: nextRules,
      initialBots: opts.targetMode === 'bots' ? 3 : 0,
      nowMs,
    });

    if (opts.targetMode === 'pass') {
      const parsedNames = (opts.passNamesCsv ?? passNamesText)
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 6);
      const seatNames = parsedNames.length >= 2 ? parsedNames : [hostLabel, 'Player 2'];
      room.players = makePassPlayers(seatNames, nextRules.startingHearts);
      room.turnPlayerId = room.players[0].id;
    }

    resetRoomForMatch(room, nowMs, true);
    localRoomRef.current = room;
    setWarmStandby(Boolean(opts.standby));
    setMyPlayerId('p1');
    setSnapshot(toPublicRoomSnapshot(room));
    setLiveTypingByPlayer({});
    setFeedback({ kind: 'idle', text: '' });
    setGuessText('');
    setCardPreviewUrl('');
    setPassRevealBanner('');
  }

  function connectWebSocket(code: string, token: string, playerName: string) {
    if (typeof window === 'undefined') return;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    setWsStatus('connecting');
    setLiveError('');

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams();
    if (token) qs.set('token', token);
    if (playerName) qs.set('name', playerName);
    const wsUrl = `${proto}//${window.location.host}/api/puffer/rooms/${encodeURIComponent(code)}/ws?${qs.toString()}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    const heartbeatId = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send('ping');
        } catch {}
      }
    }, 22_000);

    ws.addEventListener('open', () => {
      setWsStatus('open');
    });

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }

      if (msg.type === 'welcome') {
        const pid = String(msg.playerId || 'p1');
        const tok = String(msg.sessionToken || '');
        setMyPlayerId(pid);
        tokenRef.current = tok;
        try {
          if (tok) window.sessionStorage.setItem(`${PUFFER_TOKEN_PREFIX}${code}`, tok);
        } catch {}
        if (msg.snapshot) {
          const snap = msg.snapshot as PublicPufferSnapshot;
          setSnapshot(snap);
          setRules(snap.rules);
        }
        trackEvent('puffer_room_join', { mode: 'live', room_code: code });
        return;
      }

      if (msg.type === 'snapshot' && msg.snapshot) {
        const snap = msg.snapshot as PublicPufferSnapshot;
        setSnapshot(snap);
        setRules(snap.rules);
        if (snap.phase === 'turn' && prevPhaseRef.current !== 'turn') {
          setLiveTypingByPlayer({});
          setGuessText('');
        }
        prevPhaseRef.current = snap.phase;
        return;
      }

      if (msg.type === 'typing') {
        const pid = String(msg.playerId || '');
        const txt = String(msg.text || '');
        setLiveTypingByPlayer((prev) => ({ ...prev, [pid]: txt }));
        return;
      }

      if (msg.type === 'taunt') {
        const tauntText = String(msg.text || '');
        const pName = String(msg.playerName || 'Player');
        setFloatingTaunt({ playerName: pName, text: tauntText, seq: Date.now() });
        return;
      }

      if (msg.type === 'turn_event') {
        const kind = String(msg.kind || '');
        if (kind === 'hit' && msg.item) {
          const item = msg.item as {
            word: string;
            tier: RarityTier;
            playerName: string;
            gainedHeart?: boolean;
            chargeAdded: number;
          };
          setLiveTypingByPlayer({});
          abyssalAudio.playPufferPass(item.tier, Boolean(item.gainedHeart));
          setFeedback({
            kind: item.gainedHeart ? 'heart' : 'hit',
            text: item.gainedHeart
              ? `${item.playerName}: "${item.word}" (+${item.chargeAdded}% · +1 HEART!)`
              : `${item.playerName}: "${item.word}" (${TIER_META[item.tier].shortLabel} · +${item.chargeAdded}%)`,
          });
        } else if (kind === 'duplicate') {
          abyssalAudio.playPufferDuplicate();
          setFeedback({
            kind: 'dup',
            text: `ALREADY TAKEN — "${String(msg.word || '')}" was already played!`,
          });
        } else if (kind === 'miss') {
          abyssalAudio.playNoEcho();
          setFeedback({
            kind: 'miss',
            text: `NO ECHO — "${String(msg.word || '')}" not in pack (Host can Accept Anyway)`,
          });
        }
        return;
      }

      if (msg.type === 'override_event') {
        if (msg.accepted && msg.item) {
          const item = msg.item as { word: string; playerName: string };
          abyssalAudio.playPufferPass('schooler', false);
          setFeedback({
            kind: 'hit',
            text: `ACCEPTED BY ROOM: "${item.word}" passed turn!`,
          });
        } else if (msg.voted) {
          setFeedback({
            kind: 'idle',
            text: `Vote recorded (${msg.voteCount}/${msg.neededVotes} needed to accept)`,
          });
        }
        return;
      }

      if (msg.type === 'explosion') {
        abyssalAudio.playPufferExplode();
        setLiveTypingByPlayer({});
        setFeedback({ kind: 'boom', text: 'BOOM! The pufferfish exploded!' });
        return;
      }

      if (msg.type === 'error') {
        setLiveError(String(msg.error || 'Room error'));
      }
    });

    ws.addEventListener('close', (ev) => {
      window.clearInterval(heartbeatId);
      setWsStatus('closed');
      if (ev.code === 4002) {
        setLiveError('You were removed from the room by host.');
      } else {
        setLiveError((prev) => prev || 'Room disconnected or expired.');
      }
    });

    ws.addEventListener('error', () => {
      setWsStatus('error');
      setLiveError((prev) => prev || 'Unable to connect to live room WebSocket.');
    });
  }

  // Initial hydrate: saved name, ?dive=, ?packs=, or live /p/:code/ reconnect
  useEffect(() => {
    const saved = loadSavedName('');
    if (saved) {
      setJoinName(saved);
      if (localRoomRef.current && !initialRoomCode) {
        const p1 = localRoomRef.current.players.find((p) => p.id === 'p1');
        if (p1) {
          p1.name = saved;
          setSnapshot(toPublicRoomSnapshot(localRoomRef.current));
        }
      }
    }

    const params = new URLSearchParams(window.location.search);
    const diveParam = (params.get('dive') || '').trim().toLowerCase();
    const packsParam = (params.get('packs') || '').trim();

    if (initialRoomCode) {
      setMode('live');
      setRoomCode(initialRoomCode);
      let storedTok = '';
      try {
        storedTok = window.sessionStorage.getItem(`${PUFFER_TOKEN_PREFIX}${initialRoomCode}`) || '';
      } catch {}
      if (!storedTok && !liveMeta) {
        fetch(`/api/puffer/rooms/${encodeURIComponent(initialRoomCode)}`)
          .then((r) => r.json() as Promise<PufferInitialMeta>)
          .then((m) => {
            if (m && m.ok) setLiveMeta(m);
          })
          .catch(() => {});
      }
      if (storedTok) {
        connectWebSocket(initialRoomCode, storedTok, saved || 'Host');
      }
      return () => {
        wsRef.current?.close();
      };
    }

    if (diveParam && /^[a-z0-9_-]{4,16}$/.test(diveParam)) {
      fetch(`/api/dives/${encodeURIComponent(diveParam)}`)
        .then((r) => r.json() as Promise<{ ok?: boolean; dive?: { title: string; config: unknown } }>)
        .then((data) => {
          if (!data?.ok || !data.dive?.config) return;
          const normalized = normalizeImportedDiveJson(data.dive.config);
          if (!normalized) return;
          setCustomDiveConfig(normalized);
          setCustomDiveCode(diveParam);
          setDeckLabel(`Custom Deck: ${normalized.title}`);
          rebuildLocalMatch({
            targetMode: 'bots',
            dive: normalized,
            diveCode: diveParam,
            standby: true,
            playerDisplayName: saved || 'You',
          });
        })
        .catch(() => {});
    } else if (packsParam) {
      const requested = packsParam
        .split(',')
        .map((x) => x.trim())
        .filter((id) => PUFFER_PACKS.some((p) => p.id === id));
      if (requested.length > 0) {
        setSelectedPackIds(requested);
        setDeckLabel(`${requested.length} Selected Pack${requested.length > 1 ? 's' : ''}`);
        rebuildLocalMatch({
          targetMode: 'bots',
          packIds: requested,
          standby: true,
          playerDisplayName: saved || 'You',
        });
      }
    }

    return () => {
      wsRef.current?.close();
    };
  }, []);

  // Keyboard visualViewport guard (ensures mobile soft keyboard never hides prompt, puffer, or input)
  useEffect(() => {
    const stageEl = stageRef.current;
    const clearKb = () => {
      stageEl?.style.removeProperty('--puffer-vv-h');
      setKbOpen(false);
      setKbTight(false);
    };

    const syncKb = () => {
      if (window.innerWidth > 900 || snapshot.phase === 'finished') {
        clearKb();
        return;
      }
      const w = window.innerWidth;
      if (Math.abs(w - lastWidthRef.current) > 40) {
        lastWidthRef.current = w;
        baselineHeightRef.current = 0;
      }
      const vv = window.visualViewport;
      const vvH = vv ? vv.height : window.innerHeight;
      const layoutH = window.innerHeight;
      const isFocused =
        inputFocusedRef.current ||
        (typeof document !== 'undefined' && document.activeElement === inputRef.current);

      if (!isFocused || vvH > baselineHeightRef.current) {
        baselineHeightRef.current = Math.max(baselineHeightRef.current, layoutH, vvH);
      }

      const overlayKb = layoutH - vvH > 95;
      const resizedKb =
        (isFocused && ((baselineHeightRef.current > 0 && vvH < baselineHeightRef.current - 95) || vvH <= 560)) ||
        vvH <= 490;

      if (overlayKb || resizedKb) {
        const visH = Math.max(260, Math.round(vvH));
        stageEl?.style.setProperty('--puffer-vv-h', `${visH}px`);
        setKbOpen(true);
        setKbTight(visH <= 480);
        const top = stageEl?.getBoundingClientRect().top ?? 0;
        if (Math.abs(top) > 4) {
          window.scrollTo({ top: Math.max(0, Math.round(window.scrollY + top)), behavior: 'auto' });
        }
      } else {
        clearKb();
      }
    };

    syncKbRef.current = syncKb;
    syncKb();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncKb);
    vv?.addEventListener('scroll', syncKb);
    window.addEventListener('resize', syncKb);
    return () => {
      syncKbRef.current = null;
      vv?.removeEventListener('resize', syncKb);
      vv?.removeEventListener('scroll', syncKb);
      window.removeEventListener('resize', syncKb);
      stageEl?.style.removeProperty('--puffer-vv-h');
    };
  }, [snapshot.phase]);

  // Danger escalation sound effects in both local & live modes
  useEffect(() => {
    const prev = prevDangerRef.current;
    const cur = snapshot.dangerStage;
    if (cur !== prev) {
      prevDangerRef.current = cur;
      if (cur === 'swelling') abyssalAudio.playPufferInflate(false);
      if (cur === 'critical') abyssalAudio.playPufferInflate(true);
    }
  }, [snapshot.dangerStage]);

  // Local client-side tick for 'bots' & 'pass' modes
  useEffect(() => {
    if (mode === 'live') return;

    const timer = window.setInterval(() => {
      const room = localRoomRef.current;
      if (!room) return;
      if (warmStandbyRef.current && room.turnPlayerId === 'p1') return;

      const nowMs = Date.now();
      let updated = false;

      if (room.phase === 'countdown' && nowMs >= room.countdownEndsAtMs) {
        beginTurnFromCountdown(room, nowMs);
        updated = true;
      } else if (room.phase === 'exploding' && nowMs >= room.explodingEndsAtMs) {
        advanceAfterExplosion(room, nowMs, Math.random, modeRef.current === 'bots');
        setPassRevealBanner('');
        setFeedback({ kind: 'idle', text: '' });
        updated = true;
        if ((room.phase as PufferRoomPhase) === 'finished') {
          trackEvent('puffer_finish', {
            mode: modeRef.current,
            words: room.totalWordsPlayed,
            longest_rally: room.longestRally,
          });
        }
      } else if (room.phase === 'turn' && room.fuse) {
        const stageInfo = syncFuseDangerStage(room, nowMs);
        if (stageInfo.changed) updated = true;

        if (stageInfo.stage === 'critical' && nowMs - lastHeartbeatMsRef.current >= 680) {
          lastHeartbeatMsRef.current = nowMs;
          abyssalAudio.playPufferHeartbeat(true);
        }

        if (stageInfo.exploded) {
          const boom = resolveFuseExplosion(room, nowMs);
          abyssalAudio.playPufferExplode();
          setLiveTypingByPlayer({});
          setFeedback({
            kind: 'boom',
            text: `BOOM! ${boom?.victimName || 'Player'} got spiked!`,
          });
          trackEvent('puffer_explode', {
            mode: modeRef.current,
            eliminated: Boolean(boom?.eliminated),
          });
          setSnapshot(toPublicRoomSnapshot(room));
          if ((room.phase as PufferRoomPhase) === 'finished') {
            trackEvent('puffer_finish', {
              mode: modeRef.current,
              words: room.totalWordsPlayed,
              longest_rally: room.longestRally,
            });
          }
          return;
        }

        if (room.botPlan && room.botPlan.turnSeq === room.turnSeq) {
          const plan = room.botPlan;
          let idx = plan.dispatchedPreviewIdx ?? 0;
          let nextTxt = '';
          while (idx < plan.previewStages.length && nowMs >= plan.previewStages[idx].atMs) {
            nextTxt = plan.previewStages[idx].text;
            idx += 1;
          }
          if (idx > (plan.dispatchedPreviewIdx ?? 0)) {
            plan.dispatchedPreviewIdx = idx;
            setLiveTypingByPlayer({ [plan.botId]: nextTxt });
          }

          if (nowMs >= plan.submitAtMs) {
            const outcome = submitTurnGuess(room, plan.botId, plan.targetWord, nowMs, room.turnSeq);
            if (outcome.kind === 'hit') {
              abyssalAudio.playPufferPass(outcome.item.tier, Boolean(outcome.item.gainedHeart));
              setLiveTypingByPlayer({});
              setFeedback({
                kind: outcome.item.gainedHeart ? 'heart' : 'hit',
                text: `${outcome.item.playerName} played "${outcome.item.word}" (${TIER_META[outcome.item.tier].shortLabel})`,
              });
              updated = true;
            }
          }
        }
      }

      if (updated) {
        setSnapshot(toPublicRoomSnapshot(room));
      }
    }, 110);

    return () => window.clearInterval(timer);
  }, [mode]);

  const activePlayer = snapshot.players.find((p) => p.id === snapshot.turnPlayerId) || snapshot.players[0];
  const isHost = myPlayerId === snapshot.hostId;
  const isMyTurn =
    snapshot.phase === 'turn' &&
    (mode === 'pass'
      ? !activePlayer?.isBot
      : snapshot.turnPlayerId === myPlayerId);

  function handleGuessInput(val: string) {
    setGuessText(val);
    if (mode === 'live' && isMyTurn && wsRef.current?.readyState === WebSocket.OPEN) {
      const now = Date.now();
      if (now - lastTypingSentMsRef.current >= 160) {
        lastTypingSentMsRef.current = now;
        wsRef.current.send(JSON.stringify({ type: 'typing', text: val.slice(0, 42) }));
      }
    }
  }

  function handleSubmitGuess(e: Event) {
    e.preventDefault();
    const raw = guessText.trim();
    if (!raw || snapshot.phase !== 'turn') return;

    if (mode === 'live') {
      if (!isMyTurn || wsRef.current?.readyState !== WebSocket.OPEN) return;
      wsRef.current.send(
        JSON.stringify({
          type: 'submit',
          guess: raw,
          turnSeq: snapshot.turnSeq,
        })
      );
      setGuessText('');
      inputRef.current?.focus();
      return;
    }

    const room = localRoomRef.current;
    if (!room) return;
    const nowMs = Date.now();

    if (warmStandby) {
      warmStandbyRef.current = false;
      setWarmStandby(false);
      resetRoomForMatch(room, nowMs, true);
      abyssalAudio.playBegin();
      trackEvent('puffer_start', { mode, packs: room.prompts.length });
    }

    const responderId = mode === 'pass' ? room.turnPlayerId : 'p1';
    const outcome = submitTurnGuess(room, responderId, raw, nowMs, room.turnSeq);

    if (outcome.kind === 'hit') {
      abyssalAudio.playPufferPass(outcome.item.tier, Boolean(outcome.item.gainedHeart));
      trackEvent('puffer_pass', { mode, tier: outcome.item.tier });
      setGuessText('');
      setLiveTypingByPlayer({});
      setFeedback({
        kind: outcome.item.gainedHeart ? 'heart' : 'hit',
        text: outcome.item.gainedHeart
          ? `"${outcome.item.word}" (+${outcome.item.chargeAdded}% · +1 HEART RESTORED!)`
          : `"${outcome.item.word}" (${TIER_META[outcome.item.tier].shortLabel} · +${outcome.item.chargeAdded}%)`,
      });
      if (mode === 'pass') {
        const nextP = room.players.find((p) => p.id === room.turnPlayerId);
        setPassRevealBanner(`PASS DEVICE TO ${nextP?.name?.toUpperCase() || 'NEXT PLAYER'}!`);
      }
      setSnapshot(toPublicRoomSnapshot(room));
    } else if (outcome.kind === 'duplicate') {
      abyssalAudio.playPufferDuplicate();
      setFeedback({
        kind: 'dup',
        text: `ALREADY TAKEN! Try a different word than "${outcome.word}"`,
      });
    } else if (outcome.kind === 'miss') {
      abyssalAudio.playNoEcho();
      setFeedback({
        kind: 'miss',
        text: `NO ECHO — "${outcome.word}" not in list. Keep typing or tap Accept Anyway!`,
      });
      setSnapshot(toPublicRoomSnapshot(room));
    }
    inputRef.current?.focus();
  }

  function handleOverrideDispute() {
    if (!snapshot.pendingDispute) return;
    trackEvent('puffer_override', { mode });

    if (mode === 'live') {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'host_override',
            turnSeq: snapshot.pendingDispute.turnSeq,
          })
        );
      }
      return;
    }

    const room = localRoomRef.current;
    if (!room) return;
    const res = applyHostOverride(room, room.hostId, snapshot.pendingDispute.turnSeq, Date.now());
    if (res.accepted && res.item) {
      abyssalAudio.playPufferPass('schooler', Boolean(res.item.gainedHeart));
      setGuessText('');
      setFeedback({
        kind: 'hit',
        text: `ACCEPTED ANYWAY: "${res.item.word}" passed the puffer!`,
      });
      setSnapshot(toPublicRoomSnapshot(room));
      inputRef.current?.focus();
    }
  }

  async function handleHostLiveRoom() {
    if (creatingRoom) return;
    setCreatingRoom(true);
    setLiveError('');
    try {
      const cleanName = sanitizePufferName(joinName || 'Host', 'Host');
      savePlayerName(cleanName);
      const res = await fetch('/api/puffer/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostName: cleanName,
          title: customDiveConfig?.title || deckLabel,
          diveCode: customDiveCode || undefined,
          customDeck: customDiveConfig && !customDiveCode ? customDiveConfig : undefined,
          packIds: customDiveConfig ? undefined : selectedPackIds,
          rules,
          initialBots: 1,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        sessionToken?: string;
        roomUrl?: string;
        error?: string;
      };
      if (!data.ok || !data.code || !data.sessionToken) {
        setLiveError(data.error || 'Could not create live room.');
        return;
      }
      trackEvent('puffer_room_create', { has_custom_dive: Boolean(customDiveCode) });
      try {
        window.sessionStorage.setItem(`${PUFFER_TOKEN_PREFIX}${data.code}`, data.sessionToken);
      } catch {}
      window.location.href = data.roomUrl || `/p/${encodeURIComponent(data.code)}/`;
    } catch {
      setLiveError('Network error creating room.');
    } finally {
      setCreatingRoom(false);
    }
  }

  function handleJoinExistingLiveRoom(e: Event) {
    e.preventDefault();
    if (!roomCode) return;
    const clean = sanitizePufferName(joinName, 'Diver');
    savePlayerName(clean);
    connectWebSocket(roomCode, '', clean);
  }

  function sendHostAction(action: string, extra: Record<string, unknown> = {}) {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'host_action', action, ...extra }));
  }

  function handleRematch() {
    if (mode === 'live') {
      sendHostAction('rematch');
      return;
    }
    rebuildLocalMatch({
      targetMode: mode,
      standby: false,
    });
    abyssalAudio.playBegin();
    trackEvent('puffer_start', { mode, rematch: true });
  }

  function handleSave916Card() {
    const sum = snapshot.summary;
    const winner = snapshot.players.find((p) => p.id === sum?.winnerId) || snapshot.players[0];
    const dataUrl = renderPufferCardPng({
      title: snapshot.title,
      winnerName: sum?.winnerName || winner?.name || 'Survivor',
      winnerHearts: winner?.hearts ?? 1,
      winnerExtraHearts: winner?.extraHeartsEarned ?? 0,
      biggestCasualtyName: sum?.biggestCasualtyName || 'Player',
      biggestCasualtyHits: sum?.biggestCasualtyHits ?? 1,
      clutchPlayerName: sum?.clutchPlayerName || winner?.name || 'Survivor',
      clutchWord: sum?.clutchWord || winner?.bestWord || 'Nauru',
      clutchTier: sum?.clutchTier || winner?.bestTier || 'rare',
      longestRally: sum?.longestRally ?? snapshot.longestRally,
      totalWordsPlayed: sum?.totalWordsPlayed ?? snapshot.totalWordsPlayed,
      roomCode: mode === 'live' ? snapshot.code : null,
      customDiveCode: snapshot.customDiveCode,
    });
    if (!dataUrl) return;
    setCardPreviewUrl(dataUrl);
    setCardStatus('9:16 Puffer Card generated & saved!');
    trackEvent('puffer_card_png', { mode, rally: snapshot.longestRally });
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `puffer-party-${snapshot.code || 'recap'}.png`;
    a.click();
  }

  async function handleCopyInvite() {
    if (!roomCode) return;
    const link = `${window.location.origin}/p/${roomCode}/`;
    const ok = await copyTextSafe(link);
    setInviteCopied(ok);
    setInviteCopyStatus(formatVoiceOverSafeStatus(ok ? `Copied ${link}` : 'Copy failed'));
    window.setTimeout(() => {
      setInviteCopied(false);
      setInviteCopyStatus('');
    }, 2200);
  }

  function togglePack(packId: string) {
    setCustomDiveConfig(null);
    setCustomDiveCode(null);
    const exists = selectedPackIds.includes(packId);
    const next = exists
      ? selectedPackIds.length > 1
        ? selectedPackIds.filter((x) => x !== packId)
        : selectedPackIds
      : [...selectedPackIds, packId];
    setSelectedPackIds(next);
    setDeckLabel(`${next.length} Selected Pack${next.length > 1 ? 's' : ''}`);
    if (mode === 'live' && isHost) {
      sendHostAction('set_packs', { packIds: next });
    } else if (mode !== 'live') {
      rebuildLocalMatch({ targetMode: mode, packIds: next, dive: null, diveCode: null, standby: mode === 'bots' });
    }
  }

  function updateRule<K extends keyof PufferRules>(key: K, val: PufferRules[K]) {
    const next = sanitizePufferRules({ ...rules, [key]: val });
    setRules(next);
    if (mode === 'live' && isHost) {
      sendHostAction('update_rules', { rules: next });
    } else if (mode !== 'live') {
      rebuildLocalMatch({ targetMode: mode, nextRules: next, standby: mode === 'bots' });
    }
  }

  function applyQuickCustomPrompt(e: Event) {
    e.preventDefault();
    const answers = parseBulkAnswers(customAnswersInput);
    if (!customPromptInput.trim() || answers.length === 0) return;
    const quickDive: DiveConfig = {
      title: customPromptInput.trim().slice(0, 56),
      timerSeconds: 25,
      defaultMatchMode: 'smart',
      prompts: [
        {
          id: 'quick-1',
          prompt: customPromptInput.trim().slice(0, 140),
          matchMode: 'puffer',
          answers,
        },
      ],
    };
    setCustomDiveConfig(quickDive);
    setCustomDiveCode(null);
    setDeckLabel(`Custom: ${quickDive.title}`);
    setShowCustomBuilder(false);
    setShowDeckDrawer(false);
    rebuildLocalMatch({
      targetMode: mode === 'live' ? 'bots' : mode,
      dive: quickDive,
      diveCode: null,
      standby: false,
    });
    if (mode === 'live') setMode('bots');
  }

  async function handleLoadDiveByCode(e: Event) {
    e.preventDefault();
    const raw = joinDiveCodeInput.trim();
    const match = raw.match(/\/(?:d|c)\/([A-Za-z0-9_-]{4,16})/i) || raw.match(/^([A-Za-z0-9_-]{4,16})$/);
    if (!match) return;
    const code = match[1].toLowerCase();
    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(code)}`);
      const data = (await res.json()) as { ok?: boolean; dive?: { config: unknown } };
      if (!data.ok || !data.dive?.config) return;
      const normalized = normalizeImportedDiveJson(data.dive.config);
      if (!normalized) return;
      setCustomDiveConfig(normalized);
      setCustomDiveCode(code);
      setDeckLabel(`Quiz /d/${code.toUpperCase()}/`);
      setShowDeckDrawer(false);
      if (mode !== 'live') {
        rebuildLocalMatch({ targetMode: mode, dive: normalized, diveCode: code, standby: mode === 'bots' });
      }
    } catch {}
  }

  function switchLocalMode(next: 'bots' | 'pass') {
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {}
    }
    setMode(next);
    setRoomCode('');
    rebuildLocalMatch({
      targetMode: next,
      standby: next === 'bots',
    });
  }

  const activeTypingText = liveTypingByPlayer[snapshot.turnPlayerId] || '';
  const needsLiveRoomHub = mode === 'live' && !roomCode;
  const waitingForJoin = mode === 'live' && Boolean(roomCode) && wsStatus === 'idle' && !tokenRef.current;
  const connectingOrFailedLive =
    mode === 'live' && Boolean(roomCode) && wsStatus !== 'idle' && snapshot.code === 'local1';

  function handleNavigateLiveCode(e: Event) {
    e.preventDefault();
    const raw = liveCodeInput.trim();
    const match =
      raw.match(/\/(?:p|c)\/([A-Za-z0-9_-]{4,16})/i) ||
      raw.replace(/\s+/g, '').match(/^([A-Za-z0-9_-]{4,16})$/);
    if (!match) {
      setLiveError('Enter a valid 6-character Puffer Party room code or /p/ link.');
      return;
    }
    window.location.href = `/p/${encodeURIComponent(match[1].toLowerCase())}/`;
  }

  return (
    <div
      ref={stageRef}
      class={`pf-stage${kbOpen ? ' is-kb-open' : ''}${kbTight ? ' is-kb-tight' : ''}`}
      data-phase={snapshot.phase}
      data-danger={snapshot.dangerStage}
      data-kb-open={kbOpen ? '1' : '0'}
      data-kb-tight={kbTight ? '1' : '0'}
    >
      <div class="pf-backdrop" aria-hidden="true" />
      <div class={`pf-danger-vignette is-${snapshot.dangerStage}`} aria-hidden="true" />

      <div class="pf-shell">
        {/* Top Mode & Controls Ribbon */}
        <div class="pf-topbar">
          <div class="pf-mode-pills" role="group" aria-label="Game Mode">
            <button
              type="button"
              class={`pf-mode-pill${mode === 'bots' ? ' is-active' : ''}`}
              onClick={() => switchLocalMode('bots')}
            >
              VS AI BOTS
            </button>
            <button
              type="button"
              class={`pf-mode-pill${mode === 'pass' ? ' is-active' : ''}`}
              onClick={() => switchLocalMode('pass')}
            >
              PASS &amp; PLAY
            </button>
            <button
              type="button"
              class={`pf-mode-pill pf-mode-live${mode === 'live' ? ' is-active' : ''}`}
              disabled={creatingRoom}
              onClick={handleHostLiveRoom}
            >
              {creatingRoom ? 'CREATING ROOM...' : mode === 'live' ? `LIVE ROOM ${roomCode.toUpperCase()}` : 'HOST LIVE ROOM'}
            </button>
          </div>

          <div class="pf-topbar-tools">
            <button
              type="button"
              class="btn-quiet ck-btn-compact pf-deck-toggle"
              aria-expanded={showDeckDrawer ? 'true' : 'false'}
              onClick={() => setShowDeckDrawer((s) => !s)}
            >
              <Icon name="sliders" size={14} /> DECK &amp; RULES
            </button>
          </div>
        </div>

        {/* Collapsible Deck / Custom Quiz / Rules Drawer */}
        {showDeckDrawer && (
          <div class="pf-drawer ck-pixel-panel" role="region" aria-label="Deck and Party Rules">
            <div class="pf-drawer-grid">
              <div class="pf-drawer-col">
                <div class="pf-drawer-title">1. PACK PLAYLIST &amp; GLOBAL FILTER</div>
                <label class="pf-check-row">
                  <input
                    type="checkbox"
                    checked={rules.globalOnly}
                    onChange={(e) => updateRule('globalOnly', (e.currentTarget as HTMLInputElement).checked)}
                  />
                  <span>Global Mode (exclude U.S.-only packs)</span>
                </label>
                <div class="pf-pack-chips">
                  {PUFFER_PACKS.filter((p) => !rules.globalOnly || p.globalFriendly).map((pack) => {
                    const selected = !customDiveConfig && selectedPackIds.includes(pack.id);
                    return (
                      <button
                        key={pack.id}
                        type="button"
                        class={`pf-pack-chip${selected ? ' is-selected' : ''}`}
                        aria-pressed={selected ? 'true' : 'false'}
                        onClick={() => togglePack(pack.id)}
                      >
                        {pack.shortLabel} ({pack.answers.length})
                      </button>
                    );
                  })}
                </div>
              </div>

              <div class="pf-drawer-col">
                <div class="pf-drawer-title">2. FUSE, HEARTS &amp; SPELLING</div>
                <div class="pf-rule-row">
                  <span>Hearts:</span>
                  {([1, 2, 3] as const).map((h) => (
                    <button
                      key={h}
                      type="button"
                      class={`pf-mini-chip${rules.startingHearts === h ? ' is-selected' : ''}`}
                      onClick={() => updateRule('startingHearts', h)}
                    >
                      {h}♥
                    </button>
                  ))}
                </div>
                <div class="pf-rule-row">
                  <span>Fuse:</span>
                  {(['chill', 'standard', 'chaos'] as FuseSpeedPreset[]).map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      class={`pf-mini-chip${rules.fuseSpeed === spd ? ' is-selected' : ''}`}
                      onClick={() => updateRule('fuseSpeed', spd)}
                    >
                      {spd.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div class="pf-rule-row">
                  <span>Sudden Death:</span>
                  {([0, 120, 180] as const).map((sd) => (
                    <button
                      key={sd}
                      type="button"
                      class={`pf-mini-chip${rules.suddenDeathSec === sd ? ' is-selected' : ''}`}
                      onClick={() => updateRule('suddenDeathSec', sd)}
                    >
                      {sd === 0 ? 'OFF' : `${sd / 60}M`}
                    </button>
                  ))}
                </div>
                <label class="pf-check-row">
                  <input
                    type="checkbox"
                    checked={rules.strictSpelling}
                    onChange={(e) => updateRule('strictSpelling', (e.currentTarget as HTMLInputElement).checked)}
                  />
                  <span>Strict Spelling (no fuzzy autocorrect)</span>
                </label>
              </div>
            </div>

            <div class="pf-drawer-custom-bar">
              {mode === 'pass' && (
                <div class="pf-inline-form">
                  <label for={`${uid}-pass-names`} class="pf-inline-lbl">
                    Pass Players (comma-separated):
                  </label>
                  <input
                    id={`${uid}-pass-names`}
                    type="text"
                    value={passNamesText}
                    onInput={(e) => setPassNamesText((e.currentTarget as HTMLInputElement).value)}
                    class="ck-pixel-input pf-compact-input"
                  />
                  <button
                    type="button"
                    class="btn-cyan ck-btn-compact"
                    onClick={() => rebuildLocalMatch({ targetMode: 'pass', passNamesCsv: passNamesText })}
                  >
                    APPLY PLAYERS
                  </button>
                </div>
              )}

              <form class="pf-inline-form" onSubmit={handleLoadDiveByCode}>
                <label for={`${uid}-load-dive`} class="pf-inline-lbl">
                  Pull /d/ Quiz Code:
                </label>
                <input
                  id={`${uid}-load-dive`}
                  type="text"
                  value={joinDiveCodeInput}
                  onInput={(e) => setJoinDiveCodeInput((e.currentTarget as HTMLInputElement).value)}
                  placeholder="e.g. d7pu3f"
                  class="ck-pixel-input pf-compact-input"
                />
                <button type="submit" class="btn-cyan ck-btn-compact">
                  LOAD QUIZ DECK
                </button>
                <button
                  type="button"
                  class="btn-quiet ck-btn-compact"
                  onClick={() => setShowCustomBuilder((v) => !v)}
                >
                  {showCustomBuilder ? 'HIDE QUICK CUSTOM' : '+ QUICK CUSTOM TOPIC'}
                </button>
              </form>

              {showCustomBuilder && (
                <form class="pf-quick-custom-form" onSubmit={applyQuickCustomPrompt}>
                  <input
                    type="text"
                    value={customPromptInput}
                    onInput={(e) => setCustomPromptInput((e.currentTarget as HTMLInputElement).value)}
                    placeholder="Custom prompt question..."
                    class="ck-pixel-input"
                  />
                  <textarea
                    rows={4}
                    value={customAnswersInput}
                    onInput={(e) => setCustomAnswersInput((e.currentTarget as HTMLTextAreaElement).value)}
                    placeholder="One answer per line: Answer, tier"
                    class="ck-bulk-textarea"
                  />
                  <button type="submit" class="btn-descend ck-btn-compact">
                    PLAY CUSTOM TOPIC NOW →
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {/* Bare /p/ Entry Hub OR Wait-to-Join / Connecting Card on /p/:code/ */}
        {needsLiveRoomHub ? (
          <div class="pf-join-card ck-pixel-panel">
            <span class="ck-section-kicker">LIVE MULTIPLAYER ARENA · 2–8 PLAYERS</span>
            <h2 class="pf-join-title">Host or Join a Private Puffer Party Room</h2>
            <p class="pf-join-meta">
              Paste a 6-character room code or <code>/p/</code> link from Discord or iMessage, or launch a fresh live
              room in one tap.
            </p>
            <form class="pf-join-form" onSubmit={handleNavigateLiveCode}>
              <label for={`${uid}-live-code`} class="visually-hidden">
                6-character room code or /p/ link
              </label>
              <input
                id={`${uid}-live-code`}
                type="text"
                maxLength={64}
                value={liveCodeInput}
                onInput={(e) => {
                  setLiveError('');
                  setLiveCodeInput((e.currentTarget as HTMLInputElement).value);
                }}
                placeholder="Room code or /p/ link (e.g. k7m9p2)"
                class="ck-pixel-input"
              />
              <button type="submit" class="btn-cyan">
                JOIN BY CODE →
              </button>
            </form>
            <div class="pf-lobby-footer">
              <button
                type="button"
                class="btn-descend"
                disabled={creatingRoom}
                onClick={handleHostLiveRoom}
              >
                {creatingRoom ? 'CREATING ROOM...' : 'CREATE NEW PRIVATE ROOM →'}
              </button>
              <button type="button" class="btn-quiet" onClick={() => switchLocalMode('bots')}>
                Or play vs AI Bots
              </button>
            </div>
            {liveError && <p class="ck-error-msg">{liveError}</p>}
          </div>
        ) : connectingOrFailedLive ? (
          <div class="pf-join-card ck-pixel-panel">
            <span class="ck-section-kicker">LIVE PUFFER PARTY · ROOM {roomCode.toUpperCase()}</span>
            <h2 class="pf-join-title">
              {wsStatus === 'connecting' ? 'Connecting to Live Room...' : 'Unable to Reconnect to Room'}
            </h2>
            <p class="pf-join-meta">
              {wsStatus === 'connecting'
                ? 'Syncing player seats, hearts, and hidden fuse via Cloudflare edge WebSockets...'
                : liveError || 'This room may have expired after 10 minutes of inactivity.'}
            </p>
            {wsStatus !== 'connecting' && (
              <div class="pf-lobby-footer">
                <button type="button" class="btn-descend" disabled={creatingRoom} onClick={handleHostLiveRoom}>
                  {creatingRoom ? 'CREATING ROOM...' : 'HOST NEW LIVE ROOM →'}
                </button>
                <button type="button" class="btn-quiet" onClick={() => switchLocalMode('bots')}>
                  Play vs AI Bots
                </button>
              </div>
            )}
          </div>
        ) : waitingForJoin ? (
          <div class="pf-join-card ck-pixel-panel">
            <span class="ck-section-kicker">LIVE PUFFER PARTY INVITE · ROOM {roomCode.toUpperCase()}</span>
            <h2 class="pf-join-title">{liveMeta?.title || 'Join Private Puffer Party'}</h2>
            <p class="pf-join-meta">
              Hosted by <strong>{liveMeta?.hostName || 'Host'}</strong> ·{' '}
              {liveMeta?.exists
                ? `${(liveMeta.humanCount || 0) + (liveMeta.botCount || 0)}/8 seats active`
                : 'Live multiplayer room'}
            </p>
            <form class="pf-join-form" onSubmit={handleJoinExistingLiveRoom}>
              <label for={`${uid}-join-name`} class="visually-hidden">
                Your Party Nickname
              </label>
              <input
                id={`${uid}-join-name`}
                type="text"
                maxLength={18}
                value={joinName}
                onInput={(e) => setJoinName((e.currentTarget as HTMLInputElement).value)}
                placeholder="Your nickname..."
                class="ck-pixel-input"
              />
              <button type="submit" class="btn-descend">
                JOIN LIVE ROOM →
              </button>
            </form>
            {liveError && <p class="ck-error-msg">{liveError}</p>}
            <button type="button" class="ck-text-btn" onClick={() => switchLocalMode('bots')}>
              Or play solo vs AI Bots instantly →
            </button>
          </div>
        ) : mode === 'live' && snapshot.phase === 'lobby' ? (
          /* Multiplayer Lobby View on /p/:code/ */
          <div class="pf-lobby-panel ck-pixel-panel">
            <div class="pf-lobby-head">
              <div>
                <span class="ck-section-kicker">
                  PRIVATE DO ROOM · CODE {snapshot.code.toUpperCase()} · {wsStatus === 'open' ? 'LIVE CONNECTED' : wsStatus.toUpperCase()}
                </span>
                <h2 class="pf-join-title">{snapshot.title}</h2>
              </div>
              <div class="pf-invite-actions">
                <button
                  type="button"
                  class="btn-cyan ck-btn-compact"
                  data-copied={inviteCopied ? '' : undefined}
                  onClick={handleCopyInvite}
                >
                  {inviteCopied ? 'INVITE COPIED ✓' : 'COPY INVITE LINK'}
                </button>
              </div>
            </div>
            {inviteCopyStatus && <p class="ck-copy-tip-inline" role="status">{inviteCopyStatus}</p>}
            {liveError && <p class="ck-error-msg">{liveError}</p>}

            <div class="pf-seat-ring">
              {snapshot.players.map((p) => (
                <div
                  key={p.id}
                  class={`pf-seat-card${p.id === myPlayerId ? ' is-me' : ''}${!p.connected ? ' is-dc' : ''}`}
                >
                  <div class="pf-seat-top">
                    <strong>{p.name}</strong>
                    {p.id === snapshot.hostId && <span class="pf-badge pf-badge-host">HOST</span>}
                    {p.isBot && <span class="pf-badge pf-badge-bot">{(p.botStyle || 'varsity').toUpperCase()}</span>}
                    {!p.connected && <span class="pf-badge pf-badge-dc">OFFLINE</span>}
                  </div>
                  <div class="pf-seat-hearts">
                    {'♥'.repeat(p.hearts)} · {rules.fuseSpeed.toUpperCase()}
                  </div>
                  {isHost && p.id !== myPlayerId && (
                    <button
                      type="button"
                      class="pf-seat-kick"
                      onClick={() => sendHostAction(p.isBot ? 'remove_bot' : 'kick_player', p.isBot ? { botId: p.id } : { targetId: p.id })}
                    >
                      REMOVE
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div class="pf-lobby-footer">
              {isHost ? (
                <>
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    disabled={snapshot.players.length >= 8}
                    onClick={() => sendHostAction('add_bot')}
                  >
                    + ADD AI BOT
                  </button>
                  <button
                    type="button"
                    class="btn-descend"
                    onClick={() => sendHostAction('start_match')}
                  >
                    START PUFFER PARTY ({snapshot.players.length} PLAYERS) →
                  </button>
                </>
              ) : (
                <p class="pf-wait-copy">Waiting for host to start the match... Share the invite link with up to 8 players!</p>
              )}
            </div>
          </div>
        ) : snapshot.phase === 'finished' ? (
          /* Post-Match Victory & Social Card Podium */
          <div class="pf-podium ck-pixel-panel">
            <div class="pf-podium-banner">
              <span class="ck-section-kicker">
                {snapshot.customDiveCode ? `CUSTOM DECK /D/${snapshot.customDiveCode.toUpperCase()}/` : 'PUFFER PARTY RECAP'}
              </span>
              <h2>
                👑 {snapshot.summary?.winnerName || 'Survivor'} Outlasted the Puffer!
              </h2>
              <p>
                {snapshot.summary?.longestRally || snapshot.longestRally} longest pass streak ·{' '}
                {snapshot.summary?.totalWordsPlayed || snapshot.totalWordsPlayed} words cleared ·{' '}
                {snapshot.summary?.durationSec || 0}s battle
              </p>
            </div>

            <div class="pf-podium-stats">
              <div class="pf-stat-box is-boom">
                <span>💥 BIGGEST CASUALTY</span>
                <strong>{snapshot.summary?.biggestCasualtyName || 'Player'}</strong>
                <small>{snapshot.summary?.biggestCasualtyHits || 0} puffer explosions</small>
              </div>
              <div class="pf-stat-box is-clutch">
                <span>🟨 COLDEST CLUTCH ANSWER</span>
                <strong>
                  {snapshot.customDiveCode
                    ? TIER_META[snapshot.summary?.clutchTier || 'schooler'].label
                    : snapshot.summary?.clutchWord || '—'}
                </strong>
                <small>by {snapshot.summary?.clutchPlayerName || 'Player'}</small>
              </div>
            </div>

            <div class="pf-podium-actions">
              {(!mode || mode !== 'live' || isHost) && (
                <button type="button" class="btn-descend" onClick={handleRematch}>
                  PLAY REMATCH ⟲
                </button>
              )}
              <button type="button" class="btn-cyan" onClick={handleSave916Card}>
                SAVE 9:16 PARTY CARD
              </button>
              {mode !== 'live' ? (
                <button type="button" class="btn-quiet" onClick={handleHostLiveRoom}>
                  HOST LIVE ROOM →
                </button>
              ) : (
                <button type="button" class="btn-quiet" onClick={handleCopyInvite}>
                  {inviteCopied ? 'COPIED ✓' : 'COPY ROOM INVITE'}
                </button>
              )}
              <a
                href={customDiveCode ? `/?edit=${encodeURIComponent(customDiveCode)}#studio-workbench` : '/#studio-workbench'}
                class="btn-quiet"
              >
                CUSTOMIZE IN MAKER →
              </a>
            </div>
            {cardStatus && (
              <p class="ck-copy-tip-inline" role="status" data-card-ready={cardPreviewUrl ? '1' : '0'}>
                {cardStatus}
              </p>
            )}
          </div>
        ) : (
          /* Active Hot-Potato Arena (Turn / Countdown / Exploding) */
          <div class="pf-arena">
            {/* Compact Seat Ring */}
            <div class="pf-seat-strip" role="list" aria-label="Players in match">
              {snapshot.players.map((p) => {
                const isTurn = p.id === snapshot.turnPlayerId && p.alive && snapshot.phase === 'turn';
                const typing = liveTypingByPlayer[p.id] || '';
                return (
                  <div
                    key={p.id}
                    role="listitem"
                    class={`pf-player-pill${isTurn ? ' is-turn' : ''}${!p.alive ? ' is-out' : ''}${p.id === myPlayerId && mode !== 'pass' ? ' is-self' : ''}`}
                  >
                    <div class="pf-pill-row">
                      <span class="pf-pill-name">{p.name}</span>
                      <span class="pf-pill-hearts" aria-label={`${p.hearts} hearts`}>
                        {p.alive ? '♥'.repeat(p.hearts) + '♡'.repeat(Math.max(0, rules.startingHearts - p.hearts)) : '💀'}
                      </span>
                    </div>
                    <div class="pf-charge-track" title={`Extra-Heart Meter: ${p.heartCharge}%`}>
                      <div class="pf-charge-fill" style={{ width: `${Math.min(100, p.heartCharge)}%` }} />
                    </div>
                    {isTurn && typing && (
                      <div class="pf-live-bubble">
                        {typing}
                        <span class="pf-cursor">_</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Active Prompt Card + Center Pufferfish */}
            <div class="pf-center-stage">
              <div class="pf-prompt-banner">
                <div class="pf-prompt-meta">
                  <span>{snapshot.currentPrompt.badge}</span>
                  <span>
                    RALLY {snapshot.rallyCount} · {snapshot.currentPrompt.remainingAnswers} LEFT
                    {snapshot.suddenDeathActive ? ' · ⚡ SUDDEN DEATH' : ''}
                  </span>
                </div>
                <h2 class="pf-prompt-heading">{snapshot.currentPrompt.prompt}</h2>
                {passRevealBanner && <div class="pf-pass-handoff">{passRevealBanner}</div>}
              </div>

              <div class="pf-puffer-center">
                {snapshot.phase === 'countdown' ? (
                  <div class="pf-countdown-badge">GET READY! 🐡</div>
                ) : (
                  <PufferMascot
                    stage={snapshot.dangerStage}
                    size={kbOpen ? 68 : 114}
                    suddenDeath={snapshot.suddenDeathActive}
                    isTyping={Boolean(guessText || activeTypingText)}
                  />
                )}

                <div class={`pf-turn-callout is-${snapshot.dangerStage}`}>
                  {snapshot.phase === 'exploding' && snapshot.lastExplosion ? (
                    <span>
                      💥 BOOM on <strong>{snapshot.lastExplosion.victimName}</strong>! (
                      {snapshot.lastExplosion.heartsRemaining}♥ left)
                    </span>
                  ) : warmStandby && mode === 'bots' ? (
                    <span>🎯 YOUR TURN — Type any answer &amp; press Enter to ignite the puffer!</span>
                  ) : isMyTurn ? (
                    <span>
                      🔥 <strong>YOUR TURN ({activePlayer?.name})</strong> — Answer fast before it blows!
                    </span>
                  ) : (
                    <span>
                      ⏳ <strong>{activePlayer?.name || 'Player'}</strong> is on the fuse
                      {activeTypingText ? `: “${activeTypingText}_”` : '...'}
                    </span>
                  )}
                </div>

                {/* Missed Gems & Quick Taunts */}
                {snapshot.phase === 'exploding' && snapshot.lastExplosion?.missedGems?.length ? (
                  <div class="pf-missed-gems">
                    Rare picks you could’ve used:{' '}
                    {snapshot.lastExplosion.missedGems.map((g) => (
                      <span key={g.text} class="pf-gem-pill" style={{ borderColor: TIER_META[g.tier].color, color: TIER_META[g.tier].color }}>
                        {g.text}
                      </span>
                    ))}
                  </div>
                ) : null}

                {floatingTaunt && (
                  <div class="pf-taunt-toast" key={floatingTaunt.seq}>
                    {floatingTaunt.playerName}: <strong>{floatingTaunt.text}</strong>
                  </div>
                )}
              </div>

              {/* Host Override / Dispute Pill */}
              {snapshot.pendingDispute && snapshot.phase === 'turn' && (
                <div class="pf-dispute-bar">
                  <span>
                    Unlisted guess: <strong>“{snapshot.pendingDispute.rawWord}”</strong>
                  </span>
                  <button type="button" class="pf-override-btn" onClick={handleOverrideDispute}>
                    {isHost || mode !== 'live'
                      ? `ACCEPT “${snapshot.pendingDispute.rawWord}” ANYWAY ✓`
                      : `VOTE ACCEPT (${snapshot.pendingDispute.votes.length}) ✓`}
                  </button>
                </div>
              )}

              {/* Recent Cleared Words & Tier Feed */}
              {!kbOpen && snapshot.recentWords.length > 0 && (
                <div class="pf-recent-strip" aria-label="Recently played words">
                  {snapshot.recentWords.slice(-5).map((w) => (
                    <span key={w.seq} class="pf-word-pill" style={{ borderColor: TIER_META[w.tier].border }}>
                      <TierSprite tier={w.tier} size={14} />
                      <strong>{w.word}</strong>
                      <small>{w.playerName}</small>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Answer Input Dock */}
            <div class="pf-dock">
              {feedback.text && (
                <div class={`pf-feedback is-${feedback.kind}`} role="status">
                  {feedback.text}
                </div>
              )}

              <form class="pf-input-form" onSubmit={handleSubmitGuess}>
                <label for={`${uid}-guess`} class="visually-hidden">
                  Type an answer for Puffer Party
                </label>
                <input
                  ref={inputRef}
                  id={`${uid}-guess`}
                  name="pufferGuess"
                  type="text"
                  value={guessText}
                  disabled={snapshot.phase !== 'turn' || !isMyTurn}
                  onFocus={() => {
                    inputFocusedRef.current = true;
                    syncKbRef.current?.();
                    window.setTimeout(() => syncKbRef.current?.(), 60);
                  }}
                  onBlur={() => {
                    inputFocusedRef.current = false;
                    window.setTimeout(() => syncKbRef.current?.(), 60);
                  }}
                  onInput={(e) => handleGuessInput((e.currentTarget as HTMLInputElement).value)}
                  placeholder={
                    isMyTurn
                      ? warmStandby
                        ? 'Type a word to start...'
                        : 'Type word & hit Enter...'
                      : `Wait for ${activePlayer?.name || 'next'}...`
                  }
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck={false}
                  enterkeyhint="send"
                  class="pf-guess-input"
                />
                <button
                  type="submit"
                  class="btn-descend pf-pass-btn"
                  disabled={snapshot.phase !== 'turn' || !isMyTurn}
                >
                  PASS 🐡
                </button>
              </form>

              {mode === 'live' && !kbOpen && (
                <div class="pf-taunt-row">
                  {QUICK_TAUNTS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      class="pf-taunt-chip"
                      onClick={() => {
                        if (wsRef.current?.readyState === WebSocket.OPEN) {
                          wsRef.current.send(JSON.stringify({ type: 'taunt', text: t }));
                        }
                      }}
                    >
                      {t}
                    </button>
                  ))}
                  {isHost && (
                    <button
                      type="button"
                      class="pf-taunt-chip pf-copy-chip"
                      onClick={handleCopyInvite}
                    >
                      {inviteCopied ? 'LINK COPIED ✓' : `INVITE /P/${roomCode.toUpperCase()}`}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
