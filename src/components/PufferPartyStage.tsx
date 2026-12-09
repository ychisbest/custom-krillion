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
import { copyTextSafe, formatVoiceOverSafeStatus, getOwnedDives, saveOwnedDive } from '../lib/clipboard.ts';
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
  type CustomJudgeMode,
  type FuseSpeedPreset,
  type PublicPufferSnapshot,
  type PufferGameStyle,
  type PufferPlayer,
  type PufferRoomPhase,
  type PufferRoomState,
  type PufferRules,
} from '../lib/pufferEngine.ts';
import { TIER_META, type DiveConfig, type OwnedDiveRecord, type RarityTier } from '../lib/types.ts';
import { Icon } from './Icons.tsx';
import { PufferMascot, TierSprite } from './PixelSprites.tsx';

type LocalOrLiveMode = 'bots' | 'pass' | 'live';

interface Props {
  initialMode?: LocalOrLiveMode;
  initialPackIds?: string[];
  initialFuseSpeed?: FuseSpeedPreset;
  classroomPreset?: boolean;
}

interface CustomRoundDraft {
  id: string;
  prompt: string;
  openJudge: boolean;
  answersText: string;
}

const LAST_PLAYER_NAME_KEY = 'ck_last_player_name';
const PUFFER_TOKEN_PREFIX = 'ck_puffer_tok_';
const PENDING_PUFFER_DIVE_KEY = 'ck_pending_puffer_dive';

const BUDDY_TIERS: RarityTier[] = ['krillion', 'schooler', 'rare', 'deep_cut', 'too_clever', 'plankton'];
const ARENA_BUBBLES = [
  { left: '8%', dur: '8.5s', delay: '0s' },
  { left: '19%', dur: '10.2s', delay: '2.1s' },
  { left: '34%', dur: '7.8s', delay: '4.4s' },
  { left: '66%', dur: '9.4s', delay: '1.3s' },
  { left: '81%', dur: '8.2s', delay: '3.6s' },
  { left: '92%', dur: '10.8s', delay: '0.8s' },
];

function getBuddyTier(playerId: string, isBot: boolean): RarityTier {
  let hash = isBot ? 3 : 0;
  for (let i = 0; i < playerId.length; i++) {
    hash = (hash * 31 + playerId.charCodeAt(i)) | 0;
  }
  return BUDDY_TIERS[Math.abs(hash) % BUDDY_TIERS.length];
}

const STARTER_CUSTOM_ROUNDS: CustomRoundDraft[] = [
  {
    id: 'round-1',
    prompt: 'Name an inside joke or favorite group hangout spot',
    openJudge: false,
    answersText:
      'Pizza, plankton\nLate Night Tacos, schooler\nRooftop Diner, rare\nHidden Pier | krillion | Where we watched the meteor shower',
  },
  {
    id: 'round-2',
    prompt: 'Something someone in our group says every week (Open Party Topic)',
    openJudge: true,
    answersText: '',
  },
];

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

function draftsToDiveConfig(title: string, drafts: CustomRoundDraft[]): DiveConfig | null {
  const prompts = drafts
    .map((d, idx) => {
      const cleanPrompt = d.prompt.trim().slice(0, 120);
      if (!cleanPrompt) return null;
      const answers = d.openJudge ? [] : parseBulkAnswers(d.answersText).slice(0, 150);
      const isOpen = d.openJudge || answers.length === 0;
      return {
        id: d.id || `round-${idx + 1}`,
        prompt: cleanPrompt,
        matchMode: 'puffer' as const,
        ...(isOpen ? { openJudge: true } : {}),
        answers,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (prompts.length === 0) return null;
  return {
    title: sanitizePufferName(title || prompts[0].prompt, 'Custom Krillion Deck', 60),
    timerSeconds: 25,
    defaultMatchMode: 'smart',
    prompts,
  };
}

function diveConfigToDrafts(dive: DiveConfig): CustomRoundDraft[] {
  return dive.prompts.slice(0, 20).map((pr, idx) => ({
    id: pr.id || `round-${idx + 1}`,
    prompt: pr.prompt,
    openJudge: Boolean(pr.openJudge) || pr.answers.length === 0,
    answersText: pr.answers
      .map((a) => {
        const parts = [a.text, a.tier];
        if (a.note) parts.push(a.note);
        if (a.aliases?.length) parts.push(a.aliases.join(';'));
        return parts.join(' | ');
      })
      .join('\n'),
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

  // Live multiplayer DO WebSocket state (start roomCode empty so SSR /p/ shell hydrates cleanly before switching to /p/:code/)
  const [roomCode, setRoomCode] = useState<string>('');
  const [liveMeta, setLiveMeta] = useState<PufferInitialMeta | null>(() =>
    typeof window !== 'undefined' ? window.__INITIAL_PUFFER_META__ || null : null
  );
  const [myPlayerId, setMyPlayerId] = useState<string>('p1');
  const [joinName, setJoinName] = useState<string>('You');
  const [passNamesText, setPassNamesText] = useState<string>('Player 1, Player 2, Player 3');
  const [wsStatus, setWsStatus] = useState<'idle' | 'connecting' | 'open' | 'closed' | 'error'>('idle');
  const [liveError, setLiveError] = useState<string>('');
  const [creatingRoom, setCreatingRoom] = useState<boolean>(false);
  const [isMatchmaking, setIsMatchmaking] = useState<boolean>(false);
  const [matchmakeNote, setMatchmakeNote] = useState<string>('');
  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<string>('');
  const lastTypingSentMsRef = useRef<number>(0);

  // Arena & Blitz HUD interaction UI state
  const [guessText, setGuessText] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'idle' | 'hit' | 'dup' | 'miss' | 'boom' | 'heart'; text: string }>({
    kind: 'idle',
    text: '',
  });
  const [noteToast, setNoteToast] = useState<{ word: string; note: string; seq: number } | null>(null);
  const [liveTypingByPlayer, setLiveTypingByPlayer] = useState<Record<string, string>>({});
  const [floatingTaunt, setFloatingTaunt] = useState<{ playerName: string; text: string; seq: number } | null>(null);
  const [passRevealBanner, setPassRevealBanner] = useState<string>('');
  const [blindWaveHits, setBlindWaveHits] = useState<{ waveSeq: number; words: string[] }>({
    waveSeq: 0,
    words: [],
  });
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const [hitAnimSeq, setHitAnimSeq] = useState<number>(0);
  const [floatingPop, setFloatingPop] = useState<{ text: string; seq: number } | null>(null);
  const [stageShake, setStageShake] = useState<boolean>(false);
  const [rejectJolt, setRejectJolt] = useState<boolean>(false);
  const [catBannerAnim, setCatBannerAnim] = useState<boolean>(false);
  const [heartPopIds, setHeartPopIds] = useState<Record<string, number>>({});
  const prevHeartsRef = useRef<Record<string, number>>({});
  const prevPromptIdRef = useRef<string>(snapshot.currentPrompt.id);

  // Multi-Round Custom Deck Studio & Crowd Prompts
  const [showDeckDrawer, setShowDeckDrawer] = useState<boolean>(false);
  const [showCustomBuilder, setShowCustomBuilder] = useState<boolean>(false);
  const [ownedDives, setOwnedDives] = useState<OwnedDiveRecord[]>([]);
  const [customDeckTitle, setCustomDeckTitle] = useState<string>('Our Custom Party Deck');
  const [customRounds, setCustomRounds] = useState<CustomRoundDraft[]>(STARTER_CUSTOM_ROUNDS);
  const [savingPermanentDive, setSavingPermanentDive] = useState<boolean>(false);
  const [customStatusMsg, setCustomStatusMsg] = useState<string>('');
  const [joinDiveCodeInput, setJoinDiveCodeInput] = useState<string>('');
  const [liveCodeInput, setLiveCodeInput] = useState<string>('');

  // Guest Crowd Prompt Form (Lobby / Finished)
  const [showCrowdForm, setShowCrowdForm] = useState<boolean>(false);
  const [crowdPromptText, setCrowdPromptText] = useState<string>('');
  const [crowdAnswersText, setCrowdAnswersText] = useState<string>('');
  const [crowdOpenJudge, setCrowdOpenJudge] = useState<boolean>(true);

  const [inviteCopied, setInviteCopied] = useState<boolean>(false);
  const [inviteCopyStatus, setInviteCopyStatus] = useState<string>('');
  const [cardPreviewUrl, setCardPreviewUrl] = useState<string>('');
  const [cardStatus, setCardStatus] = useState<string>('');

  // Mobile keyboard & visualViewport resilience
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

  function triggerHitVisuals(label: string) {
    const seq = Date.now() + Math.floor(Math.random() * 100);
    setHitAnimSeq(seq);
    setFloatingPop({ text: label, seq });
    window.setTimeout(() => {
      setHitAnimSeq((cur) => (cur === seq ? 0 : cur));
    }, 540);
    window.setTimeout(() => {
      setFloatingPop((cur) => (cur?.seq === seq ? null : cur));
    }, 1150);
  }

  function triggerRejectJolt() {
    setRejectJolt(true);
    window.setTimeout(() => setRejectJolt(false), 360);
  }

  function triggerStageShake() {
    setStageShake(true);
    window.setTimeout(() => setStageShake(false), 500);
  }

  function resolveActivePacks(
    nextPackIds = selectedPackIds,
    nextRules = rules,
    nextDive = customDiveConfig,
    nextDiveCode = customDiveCode
  ): PufferCategoryPack[] {
    if (nextDive) {
      return diveConfigToPufferPacks(nextDive, nextDiveCode || undefined, true);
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
      isCustomDeck: Boolean(nextDive),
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
    setBlindWaveHits({ waveSeq: 0, words: [] });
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
          prevPhaseRef.current = snap.phase;
        }
        trackEvent('puffer_room_join', { mode: 'live', room_code: code });
        return;
      }

      if (msg.type === 'snapshot' && msg.snapshot) {
        const snap = msg.snapshot as PublicPufferSnapshot;
        const wasPhase = prevPhaseRef.current;
        setSnapshot(snap);
        setRules(snap.rules);
        if (snap.phase === 'turn' && wasPhase !== 'turn') {
          setLiveTypingByPlayer({});
          setGuessText('');
          setBlindWaveHits({ waveSeq: snap.turnSeq, words: [] });
          setFeedback({ kind: 'idle', text: '' });
        }
        if (snap.phase === 'finished' && wasPhase !== 'finished') {
          trackEvent('puffer_finish', {
            mode: 'live',
            style: snap.rules.gameStyle,
            words: snap.totalWordsPlayed,
            longest_rally: snap.longestRally,
          });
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

      if (msg.type === 'crowd_prompt') {
        setFeedback({
          kind: 'hit',
          text: `${String(msg.byPlayerName || 'Guest')} tossed round: “${String(msg.prompt || '')}”`,
        });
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
            overdrive?: boolean;
            note?: string;
            chargeAdded: number;
            waveSeq?: number;
          };
          setLiveTypingByPlayer({});
          abyssalAudio.playPufferPass(item.tier, Boolean(item.gainedHeart));
          if (msg.blindLocked) {
            setBlindWaveHits((prev) => ({
              waveSeq: item.waveSeq || prev.waveSeq,
              words: [...prev.words, item.word],
            }));
          }
          if (item.note) {
            const toastSeq = Date.now();
            setNoteToast({ word: item.word, note: item.note, seq: toastSeq });
            window.setTimeout(() => {
              setNoteToast((prev) => (prev?.seq === toastSeq ? null : prev));
            }, 3800);
          }
          const suffix = item.gainedHeart ? ' · +1 HEART!' : item.overdrive ? ' · ⚡ OVERDRIVE' : '';
          triggerHitVisuals(
            item.gainedHeart ? '+1 HEART! ♥' : `+${item.chargeAdded}% ${TIER_META[item.tier].shortLabel.toUpperCase()}`
          );
          setFeedback({
            kind: item.gainedHeart ? 'heart' : 'hit',
            text: msg.squadClear
              ? `🎉 PERFECT SQUAD CLEAR! ${item.playerName} played "${item.word}"`
              : `${item.playerName}: "${item.word}" (${TIER_META[item.tier].shortLabel} · +${item.chargeAdded}%${suffix})`,
          });
        } else if (kind === 'locked') {
          const tier = (msg.tier as RarityTier) || 'schooler';
          abyssalAudio.playHit(tier);
          triggerHitVisuals(`🔒 ${TIER_META[tier].shortLabel.toUpperCase()}`);
          setFeedback({
            kind: msg.gainedHeart ? 'heart' : 'hit',
            text: `🔒 ${String(msg.playerName || 'Player')} locked an answer! (${TIER_META[tier].shortLabel})`,
          });
        } else if (kind === 'duplicate') {
          abyssalAudio.playPufferDuplicate();
          triggerRejectJolt();
          setFeedback({
            kind: 'dup',
            text: `ALREADY TAKEN — "${String(msg.word || '')}" was already played!`,
          });
        } else if (kind === 'miss') {
          abyssalAudio.playNoEcho();
          triggerRejectJolt();
          setFeedback({
            kind: 'miss',
            text: msg.disputeAdded
              ? `NO ECHO — "${String(msg.word || '')}" flagged for host/room accept`
              : `NO ECHO — "${String(msg.word || '')}" not in pack`,
          });
        }
        return;
      }

      if (msg.type === 'override_event') {
        if (msg.accepted && msg.item) {
          const item = msg.item as { word: string; playerName: string };
          abyssalAudio.playPufferPass('schooler', false);
          triggerHitVisuals('ACCEPTED! ✓');
          setFeedback({
            kind: 'hit',
            text: msg.retroactiveSave
              ? `RESCUED! "${item.word}" refunded -1♥!`
              : `ACCEPTED BY ROOM: "${item.word}" locked in!`,
          });
        } else if (msg.voted) {
          setFeedback({
            kind: 'idle',
            text: `Vote recorded (${msg.voteCount}/${msg.neededVotes} needed to accept)`,
          });
        }
        return;
      }

      if (msg.type === 'veto_event') {
        abyssalAudio.playNoEcho();
        triggerRejectJolt();
        setFeedback({ kind: 'miss', text: 'Host vetoed that answer from the round.' });
        return;
      }

      if (msg.type === 'explosion') {
        abyssalAudio.playPufferExplode();
        triggerStageShake();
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

  async function handleQuickMatch(
    scope: 'public' | 'dive' = 'public',
    targetStyle: PufferGameStyle = rules.gameStyle || 'blitz',
    diveCodeOverride?: string,
    nameOverride?: string
  ) {
    if (isMatchmaking || creatingRoom) return;
    setIsMatchmaking(true);
    setLiveError('');
    try {
      const cleanName = sanitizePufferName(nameOverride || joinName || 'Diver', 'Diver');
      savePlayerName(cleanName);
      const diveTarget = scope === 'dive' ? diveCodeOverride || customDiveCode || undefined : undefined;
      const res = await fetch('/api/puffer/matchmake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope,
          gameStyle: targetStyle,
          diveCode: diveTarget,
          globalOnly: rules.globalOnly,
          playerName: cleanName,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        sessionToken?: string;
        roomUrl?: string;
        roomNumber?: number;
        error?: string;
      };
      if (!data.ok || !data.code || !data.sessionToken) {
        setLiveError(data.error || 'Matchmaking unavailable right now.');
        return;
      }
      trackEvent('puffer_matchmake', { scope, style: targetStyle, room_num: data.roomNumber || 1 });
      if (data.roomNumber && data.roomNumber > 1) {
        setMatchmakeNote(`Assigned to overflow Arena #${data.roomNumber}!`);
      }
      try {
        window.sessionStorage.setItem(`${PUFFER_TOKEN_PREFIX}${data.code}`, data.sessionToken);
      } catch {}
      const targetUrl = data.roomUrl || `/p/${encodeURIComponent(data.code)}/`;
      if (window.location.pathname === targetUrl) {
        setRoomCode(data.code);
        setMode('live');
        connectWebSocket(data.code, data.sessionToken, cleanName);
      } else {
        window.location.href = targetUrl;
      }
    } catch {
      setLiveError('Network error finding an online match.');
    } finally {
      setIsMatchmaking(false);
    }
  }

  async function handleHostLiveRoom(opts?: {
    diveCodeOverride?: string;
    customDeckOverride?: DiveConfig;
    gameStyleOverride?: PufferGameStyle;
    hostNameOverride?: string;
  }) {
    if (creatingRoom || isMatchmaking) return;
    setCreatingRoom(true);
    setLiveError('');
    try {
      const cleanName = sanitizePufferName(opts?.hostNameOverride || joinName || 'Host', 'Host');
      savePlayerName(cleanName);
      const effectiveDiveCode = opts?.diveCodeOverride ?? customDiveCode;
      const effectiveDeck = opts?.customDeckOverride ?? customDiveConfig;
      const nextRules = opts?.gameStyleOverride
        ? sanitizePufferRules({
            ...rules,
            gameStyle: opts.gameStyleOverride,
            maxPlayers: opts.gameStyleOverride === 'blitz' && effectiveDeck ? 24 : rules.maxPlayers,
          })
        : rules;

      const res = await fetch('/api/puffer/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostName: cleanName,
          title: effectiveDeck?.title || deckLabel,
          diveCode: effectiveDiveCode || undefined,
          customDeck: effectiveDeck && !effectiveDiveCode ? effectiveDeck : undefined,
          packIds: effectiveDeck ? undefined : selectedPackIds,
          rules: nextRules,
          initialBots: effectiveDeck || effectiveDiveCode ? 0 : 1,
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
      trackEvent('puffer_room_create', {
        has_custom_dive: Boolean(effectiveDiveCode || effectiveDeck),
        style: nextRules.gameStyle,
      });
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

  // Initial hydrate: AdSense guard, saved dives, deep-link queries, or live /p/:code/ reconnect
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);

    // Client-side AdSense safety belt: never render custom /d/ UGC on AdSense-enabled /puffer-party*
    if (window.location.pathname.startsWith('/puffer-party') && params.has('dive')) {
      window.location.replace(`/p/${window.location.search}`);
      return;
    }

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

    setOwnedDives(getOwnedDives());

    const diveParam = (params.get('dive') || '').trim().toLowerCase();
    const packsParam = (params.get('packs') || '').trim();
    const styleParam = params.get('style') === 'classic' ? 'classic' : params.get('style') === 'blitz' ? 'blitz' : null;
    const isQuickMatchParam = params.get('quickmatch') === '1';
    const isAutoMatchParam = params.get('automatch') === '1';
    const isAutoLiveParam = params.get('autolive') === '1';
    const isBuilderParam = params.get('builder') === '1';

    if (isBuilderParam) {
      setShowDeckDrawer(true);
      setShowCustomBuilder(true);
    }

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

    if (isQuickMatchParam) {
      const targetStyle = styleParam || 'blitz';
      setRules((prev) => sanitizePufferRules({ ...prev, gameStyle: targetStyle }));
      void handleQuickMatch('public', targetStyle, undefined, saved || 'Diver');
      return () => {
        wsRef.current?.close();
      };
    }

    if (diveParam === 'session' && isAutoLiveParam) {
      try {
        const raw = window.sessionStorage.getItem(PENDING_PUFFER_DIVE_KEY);
        if (raw) {
          window.sessionStorage.removeItem(PENDING_PUFFER_DIVE_KEY);
          const normalized = normalizeImportedDiveJson(JSON.parse(raw), { allowOpenPrompts: true });
          if (normalized) {
            setCustomDiveConfig(normalized);
            setCustomDeckTitle(normalized.title);
            setCustomRounds(diveConfigToDrafts(normalized));
            void handleHostLiveRoom({
              customDeckOverride: normalized,
              gameStyleOverride: styleParam || 'blitz',
              hostNameOverride: saved || 'Host',
            });
            return;
          }
        }
      } catch {}
    }

    if (diveParam && /^[a-z0-9_-]{4,16}$/.test(diveParam)) {
      if (isAutoMatchParam) {
        const targetStyle = styleParam || 'blitz';
        void handleQuickMatch('dive', targetStyle, diveParam, saved || 'Diver');
        return;
      }
      if (isAutoLiveParam) {
        void handleHostLiveRoom({
          diveCodeOverride: diveParam,
          gameStyleOverride: styleParam || 'blitz',
          hostNameOverride: saved || 'Host',
        });
        return;
      }

      fetch(`/api/dives/${encodeURIComponent(diveParam)}`)
        .then((r) => r.json() as Promise<{ ok?: boolean; dive?: { title: string; config: unknown } }>)
        .then((data) => {
          if (!data?.ok || !data.dive?.config) return;
          const normalized = normalizeImportedDiveJson(data.dive.config, { allowOpenPrompts: true });
          if (!normalized) return;
          setCustomDiveConfig(normalized);
          setCustomDiveCode(diveParam);
          setCustomDeckTitle(normalized.title);
          setCustomRounds(diveConfigToDrafts(normalized));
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

  // Poll/refresh visible Blitz countdown bars & lobby autoStart countdown smoothly
  useEffect(() => {
    const needsFastTick =
      snapshot.phase === 'turn' && snapshot.rules.gameStyle === 'blitz' && snapshot.roundEndsAtMs > 0;
    const needsLobbyTick =
      (snapshot.phase === 'lobby' && snapshot.autoStartAtMs > 0) ||
      (snapshot.phase === 'finished' && snapshot.autoRematchAtMs > 0);
    if (!needsFastTick && !needsLobbyTick) return;

    setClockNowMs(Date.now());
    const id = window.setInterval(() => setClockNowMs(Date.now()), needsFastTick ? 100 : 350);
    return () => window.clearInterval(id);
  }, [snapshot.phase, snapshot.rules.gameStyle, snapshot.roundEndsAtMs, snapshot.autoStartAtMs, snapshot.autoRematchAtMs]);

  // Keyboard visualViewport guard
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

  // Track heart changes and prompt rotations for arcade animations
  useEffect(() => {
    const prev = prevHeartsRef.current;
    const changed: Record<string, number> = {};
    const nextMap: Record<string, number> = {};
    for (const p of snapshot.players) {
      nextMap[p.id] = p.hearts;
      if (typeof prev[p.id] === 'number' && prev[p.id] !== p.hearts) {
        changed[p.id] = Date.now();
      }
    }
    prevHeartsRef.current = nextMap;
    if (Object.keys(changed).length > 0) {
      setHeartPopIds((cur) => ({ ...cur, ...changed }));
      window.setTimeout(() => {
        setHeartPopIds((cur) => {
          const copy = { ...cur };
          for (const k of Object.keys(changed)) {
            if (copy[k] === changed[k]) delete copy[k];
          }
          return copy;
        });
      }, 450);
    }
  }, [snapshot.players]);

  useEffect(() => {
    if (prevPromptIdRef.current !== snapshot.currentPrompt.id) {
      prevPromptIdRef.current = snapshot.currentPrompt.id;
      setCatBannerAnim(true);
      const id = window.setTimeout(() => setCatBannerAnim(false), 450);
      return () => window.clearTimeout(id);
    }
  }, [snapshot.currentPrompt.id]);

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

  // Local client-side tick for 'bots' & 'pass' modes (supports BOTH Classic and Blitz)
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
        setBlindWaveHits({ waveSeq: room.turnSeq, words: [] });
        updated = true;
      } else if (room.phase === 'exploding' && nowMs >= room.explodingEndsAtMs) {
        advanceAfterExplosion(room, nowMs, Math.random, modeRef.current === 'bots');
        setPassRevealBanner('');
        setFeedback({ kind: 'idle', text: '' });
        setBlindWaveHits({ waveSeq: room.turnSeq, words: [] });
        updated = true;
        if ((room.phase as PufferRoomPhase) === 'finished') {
          trackEvent('puffer_finish', {
            mode: modeRef.current,
            style: room.rules.gameStyle,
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
          triggerStageShake();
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
              style: room.rules.gameStyle,
              words: room.totalWordsPlayed,
              longest_rally: room.longestRally,
            });
          }
          return;
        }

        if (room.rules.gameStyle === 'blitz') {
          const due = room.botPlans.filter((pl) => pl.turnSeq === room.turnSeq && nowMs >= pl.submitAtMs);
          if (due.length > 0) {
            room.botPlans = room.botPlans.filter((pl) => pl.turnSeq !== room.turnSeq || nowMs < pl.submitAtMs);
            for (const plan of due) {
              if (room.phase !== 'turn') break;
              const bot = room.players.find((p) => p.id === plan.botId && p.isBot && p.alive && !p.safeThisRound);
              if (!bot) continue;
              const outcome = submitTurnGuess(room, plan.botId, plan.targetWord, nowMs, room.turnSeq);
              if (outcome.kind === 'hit') {
                abyssalAudio.playPufferPass(outcome.item.tier, Boolean(outcome.item.gainedHeart));
                triggerHitVisuals(
                  outcome.item.gainedHeart
                    ? '+1 HEART! ♥'
                    : `+${outcome.item.chargeAdded}% ${TIER_META[outcome.item.tier].shortLabel.toUpperCase()}`
                );
                setFeedback({
                  kind: outcome.item.gainedHeart ? 'heart' : 'hit',
                  text: outcome.blindLocked
                    ? `🔒 ${outcome.item.playerName} locked an answer!`
                    : `${outcome.item.playerName} played "${outcome.item.word}" (${TIER_META[outcome.item.tier].shortLabel})`,
                });
                updated = true;
              }
            }
          }
        } else if (room.botPlan && room.botPlan.turnSeq === room.turnSeq) {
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
              triggerHitVisuals(
                outcome.item.gainedHeart
                  ? '+1 HEART! ♥'
                  : `+${outcome.item.chargeAdded}% ${TIER_META[outcome.item.tier].shortLabel.toUpperCase()}`
              );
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
  const mePlayer = snapshot.players.find((p) => p.id === myPlayerId);
  const isHost = myPlayerId === snapshot.hostId;
  const isConnectedLiveRoom = mode === 'live' && Boolean(roomCode);
  const isBlitz = snapshot.rules.gameStyle === 'blitz';
  const isBlindRound = isBlitz && snapshot.waveClaimMode === 'independent_blind';

  const isMyTurn = (() => {
    if (snapshot.phase !== 'turn') return false;
    if (mode === 'pass') return Boolean(activePlayer && !activePlayer.isBot);
    if (isBlitz) {
      if (!mePlayer || !mePlayer.alive || mePlayer.spectator) return false;
      if (isBlindRound && mePlayer.safeThisRound) return false;
      return true;
    }
    return snapshot.turnPlayerId === myPlayerId;
  })();

  function handleGuessInput(val: string) {
    setGuessText(val);
    if (
      mode === 'live' &&
      !isBlitz &&
      !snapshot.isPublicMatch &&
      isMyTurn &&
      wsRef.current?.readyState === WebSocket.OPEN
    ) {
      const now = Date.now();
      if (now - lastTypingSentMsRef.current >= 320) {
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
      trackEvent('puffer_start', { mode, style: room.rules.gameStyle, packs: room.prompts.length });
    }

    const responderId = mode === 'pass' ? room.turnPlayerId : 'p1';
    const outcome = submitTurnGuess(room, responderId, raw, nowMs, room.turnSeq);

    if (outcome.kind === 'hit') {
      abyssalAudio.playPufferPass(outcome.item.tier, Boolean(outcome.item.gainedHeart));
      triggerHitVisuals(
        outcome.item.gainedHeart
          ? '+1 HEART! ♥'
          : `+${outcome.item.chargeAdded}% ${TIER_META[outcome.item.tier].shortLabel.toUpperCase()}`
      );
      trackEvent('puffer_pass', { mode, tier: outcome.item.tier });
      setGuessText('');
      setLiveTypingByPlayer({});
      if (outcome.blindLocked) {
        setBlindWaveHits((prev) => ({
          waveSeq: room.turnSeq,
          words: [...prev.words, outcome.item.word],
        }));
      }
      if (outcome.item.note) {
        setNoteToast({ word: outcome.item.word, note: outcome.item.note, seq: Date.now() });
      }
      setFeedback({
        kind: outcome.item.gainedHeart ? 'heart' : 'hit',
        text: outcome.squadClear
          ? `🎉 PERFECT SQUAD CLEAR! "${outcome.item.word}"`
          : outcome.item.gainedHeart
            ? `"${outcome.item.word}" (+${outcome.item.chargeAdded}% · +1 HEART RESTORED!)`
            : `"${outcome.item.word}" (${TIER_META[outcome.item.tier].shortLabel} · +${outcome.item.chargeAdded}%)`,
      });
      if (mode === 'pass' && !isBlitz) {
        const nextP = room.players.find((p) => p.id === room.turnPlayerId);
        setPassRevealBanner(`PASS DEVICE TO ${nextP?.name?.toUpperCase() || 'NEXT PLAYER'}!`);
      }
      setSnapshot(toPublicRoomSnapshot(room));
    } else if (outcome.kind === 'duplicate') {
      abyssalAudio.playPufferDuplicate();
      triggerRejectJolt();
      setFeedback({
        kind: 'dup',
        text: `ALREADY TAKEN! Try a different word than "${outcome.word}"`,
      });
    } else if (outcome.kind === 'miss') {
      abyssalAudio.playNoEcho();
      triggerRejectJolt();
      setFeedback({
        kind: 'miss',
        text: `NO ECHO — "${outcome.word}" not in list. Keep typing or tap Accept Anyway!`,
      });
      setSnapshot(toPublicRoomSnapshot(room));
    }
    inputRef.current?.focus();
  }

  function handleOverrideDispute(targetNormWord?: string, disputeTurnSeq?: number) {
    const seq = disputeTurnSeq ?? snapshot.pendingDispute?.turnSeq;
    if (!seq) return;
    trackEvent('puffer_override', { mode });

    if (mode === 'live') {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'host_override',
            turnSeq: seq,
            ...(targetNormWord ? { targetNormWord } : {}),
          })
        );
      }
      return;
    }

    const room = localRoomRef.current;
    if (!room) return;
    const res = applyHostOverride(room, room.hostId, seq, Date.now(), Math.random, targetNormWord);
    if (res.accepted && res.item) {
      abyssalAudio.playPufferPass('schooler', Boolean(res.item.gainedHeart));
      triggerHitVisuals('ACCEPTED! ✓');
      setGuessText('');
      setFeedback({
        kind: 'hit',
        text: `ACCEPTED ANYWAY: "${res.item.word}" locked in!`,
      });
      setSnapshot(toPublicRoomSnapshot(room));
      inputRef.current?.focus();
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
    trackEvent('puffer_start', { mode, style: rules.gameStyle, rematch: true });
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
    if (isConnectedLiveRoom && !isHost) {
      setCustomStatusMsg('Only the room host can change the live room packs.');
      return;
    }
    if (isConnectedLiveRoom && snapshot.phase !== 'lobby' && snapshot.phase !== 'finished') {
      setCustomStatusMsg('Pack changes apply in the lobby or post-match podium.');
      return;
    }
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
    if (isConnectedLiveRoom) {
      sendHostAction('set_packs', { packIds: next });
    } else if (mode !== 'live') {
      rebuildLocalMatch({ targetMode: mode, packIds: next, dive: null, diveCode: null, standby: mode === 'bots' });
    }
  }

  function updateRule<K extends keyof PufferRules>(key: K, val: PufferRules[K]) {
    if (isConnectedLiveRoom && !isHost) {
      setCustomStatusMsg('Only the room host can update table rules.');
      return;
    }
    if (isConnectedLiveRoom && snapshot.phase !== 'lobby' && snapshot.phase !== 'finished') {
      setCustomStatusMsg('Table rules can be changed in the lobby or post-match podium.');
      return;
    }
    const patch: Partial<PufferRules> = { [key]: val };
    // Auto-unlock 24 seats for private custom Blitz rooms
    if (key === 'gameStyle' && val === 'blitz' && !snapshot.isPublicMatch && rules.maxPlayers <= 8) {
      patch.maxPlayers = 24;
    }
    const next = sanitizePufferRules({ ...rules, ...patch });
    setRules(next);
    if (isConnectedLiveRoom) {
      sendHostAction('update_rules', { rules: next });
    } else if (mode !== 'live') {
      rebuildLocalMatch({ targetMode: mode, nextRules: next, standby: mode === 'bots' });
    }
  }

  function applyCustomDeckAction(launchLive: boolean) {
    const built = draftsToDiveConfig(customDeckTitle, customRounds);
    if (!built) {
      setCustomStatusMsg('Add at least 1 round prompt before playing.');
      return;
    }
    setCustomStatusMsg('');
    setCustomDiveConfig(built);
    setCustomDiveCode(null);
    setDeckLabel(`Custom: ${built.title}`);

    if (isConnectedLiveRoom) {
      if (!isHost) {
        setCustomStatusMsg('Only the room host can replace the deck (guests can toss prompts in the lobby).');
        return;
      }
      if (snapshot.phase !== 'lobby' && snapshot.phase !== 'finished') {
        setCustomStatusMsg('Finish the current wave first — custom decks sync in the lobby or podium.');
        return;
      }
      sendHostAction('set_custom_deck', {
        title: built.title,
        prompts: built.prompts,
      });
      setCustomStatusMsg('Synced custom deck to everyone in room ✓');
      setShowDeckDrawer(false);
      return;
    }

    if (launchLive) {
      void handleHostLiveRoom({
        customDeckOverride: built,
        gameStyleOverride: rules.gameStyle,
      });
      return;
    }

    setShowCustomBuilder(false);
    setShowDeckDrawer(false);
    const targetLocal = mode === 'live' ? 'bots' : mode;
    if (mode === 'live') setMode('bots');
    rebuildLocalMatch({
      targetMode: targetLocal,
      dive: built,
      diveCode: null,
      standby: false,
    });
  }

  async function handleSavePermanentCustomDive() {
    const built = draftsToDiveConfig(customDeckTitle, customRounds);
    if (!built) {
      setCustomStatusMsg('Add at least 1 round prompt first.');
      return;
    }
    if (savingPermanentDive) return;
    setSavingPermanentDive(true);
    setCustomStatusMsg('');
    try {
      const res = await fetch('/api/dives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: {
            ...built,
            creatorName: sanitizePufferName(joinName || 'Diver', 'Diver'),
          },
          shareChannel: 'puffer_party',
        }),
      });
      const data = (await res.json()) as { ok?: boolean; id?: string; editToken?: string; error?: string };
      if (!data.ok || !data.id) {
        setCustomStatusMsg(data.error || 'Could not save quiz link.');
        return;
      }
      if (data.editToken) {
        saveOwnedDive({
          id: data.id,
          title: built.title,
          editToken: data.editToken,
          createdAt: new Date().toISOString(),
        });
        setOwnedDives(getOwnedDives());
      }
      setCustomDiveConfig(built);
      setCustomDiveCode(data.id);
      setDeckLabel(`Quiz /d/${data.id.toUpperCase()}/`);

      if (isConnectedLiveRoom && isHost && (snapshot.phase === 'lobby' || snapshot.phase === 'finished')) {
        sendHostAction('set_custom_deck', {
          title: built.title,
          prompts: built.prompts,
          diveCode: data.id,
        });
      }
      const link = `${window.location.origin}/d/${data.id}/`;
      await copyTextSafe(link);
      setCustomStatusMsg(`Saved permanent quiz /d/${data.id.toUpperCase()}/ & copied URL ✓`);
    } catch {
      setCustomStatusMsg('Network error saving quiz.');
    } finally {
      setSavingPermanentDive(false);
    }
  }

  async function handleLoadDiveByCode(codeRaw: string, loadMode: 'replace' | 'mix' = 'replace') {
    const raw = codeRaw.trim();
    const match = raw.match(/\/(?:d|c)\/([A-Za-z0-9_-]{4,16})/i) || raw.match(/^([A-Za-z0-9_-]{4,16})$/);
    if (!match) {
      setCustomStatusMsg('Enter a valid 6-character /d/CODE/ quiz code.');
      return;
    }
    const code = match[1].toLowerCase();
    setCustomStatusMsg('');

    if (isConnectedLiveRoom) {
      if (!isHost) {
        setCustomStatusMsg('Only the room host can load a /d/ quiz into the live room.');
        return;
      }
      if (snapshot.phase !== 'lobby' && snapshot.phase !== 'finished') {
        setCustomStatusMsg('Quiz decks can be swapped in the lobby or post-match podium.');
        return;
      }
      sendHostAction('load_dive_code', { diveCode: code, mode: loadMode });
      setCustomStatusMsg(`Loaded /d/${code.toUpperCase()}/ into room ✓`);
      return;
    }

    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(code)}`);
      const data = (await res.json()) as { ok?: boolean; dive?: { config: unknown } };
      if (!data.ok || !data.dive?.config) {
        setCustomStatusMsg(`Quiz /d/${code.toUpperCase()}/ was not found.`);
        return;
      }
      const normalized = normalizeImportedDiveJson(data.dive.config, { allowOpenPrompts: true });
      if (!normalized) return;

      if (loadMode === 'mix' && customDiveConfig) {
        const merged: DiveConfig = {
          ...customDiveConfig,
          prompts: [...customDiveConfig.prompts, ...normalized.prompts].slice(0, 20),
        };
        setCustomDiveConfig(merged);
        setCustomRounds(diveConfigToDrafts(merged));
        setDeckLabel(`Mixed Deck (${merged.prompts.length} Rounds)`);
        if (mode !== 'live') {
          rebuildLocalMatch({ targetMode: mode, dive: merged, diveCode: code, standby: true });
        } else {
          setCustomStatusMsg(`Mixed /d/${code.toUpperCase()}/ (${merged.prompts.length} rounds) — ready to host!`);
        }
      } else {
        setCustomDiveConfig(normalized);
        setCustomDiveCode(code);
        setCustomDeckTitle(normalized.title);
        setCustomRounds(diveConfigToDrafts(normalized));
        setDeckLabel(`Quiz /d/${code.toUpperCase()}/`);
        setShowDeckDrawer(false);
        if (mode !== 'live') {
          rebuildLocalMatch({
            targetMode: mode,
            dive: normalized,
            diveCode: code,
            standby: mode === 'bots',
          });
        } else {
          setCustomStatusMsg(`Loaded /d/${code.toUpperCase()}/ (${normalized.title}) — choose Auto-Match or Host below ✓`);
        }
      }
    } catch {
      setCustomStatusMsg('Failed to load quiz deck.');
    }
  }

  function handleSendCrowdPrompt(e: Event) {
    e.preventDefault();
    const cleanPrompt = crowdPromptText.trim();
    if (cleanPrompt.length < 3) return;

    if (mode === 'live') {
      if (wsRef.current?.readyState !== WebSocket.OPEN) return;
      wsRef.current.send(
        JSON.stringify({
          type: 'crowd_submit_prompt',
          prompt: cleanPrompt,
          openJudge: crowdOpenJudge,
          answersText: crowdOpenJudge ? '' : crowdAnswersText,
        })
      );
      setCrowdPromptText('');
      setCrowdAnswersText('');
      setShowCrowdForm(false);
      return;
    }

    // Local preview crowd toss
    const nextRounds = [
      ...customRounds,
      {
        id: `crowd-${Date.now()}`,
        prompt: cleanPrompt,
        openJudge: crowdOpenJudge,
        answersText: crowdAnswersText,
      },
    ].slice(0, 20);
    setCustomRounds(nextRounds);
    setCrowdPromptText('');
    setCrowdAnswersText('');
    setShowCrowdForm(false);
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

  const blitzMsRemaining =
    isBlitz && snapshot.roundEndsAtMs > 0 ? Math.max(0, snapshot.roundEndsAtMs - clockNowMs) : 0;
  const blitzSecLabel = (blitzMsRemaining / 1000).toFixed(1);
  const autoStartSec =
    snapshot.autoStartAtMs > 0 ? Math.max(0, Math.ceil((snapshot.autoStartAtMs - clockNowMs) / 1000)) : 0;
  const autoRematchSec =
    snapshot.autoRematchAtMs > 0 ? Math.max(0, Math.ceil((snapshot.autoRematchAtMs - clockNowMs) / 1000)) : 0;

  const disputeQueue =
    snapshot.pendingDisputes && snapshot.pendingDisputes.length > 0
      ? snapshot.pendingDisputes
      : snapshot.pendingDispute
        ? [snapshot.pendingDispute]
        : [];

  return (
    <div
      ref={stageRef}
      class={`pf-stage${kbOpen ? ' is-kb-open' : ''}${kbTight ? ' is-kb-tight' : ''}${isBlitz ? ' is-blitz' : ''}${stageShake ? ' is-shaking' : ''}`}
      data-phase={snapshot.phase}
      data-danger={snapshot.dangerStage}
      data-kb-open={kbOpen ? '1' : '0'}
      data-kb-tight={kbTight ? '1' : '0'}
    >
      <div class="pf-backdrop" aria-hidden="true">
        <div class="pf-rays" />
        <div class="pf-reef-floor" />
        <div class="pf-reef-coral is-left" />
        <div class="pf-reef-coral is-right" />
        <div class="pf-bubbles">
          {ARENA_BUBBLES.map((b, idx) => (
            <span
              key={idx}
              class="pf-bubble"
              style={{ left: b.left, '--b-dur': b.dur, '--b-delay': b.delay } as Record<string, string>}
            />
          ))}
        </div>
      </div>
      <div class="pf-crt" aria-hidden="true" />
      <div class={`pf-danger-vignette is-${snapshot.dangerStage}`} aria-hidden="true" />

      <div class="pf-shell">
        {/* Top Mode & Matchmaking Controls Ribbon */}
        <div class="pf-topbar">
          <div class="pf-mode-pills" role="group" aria-label="Game Mode">
            <button
              type="button"
              class={`pf-mode-pill pf-mode-match${snapshot.isMatchmade ? ' is-active' : ''}`}
              disabled={isMatchmaking || creatingRoom}
              onClick={() => handleQuickMatch('public', rules.gameStyle || 'blitz')}
            >
              {isMatchmaking ? 'MATCHING...' : '⚡ QUICK MATCH'}
            </button>
            <button
              type="button"
              class={`pf-mode-pill pf-mode-live${mode === 'live' && !snapshot.isMatchmade ? ' is-active' : ''}`}
              disabled={creatingRoom || isMatchmaking}
              onClick={() => {
                if (mode === 'live' && roomCode) {
                  void handleCopyInvite();
                } else {
                  void handleHostLiveRoom();
                }
              }}
            >
              {creatingRoom
                ? 'CREATING...'
                : mode === 'live' && roomCode
                  ? inviteCopied
                    ? 'INVITE COPIED ✓'
                    : `🔗 INVITE ${roomCode.toUpperCase()}`
                  : '🔒 PRIVATE ROOM'}
            </button>
            <button
              type="button"
              class={`pf-mode-pill${mode === 'bots' ? ' is-active' : ''}`}
              onClick={() => switchLocalMode('bots')}
            >
              🤖 VS BOTS
            </button>
            <button
              type="button"
              class={`pf-mode-pill${mode === 'pass' ? ' is-active' : ''}`}
              onClick={() => switchLocalMode('pass')}
            >
              📱 PASS &amp; PLAY
            </button>
          </div>

          <div class="pf-topbar-tools">
            <div class="pf-style-toggle" role="group" aria-label="Round Pacing Style">
              <button
                type="button"
                class={`pf-mini-chip${rules.gameStyle === 'blitz' ? ' is-selected' : ''}`}
                onClick={() => updateRule('gameStyle', 'blitz')}
                title="Everyone answers at once before the shared wave fuse blows!"
              >
                ⚡ BLITZ
              </button>
              <button
                type="button"
                class={`pf-mini-chip${rules.gameStyle === 'classic' ? ' is-selected' : ''}`}
                onClick={() => updateRule('gameStyle', 'classic')}
                title="Classic hot-potato pass one player at a time"
              >
                🐡 CLASSIC
              </button>
            </div>
            <button
              type="button"
              class="btn-quiet ck-btn-compact pf-deck-toggle"
              aria-expanded={showDeckDrawer ? 'true' : 'false'}
              onClick={() => setShowDeckDrawer((s) => !s)}
            >
              <Icon name="sliders" size={14} /> DECK &amp; CUSTOMIZE
            </button>
          </div>
        </div>

        {/* Collapsible Deck / Multi-Round Custom Studio / Rules Drawer */}
        {showDeckDrawer && (
          <div class="pf-drawer ck-pixel-panel" role="region" aria-label="Deck, Custom Builder and Party Rules">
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
                    const selected = !customDiveConfig && !snapshot.isCustomDeck && selectedPackIds.includes(pack.id);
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
                <div class="pf-drawer-title">2. PACE, JUDGE MODE &amp; TABLE RULES</div>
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
                  <span style={{ marginLeft: '6px' }}>Fuse:</span>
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
                {!snapshot.isPublicMatch && (
                  <>
                    <div class="pf-rule-row">
                      <span>Custom Judge:</span>
                      {(
                        [
                          ['host_or_vote', 'HOST / VOTE'],
                          ['trust_open', 'OPEN TRUST'],
                          ['strict_list', 'STRICT LIST'],
                        ] as Array<[CustomJudgeMode, string]>
                      ).map(([jm, lbl]) => (
                        <button
                          key={jm}
                          type="button"
                          class={`pf-mini-chip${rules.customJudgeMode === jm ? ' is-selected' : ''}`}
                          onClick={() => updateRule('customJudgeMode', jm)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <div class="pf-rule-row">
                      <span>Max Seats:</span>
                      {([8, 16, 24] as const).map((cap) => (
                        <button
                          key={cap}
                          type="button"
                          class={`pf-mini-chip${rules.maxPlayers === cap ? ' is-selected' : ''}`}
                          onClick={() => updateRule('maxPlayers', cap)}
                        >
                          {cap}
                        </button>
                      ))}
                    </div>
                    <label class="pf-check-row">
                      <input
                        type="checkbox"
                        checked={rules.allowCrowdPrompts}
                        onChange={(e) =>
                          updateRule('allowCrowdPrompts', (e.currentTarget as HTMLInputElement).checked)
                        }
                      />
                      <span>Allow guests to toss custom round prompts in lobby</span>
                    </label>
                  </>
                )}
                <label class="pf-check-row">
                  <input
                    type="checkbox"
                    checked={rules.strictSpelling}
                    onChange={(e) => updateRule('strictSpelling', (e.currentTarget as HTMLInputElement).checked)}
                  />
                  <span>Strict Spelling (disable fuzzy autocorrect)</span>
                </label>
              </div>
            </div>

            <div class="pf-drawer-custom-bar">
              {mode === 'pass' && (
                <div class="pf-inline-form">
                  <label for={`${uid}-pass-names`} class="pf-inline-lbl">
                    Pass Players:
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

              {/* My Saved /d/ Quizzes Quick Pick */}
              {ownedDives.length > 0 && (
                <div class="pf-owned-dives">
                  <span class="pf-inline-lbl">My Saved Quizzes:</span>
                  {ownedDives.slice(0, 6).map((od) => (
                    <button
                      key={od.id}
                      type="button"
                      class="pf-mini-chip"
                      onClick={() => handleLoadDiveByCode(od.id, 'replace')}
                      title={`Load /d/${od.id}/`}
                    >
                      /{od.id.toUpperCase()}/ · {od.title.slice(0, 18)}
                    </button>
                  ))}
                </div>
              )}

              <div class="pf-inline-form">
                <label for={`${uid}-load-dive`} class="pf-inline-lbl">
                  Pull /d/ Quiz Code:
                </label>
                <input
                  id={`${uid}-load-dive`}
                  type="text"
                  value={joinDiveCodeInput}
                  onInput={(e) => setJoinDiveCodeInput((e.currentTarget as HTMLInputElement).value)}
                  placeholder="e.g. cakp8c"
                  class="ck-pixel-input pf-compact-input"
                />
                <button
                  type="button"
                  class="btn-cyan ck-btn-compact"
                  onClick={() => handleLoadDiveByCode(joinDiveCodeInput, 'replace')}
                >
                  REPLACE DECK
                </button>
                <button
                  type="button"
                  class="btn-quiet ck-btn-compact"
                  onClick={() => handleLoadDiveByCode(joinDiveCodeInput, 'mix')}
                >
                  + MIX IN
                </button>
                <button
                  type="button"
                  class="btn-descend ck-btn-compact"
                  onClick={() => setShowCustomBuilder((v) => !v)}
                >
                  {showCustomBuilder ? 'HIDE MULTI-ROUND STUDIO' : '✨ OPEN CUSTOM DECK STUDIO'}
                </button>
              </div>

              {showCustomBuilder && (
                <div class="pf-custom-studio">
                  <div class="pf-studio-head">
                    <input
                      type="text"
                      value={customDeckTitle}
                      maxLength={60}
                      onInput={(e) => setCustomDeckTitle((e.currentTarget as HTMLInputElement).value)}
                      placeholder="Custom Deck Title..."
                      class="ck-pixel-input pf-studio-title-input"
                    />
                    <button
                      type="button"
                      class="btn-quiet ck-btn-compact"
                      disabled={customRounds.length >= 20}
                      onClick={() =>
                        setCustomRounds((prev) => [
                          ...prev,
                          {
                            id: `round-${prev.length + 1}-${Date.now().toString(36).slice(-3)}`,
                            prompt: '',
                            openJudge: false,
                            answersText: '',
                          },
                        ])
                      }
                    >
                      + ADD ROUND ({customRounds.length}/20)
                    </button>
                  </div>

                  <div class="pf-studio-rounds">
                    {customRounds.map((rd, idx) => (
                      <div key={rd.id} class="pf-studio-round-card">
                        <div class="pf-studio-round-top">
                          <strong>Round {idx + 1}</strong>
                          <label class="pf-check-row pf-check-compact">
                            <input
                              type="checkbox"
                              checked={rd.openJudge}
                              onChange={(e) => {
                                const checked = (e.currentTarget as HTMLInputElement).checked;
                                setCustomRounds((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, openJudge: checked } : x))
                                );
                              }}
                            />
                            <span>Open Party Topic (no answer list needed)</span>
                          </label>
                          {customRounds.length > 1 && (
                            <button
                              type="button"
                              class="pf-seat-kick"
                              onClick={() => setCustomRounds((prev) => prev.filter((_, i) => i !== idx))}
                            >
                              × REMOVE
                            </button>
                          )}
                        </div>
                        <input
                          type="text"
                          value={rd.prompt}
                          maxLength={120}
                          onInput={(e) => {
                            const val = (e.currentTarget as HTMLInputElement).value;
                            setCustomRounds((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, prompt: val } : x))
                            );
                          }}
                          placeholder="Type round prompt question (e.g. Name something Alex always forgets)..."
                          class="ck-pixel-input"
                        />
                        {!rd.openJudge && (
                          <textarea
                            rows={3}
                            value={rd.answersText}
                            onInput={(e) => {
                              const val = (e.currentTarget as HTMLTextAreaElement).value;
                              setCustomRounds((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, answersText: val } : x))
                              );
                            }}
                            placeholder="Optional/graded answers (1 per line): Word | tier | optional fun note"
                            class="ck-bulk-textarea"
                          />
                        )}
                      </div>
                    ))}
                  </div>

                  <div class="pf-studio-actions">
                    {isConnectedLiveRoom ? (
                      isHost && (
                        <button
                          type="button"
                          class="btn-descend ck-btn-compact"
                          onClick={() => applyCustomDeckAction(false)}
                        >
                          SYNC DECK TO LIVE ROOM ✓
                        </button>
                      )
                    ) : (
                      <>
                        <button
                          type="button"
                          class="btn-cyan ck-btn-compact"
                          disabled={creatingRoom}
                          onClick={() => applyCustomDeckAction(true)}
                        >
                          {creatingRoom ? 'CREATING...' : '🔒 HOST PRIVATE LIVE ROOM'}
                        </button>
                        <button
                          type="button"
                          class="btn-descend ck-btn-compact"
                          onClick={() => applyCustomDeckAction(false)}
                        >
                          🤖 PLAY VS BOTS NOW →
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      class="btn-quiet ck-btn-compact"
                      disabled={savingPermanentDive}
                      onClick={handleSavePermanentCustomDive}
                    >
                      {savingPermanentDive ? 'SAVING...' : '💾 SAVE PERMANENT /D/ LINK'}
                    </button>
                  </div>
                </div>
              )}

              {customStatusMsg && (
                <p class="ck-copy-tip-inline" role="status">
                  {customStatusMsg}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Bare /p/ Entry Hub OR Wait-to-Join / Connecting Card on /p/:code/ */}
        {needsLiveRoomHub ? (
          <div key="live-hub" class="pf-join-card ck-pixel-panel">
            {(customDiveCode || customDiveConfig) && (
              <div class="pf-custom-hub-banner" role="region" aria-label="Loaded custom quiz launch options">
                <span class="ck-section-kicker">
                  {customDiveCode
                    ? `LOADED CUSTOM QUIZ /D/${customDiveCode.toUpperCase()}/`
                    : 'LOADED CUSTOM DECK'}
                  {customDiveConfig ? ` · ${customDiveConfig.prompts.length} ROUNDS` : ''}
                </span>
                <h3 class="pf-custom-hub-title">{customDiveConfig?.title || deckLabel}</h3>
                <div class="pf-hub-quick-row">
                  {customDiveCode && (
                    <button
                      type="button"
                      class="btn-descend"
                      disabled={isMatchmaking || creatingRoom}
                      onClick={() => handleQuickMatch('dive', rules.gameStyle || 'blitz', customDiveCode)}
                    >
                      {isMatchmaking ? 'MATCHING...' : '⚡ PLAY THIS QUIZ LIVE TOGETHER (AUTO-MATCH) →'}
                    </button>
                  )}
                  <button
                    type="button"
                    class="btn-cyan"
                    disabled={creatingRoom || isMatchmaking}
                    onClick={() => handleHostLiveRoom()}
                  >
                    {creatingRoom ? 'CREATING...' : '🔒 HOST PRIVATE ROOM WITH THIS QUIZ →'}
                  </button>
                  <button type="button" class="btn-quiet" onClick={() => switchLocalMode('bots')}>
                    🤖 PLAY THIS QUIZ VS AI BOTS
                  </button>
                </div>
              </div>
            )}
            <span class="ck-section-kicker">LIVE ONLINE MULTIPLAYER · PUBLIC QUICK MATCH &amp; 24-SEAT CUSTOM ROOMS</span>
            <h2 class="pf-join-title">Match Online Instantly or Host Your Own Custom Arena</h2>
            <p class="pf-join-meta">
              Jump into Simultaneous Blitz Quick Match with live players &amp; AI rivals, or enter a 6-character
              room code from your group chat.
            </p>
            <div class="pf-hub-quick-row">
              <button
                type="button"
                class="btn-descend"
                disabled={isMatchmaking}
                onClick={() => handleQuickMatch('public', 'blitz')}
              >
                {isMatchmaking ? 'FINDING ARENA...' : '⚡ QUICK MATCH (BLITZ ALL-PLAY) →'}
              </button>
              <button
                type="button"
                class="btn-cyan"
                disabled={isMatchmaking}
                onClick={() => handleQuickMatch('public', 'classic')}
              >
                🐡 QUICK MATCH (CLASSIC PASS)
              </button>
            </div>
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
                class="btn-quiet"
                disabled={creatingRoom}
                onClick={() => handleHostLiveRoom()}
              >
                {creatingRoom ? 'CREATING ROOM...' : '🔒 HOST PRIVATE CUSTOM ROOM →'}
              </button>
              <button
                type="button"
                class="btn-quiet"
                onClick={() => {
                  setShowDeckDrawer(true);
                  setShowCustomBuilder(true);
                }}
              >
                ✨ OPEN CUSTOM DECK STUDIO
              </button>
              <button type="button" class="btn-quiet" onClick={() => switchLocalMode('bots')}>
                Play vs AI Bots
              </button>
            </div>
            {liveError && <p class="ck-error-msg">{liveError}</p>}
          </div>
        ) : connectingOrFailedLive ? (
          <div key="live-connecting" class="pf-join-card ck-pixel-panel">
            <span class="ck-section-kicker">LIVE PUFFER PARTY · ROOM {roomCode.toUpperCase()}</span>
            <h2 class="pf-join-title">
              {wsStatus === 'connecting' ? 'Connecting to Live Room...' : 'Unable to Reconnect to Room'}
            </h2>
            <p class="pf-join-meta">
              {wsStatus === 'connecting'
                ? 'Syncing player seats, hearts, and wave clock via Cloudflare edge WebSockets...'
                : liveError || 'This room may have expired after 10 minutes of inactivity.'}
            </p>
            {wsStatus !== 'connecting' && (
              <div class="pf-lobby-footer">
                <button
                  type="button"
                  class="btn-descend"
                  disabled={isMatchmaking}
                  onClick={() => handleQuickMatch('public', 'blitz')}
                >
                  ⚡ QUICK MATCH ONLINE →
                </button>
                <button type="button" class="btn-cyan" disabled={creatingRoom} onClick={() => handleHostLiveRoom()}>
                  {creatingRoom ? 'CREATING...' : 'HOST NEW PRIVATE ROOM'}
                </button>
                <button type="button" class="btn-quiet" onClick={() => switchLocalMode('bots')}>
                  Play vs AI Bots
                </button>
              </div>
            )}
          </div>
        ) : waitingForJoin ? (
          <div key="live-join" class="pf-join-card ck-pixel-panel">
            <span class="ck-section-kicker">LIVE PUFFER PARTY INVITE · ROOM {roomCode.toUpperCase()}</span>
            <h2 class="pf-join-title">{liveMeta?.title || 'Join Live Puffer Party'}</h2>
            <p class="pf-join-meta">
              Hosted by <strong>{liveMeta?.hostName || 'Host'}</strong> ·{' '}
              {liveMeta?.exists
                ? `${(liveMeta.humanCount || 0) + (liveMeta.botCount || 0)}/${liveMeta.maxPlayers || 8} seats active · ${
                    liveMeta.gameStyle === 'blitz' ? '⚡ Simultaneous Blitz' : '🐡 Classic Pass'
                  }`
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
                  {snapshot.isPublicMatch
                    ? 'PUBLIC ONLINE MATCHMAKING'
                    : snapshot.customDiveCode
                      ? `CUSTOM QUIZ /D/${snapshot.customDiveCode.toUpperCase()}/`
                      : 'PRIVATE CUSTOM ROOM'}{' '}
                  · {snapshot.code.toUpperCase()} ·{' '}
                  {snapshot.rules.gameStyle === 'blitz' ? '⚡ BLITZ ALL-PLAY' : '🐡 CLASSIC PASS'} ·{' '}
                  {wsStatus === 'open' ? 'LIVE' : wsStatus.toUpperCase()}
                </span>
                <h2 class="pf-join-title">{snapshot.title}</h2>
                {snapshot.isMatchmade && autoStartSec > 0 && (
                  <p class="pf-autostart-banner">
                    ⏱ Matchmaking ready — auto-starting in <strong>{autoStartSec}s</strong> (or host can start now!)
                  </p>
                )}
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
                {isHost && !snapshot.isPublicMatch && (
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    onClick={() => {
                      setShowDeckDrawer(true);
                      setShowCustomBuilder(true);
                    }}
                  >
                    ✨ EDIT CUSTOM DECK
                  </button>
                )}
              </div>
            </div>
            {inviteCopyStatus && <p class="ck-copy-tip-inline" role="status">{inviteCopyStatus}</p>}
            {liveError && <p class="ck-error-msg">{liveError}</p>}

            {/* Queued Custom / Pack Prompts Preview + Guest Crowd Toss */}
            <div class="pf-lobby-rounds">
              <div class="pf-lobby-rounds-head">
                <strong>Queued Rounds ({snapshot.lobbyPrompts?.length || 1})</strong>
                {!snapshot.isPublicMatch && snapshot.rules.allowCrowdPrompts && (
                  <button
                    type="button"
                    class="pf-mini-chip is-selected"
                    onClick={() => setShowCrowdForm((v) => !v)}
                  >
                    {showCrowdForm ? 'Cancel' : '➕ Toss a Custom Prompt'}
                  </button>
                )}
              </div>
              <div class="pf-lobby-prompt-pills">
                {(snapshot.lobbyPrompts || []).map((pr, idx) => (
                  <div key={pr.id} class="pf-lobby-prompt-pill">
                    <span>
                      <strong>R{idx + 1}:</strong> {pr.prompt}
                    </span>
                    <small>
                      {pr.openJudge ? 'Open Topic' : `${pr.totalAnswers} ans`}
                      {pr.authorName ? ` · by ${pr.authorName}` : ''}
                    </small>
                    {isHost && !snapshot.isPublicMatch && (snapshot.lobbyPrompts?.length || 0) > 1 && (
                      <button
                        type="button"
                        class="pf-pill-del"
                        aria-label={`Remove round ${idx + 1}`}
                        onClick={() => sendHostAction('remove_prompt', { promptId: pr.id })}
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {showCrowdForm && !snapshot.isPublicMatch && snapshot.rules.allowCrowdPrompts && (
                <form class="pf-crowd-form" onSubmit={handleSendCrowdPrompt}>
                  <input
                    type="text"
                    value={crowdPromptText}
                    maxLength={120}
                    onInput={(e) => setCrowdPromptText((e.currentTarget as HTMLInputElement).value)}
                    placeholder="Toss a round question for the group (e.g. Best 2am diner order)..."
                    class="ck-pixel-input"
                  />
                  <label class="pf-check-row pf-check-compact">
                    <input
                      type="checkbox"
                      checked={crowdOpenJudge}
                      onChange={(e) => setCrowdOpenJudge((e.currentTarget as HTMLInputElement).checked)}
                    />
                    <span>Open Party Topic (any clean answer works)</span>
                  </label>
                  {!crowdOpenJudge && (
                    <textarea
                      rows={2}
                      value={crowdAnswersText}
                      onInput={(e) => setCrowdAnswersText((e.currentTarget as HTMLTextAreaElement).value)}
                      placeholder="Optional starter answers, one per line..."
                      class="ck-bulk-textarea"
                    />
                  )}
                  <button type="submit" class="btn-cyan ck-btn-compact">
                    ADD ROUND TO ROOM →
                  </button>
                </form>
              )}
            </div>

            {/* Player Seat Ring (supports up to 24 players cleanly!) */}
            <div class={`pf-seat-ring${snapshot.rules.maxPlayers > 8 ? ' is-compact-grid' : ''}`}>
              {snapshot.players.map((p) => (
                <div
                  key={p.id}
                  class={`pf-seat-card${p.id === myPlayerId ? ' is-me' : ''}${!p.connected ? ' is-dc' : ''}`}
                >
                  <div class="pf-seat-top">
                    <span class="pf-pill-buddy">
                      <TierSprite tier={getBuddyTier(p.id, p.isBot)} size={18} />
                    </span>
                    <strong>{p.name}</strong>
                    {p.id === snapshot.hostId && <span class="pf-badge pf-badge-host">HOST</span>}
                    {p.isBot && <span class="pf-badge pf-badge-bot">{(p.botStyle || 'varsity').toUpperCase()}</span>}
                    {!p.connected && <span class="pf-badge pf-badge-dc">JOINING</span>}
                  </div>
                  <div class="pf-seat-hearts">
                    {'♥'.repeat(p.hearts)} · {rules.fuseSpeed.toUpperCase()}
                  </div>
                  {isHost && p.id !== myPlayerId && (
                    <button
                      type="button"
                      class="pf-seat-kick"
                      onClick={() =>
                        sendHostAction(p.isBot ? 'remove_bot' : 'kick_player', p.isBot ? { botId: p.id } : { targetId: p.id })
                      }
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
                    disabled={snapshot.players.length >= Math.min(8, snapshot.rules.maxPlayers)}
                    onClick={() => sendHostAction('add_bot')}
                  >
                    + ADD AI BOT
                  </button>
                  <button
                    type="button"
                    class="btn-descend"
                    onClick={() => sendHostAction('start_match')}
                  >
                    START {snapshot.rules.gameStyle === 'blitz' ? 'BLITZ' : 'PARTY'} ({snapshot.players.length}/
                    {snapshot.rules.maxPlayers} SEATS) →
                  </button>
                </>
              ) : (
                <p class="pf-wait-copy">
                  {snapshot.isMatchmade && autoStartSec > 0
                    ? `Match auto-starting in ${autoStartSec}s — get ready to type fast!`
                    : `Waiting for ${snapshot.players.find((p) => p.id === snapshot.hostId)?.name || 'host'} to start (${snapshot.players.length}/${snapshot.rules.maxPlayers} seats)...`}
                </p>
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
                {snapshot.summary?.longestRally || snapshot.longestRally} longest rally ·{' '}
                {snapshot.summary?.totalWordsPlayed || snapshot.totalWordsPlayed} answers played ·{' '}
                {snapshot.summary?.durationSec || 0}s battle
                {snapshot.isMatchmade && autoRematchSec > 0 ? ` · Next match in ${autoRematchSec}s` : ''}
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
                <strong>{snapshot.summary?.clutchWord || '—'}</strong>
                <small>
                  by {snapshot.summary?.clutchPlayerName || 'Player'}
                  {snapshot.summary?.clutchTier ? ` (${TIER_META[snapshot.summary.clutchTier].shortLabel})` : ''}
                </small>
              </div>
            </div>

            <div class="pf-podium-actions">
              {(mode !== 'live' || isHost) && (
                <button type="button" class="btn-descend" onClick={handleRematch}>
                  PLAY REMATCH ⟲
                </button>
              )}
              <button type="button" class="btn-cyan" onClick={handleSave916Card}>
                SAVE 9:16 PARTY CARD
              </button>
              {mode !== 'live' ? (
                <button type="button" class="btn-quiet" onClick={() => handleHostLiveRoom()}>
                  HOST PRIVATE LIVE ROOM →
                </button>
              ) : (
                <button type="button" class="btn-quiet" onClick={handleCopyInvite}>
                  {inviteCopied ? 'COPIED ✓' : 'COPY ROOM INVITE'}
                </button>
              )}
              {snapshot.isCustomDeck && !snapshot.customDiveCode && mode === 'live' && isHost && (
                <button
                  type="button"
                  class="btn-quiet"
                  disabled={savingPermanentDive}
                  onClick={handleSavePermanentCustomDive}
                >
                  {savingPermanentDive ? 'SAVING...' : '💾 SAVE PERMANENT /D/ LINK'}
                </button>
              )}
              <a
                href={customDiveCode ? `/?edit=${encodeURIComponent(customDiveCode)}#studio-workbench` : '/#studio-workbench'}
                class="btn-quiet"
              >
                CUSTOMIZE IN MAKER →
              </a>
            </div>
            {matchmakeNote && <p class="ck-copy-tip-inline">{matchmakeNote}</p>}
            {cardStatus && (
              <p class="ck-copy-tip-inline" role="status" data-card-ready={cardPreviewUrl ? '1' : '0'}>
                {cardStatus}
              </p>
            )}
          </div>
        ) : (
          /* Active Hot-Potato / Simultaneous Blitz Arena */
          <div class="pf-arena">
            {/* Compact Responsive Seat Strip (ring arc for 2..8 players, compact grid up to 24!) */}
            <div
              class={`pf-seat-strip${snapshot.players.length > 8 ? ' is-many' : ' is-ring-arc'}`}
              role="list"
              aria-label="Players in match"
            >
              {snapshot.players.map((p) => {
                const isTurn = !isBlitz && p.id === snapshot.turnPlayerId && p.alive && snapshot.phase === 'turn';
                const typing = !isBlitz ? liveTypingByPlayer[p.id] || '' : '';
                return (
                  <div
                    key={p.id}
                    role="listitem"
                    class={`pf-player-pill${isTurn ? ' is-turn' : ''}${p.safeThisRound ? ' is-safe' : ''}${!p.alive ? ' is-out' : ''}${p.id === myPlayerId && mode !== 'pass' ? ' is-self' : ''}`}
                  >
                    <div class="pf-pill-row">
                      <span class="pf-pill-buddy">
                        <TierSprite tier={getBuddyTier(p.id, p.isBot)} size={18} glow={isTurn} />
                      </span>
                      <span class="pf-pill-name">{p.name}</span>
                      <span
                        class={`pf-pill-hearts${heartPopIds[p.id] ? ' is-pop' : ''}`}
                        aria-label={`${p.hearts} hearts`}
                      >
                        {p.alive
                          ? '♥'.repeat(p.hearts) + '♡'.repeat(Math.max(0, rules.startingHearts - p.hearts))
                          : '💀'}
                      </span>
                    </div>
                    <div class="pf-pill-subrow">
                      <div class="pf-charge-track" title={`Extra-Heart Meter: ${p.heartCharge}%`}>
                        <div class="pf-charge-fill" style={{ width: `${Math.min(100, p.heartCharge)}%` }} />
                      </div>
                      {isBlitz && p.alive && (
                        <span class={`pf-safe-badge${p.safeThisRound ? ' is-locked' : ''}`}>
                          {p.safeThisRound
                            ? (p.roundWordsCount || 1) > 1
                              ? `⚡ ×${p.roundWordsCount}`
                              : '✓ SAFE'
                            : 'OPEN'}
                        </span>
                      )}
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

            {/* Active Prompt Card + Center Pufferfish + Blitz Clock */}
            <div class="pf-center-stage">
              <div class={`pf-prompt-banner${catBannerAnim ? ' is-newcat' : ''}`}>
                <div class="pf-prompt-meta">
                  <span>
                    {snapshot.currentPrompt.badge}
                    {snapshot.currentPrompt.authorName ? ` · by ${snapshot.currentPrompt.authorName}` : ''}
                  </span>
                  <span>
                    {isBlitz
                      ? `${snapshot.safeCount}/${snapshot.aliveCount} SAFE`
                      : `RALLY ${snapshot.rallyCount}`}
                    {!snapshot.currentPrompt.openJudge && snapshot.currentPrompt.totalAnswers > 0
                      ? ` · ${snapshot.currentPrompt.remainingAnswers} LEFT`
                      : ' · 🎉 OPEN TOPIC'}
                    {snapshot.suddenDeathActive ? ' · ⚡ SUDDEN DEATH' : ''}
                  </span>
                </div>
                <h2 class="pf-prompt-heading">{snapshot.currentPrompt.prompt}</h2>
                {isBlitz && (
                  <div class="pf-blitz-wave-bar">
                    <span class="pf-wave-mode-chip">
                      {snapshot.waveClaimMode === 'independent_blind'
                        ? '🔒 BLIND ROUND — NO SPOILERS'
                        : snapshot.waveClaimMode === 'trust_open'
                          ? '🎉 OPEN PARTY TOPIC — ANY CLEAN ANSWER'
                          : '⚡ SHARED RACE — FIRST TAKES IT'}
                    </span>
                    {snapshot.phase === 'turn' && snapshot.roundEndsAtMs > 0 && (
                      <span class={`pf-blitz-clock is-${snapshot.dangerStage}`}>
                        ⏱ {blitzSecLabel}s
                      </span>
                    )}
                  </div>
                )}
                {passRevealBanner && <div class="pf-pass-handoff">{passRevealBanner}</div>}
              </div>

              <div class="pf-puffer-center">
                {snapshot.phase === 'countdown' ? (
                  <div class="pf-countdown-badge">
                    {isBlitz ? 'BLITZ ROUND IN 3... 2... 🐡' : 'GET READY! 🐡'}
                  </div>
                ) : (
                  <div class="pf-puffer-rig">
                    {warmStandby && mode === 'bots' && (
                      <span class="pf-zzz" aria-hidden="true">
                        z z z
                      </span>
                    )}
                    {hitAnimSeq > 0 && <span key={hitAnimSeq} class="pf-shockwave" aria-hidden="true" />}
                    {floatingPop && (
                      <span key={floatingPop.seq} class="pf-rise-pop">
                        {floatingPop.text}
                      </span>
                    )}
                    <PufferMascot
                      stage={snapshot.dangerStage}
                      size={kbOpen ? 64 : 112}
                      suddenDeath={snapshot.suddenDeathActive}
                      isTyping={Boolean(guessText || activeTypingText)}
                      class={hitAnimSeq > 0 ? 'is-hit' : ''}
                    />
                    <div class="pf-puffer-shadow" aria-hidden="true" />
                  </div>
                )}

                <div class={`pf-turn-callout is-${snapshot.dangerStage}`}>
                  {snapshot.phase === 'exploding' && snapshot.lastExplosion ? (
                    snapshot.lastExplosion.squadClear ? (
                      <span>🎉 <strong>PERFECT SQUAD CLEAR!</strong> Next wave coming up...</span>
                    ) : (
                      <span>
                        💥 BOOM on <strong>{snapshot.lastExplosion.victimName}</strong>! (
                        {snapshot.lastExplosion.heartsRemaining}♥ left)
                      </span>
                    )
                  ) : warmStandby && mode === 'bots' ? (
                    <span>🎯 Type any answer &amp; press Enter to ignite the puffer!</span>
                  ) : isBlitz ? (
                    mePlayer?.safeThisRound ? (
                      isBlindRound ? (
                        <span>
                          🔒 <strong>LOCKED IN!</strong> Blind answers revealed at 0.0s ({snapshot.safeCount}/
                          {snapshot.aliveCount} safe)
                        </span>
                      ) : (
                        <span>
                          ✓ <strong>SAFE THIS WAVE!</strong> Keep typing extra unique words for ⚡ Overdrive hearts!
                        </span>
                      )
                    ) : mePlayer?.alive === false ? (
                      <span>👀 Eliminated — cheering from the deep!</span>
                    ) : (
                      <span>
                        ⚡ <strong>EVERYONE TYPE AT ONCE!</strong> Lock in an answer before <strong>{blitzSecLabel}s</strong>!
                      </span>
                    )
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

                {/* Missed Gems & Note Toast & Taunts */}
                {noteToast && (
                  <div class="pf-note-toast" key={noteToast.seq}>
                    💬 <strong>{noteToast.word}:</strong> “{noteToast.note}”
                  </div>
                )}

                {snapshot.phase === 'exploding' && snapshot.lastExplosion?.missedGems?.length ? (
                  <div class="pf-missed-gems">
                    Rare picks you could’ve used:{' '}
                    {snapshot.lastExplosion.missedGems.map((g) => (
                      <span
                        key={g.text}
                        class="pf-gem-pill"
                        style={{ borderColor: TIER_META[g.tier].color, color: TIER_META[g.tier].color }}
                      >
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

              {/* Host Override / Batch Dispute Rescue Pills (live in both 'turn' and 2.2s 'exploding' recap!) */}
              {disputeQueue.length > 0 && (snapshot.phase === 'turn' || snapshot.phase === 'exploding') && (
                <div class="pf-dispute-queue">
                  {disputeQueue.map((d) => (
                    <div key={`${d.turnSeq}-${d.normalizedWord}`} class="pf-dispute-bar">
                      <span>
                        Unlisted guess ({d.playerName}): <strong>“{d.rawWord}”</strong>
                      </span>
                      <button
                        type="button"
                        class="pf-override-btn"
                        onClick={() => handleOverrideDispute(d.normalizedWord, d.turnSeq)}
                      >
                        {isHost || mode !== 'live'
                          ? `ACCEPT “${d.rawWord}” ✓`
                          : `VOTE ACCEPT (${d.votes.length}) ✓`}
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Your Private Blind Locks + Recent Cleared Words Strip */}
              {!kbOpen && (blindWaveHits.words.length > 0 || snapshot.recentWords.length > 0) && (
                <div class="pf-recent-strip" aria-label="Recently played words">
                  {isBlindRound &&
                    blindWaveHits.waveSeq === snapshot.turnSeq &&
                    blindWaveHits.words.map((bw, idx) => (
                      <span key={`blind-${idx}`} class="pf-word-pill is-my-blind">
                        🔒 <strong>{bw}</strong> <small>Your secret lock</small>
                      </span>
                    ))}
                  {snapshot.recentWords.slice(-5).map((w) => (
                    <span key={w.seq} class="pf-word-pill" style={{ borderColor: TIER_META[w.tier].border }}>
                      <TierSprite tier={w.tier} size={14} />
                      <strong>{w.word}</strong>
                      <small>{w.playerName}</small>
                      {mode === 'live' && isHost && isBlitz && snapshot.phase === 'turn' && w.waveSeq === snapshot.turnSeq && (
                        <button
                          type="button"
                          class="pf-pill-del"
                          aria-label={`Veto ${w.word}`}
                          onClick={() => sendHostAction('veto_word', { seq: w.seq })}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Answer Input Dock */}
            <div class={`pf-dock${rejectJolt ? ' is-rejected' : ''}`}>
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
                    isBlitz
                      ? mePlayer?.safeThisRound
                        ? isBlindRound
                          ? '🔒 Answer locked! Waiting for wave reveal...'
                          : '✓ SAFE! Keep typing for +Heart Overdrive...'
                        : 'Type fast & hit Enter!'
                      : isMyTurn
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
                  {isBlitz ? 'LOCK IN ⚡' : 'PASS 🐡'}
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
                  <button type="button" class="pf-taunt-chip pf-copy-chip" onClick={handleCopyInvite}>
                    {inviteCopied ? 'LINK COPIED ✓' : `INVITE /P/${roomCode.toUpperCase()}`}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
