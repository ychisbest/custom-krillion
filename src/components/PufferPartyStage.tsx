import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import {
  DEFAULT_PUFFER_PACK_IDS,
  PUFFER_PACKS,
  diveConfigToPufferPacks,
  getPufferPacksByIds,
  type PufferCategoryPack,
} from '../data/pufferPacks.ts';
import { getVerticalDeck } from '../data/verticalDecks.ts';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { renderPufferCardPng } from '../lib/canvasCard.ts';
import { copyTextSafe, formatVoiceOverSafeStatus, getOwnedDives, saveOwnedDive } from '../lib/clipboard.ts';
import { normalizeImportedDiveJson } from '../lib/codec.ts';
import { parseBulkAnswers } from '../lib/matcher.ts';
import {
  requestMobileKeyboardSync,
  setMobileStagePinned,
  subscribeMobileKeyboard,
} from '../lib/mobileKeyboard.ts';
import {
  DEFAULT_PUFFER_RULES,
  PUFFER_BUDDIES,
  QUICK_TAUNTS,
  advanceAfterExplosion,
  applyHostOverride,
  beginTurnFromCountdown,
  computeWsReconnectDelayMs,
  createPufferRoomState,
  isTerminalWsCloseCode,
  resetRoomForMatch,
  resolveFuseExplosion,
  sanitizePufferBuddy,
  sanitizePufferName,
  sanitizePufferRules,
  submitTurnGuess,
  syncFuseDangerStage,
  toPublicRoomSnapshot,
  type CustomJudgeMode,
  type FuseSpeedPreset,
  type PublicPufferSnapshot,
  type PufferBuddyId,
  type PufferGameStyle,
  type PufferPlayer,
  type PufferRoomPhase,
  type PufferRoomState,
  type PufferRules,
} from '../lib/pufferEngine.ts';
import { TIER_META, type DiveConfig, type OwnedDiveRecord, type RarityTier } from '../lib/types.ts';
import { TierSprite } from './PixelSprites.tsx';
import PufferArenaCanvas, {
  computeRingLayout,
  type PufferArenaFxEvent,
} from './PufferArenaCanvas.tsx';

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

interface SeatSpeech {
  text: string;
  kind: 'ok' | 'rest' | 'bad';
  color?: string;
  seq: number;
}

interface SeatRisePop {
  seq: number;
  text: string;
  color: string;
  tier: RarityTier;
}

interface PublicRoomSummary {
  code: string;
  title?: string;
  queueKey: string;
  phase: string;
  humanCount: number;
  maxPlayers: number;
  gameStyle: PufferGameStyle;
}

const LAST_PLAYER_NAME_KEY = 'ck_last_player_name';
const LAST_BUDDY_KEY = 'ck_puffer_buddy';
const PUFFER_TOKEN_PREFIX = 'ck_puffer_tok_';
const PENDING_PUFFER_DIVE_KEY = 'ck_pending_puffer_dive';

const BUDDY_CATALOG: Array<{ id: PufferBuddyId; label: string; sub: string }> = [
  { id: 'krill', label: 'KRILL', sub: 'starter' },
  { id: 'schooler', label: 'SCHOOLER', sub: 'reef' },
  { id: 'squid', label: 'SQUID', sub: 'abyss' },
  { id: 'angler', label: 'ANGLER', sub: 'lure' },
  { id: 'jelly', label: 'JELLY', sub: 'drift' },
  { id: 'mantis', label: 'MANTIS', sub: 'boxer' },
];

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

function loadSavedBuddy(fallback: PufferBuddyId = 'krill'): PufferBuddyId {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(LAST_BUDDY_KEY);
    return raw ? sanitizePufferBuddy(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

function savePlayerBuddy(buddy: PufferBuddyId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_BUDDY_KEY, buddy);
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
    buddy: PUFFER_BUDDIES[i % PUFFER_BUDDIES.length],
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
    safeThisRound: false,
    roundWordsCount: 0,
    roundCanonicals: [],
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

function PixelHeartIcon({ empty = false }: { empty?: boolean }) {
  return (
    <svg viewBox="0 0 12 11" aria-hidden="true" shape-rendering="crispEdges">
      <path
        d="M2 0h3v1h2V0h3v1h1v1h1v4h-1v2H9v1H7v2H5V9H3V8H1V6H0V2h1V1h1z"
        fill={empty ? '#22365a' : '#ff5d8f'}
      />
      {!empty && <rect x="2" y="2" width="2" height="1" fill="#ffc2d6" />}
    </svg>
  );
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
      hostBuddy: 'krill',
      packs,
      rules: { ...DEFAULT_PUFFER_RULES, fuseSpeed: initialFuseSpeed },
      initialBots: 3,
    });
    resetRoomForMatch(room, 1000, true);
    localRoomRef.current = room;
    return toPublicRoomSnapshot(room);
  });

  // Live multiplayer DO WebSocket state
  const [roomCode, setRoomCode] = useState<string>('');
  const [liveMeta, setLiveMeta] = useState<PufferInitialMeta | null>(() =>
    typeof window !== 'undefined' ? window.__INITIAL_PUFFER_META__ || null : null
  );
  const [myPlayerId, setMyPlayerId] = useState<string>('p1');
  const [joinName, setJoinName] = useState<string>('You');
  const [selectedBuddy, setSelectedBuddy] = useState<PufferBuddyId>('krill');
  const [passNamesText, setPassNamesText] = useState<string>('Player 1, Player 2, Player 3');
  const [wsStatus, setWsStatus] = useState<'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed' | 'error'>('idle');
  const [reconnectAttempt, setReconnectAttempt] = useState<number>(0);
  const [canManualReconnect, setCanManualReconnect] = useState<boolean>(false);
  const [terminalCloseCode, setTerminalCloseCode] = useState<number | null>(null);
  const [liveError, setLiveError] = useState<string>('');
  const [creatingRoom, setCreatingRoom] = useState<boolean>(false);
  const [isMatchmaking, setIsMatchmaking] = useState<boolean>(false);
  const [matchmakeNote, setMatchmakeNote] = useState<string>('');
  const [publicRooms, setPublicRooms] = useState<PublicRoomSummary[]>([]);
  const [loadingRooms, setLoadingRooms] = useState<boolean>(false);
  const wsRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef<string>('');
  const lastTypingSentMsRef = useRef<number>(0);
  const wsGenRef = useRef<number>(0);
  const wsIntentionalCloseRef = useRef<boolean>(false);
  const wsParamsRef = useRef<{
    code: string;
    token: string;
    playerName: string;
    buddy: PufferBuddyId;
  } | null>(null);
  const supersededParamsRef = useRef<{
    code: string;
    token: string;
    playerName: string;
    buddy: PufferBuddyId;
  } | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const pongTimerRef = useRef<number | null>(null);
  const snapshotCodeRef = useRef<string>(snapshot.code);
  snapshotCodeRef.current = snapshot.code;
  const connectWebSocketRef = useRef<
    (
      code: string,
      token: string,
      playerName: string,
      buddyOverride?: PufferBuddyId,
      opts?: { attempt?: number; isReconnect?: boolean }
    ) => void
  >(() => {});

  // Arena & Per-Seat Visual State
  const [guessText, setGuessText] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'idle' | 'hit' | 'dup' | 'miss' | 'boom' | 'heart'; text: string }>({
    kind: 'idle',
    text: '',
  });
  const [noteToast, setNoteToast] = useState<{ word: string; note: string; seq: number } | null>(null);
  const [liveTypingByPlayer, setLiveTypingByPlayer] = useState<Record<string, string>>({});
  const [seatSpeechByPlayer, setSeatSpeechByPlayer] = useState<Record<string, SeatSpeech>>({});
  const [seatRiseByPlayer, setSeatRiseByPlayer] = useState<Record<string, SeatRisePop>>({});
  const [seatHitIds, setSeatHitIds] = useState<Record<string, number>>({});
  const [seatRecoverIds, setSeatRecoverIds] = useState<Record<string, number>>({});
  const [joiningSeatIds, setJoiningSeatIds] = useState<Record<string, number>>({});
  const [heartAnimByPlayer, setHeartAnimByPlayer] = useState<Record<string, 'pop' | 'gain'>>({});
  const [floatingTaunt, setFloatingTaunt] = useState<{ playerName: string; text: string; seq: number } | null>(null);
  const [passRevealBanner, setPassRevealBanner] = useState<string>('');
  const [blindWaveHits, setBlindWaveHits] = useState<{ waveSeq: number; words: string[] }>({
    waveSeq: 0,
    words: [],
  });
  const [clockNowMs, setClockNowMs] = useState<number>(() => Date.now());
  const [stageShake, setStageShake] = useState<boolean>(false);
  const [crtZapSeq, setCrtZapSeq] = useState<number>(0);
  const [screenFlashSeq, setScreenFlashSeq] = useState<number>(0);
  const [rejectJolt, setRejectJolt] = useState<boolean>(false);
  const [newCatBanner, setNewCatBanner] = useState<{ badge: string; prompt: string; seq: number } | null>(null);
  const prevHeartsRef = useRef<Record<string, number>>({});
  const prevPlayerIdsRef = useRef<Set<string>>(new Set());
  const prevPromptIdRef = useRef<string>(snapshot.currentPrompt.id);
  const lastTurnHolderRef = useRef<string>(snapshot.turnPlayerId);

  // Modals / Drawers / Sidebars
  const [showDeckDrawer, setShowDeckDrawer] = useState<boolean>(false);
  const [showCustomBuilder, setShowCustomBuilder] = useState<boolean>(false);
  const [showHowTo, setShowHowTo] = useState<boolean>(false);
  const [showMobileFeed, setShowMobileFeed] = useState<boolean>(false);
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

  // Stage geometry & mobile keyboard visualViewport resilience
  const stageRef = useRef<HTMLDivElement | null>(null);
  const doorGapRef = useRef<HTMLDivElement | null>(null);
  const pufferDomRef = useRef<HTMLDivElement | null>(null);
  const pufferPosRef = useRef<{ x: number; y: number; flying: boolean }>({ x: 600, y: 380, flying: false });
  const fxQueueRef = useRef<PufferArenaFxEvent[]>([]);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 1200, h: 760 });
  const [ringSettled, setRingSettled] = useState<boolean>(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [rawKbOpen, setRawKbOpen] = useState<boolean>(false);
  const [rawKbTight, setRawKbTight] = useState<boolean>(false);
  const [crowdInputFocused, setCrowdInputFocused] = useState<boolean>(false);

  const prevDangerRef = useRef<string>('calm');
  const prevPhaseRef = useRef<string>(snapshot.phase);
  const lastHeartbeatMsRef = useRef<number>(0);
  const warmStandbyRef = useRef<boolean>(warmStandby);
  warmStandbyRef.current = warmStandby;
  const modeRef = useRef<LocalOrLiveMode>(mode);
  modeRef.current = mode;
  const myPlayerIdRef = useRef<string>(myPlayerId);
  myPlayerIdRef.current = myPlayerId;

  const isBlitz = snapshot.rules.gameStyle === 'blitz';
  const isBlindRound = isBlitz && snapshot.waveClaimMode === 'independent_blind';
  const isHost = myPlayerId === snapshot.hostId;
  const isConnectedLiveRoom = mode === 'live' && Boolean(roomCode);
  const activePlayer = snapshot.players.find((p) => p.id === snapshot.turnPlayerId) || snapshot.players[0];
  const mePlayer = snapshot.players.find((p) => p.id === myPlayerId);

  const needsLiveRoomHub = mode === 'live' && !roomCode;
  const waitingForJoin = mode === 'live' && Boolean(roomCode) && wsStatus === 'idle' && !tokenRef.current;
  const connectingOrFailedLive =
    mode === 'live' && Boolean(roomCode) && wsStatus !== 'idle' && snapshot.code === 'local1';
  const isActiveMatchPhase = !needsLiveRoomHub && !waitingForJoin && !connectingOrFailedLive;
  const showRightSidebar = isActiveMatchPhase && (snapshot.phase === 'lobby' || snapshot.phase === 'turn' || snapshot.phase === 'countdown' || snapshot.phase === 'exploding');
  const canPinActiveRound =
    isActiveMatchPhase &&
    !showDeckDrawer &&
    !showHowTo &&
    !showMobileFeed &&
    snapshot.phase !== 'finished' &&
    snapshot.phase !== 'lobby';
  const canPinLobbyCrowd =
    isActiveMatchPhase &&
    !showDeckDrawer &&
    !showHowTo &&
    !showMobileFeed &&
    snapshot.phase === 'lobby' &&
    showCrowdForm &&
    crowdInputFocused;
  const canPinStage = canPinActiveRound || canPinLobbyCrowd;
  const isActiveRoundKbPinned = canPinActiveRound && rawKbOpen;
  const isLobbyCrowdKbPinned = canPinLobbyCrowd && rawKbOpen;
  const kbOpen = isActiveRoundKbPinned || isLobbyCrowdKbPinned;
  const kbTight = kbOpen && rawKbTight;

  const measureStageRef = useRef<() => void>(() => {});

  // Measure amphitheater stage container smoothly with ResizeObserver
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 120 && rect.height > 120) {
        setStageSize((cur) =>
          Math.abs(cur.w - rect.width) > 2 || Math.abs(cur.h - rect.height) > 2
            ? { w: Math.round(rect.width), h: Math.round(rect.height) }
            : cur
        );
      }
    };
    measureStageRef.current = measure;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const settleId = window.setTimeout(() => setRingSettled(true), 80);
    return () => {
      measureStageRef.current = () => {};
      ro.disconnect();
      window.clearTimeout(settleId);
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const raf1 = window.requestAnimationFrame(() => measureStageRef.current());
    const tId = window.setTimeout(() => measureStageRef.current(), 120);
    return () => {
      window.cancelAnimationFrame(raf1);
      window.clearTimeout(tId);
    };
  }, [kbOpen, snapshot.phase]);

  // Build seat list for 360-degree elliptical coral-perch ring (includes dimmed open lobby perches up to 8!)
  const ringEntries = useMemo(() => {
    const list: Array<{ key: string; player: PufferPlayer | null; isOpenSlot: boolean }> = snapshot.players.map((p) => ({
      key: p.id,
      player: p,
      isOpenSlot: false,
    }));
    if (mode === 'live' && snapshot.phase === 'lobby') {
      const targetPerches = Math.min(8, Math.max(2, snapshot.rules.maxPlayers));
      for (let i = list.length; i < targetPerches; i++) {
        list.push({ key: `open-${i}`, player: null, isOpenSlot: true });
      }
    }
    return list;
  }, [snapshot.players, snapshot.phase, snapshot.rules.maxPlayers, mode]);

  const ringLayout = useMemo(
    () =>
      computeRingLayout(
        ringEntries.map((r) => r.key),
        stageSize.w,
        stageSize.h,
        {
          hasRightSidebar: showRightSidebar,
          kbOpen,
          isLobby: snapshot.phase === 'lobby',
        }
      ),
    [ringEntries, stageSize.w, stageSize.h, showRightSidebar, kbOpen, snapshot.phase]
  );

  const seatPosById = useMemo(() => {
    const map = new Map<string, (typeof ringLayout.seats)[number]>();
    for (const s of ringLayout.seats) map.set(s.id, s);
    return map;
  }, [ringLayout]);

  const seatPosRef = useRef(seatPosById);
  seatPosRef.current = seatPosById;
  const ringCenterRef = useRef({ x: ringLayout.centerX, y: ringLayout.centerY });
  ringCenterRef.current = { x: ringLayout.centerX, y: ringLayout.centerY };

  // Compute pufferfish target coordinate (sleeps/hovers in center; flies to active holder in Classic turn!)
  const pufferTarget = useMemo(() => {
    if (needsLiveRoomHub) {
      if (stageSize.w < 1100 && doorGapRef.current && stageRef.current) {
        const sRect = stageRef.current.getBoundingClientRect();
        const gRect = doorGapRef.current.getBoundingClientRect();
        if (gRect.height > 20) {
          return {
            x: Math.round(stageSize.w * 0.5),
            y: Math.round(gRect.top - sRect.top + gRect.height * 0.48),
          };
        }
        return { x: Math.round(stageSize.w * 0.5), y: 245 };
      }
      return {
        x: Math.round(stageSize.w * 0.5),
        y: Math.round(Math.min(stageSize.h, 880) * 0.55),
      };
    }

    if (
      waitingForJoin ||
      connectingOrFailedLive ||
      warmStandby ||
      snapshot.phase === 'lobby' ||
      snapshot.phase === 'countdown' ||
      snapshot.phase === 'finished' ||
      isBlitz
    ) {
      return {
        x: ringLayout.centerX,
        y: ringLayout.centerY + 6,
      };
    }

    const holderSeat = seatPosById.get(snapshot.turnPlayerId);
    if (!holderSeat || holderSeat.overflow) {
      return { x: ringLayout.centerX, y: ringLayout.centerY + 6 };
    }
    // Fly midway across the clearing toward the active perch without overlapping the creature or nameplate
    return {
      x: Math.round(ringLayout.centerX + (holderSeat.x - ringLayout.centerX) * 0.56),
      y: Math.round(ringLayout.centerY + (holderSeat.y - ringLayout.centerY) * 0.46 - 12),
    };
  }, [
    needsLiveRoomHub,
    waitingForJoin,
    connectingOrFailedLive,
    warmStandby,
    snapshot.phase,
    snapshot.turnPlayerId,
    isBlitz,
    ringLayout.centerX,
    ringLayout.centerY,
    stageSize.w,
    stageSize.h,
    seatPosById,
  ]);

  const pufferTargetRef = useRef(pufferTarget);
  pufferTargetRef.current = pufferTarget;

  // Smooth RAF parabolic flight controller for `.pf-puffer` (updates transform directly -> zero React re-renders)
  useEffect(() => {
    const startX = pufferTargetRef.current.x;
    const startY = pufferTargetRef.current.y;
    pufferPosRef.current = { x: startX, y: startY, flying: false };
    if (pufferDomRef.current) {
      pufferDomRef.current.style.transform = `translate3d(${startX}px, ${startY}px, 0)`;
    }

    let rafId = 0;
    let curX = startX;
    let curY = startY;
    let flightStartX = startX;
    let flightStartY = startY;
    let flightGoalX = startX;
    let flightGoalY = startY;
    let flightStartMs = 0;
    const FLIGHT_MS = 460;

    const tick = (now: number) => {
      const target = pufferTargetRef.current;
      if (Math.hypot(target.x - flightGoalX, target.y - flightGoalY) > 6) {
        flightStartX = curX;
        flightStartY = curY;
        flightGoalX = target.x;
        flightGoalY = target.y;
        flightStartMs = now;
      }

      const elapsed = now - flightStartMs;
      let isFlying = false;
      if (flightStartMs > 0 && elapsed < FLIGHT_MS && Math.hypot(flightGoalX - flightStartX, flightGoalY - flightStartY) > 12) {
        const t = Math.min(1, elapsed / FLIGHT_MS);
        const ease = 1 - Math.pow(1 - t, 3);
        const arcLift = Math.sin(t * Math.PI) * 34;
        curX = flightStartX + (flightGoalX - flightStartX) * ease;
        curY = flightStartY + (flightGoalY - flightStartY) * ease - arcLift;
        isFlying = true;
      } else {
        curX += (target.x - curX) * 0.25;
        curY += (target.y - curY) * 0.25;
      }

      pufferPosRef.current = { x: curX, y: curY, flying: isFlying };
      if (pufferDomRef.current) {
        pufferDomRef.current.style.transform = `translate3d(${Math.round(curX)}px, ${Math.round(curY)}px, 0)`;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  function pushFxEvent(ev: Omit<PufferArenaFxEvent, 'seq'>) {
    fxQueueRef.current.push({
      ...ev,
      seq: Date.now() + Math.random(),
    });
  }

  function showSeatSpeech(playerId: string, text: string, kind: 'ok' | 'rest' | 'bad', color?: string) {
    const seq = Date.now() + Math.floor(Math.random() * 1000);
    setSeatSpeechByPlayer((prev) => ({
      ...prev,
      [playerId]: { text, kind, color, seq },
    }));
    if (kind === 'ok') {
      window.setTimeout(() => {
        setSeatSpeechByPlayer((cur) => {
          const entry = cur[playerId];
          if (!entry || entry.seq !== seq) return cur;
          return { ...cur, [playerId]: { ...entry, kind: 'rest' } };
        });
      }, 1250);
    } else if (kind === 'bad') {
      window.setTimeout(() => {
        setSeatSpeechByPlayer((cur) => {
          const entry = cur[playerId];
          if (!entry || entry.seq !== seq) return cur;
          const next = { ...cur };
          delete next[playerId];
          return next;
        });
      }, 1450);
    }
  }

  function triggerSeatRise(playerId: string, label: string, tier: RarityTier, color: string) {
    const seq = Date.now() + Math.floor(Math.random() * 1000);
    setSeatRiseByPlayer((prev) => ({
      ...prev,
      [playerId]: { seq, text: label, tier, color },
    }));
    window.setTimeout(() => {
      setSeatRiseByPlayer((cur) => {
        if (cur[playerId]?.seq !== seq) return cur;
        const copy = { ...cur };
        delete copy[playerId];
        return copy;
      });
    }, 1700);
  }

  function triggerHitFxForPlayer(playerId: string, word: string, tier: RarityTier, chargeAdded: number, gainedHeart: boolean) {
    const color =
      gainedHeart ? '#ffd166' : tier === 'plankton' ? '#d2e4ff' : TIER_META[tier].color;
    const seat = seatPosRef.current.get(playerId);
    const ctr = ringCenterRef.current;
    const sx = seat && !seat.overflow ? seat.x : ctr.x;
    const sy = seat && !seat.overflow ? seat.y : ctr.y;

    showSeatSpeech(playerId, word, 'ok', color);
    triggerSeatRise(
      playerId,
      gainedHeart ? '+1 HEART! ♥' : `+${chargeAdded}% ${TIER_META[tier].shortLabel.toUpperCase()}`,
      tier,
      color
    );

    pushFxEvent({
      kind: gainedHeart ? 'heart' : 'hit',
      x: sx,
      y: sy - 26,
      color,
      intense: gainedHeart || tier === 'krillion' || tier === 'deep_cut',
    });
    pushFxEvent({
      kind: 'pass',
      x: sx,
      y: sy - 26,
      toX: ctr.x,
      toY: ctr.y,
      color,
    });
  }

  function triggerExplosionFx(victimIds: string[]) {
    setStageShake(true);
    setCrtZapSeq((s) => s + 1);
    setScreenFlashSeq((s) => s + 1);
    window.setTimeout(() => setStageShake(false), 520);

    const ctr = ringCenterRef.current;
    const targets = victimIds.length > 0 ? victimIds : [snapshot.turnPlayerId];
    const hitStamp: Record<string, number> = {};
    for (const vid of targets) {
      hitStamp[vid] = Date.now();
      const seat = seatPosRef.current.get(vid);
      pushFxEvent({
        kind: 'boom',
        x: seat && !seat.overflow ? seat.x : ctr.x,
        y: seat && !seat.overflow ? seat.y - 24 : ctr.y,
      });
    }
    setSeatHitIds((prev) => ({ ...prev, ...hitStamp }));
    window.setTimeout(() => {
      setSeatHitIds((cur) => {
        const next = { ...cur };
        const rec: Record<string, number> = {};
        for (const vid of targets) {
          if (next[vid] === hitStamp[vid]) {
            delete next[vid];
            rec[vid] = Date.now();
          }
        }
        if (Object.keys(rec).length > 0) {
          setSeatRecoverIds((rCur) => ({ ...rCur, ...rec }));
          window.setTimeout(() => {
            setSeatRecoverIds((r2) => {
              const rCopy = { ...r2 };
              for (const vid of Object.keys(rec)) {
                if (rCopy[vid] === rec[vid]) delete rCopy[vid];
              }
              return rCopy;
            });
          }, 920);
        }
        return next;
      });
    }, 1500);
  }

  function triggerRejectJolt(playerId?: string, badWord?: string) {
    setRejectJolt(true);
    window.setTimeout(() => setRejectJolt(false), 360);
    if (playerId && badWord) {
      showSeatSpeech(playerId, badWord, 'bad');
    }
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
    playerBuddy?: PufferBuddyId;
    passNamesCsv?: string;
  }) {
    const nextRules = opts.nextRules ?? rules;
    const nextDive = opts.dive !== undefined ? opts.dive : customDiveConfig;
    const nextDiveCode = opts.diveCode !== undefined ? opts.diveCode : customDiveCode;
    const nextPackIds = opts.packIds ?? selectedPackIds;
    const packs = resolveActivePacks(nextPackIds, nextRules, nextDive, nextDiveCode);
    const nowMs = Date.now();

    const hostLabel = sanitizePufferName(opts.playerDisplayName || joinName || 'You', 'You');
    const hostBuddy = opts.playerBuddy || selectedBuddy;
    const room = createPufferRoomState({
      code: 'local1',
      title: nextDive?.title || (packs.length === 1 ? packs[0].title : 'Custom Puffer Party'),
      customDiveCode: nextDiveCode || null,
      isCustomDeck: Boolean(nextDive),
      hostId: 'p1',
      hostName: hostLabel,
      hostBuddy,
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
        .slice(0, 8);
      const seatNames = parsedNames.length >= 2 ? parsedNames : [hostLabel, 'Player 2'];
      room.players = makePassPlayers(seatNames, nextRules.startingHearts);
      room.players[0].buddy = hostBuddy;
      room.turnPlayerId = room.players[0].id;
    }

    resetRoomForMatch(room, nowMs, true);
    localRoomRef.current = room;
    setWarmStandby(Boolean(opts.standby));
    setMyPlayerId('p1');
    setSnapshot(toPublicRoomSnapshot(room));
    setLiveTypingByPlayer({});
    setSeatSpeechByPlayer({});
    setSeatRiseByPlayer({});
    setSeatHitIds({});
    setFeedback({ kind: 'idle', text: '' });
    setBlindWaveHits({ waveSeq: 0, words: [] });
    setGuessText('');
    setCardPreviewUrl('');
    setPassRevealBanner('');
  }

  function clearWsTimers() {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (pongTimerRef.current !== null) {
      window.clearTimeout(pongTimerRef.current);
      pongTimerRef.current = null;
    }
  }

  function clearPongWatchdog() {
    if (pongTimerRef.current !== null) {
      window.clearTimeout(pongTimerRef.current);
      pongTimerRef.current = null;
    }
  }

  function closeActiveSocket(intentional = true) {
    wsIntentionalCloseRef.current = intentional;
    wsGenRef.current += 1;
    clearWsTimers();
    const cur = wsRef.current;
    wsRef.current = null;
    if (cur) {
      try {
        cur.close(1000, intentional ? 'User left room' : 'Replacing socket');
      } catch {}
    }
    if (intentional) {
      wsParamsRef.current = null;
      supersededParamsRef.current = null;
      setReconnectAttempt(0);
      setCanManualReconnect(false);
      setTerminalCloseCode(null);
      setWsStatus('idle');
    }
  }

  function armPongWatchdog(ws: WebSocket, gen: number, timeoutMs = 6000) {
    if (pongTimerRef.current !== null) return;
    pongTimerRef.current = window.setTimeout(() => {
      pongTimerRef.current = null;
      if (gen === wsGenRef.current && wsRef.current === ws && !wsIntentionalCloseRef.current) {
        const params = wsParamsRef.current;
        if (params) {
          connectWebSocketRef.current(params.code, params.token, params.playerName, params.buddy, {
            attempt: 0,
            isReconnect: true,
          });
        } else {
          try {
            ws.close(4000, 'Heartbeat timeout');
          } catch {}
        }
      }
    }, timeoutMs);
  }

  function connectWebSocket(
    code: string,
    token: string,
    playerName: string,
    buddyOverride?: PufferBuddyId,
    opts?: { attempt?: number; isReconnect?: boolean }
  ) {
    if (typeof window === 'undefined') return;
    let attempt = opts?.attempt ?? 0;
    const isReconnect = Boolean(opts?.isReconnect);
    const resolvedBuddy = buddyOverride || selectedBuddy;

    closeActiveSocket(false);
    wsIntentionalCloseRef.current = false;
    supersededParamsRef.current = null;
    const gen = ++wsGenRef.current;
    wsParamsRef.current = { code, token, playerName, buddy: resolvedBuddy };

    setWsStatus(isReconnect ? 'reconnecting' : 'connecting');
    setReconnectAttempt(attempt);
    setTerminalCloseCode(null);
    if (!isReconnect) {
      setCanManualReconnect(false);
      setLiveError('');
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams();
    if (token) qs.set('token', token);
    if (playerName) qs.set('name', playerName);
    qs.set('buddy', resolvedBuddy);
    const wsUrl = `${proto}//${window.location.host}/api/puffer/rooms/${encodeURIComponent(code)}/ws?${qs.toString()}`;

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;
    let opened = false;

    heartbeatTimerRef.current = window.setInterval(() => {
      if (gen === wsGenRef.current && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send('ping');
          armPongWatchdog(ws, gen, 6000);
        } catch {}
      }
    }, 22_000);

    ws.addEventListener('open', () => {
      if (gen !== wsGenRef.current) return;
      clearPongWatchdog();
      opened = true;
      attempt = 0;
      setWsStatus('open');
      setReconnectAttempt(0);
      setCanManualReconnect(false);
      setTerminalCloseCode(null);
      setLiveError('');
    });

    ws.addEventListener('message', (ev) => {
      if (gen !== wsGenRef.current) return;
      clearPongWatchdog();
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
        myPlayerIdRef.current = pid;
        setMyPlayerId(pid);
        tokenRef.current = tok;
        if (tok && wsParamsRef.current?.code === code) {
          wsParamsRef.current = { ...wsParamsRef.current, token: tok };
        }
        try {
          if (tok) window.sessionStorage.setItem(`${PUFFER_TOKEN_PREFIX}${code}`, tok);
        } catch {}
        if (msg.snapshot) {
          const snap = msg.snapshot as PublicPufferSnapshot;
          setSnapshot(snap);
          setRules(snap.rules);
          prevPhaseRef.current = snap.phase;
        }
        if (!isReconnect) {
          trackEvent('puffer_room_join', { mode: 'live', room_code: code });
        }
        return;
      }

      if (msg.type === 'snapshot' && msg.snapshot) {
        const snap = msg.snapshot as PublicPufferSnapshot;
        const wasPhase = prevPhaseRef.current;
        setSnapshot(snap);
        setRules(snap.rules);
        if ((wasPhase === 'lobby' || wasPhase === 'finished') && (snap.phase === 'countdown' || snap.phase === 'turn')) {
          trackEvent('puffer_start', {
            mode: 'live',
            style: snap.rules.gameStyle,
            players: snap.players.length,
            public_match: Boolean(snap.isPublicMatch),
            rematch: wasPhase === 'finished',
          });
        }
        if (snap.phase === 'turn' && wasPhase !== 'turn') {
          setLiveTypingByPlayer({});
          setSeatSpeechByPlayer({});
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
        const pid = String(msg.playerId || '');
        setFloatingTaunt({ playerName: pName, text: tauntText, seq: Date.now() });
        if (pid) showSeatSpeech(pid, tauntText, 'ok', '#ff5d8f');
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
            playerId?: string;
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
          if (item.playerId) {
            triggerHitFxForPlayer(
              item.playerId,
              item.word,
              item.tier,
              item.chargeAdded,
              Boolean(item.gainedHeart)
            );
          }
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
          setFeedback({
            kind: item.gainedHeart ? 'heart' : 'hit',
            text: msg.squadClear
              ? `🎉 PERFECT SQUAD CLEAR! ${item.playerName} played "${item.word}"`
              : `${item.playerName}: "${item.word}" (${TIER_META[item.tier].shortLabel} · +${item.chargeAdded}%${suffix})`,
          });
        } else if (kind === 'locked') {
          const tier = (msg.tier as RarityTier) || 'schooler';
          const pid = String(msg.playerId || '');
          abyssalAudio.playHit(tier);
          if (pid) {
            triggerHitFxForPlayer(
              pid,
              '🔒 LOCKED',
              tier,
              0,
              Boolean(msg.gainedHeart)
            );
          }
          setFeedback({
            kind: msg.gainedHeart ? 'heart' : 'hit',
            text: `🔒 ${String(msg.playerName || 'Player')} locked an answer! (${TIER_META[tier].shortLabel})`,
          });
        } else if (kind === 'duplicate') {
          abyssalAudio.playPufferDuplicate();
          const pid = String(msg.playerId || myPlayerId);
          triggerRejectJolt(pid, String(msg.word || 'DUP!'));
          setFeedback({
            kind: 'dup',
            text: `ALREADY TAKEN — "${String(msg.word || '')}" was already played!`,
          });
        } else if (kind === 'miss') {
          abyssalAudio.playNoEcho();
          const pid = String(msg.playerId || myPlayerId);
          triggerRejectJolt(pid, String(msg.word || 'MISS'));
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
          const item = msg.item as { playerId?: string; word: string; playerName: string };
          abyssalAudio.playPufferPass('schooler', false);
          if (item.playerId) {
            triggerHitFxForPlayer(item.playerId, item.word, 'schooler', 28, false);
          }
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
        const boom = msg.explosion as {
          victimId?: string;
          victims?: Array<{ id: string; eliminated?: boolean }>;
          squadClear?: boolean;
          eliminated?: boolean;
        } | undefined;
        const vids = boom?.victims?.length
          ? boom.victims.map((v) => v.id)
          : boom?.victimId
            ? [boom.victimId]
            : [];
        if (!boom?.squadClear) {
          triggerExplosionFx(vids);
        }
        setLiveTypingByPlayer({});
        setFeedback({ kind: 'boom', text: boom?.squadClear ? '🎉 PERFECT SQUAD CLEAR!' : 'BOOM! The pufferfish exploded!' });
        return;
      }

      if (msg.type === 'session_closed') {
        const closeCode = Number(msg.code ?? 0);
        const reason = String(msg.reason || '');
        wsIntentionalCloseRef.current = true;
        clearWsTimers();
        if (wsRef.current === ws) wsRef.current = null;
        setWsStatus('closed');
        setCanManualReconnect(false);
        setTerminalCloseCode(closeCode || 1000);
        supersededParamsRef.current = closeCode === 4001 ? wsParamsRef.current : null;
        wsParamsRef.current = null;
        if (closeCode === 4002 || closeCode === 4003) {
          tokenRef.current = '';
          try {
            window.sessionStorage.removeItem(`${PUFFER_TOKEN_PREFIX}${code}`);
          } catch {}
        }
        if (closeCode === 4001) {
          setLiveError('Connected in another tab.');
        } else if (closeCode === 4002) {
          setLiveError('You were removed from the room by host.');
        } else if (closeCode === 4003) {
          setLiveError('Room closed after 20 minutes of inactivity.');
        } else {
          setLiveError(reason || 'Disconnected from live room.');
        }
        try {
          ws.close(1000, 'Acknowledged session_closed');
        } catch {}
        return;
      }

      if (msg.type === 'error') {
        setLiveError(String(msg.error || 'Room error'));
      }
    });

    ws.addEventListener('close', (ev) => {
      if (gen === wsGenRef.current) {
        if (heartbeatTimerRef.current !== null) {
          window.clearInterval(heartbeatTimerRef.current);
          heartbeatTimerRef.current = null;
        }
        clearPongWatchdog();
      }
      if (gen !== wsGenRef.current || wsIntentionalCloseRef.current) return;
      if (wsRef.current === ws) wsRef.current = null;

      if (isTerminalWsCloseCode(ev.code)) {
        wsIntentionalCloseRef.current = true;
        setWsStatus('closed');
        setCanManualReconnect(false);
        setTerminalCloseCode(ev.code);
        supersededParamsRef.current = ev.code === 4001 ? wsParamsRef.current : null;
        wsParamsRef.current = null;
        if (ev.code === 4002 || ev.code === 4003) {
          tokenRef.current = '';
          try {
            window.sessionStorage.removeItem(`${PUFFER_TOKEN_PREFIX}${code}`);
          } catch {}
        }
        if (ev.code === 4001) {
          setLiveError('Connected in another tab.');
        } else if (ev.code === 4002) {
          setLiveError('You were removed from the room by host.');
        } else if (ev.code === 4003) {
          setLiveError('Room closed after 20 minutes of inactivity.');
        } else {
          setLiveError('Disconnected from live room.');
        }
        return;
      }

      const scheduleNextRetry = () => {
        if (gen !== wsGenRef.current || wsIntentionalCloseRef.current) return;
        const delay = computeWsReconnectDelayMs(attempt);
        if (delay !== null) {
          setWsStatus('reconnecting');
          setReconnectAttempt(attempt + 1);
          setCanManualReconnect(true);
          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null;
            if (gen !== wsGenRef.current || wsIntentionalCloseRef.current) return;
            const params = wsParamsRef.current;
            if (!params) return;
            connectWebSocketRef.current(params.code, params.token, params.playerName, params.buddy, {
              attempt: attempt + 1,
              isReconnect: true,
            });
          }, delay);
        } else {
          setWsStatus('closed');
          setCanManualReconnect(true);
          setLiveError('Connection lost. Tap Reconnect to rejoin the room.');
        }
      };

      // Fast-fail if handshake failed (!opened) and room DO is missing/404, invalid/400, or full/409
      if (!opened && (snapshotCodeRef.current === 'local1' || attempt === 0)) {
        const hadToken = Boolean(wsParamsRef.current?.token);
        fetch(`/api/puffer/rooms/${encodeURIComponent(code)}`, { cache: 'no-store' })
          .then(async (r) => {
            const m = (await r.json().catch(() => null)) as PufferInitialMeta | null;
            return { status: r.status, m };
          })
          .then(({ status, m }) => {
            if (gen !== wsGenRef.current || wsIntentionalCloseRef.current) return;
            if (status === 400) {
              wsIntentionalCloseRef.current = true;
              wsParamsRef.current = null;
              setWsStatus('closed');
              setCanManualReconnect(false);
              setLiveError('Invalid room code.');
              return;
            }
            if (m?.ok && !m.exists) {
              wsIntentionalCloseRef.current = true;
              tokenRef.current = '';
              wsParamsRef.current = null;
              try {
                window.sessionStorage.removeItem(`${PUFFER_TOKEN_PREFIX}${code}`);
              } catch {}
              setWsStatus('closed');
              setCanManualReconnect(false);
              setLiveError('Room not found or expired.');
              return;
            }
            const hCount = m?.humanCount ?? 0;
            const mPlayers = m?.maxPlayers ?? 8;
            if (!hadToken && m?.ok && m.exists && hCount >= mPlayers) {
              wsIntentionalCloseRef.current = true;
              wsParamsRef.current = null;
              setWsStatus('closed');
              setCanManualReconnect(false);
              setLiveError(`Room is full (${hCount}/${mPlayers} players).`);
              return;
            }
            scheduleNextRetry();
          })
          .catch(() => {
            scheduleNextRetry();
          });
        return;
      }

      scheduleNextRetry();
    });

    ws.addEventListener('error', () => {
      if (gen !== wsGenRef.current || wsIntentionalCloseRef.current) return;
      setWsStatus((prev) => (prev === 'reconnecting' || prev === 'connecting' ? prev : 'error'));
    });
  }

  connectWebSocketRef.current = connectWebSocket;

  function handleManualReconnect() {
    const params = wsParamsRef.current || supersededParamsRef.current || (roomCode
      ? {
          code: roomCode,
          token: tokenRef.current,
          playerName: sanitizePufferName(joinName || 'Diver', 'Diver'),
          buddy: selectedBuddy,
        }
      : null);
    if (!params) return;
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    setLiveError('');
    connectWebSocket(params.code, params.token, params.playerName, params.buddy, {
      attempt: 0,
      isReconnect: true,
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
      savePlayerBuddy(selectedBuddy);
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
          buddy: selectedBuddy,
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
      try {
        if (window.location.pathname !== targetUrl) {
          window.history.pushState(null, '', targetUrl);
        }
      } catch {}
      setRoomCode(data.code);
      setMode('live');
      connectWebSocket(data.code, data.sessionToken, cleanName, selectedBuddy);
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
    rulesOverride?: Partial<PufferRules>;
  }) {
    if (creatingRoom || isMatchmaking) return;
    setCreatingRoom(true);
    setLiveError('');
    try {
      const cleanName = sanitizePufferName(opts?.hostNameOverride || joinName || 'Host', 'Host');
      savePlayerName(cleanName);
      savePlayerBuddy(selectedBuddy);
      const effectiveDiveCode = opts?.diveCodeOverride ?? customDiveCode;
      const effectiveDeck = opts?.customDeckOverride ?? customDiveConfig;
      const baseRules = opts?.rulesOverride ? { ...rules, ...opts.rulesOverride } : rules;
      const nextRules = opts?.gameStyleOverride
        ? sanitizePufferRules({
            ...baseRules,
            gameStyle: opts.gameStyleOverride,
            maxPlayers: opts.gameStyleOverride === 'blitz' && effectiveDeck ? 24 : baseRules.maxPlayers,
          })
        : sanitizePufferRules(baseRules);

      const res = await fetch('/api/puffer/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostName: cleanName,
          hostBuddy: selectedBuddy,
          title: effectiveDeck?.title || deckLabel,
          diveCode: effectiveDiveCode || undefined,
          customDeck: effectiveDeck && !effectiveDiveCode ? effectiveDeck : undefined,
          packIds: effectiveDeck ? undefined : selectedPackIds,
          rules: nextRules,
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
      trackEvent('puffer_room_create', {
        has_custom_dive: Boolean(effectiveDiveCode || effectiveDeck),
        style: nextRules.gameStyle,
        max_players: nextRules.maxPlayers,
      });
      try {
        window.sessionStorage.setItem(`${PUFFER_TOKEN_PREFIX}${data.code}`, data.sessionToken);
      } catch {}
      const targetUrl = data.roomUrl || `/p/${encodeURIComponent(data.code)}/`;
      try {
        if (window.location.pathname !== targetUrl) {
          window.history.pushState(null, '', targetUrl);
        }
      } catch {}
      setRules(nextRules);
      setRoomCode(data.code);
      setMode('live');
      connectWebSocket(data.code, data.sessionToken, cleanName, selectedBuddy);
    } catch {
      setLiveError('Network error creating room.');
    } finally {
      setCreatingRoom(false);
    }
  }

  // Initial hydrate: AdSense guard, saved profile/buddy, deep-link queries, or live /p/:code/ reconnect
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);

    if (window.location.pathname.startsWith('/puffer-party') && params.has('dive')) {
      window.location.replace(`/p/${window.location.search}`);
      return;
    }

    const saved = loadSavedName('');
    const savedBuddy = loadSavedBuddy('krill');
    setSelectedBuddy(savedBuddy);
    if (saved) {
      setJoinName(saved);
    }
    if (localRoomRef.current && !initialRoomCode) {
      const room = localRoomRef.current;
      const p1 = room.players.find((p) => p.id === 'p1');
      if (p1) {
        if (saved) p1.name = saved;
        p1.buddy = savedBuddy;
        const botPool = PUFFER_BUDDIES.filter((b) => b !== savedBuddy);
        let bi = 0;
        for (const pl of room.players) {
          if (pl.isBot) pl.buddy = botPool[bi++ % botPool.length];
        }
        setSnapshot(toPublicRoomSnapshot(room));
      }
    }

    setOwnedDives(getOwnedDives());

    const diveParam = (params.get('dive') || '').trim().toLowerCase();
    const deckParam = (params.get('deck') || '').trim().toLowerCase();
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
        connectWebSocket(initialRoomCode, storedTok, saved || 'Host', savedBuddy);
      }
      return () => {
        closeActiveSocket(true);
      };
    }

    if (isQuickMatchParam) {
      const targetStyle = styleParam || 'blitz';
      setRules((prev) => sanitizePufferRules({ ...prev, gameStyle: targetStyle }));
      void handleQuickMatch('public', targetStyle, undefined, saved || 'Diver');
      return () => {
        closeActiveSocket(true);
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
            return () => {
              closeActiveSocket(true);
            };
          }
        }
      } catch {}
    }

    if (diveParam && /^[a-z0-9_-]{4,16}$/.test(diveParam)) {
      if (isAutoMatchParam) {
        const targetStyle = styleParam || 'blitz';
        void handleQuickMatch('dive', targetStyle, diveParam, saved || 'Diver');
        return () => {
          closeActiveSocket(true);
        };
      }
      if (isAutoLiveParam) {
        void handleHostLiveRoom({
          diveCodeOverride: diveParam,
          gameStyleOverride: styleParam || 'blitz',
          hostNameOverride: saved || 'Host',
        });
        return () => {
          closeActiveSocket(true);
        };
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
            playerBuddy: savedBuddy,
          });
        })
        .catch(() => {});
    } else if (deckParam) {
      const vDeck = getVerticalDeck(deckParam);
      if (vDeck) {
        const nextRules = sanitizePufferRules({
          ...DEFAULT_PUFFER_RULES,
          gameStyle: styleParam || 'blitz',
          fuseSpeed: 'chill',
          maxPlayers: 24,
        });
        setRules(nextRules);
        setCustomDiveConfig(vDeck.dive);
        setCustomDeckTitle(vDeck.dive.title);
        setCustomRounds(diveConfigToDrafts(vDeck.dive));
        setDeckLabel(`Edition: ${vDeck.shortLabel}`);
        setMode('live');
        rebuildLocalMatch({
          targetMode: 'bots',
          dive: vDeck.dive,
          nextRules,
          standby: true,
          playerDisplayName: saved || 'You',
          playerBuddy: savedBuddy,
        });
      }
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
          playerBuddy: savedBuddy,
        });
      }
    }

    return () => {
      closeActiveSocket(true);
    };
  }, []);

  // Proactive mobile visibilitychange / online recovery + zombie-socket heartbeat watchdog
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const recoverIfNeeded = () => {
      if (document.visibilityState === 'hidden') return;
      if (modeRef.current !== 'live' || wsIntentionalCloseRef.current || !wsParamsRef.current) return;
      const cur = wsRef.current;
      if (!cur || cur.readyState === WebSocket.CLOSED || cur.readyState === WebSocket.CLOSING) {
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        const params = wsParamsRef.current;
        connectWebSocketRef.current(params.code, params.token, params.playerName, params.buddy, {
          attempt: 0,
          isReconnect: true,
        });
        return;
      }
      if (cur.readyState === WebSocket.OPEN) {
        try {
          cur.send('ping');
          armPongWatchdog(cur, wsGenRef.current, 4000);
        } catch {
          const params = wsParamsRef.current;
          if (params) {
            connectWebSocketRef.current(params.code, params.token, params.playerName, params.buddy, {
              attempt: 0,
              isReconnect: true,
            });
          } else {
            try {
              cur.close(4000, 'Resume check failed');
            } catch {}
          }
        }
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        recoverIfNeeded();
      }
    };
    const handleOnline = () => {
      recoverIfNeeded();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  // Poll live Public Rooms while on Entry Door (`/p/`)
  useEffect(() => {
    if (!needsLiveRoomHub) return;
    let cancelled = false;
    const loadRooms = async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      setLoadingRooms(true);
      try {
        const res = await fetch('/api/puffer/matchmake');
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; rooms?: PublicRoomSummary[] };
        if (!cancelled && data.ok && Array.isArray(data.rooms)) {
          setPublicRooms(data.rooms);
        }
      } catch {} finally {
        if (!cancelled) setLoadingRooms(false);
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void loadRooms();
      }
    };
    void loadRooms();
    const id = window.setInterval(() => {
      void loadRooms();
    }, 12_000);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [needsLiveRoomHub]);

  // Smooth tick for countdown (3/2/1), Blitz timer / fuse bar, and lobby autoStart countdown
  useEffect(() => {
    const needsFastTick =
      snapshot.phase === 'countdown' ||
      (snapshot.phase === 'turn' &&
        (snapshot.rules.gameStyle === 'blitz' || (!warmStandby && mode !== 'live')));
    const needsLobbyTick =
      (snapshot.phase === 'lobby' && snapshot.autoStartAtMs > 0) ||
      (snapshot.phase === 'finished' && snapshot.autoRematchAtMs > 0);
    if (!needsFastTick && !needsLobbyTick) return;

    setClockNowMs(Date.now());
    const id = window.setInterval(() => setClockNowMs(Date.now()), needsFastTick ? 100 : 350);
    return () => window.clearInterval(id);
  }, [snapshot.phase, snapshot.rules.gameStyle, snapshot.roundEndsAtMs, snapshot.autoStartAtMs, snapshot.autoRematchAtMs, warmStandby, mode]);

  // Subscribe to global visualViewport controller and sync conditional stage pinning
  useEffect(() => {
    return subscribeMobileKeyboard((snap) => {
      setRawKbOpen(snap.open);
      setRawKbTight(snap.tight);
    });
  }, []);

  useEffect(() => {
    if (!showCrowdForm || snapshot.phase !== 'lobby') {
      setCrowdInputFocused(false);
    }
  }, [showCrowdForm, snapshot.phase]);

  useEffect(() => {
    setMobileStagePinned('puffer', kbOpen);
    return () => setMobileStagePinned('puffer', false);
  }, [kbOpen]);

  // Track hearts & joining players for crisp pop/gain/join animations
  useEffect(() => {
    const prevH = prevHeartsRef.current;
    const heartAnims: Record<string, 'pop' | 'gain'> = {};
    const nextH: Record<string, number> = {};
    const prevIds = prevPlayerIdsRef.current;
    const nextIds = new Set<string>();
    const newlyJoined: Record<string, number> = {};

    for (const p of snapshot.players) {
      nextIds.add(p.id);
      nextH[p.id] = p.hearts;
      if (typeof prevH[p.id] === 'number' && prevH[p.id] !== p.hearts) {
        heartAnims[p.id] = p.hearts < prevH[p.id] ? 'pop' : 'gain';
      }
      if (prevIds.size > 0 && !prevIds.has(p.id)) {
        newlyJoined[p.id] = Date.now();
      }
    }

    prevHeartsRef.current = nextH;
    prevPlayerIdsRef.current = nextIds;

    if (Object.keys(heartAnims).length > 0) {
      setHeartAnimByPlayer((cur) => ({ ...cur, ...heartAnims }));
      window.setTimeout(() => {
        setHeartAnimByPlayer((cur) => {
          const copy = { ...cur };
          for (const k of Object.keys(heartAnims)) delete copy[k];
          return copy;
        });
      }, 900);
    }

    if (Object.keys(newlyJoined).length > 0) {
      setJoiningSeatIds((cur) => ({ ...cur, ...newlyJoined }));
      window.setTimeout(() => {
        setJoiningSeatIds((cur) => {
          const copy = { ...cur };
          for (const k of Object.keys(newlyJoined)) {
            if (copy[k] === newlyJoined[k]) delete copy[k];
          }
          return copy;
        });
      }, 750);
    }
  }, [snapshot.players]);

  // Swoosh new category banner across screen when category changes
  useEffect(() => {
    if (prevPromptIdRef.current !== snapshot.currentPrompt.id) {
      prevPromptIdRef.current = snapshot.currentPrompt.id;
      const seq = Date.now();
      setNewCatBanner({
        badge: snapshot.currentPrompt.badge,
        prompt: snapshot.currentPrompt.prompt,
        seq,
      });
      const id = window.setTimeout(() => {
        setNewCatBanner((cur) => (cur?.seq === seq ? null : cur));
      }, 1400);
      return () => window.clearTimeout(id);
    }
  }, [snapshot.currentPrompt.id, snapshot.currentPrompt.badge, snapshot.currentPrompt.prompt]);

  // Trigger pass spark across clearing whenever active holder changes in Classic
  useEffect(() => {
    const prevHolder = lastTurnHolderRef.current;
    lastTurnHolderRef.current = snapshot.turnPlayerId;
    if (
      !isBlitz &&
      prevHolder &&
      prevHolder !== snapshot.turnPlayerId &&
      snapshot.phase === 'turn'
    ) {
      const from = seatPosRef.current.get(prevHolder);
      const to = seatPosRef.current.get(snapshot.turnPlayerId);
      if (from && to && !from.overflow && !to.overflow) {
        pushFxEvent({ kind: 'pass', x: from.x, y: from.y - 24, toX: to.x, toY: to.y - 24, color: '#4de3ff' });
      }
    }
  }, [snapshot.turnPlayerId, snapshot.phase, isBlitz]);

  // Danger sound escalation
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
          const boom = resolveFuseExplosion(room, nowMs, modeRef.current === 'bots');
          abyssalAudio.playPufferExplode();
          const vids = boom?.victims?.length
            ? boom.victims.map((v) => v.id)
            : boom?.victimId
              ? [boom.victimId]
              : [];
          if (!boom?.squadClear) {
            triggerExplosionFx(vids);
          }
          setLiveTypingByPlayer({});
          setFeedback({
            kind: 'boom',
            text: boom?.squadClear ? '🎉 PERFECT SQUAD CLEAR!' : `BOOM! ${boom?.victimName || 'Player'} got spiked!`,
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
                triggerHitFxForPlayer(
                  plan.botId,
                  outcome.blindLocked ? '🔒 LOCKED' : outcome.item.word,
                  outcome.item.tier,
                  outcome.item.chargeAdded,
                  Boolean(outcome.item.gainedHeart)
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
              triggerHitFxForPlayer(
                plan.botId,
                outcome.item.word,
                outcome.item.tier,
                outcome.item.chargeAdded,
                Boolean(outcome.item.gainedHeart)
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

  function handleSelectBuddy(buddyId: PufferBuddyId) {
    setSelectedBuddy(buddyId);
    savePlayerBuddy(buddyId);
    if (mode === 'live' && wsRef.current?.readyState === WebSocket.OPEN && (snapshot.phase === 'lobby' || snapshot.phase === 'finished')) {
      wsRef.current.send(JSON.stringify({ type: 'set_buddy', buddy: buddyId }));
    } else if (localRoomRef.current && mode !== 'live') {
      const room = localRoomRef.current;
      const p1 = room.players.find((p) => p.id === 'p1');
      if (p1) {
        p1.buddy = buddyId;
        const botPool = PUFFER_BUDDIES.filter((b) => b !== buddyId);
        let bi = 0;
        for (const pl of room.players) {
          if (pl.isBot) pl.buddy = botPool[bi++ % botPool.length];
        }
        setSnapshot(toPublicRoomSnapshot(room));
      }
    }
  }

  function handleGuessInput(val: string) {
    if (snapshot.phase !== 'turn' || !isMyTurn) return;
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
    if (!raw || snapshot.phase !== 'turn' || !isMyTurn) return;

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
      inputRef.current?.focus({ preventScroll: true });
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
      triggerHitFxForPlayer(
        responderId,
        outcome.item.word,
        outcome.item.tier,
        outcome.item.chargeAdded,
        Boolean(outcome.item.gainedHeart)
      );
      setGuessText('');
      setLiveTypingByPlayer({});
      if (outcome.blindLocked) {
        setBlindWaveHits((prev) => ({
          waveSeq: room.turnSeq,
          words: [...prev.words, outcome.item.word],
        }));
      }
      if (outcome.item.note) {
        const tSeq = Date.now();
        setNoteToast({ word: outcome.item.word, note: outcome.item.note, seq: tSeq });
        window.setTimeout(() => setNoteToast((cur) => (cur?.seq === tSeq ? null : cur)), 3800);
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
      triggerRejectJolt(responderId, outcome.word);
      setFeedback({
        kind: 'dup',
        text: `ALREADY TAKEN! Try a different word than "${outcome.word}"`,
      });
    } else if (outcome.kind === 'miss') {
      abyssalAudio.playNoEcho();
      triggerRejectJolt(responderId, outcome.word);
      setFeedback({
        kind: 'miss',
        text: `NO ECHO — "${outcome.word}" not in list. Keep typing or tap Accept Anyway!`,
      });
      setSnapshot(toPublicRoomSnapshot(room));
    }
    inputRef.current?.focus({ preventScroll: true });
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
      triggerHitFxForPlayer(
        res.item.playerId,
        res.item.word,
        'schooler',
        28,
        Boolean(res.item.gainedHeart)
      );
      setGuessText('');
      setFeedback({
        kind: 'hit',
        text: `ACCEPTED ANYWAY: "${res.item.word}" locked in!`,
      });
      setSnapshot(toPublicRoomSnapshot(room));
      inputRef.current?.focus({ preventScroll: true });
    }
  }

  function handleJoinExistingLiveRoom(e: Event) {
    e.preventDefault();
    if (!roomCode) return;
    const clean = sanitizePufferName(joinName, 'Diver');
    savePlayerName(clean);
    savePlayerBuddy(selectedBuddy);
    connectWebSocket(roomCode, '', clean, selectedBuddy);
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
    trackEvent('puffer_invite_copy', { mode: 'live', ok, room_code: roomCode });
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
    closeActiveSocket(true);
    setMode(next);
    setRoomCode('');
    rebuildLocalMatch({
      targetMode: next,
      standby: next === 'bots',
    });
  }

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

  function handleLeaveLiveRoom() {
    closeActiveSocket(true);
    if (window.location.pathname.startsWith('/p/')) {
      window.location.href = '/p/';
    } else {
      switchLocalMode('bots');
    }
  }

  const blitzMsRemaining =
    isBlitz && snapshot.roundEndsAtMs > 0 ? Math.max(0, snapshot.roundEndsAtMs - clockNowMs) : 0;
  const blitzSecLabel = (blitzMsRemaining / 1000).toFixed(1);
  const autoStartSec =
    snapshot.autoStartAtMs > 0 ? Math.max(0, Math.ceil((snapshot.autoStartAtMs - clockNowMs) / 1000)) : 0;
  const autoRematchSec =
    snapshot.autoRematchAtMs > 0 ? Math.max(0, Math.ceil((snapshot.autoRematchAtMs - clockNowMs) / 1000)) : 0;
  const countdownNum =
    snapshot.phase === 'countdown' && snapshot.countdownEndsAtMs > 0
      ? Math.max(1, Math.min(3, Math.ceil((snapshot.countdownEndsAtMs - clockNowMs) / 800)))
      : 3;

  // Fuse progress fill fraction (exact wave progress in Blitz, calm/swelling/critical indicator in Classic)
  const fuseFillFrac = (() => {
    if (snapshot.phase !== 'turn') return 0;
    if (isBlitz && snapshot.roundEndsAtMs > 0) {
      const approxDur = rules.fuseSpeed === 'chill' ? 20_000 : rules.fuseSpeed === 'chaos' ? 11_000 : 15_500;
      return Math.max(0.04, Math.min(1, 1 - blitzMsRemaining / approxDur));
    }
    if (snapshot.dangerStage === 'critical') return 0.9;
    if (snapshot.dangerStage === 'swelling') return 0.62;
    return 0.25;
  })();

  // Determine which 5 puffer sprites is `.on`
  const pufferActiveStage: 'sleep' | '0' | '1' | '2' | '3' = (() => {
    if (needsLiveRoomHub || waitingForJoin || connectingOrFailedLive || warmStandby || snapshot.phase === 'lobby') {
      return 'sleep';
    }
    if (snapshot.phase === 'exploding' || snapshot.dangerStage === 'exploded') return '3';
    if (snapshot.dangerStage === 'critical') return '2';
    if (snapshot.dangerStage === 'swelling') return '1';
    return '0';
  })();

  const disputeQueue =
    snapshot.pendingDisputes && snapshot.pendingDisputes.length > 0
      ? snapshot.pendingDisputes
      : snapshot.pendingDispute
        ? [snapshot.pendingDispute]
        : [];

  const overflowSeats = ringEntries.filter((_, i) => i >= 10);
  const winnerPlayerId =
    snapshot.phase === 'finished'
      ? snapshot.summary?.winnerId ||
        snapshot.players.find((p) => p.alive && !p.spectator)?.id ||
        null
      : null;

  const myResponderId = mode === 'pass' ? snapshot.turnPlayerId : myPlayerId;
  const activeTypingText = liveTypingByPlayer[snapshot.turnPlayerId] || '';

  return (
    <div
      ref={stageRef}
      class={`pf-root pf-stage${kbOpen ? ' is-kb-open' : ''}${kbTight ? ' is-kb-tight' : ''}${isBlitz ? ' is-blitz' : ''}${stageShake ? ' ds-shake' : ''}`}
      data-phase={snapshot.phase}
      data-mode={needsLiveRoomHub || waitingForJoin ? 'door' : snapshot.phase === 'lobby' ? 'lobby' : 'round'}
      data-danger={snapshot.dangerStage}
      data-crowded={ringLayout.crowded ? '' : undefined}
      data-tight={ringLayout.tight ? '' : undefined}
      data-kb-open={kbOpen ? '1' : '0'}
      data-kb-tight={kbTight ? '1' : '0'}
      data-kb-pin-host={canPinStage ? '1' : undefined}
      data-kb-stage-pinned={kbOpen ? '1' : undefined}
      data-kb-crowd={isLobbyCrowdKbPinned ? '1' : undefined}
    >
      {/* z:0 Full-bleed 16-bit Pixel-Art Coral-Reef Amphitheater Backdrop */}
      <div class="pf-reef" aria-hidden="true">
        <picture>
          <source media="(max-width: 767px)" srcSet="/art/puffer/reef-mobile.png" />
          <img src="/art/puffer/reef-desktop.png" alt="" class="pf-reef-img" />
        </picture>
      </div>

      {/* z:1 Background Ocean Canvas + z:4 Foreground Particle VFX Canvas */}
      <PufferArenaCanvas
        width={stageSize.w}
        height={stageSize.h}
        centerX={ringLayout.centerX}
        centerY={ringLayout.centerY}
        rx={ringLayout.rx}
        ry={ringLayout.ry}
        phase={snapshot.phase}
        dangerStage={snapshot.dangerStage}
        isDoor={needsLiveRoomHub || waitingForJoin || connectingOrFailedLive}
        pufferPosRef={pufferPosRef}
        fxQueueRef={fxQueueRef}
      />

      {/* z:3 360-Degree Coral-Perch Player Ring + RAF Parabolic Flying Puffer */}
      <div class="pf-world">
        {isActiveMatchPhase && (
          <div
            class={`pf-ring${ringSettled ? ' settled' : ''}`}
            role="list"
            aria-label="Players around the coral ring"
          >
            {ringEntries.slice(0, 10).map((entry) => {
              const seat = seatPosById.get(entry.key);
              if (!seat) return null;
              const p = entry.player;

              if (entry.isOpenSlot || !p) {
                return (
                  <div
                    key={entry.key}
                    role="listitem"
                    class="pf-seat open"
                    style={{
                      transform: `translate3d(${seat.x}px, ${seat.y}px, 0) scale(${seat.scale})`,
                      zIndex: seat.zIndex,
                    }}
                  >
                    <div class="pf-seat-in">
                      <img src="/art/puffer/perch.png" alt="" class="pf-perch" />
                      <div class="pf-plate">
                        <span class="pf-name">OPEN</span>
                      </div>
                    </div>
                  </div>
                );
              }

              const buddy = sanitizePufferBuddy(p.buddy, p.id);
              const isHold = !isBlitz && snapshot.phase === 'turn' && p.id === snapshot.turnPlayerId && p.alive && !warmStandby;
              const isHit = Boolean(seatHitIds[p.id]);
              const isRecover = !isHit && Boolean(seatRecoverIds[p.id]);
              const isOut = !p.alive;
              const isWin = winnerPlayerId === p.id;
              const isJoining = Boolean(joiningSeatIds[p.id]);
              const isAway = mode === 'live' && !p.connected && !p.isBot;
              const isMe = p.id === myPlayerId && mode !== 'pass';

              // Determine active speech bubble for this perch
              const liveDraft =
                snapshot.phase === 'turn' &&
                ((p.id === myResponderId && isMyTurn && guessText) ||
                  (!isBlitz && isHold && liveTypingByPlayer[p.id]));
              const typedString =
                p.id === myResponderId && isMyTurn && guessText
                  ? guessText
                  : !isBlitz && isHold
                    ? liveTypingByPlayer[p.id] || ''
                    : '';
              const speech = seatSpeechByPlayer[p.id];
              const rise = seatRiseByPlayer[p.id];
              const heartAnim = heartAnimByPlayer[p.id];
              const maxHearts = Math.max(rules.startingHearts, p.hearts);

              const seatClass = [
                'pf-seat',
                seat.faceLeft ? 'face-l' : '',
                isHold ? 'hold' : '',
                isHit ? 'hit' : '',
                isRecover ? 'recover' : '',
                isOut ? 'out' : '',
                isWin ? 'win' : '',
                isJoining ? 'joining' : '',
                isAway ? 'away' : '',
                isMe ? 'me' : '',
                isBlitz && p.safeThisRound ? 'safe' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <div
                  key={p.id}
                  role="listitem"
                  class={seatClass}
                  style={{
                    transform: `translate3d(${seat.x}px, ${seat.y}px, 0) scale(${seat.scale})`,
                    zIndex: seat.zIndex,
                  }}
                >
                  <div class="pf-seat-in">
                    {/* Floating speech chip & caret above creature */}
                    {liveDraft ? (
                      <div class="pf-say ds-chip on caret">{typedString}</div>
                    ) : speech ? (
                      <div
                        class={`pf-say ds-chip on ${speech.kind}${speech.kind === 'bad' ? ' ds-reject-shake' : ''}`}
                        style={speech.color ? ({ '--cc': speech.color } as Record<string, string>) : undefined}
                      >
                        {speech.text}
                      </div>
                    ) : isBlitz && p.safeThisRound && p.alive && snapshot.phase === 'turn' ? (
                      <div class="pf-say ds-chip on rest" style={{ '--cc': '#6ee7b7' } as Record<string, string>}>
                        {(p.roundWordsCount || 1) > 1 ? `⚡ ×${p.roundWordsCount}` : '✓ SAFE'}
                      </div>
                    ) : null}

                    {/* Floating Tier Rarity Pop */}
                    {rise && (
                      <div
                        key={rise.seq}
                        class="pf-rise"
                        style={{ '--tc': rise.color } as Record<string, string>}
                      >
                        <TierSprite tier={rise.tier} size={18} />
                        <span>{rise.text}</span>
                      </div>
                    )}

                    {/* Pixel Buddy Sprite hovering on rocky coral perch */}
                    <div class="pf-spr-wrap">
                      <img
                        src={`/art/puffer/buddy-${buddy}.png`}
                        alt={p.name}
                        class="pf-spr"
                      />
                    </div>
                    <img src="/art/puffer/perch.png" alt="" class="pf-perch" />

                    {/* Name + Pixel Hearts + Extra-Heart Meter */}
                    <div class="pf-plate">
                      <span class="pf-name">
                        {p.name}
                        {p.id === snapshot.hostId && mode === 'live' ? ' ★' : ''}
                      </span>
                      <div class="pf-row">
                        <div
                          class="pf-hearts"
                          style={{ '--hearts': maxHearts } as Record<string, number>}
                          aria-label={`${p.hearts} hearts`}
                        >
                          {Array.from({ length: maxHearts }, (_, hi) => {
                            const empty = hi >= p.hearts;
                            const animCls =
                              heartAnim === 'pop' && hi === p.hearts
                                ? ' pop'
                                : heartAnim === 'gain' && hi === p.hearts - 1
                                  ? ' gain'
                                  : '';
                            return (
                              <span key={hi} class={`pf-heart${empty ? ' empty' : ''}${animCls}`}>
                                <PixelHeartIcon empty={empty} />
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div
                      class={`pf-meter pf-seat-meter${p.heartCharge >= 90 ? ' full' : ''}`}
                      title={`Extra-Heart Meter: ${p.heartCharge}%`}
                    >
                      <i
                        style={{
                          width: `${Math.min(100, Math.max(0, p.heartCharge))}%`,
                          background: p.heartCharge >= 90 ? '#ffd166' : 'linear-gradient(90deg, #4de3ff, #ffd166)',
                        }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Overflow strip for 11..24 Blitz seats so large classrooms fit cleanly */}
        {isActiveMatchPhase && overflowSeats.length > 0 && (
          <div class="pf-overflow-rail" aria-label="Additional classroom seats">
            {overflowSeats.map((entry) => {
              const p = entry.player;
              if (!p) return null;
              return (
                <span key={p.id} class={`pf-overflow-chip${p.safeThisRound ? ' is-safe' : ''}${!p.alive ? ' is-out' : ''}`}>
                  {p.name} {p.alive ? `♥${p.hearts}` : '💀'} {p.safeThisRound ? '✓' : ''}
                </span>
              );
            })}
          </div>
        )}

        {/* Flying / Swelling 5-Stage Pixel Pufferfish + Seabed Shadow + z z z */}
        <div
          ref={pufferDomRef}
          class={`pf-puffer${pufferActiveStage === '2' ? ' furious' : ''}${pufferActiveStage === 'sleep' ? ' sleeping' : ''}`}
          style={{ zIndex: isActiveMatchPhase ? 600 : 4 }}
          aria-hidden="true"
        >
          <div class="pf-puffer-shadow" />
          {pufferActiveStage === 'sleep' && <span class="pf-zz">z z z</span>}
          <div class={`pf-pbody is-${pufferActiveStage}`}>
            <img src="/art/puffer/puffer-sleep.png" alt="" class={pufferActiveStage === 'sleep' ? 'on' : ''} />
            <img src="/art/puffer/puffer-0.png" alt="" class={pufferActiveStage === '0' ? 'on' : ''} />
            <img src="/art/puffer/puffer-1.png" alt="" class={pufferActiveStage === '1' ? 'on' : ''} />
            <img src="/art/puffer/puffer-2.png" alt="" class={pufferActiveStage === '2' ? 'on' : ''} />
            <img src="/art/puffer/puffer-3.png" alt="" class={pufferActiveStage === '3' ? 'on' : ''} />
          </div>
        </div>
      </div>

      {/* z:5..12 Atmospheric Overlays: Vignette, Danger Edge Throb, Flash, CRT Scanlines */}
      <div class="ds-vignette" aria-hidden="true" />
      <div class={`ds-edge${snapshot.dangerStage === 'critical' ? ' danger' : ''}`} aria-hidden="true" />
      {screenFlashSeq > 0 && <div key={screenFlashSeq} class="ds-flash pf-boom-flash" aria-hidden="true" />}
      <div key={crtZapSeq} class={`ds-crt${crtZapSeq > 0 ? ' zap' : ''}`} aria-hidden="true" />

      {/* Minimal 2-Pill Floating Top Corner Controls (zero clutter over reef clearing) */}
      <div class="pf-corner-tools">
        {!needsLiveRoomHub && !waitingForJoin && !connectingOrFailedLive && (
          <div class="pf-corner-pills" role="group" aria-label="Arena controls">
            {mode === 'live' ? (
              <button type="button" class="pf-mini-action is-cyan" onClick={handleCopyInvite}>
                {inviteCopied ? 'COPIED ✓' : `INVITE ${roomCode.toUpperCase()}`}
              </button>
            ) : (
              <button
                type="button"
                class="pf-mini-action is-cyan"
                disabled={isMatchmaking || creatingRoom}
                onClick={() => handleQuickMatch('public', rules.gameStyle || 'blitz')}
              >
                {isMatchmaking ? 'MATCHING...' : '⚡ PLAY LIVE'}
              </button>
            )}
            <button
              type="button"
              class={`pf-mini-action${showDeckDrawer ? ' is-on' : ''}`}
              aria-expanded={showDeckDrawer ? 'true' : 'false'}
              onClick={() => setShowDeckDrawer((s) => !s)}
            >
              ⚙ MENU
            </button>
          </div>
        )}
        {needsLiveRoomHub && (
          <div class="pf-corner-pills">
            <button
              type="button"
              class="pf-mini-action is-cyan"
              onClick={() => {
                setShowDeckDrawer(true);
                setShowCustomBuilder(true);
              }}
            >
              ✨ CUSTOM DECK
            </button>
            <button type="button" class="pf-mini-action" onClick={() => setShowDeckDrawer(true)}>
              ⚙ PACKS &amp; RULES
            </button>
          </div>
        )}
      </div>

      {/* Mobile Feed Toggle Button (< 1100px) during active room / lobby */}
      {isActiveMatchPhase && (
        <button
          type="button"
          class={`pf-chat-btn${showMobileFeed ? ' on' : ''}`}
          aria-label="Toggle live feed and room info"
          onClick={() => setShowMobileFeed((v) => !v)}
        >
          <svg viewBox="0 0 20 18" aria-hidden="true">
            <path d="M1 1h18v12H7l-4 4v-4H1V1zm3 3v2h12V4H4zm0 4v2h9V8H4z" fill="currentColor" />
          </svg>
          {snapshot.recentWords.length > 0 && <span class="pf-badge">{snapshot.recentWords.length}</span>}
        </button>
      )}

      {/* Non-blocking connection recovery & terminal disconnect notice during active live room */}
      {isActiveMatchPhase &&
        mode === 'live' &&
        (wsStatus === 'reconnecting' || wsStatus === 'closed' || wsStatus === 'error') && (
          <div
            class={`pf-reconnect-banner${!canManualReconnect && wsStatus !== 'reconnecting' ? ' is-terminal' : ''}`}
            role="status"
            aria-live="polite"
          >
            <span class="pf-reconnect-text">
              {wsStatus === 'reconnecting'
                ? `↻ RECONNECTING (${Math.max(1, reconnectAttempt)}/6)...`
                : canManualReconnect
                  ? '⚠ CONNECTION LOST'
                  : `⚠ ${liveError || 'DISCONNECTED'}`}
            </span>
            {(wsStatus === 'reconnecting' || canManualReconnect) && (
              <button type="button" class="pf-reconnect-btn" onClick={handleManualReconnect}>
                {wsStatus === 'reconnecting' ? 'RETRY NOW' : '↻ RECONNECT'}
              </button>
            )}
            {!canManualReconnect && wsStatus !== 'reconnecting' && terminalCloseCode === 4001 && (
              <button type="button" class="pf-reconnect-btn" onClick={handleManualReconnect}>
                USE THIS TAB
              </button>
            )}
            {!canManualReconnect && wsStatus !== 'reconnecting' && (
              <button type="button" class="pf-reconnect-btn" onClick={handleLeaveLiveRoom}>
                ← LEAVE
              </button>
            )}
          </div>
        )}

      {/* =====================================================================
         VIEW 1: STREAMLINED LIVE ENTRY HUB (/p/)
         ===================================================================== */}
      {needsLiveRoomHub && (
        <div class="pf-door">
          <div class="pf-door-title">
            <h1 class="ds-title">PUFFER PARTY</h1>
            <p class="ds-tagline">PASS OR POP · LIVE ARENA</p>
          </div>

          {(customDiveCode || customDiveConfig) && (
            <div class="pf-door-custom-banner pf-panel" role="region" aria-label="Loaded custom quiz launch options">
              <span class="ck-section-kicker">
                {customDiveCode ? `QUIZ /D/${customDiveCode.toUpperCase()}/` : 'CUSTOM DECK'} ·{' '}
                {customDiveConfig?.prompts.length || 1} ROUNDS
              </span>
              <strong>{customDiveConfig?.title || deckLabel}</strong>
              <div class="pf-hub-quick-row">
                {customDiveCode && (
                  <button
                    type="button"
                    class="ds-begin-btn pf-door-btn"
                    disabled={isMatchmaking || creatingRoom}
                    onClick={() => handleQuickMatch('dive', rules.gameStyle || 'blitz', customDiveCode)}
                  >
                    {isMatchmaking ? 'MATCHING...' : '⚡ QUICK MATCH'}
                  </button>
                )}
                <button
                  type="button"
                  class="ds-begin-btn pf-door-btn is-alt"
                  disabled={creatingRoom || isMatchmaking}
                  onClick={() => handleHostLiveRoom()}
                >
                  {creatingRoom ? 'CREATING...' : '🔒 HOST PRIVATE ROOM'}
                </button>
                <button type="button" class="pf-privacy" onClick={() => switchLocalMode('bots')}>
                  🤖 SOLO VS BOTS
                </button>
              </div>
            </div>
          )}

          {/* Open gap on mobile so the sleeping puffer shines above the cards; desktop has open center between columns */}
          <div ref={doorGapRef} class="pf-door-gap" aria-hidden="true" />

          <div class="pf-door-cols">
            {/* LEFT COLUMN: IDENTITY + INSTANT LAUNCH */}
            <div class="pf-door-col">
              <section class="pf-panel pf-quick">
                <div class="pf-panel-heading">
                  <h3>READY TO DIVE</h3>
                  <button type="button" class="pf-howto-trigger" onClick={() => setShowHowTo(true)}>
                    RULES
                  </button>
                </div>
                <label class="pf-field">
                  <span class="label">YOUR NAME</span>
                  <input
                    type="text"
                    maxLength={18}
                    value={joinName}
                    onInput={(e) => {
                      const val = (e.currentTarget as HTMLInputElement).value;
                      setJoinName(val);
                      if (val.trim()) savePlayerName(val);
                    }}
                    placeholder="what the ring calls you"
                    class="ds-input"
                  />
                </label>

                <div class="pf-keys" role="group" aria-label="Select your sea creature buddy">
                  {BUDDY_CATALOG.map((b) => {
                    const active = selectedBuddy === b.id;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        class="pf-key"
                        aria-pressed={active ? 'true' : 'false'}
                        onClick={() => handleSelectBuddy(b.id)}
                      >
                        <img src={`/art/puffer/buddy-${b.id}.png`} alt="" />
                        <span>{b.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div class="pf-modes" style={{ marginTop: '12px' }}>
                  <div class="pf-mode">
                    <button
                      type="button"
                      class="ds-begin-btn"
                      disabled={isMatchmaking || creatingRoom}
                      onClick={() => handleQuickMatch('public', rules.gameStyle || 'blitz')}
                    >
                      {isMatchmaking ? 'MATCHING...' : '▶ PLAY LIVE NOW'}
                    </button>
                    <span class="pf-hint">instant online blitz</span>
                  </div>
                  <div class="pf-mode pf-host-panel">
                    <button
                      type="button"
                      class="ds-begin-btn"
                      disabled={creatingRoom || isMatchmaking}
                      onClick={() => handleHostLiveRoom()}
                    >
                      {creatingRoom ? 'CREATING...' : '🔒 HOST PRIVATE'}
                    </button>
                    <span class="pf-hint">invite friends with 1 link</span>
                  </div>
                </div>

                <div class="pf-host-row">
                  <button
                    type="button"
                    class="pf-privacy"
                    disabled={creatingRoom || isMatchmaking}
                    onClick={() =>
                      handleHostLiveRoom({
                        gameStyleOverride: 'blitz',
                        rulesOverride: { startingHearts: 1, fuseSpeed: 'chaos', suddenDeathSec: 120 },
                      })
                    }
                  >
                    ⚡ 1♥ SUDDEN DEATH
                  </button>
                  <button type="button" class="pf-privacy" onClick={() => switchLocalMode('bots')}>
                    🤖 WARM UP VS BOTS
                  </button>
                  <button type="button" class="pf-privacy" onClick={() => switchLocalMode('pass')}>
                    🛋 PASS &amp; PLAY
                  </button>
                </div>
                {liveError && <p class="pf-err">{liveError}</p>}
              </section>
            </div>

            {/* RIGHT COLUMN: JOIN CODE + LIVE ROOMS */}
            <div class="pf-door-col">
              <section class="pf-panel">
                <h3>JOIN BY CODE</h3>
                <form class="pf-code-row" onSubmit={handleNavigateLiveCode}>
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
                    placeholder="CODE"
                    class="ds-input"
                  />
                  <button type="submit" class="ds-dive-btn">
                    JOIN
                  </button>
                </form>
              </section>

              <section class="pf-panel">
                <h3>
                  PUBLIC ROOMS
                  <small>{loadingRooms ? 'SYNC...' : `${publicRooms.length} ACTIVE`}</small>
                </h3>
                {publicRooms.length > 0 ? (
                  <div class="pf-rooms">
                    {publicRooms.slice(0, 6).map((rm) => {
                      const full = rm.humanCount >= rm.maxPlayers;
                      const playing = rm.phase !== 'lobby';
                      return (
                        <button
                          key={rm.code}
                          type="button"
                          class="pf-room"
                          disabled={full}
                          onClick={() => {
                            window.location.href = `/p/${encodeURIComponent(rm.code)}/`;
                          }}
                        >
                          <span class="c">{rm.code.toUpperCase()}</span>
                          <span class="h">{rm.title || 'Public Arena'}</span>
                          <span class={`s${playing ? ' playing' : ''}`}>
                            {rm.humanCount}/{rm.maxPlayers} · {playing ? 'PLAYING' : 'LOBBY'}
                          </span>
                          <span class="go">{full ? 'FULL' : 'JOIN ▸'}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p class="pf-empty">
                    Hit <b>▶ PLAY LIVE NOW</b> to claim Seat #1!
                  </p>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
         VIEW 2: CONNECTING / INVITE JOIN GATE ON /p/:code/
         ===================================================================== */}
      {waitingForJoin && (
        <div class="pf-door">
          <div class="pf-door-cols">
            <div class="pf-door-col solo">
              <div class="pf-panel">
                <h3>ROOM INVITE</h3>
                <div class="pf-join-code">{roomCode.toUpperCase()}</div>
                <p class="pf-note">
                  <b>{liveMeta?.title || 'Live Puffer Party'}</b> · Hosted by {liveMeta?.hostName || 'Host'} ·{' '}
                  {liveMeta?.exists
                    ? `${(liveMeta.humanCount || 0) + (liveMeta.botCount || 0)}/${liveMeta.maxPlayers || 8} seats`
                    : 'Cloudflare Live Room'}
                </p>
                <form onSubmit={handleJoinExistingLiveRoom} style={{ marginTop: '12px' }}>
                  <label class="pf-field">
                    <span class="label">YOUR NAME</span>
                    <input
                      type="text"
                      maxLength={18}
                      value={joinName}
                      onInput={(e) => setJoinName((e.currentTarget as HTMLInputElement).value)}
                      placeholder="Your nickname..."
                      class="ds-input"
                    />
                  </label>
                  <div class="pf-keys" role="group" aria-label="Choose your buddy">
                    {BUDDY_CATALOG.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        class="pf-key"
                        aria-pressed={selectedBuddy === b.id ? 'true' : 'false'}
                        onClick={() => handleSelectBuddy(b.id)}
                      >
                        <img src={`/art/puffer/buddy-${b.id}.png`} alt="" />
                        <span>{b.label}</span>
                      </button>
                    ))}
                  </div>
                  <button type="submit" class="ds-begin-btn" style={{ marginTop: '14px' }}>
                    ▶ JOIN LIVE ROOM ◀
                  </button>
                </form>
                {liveError && <p class="pf-err">{liveError}</p>}
                <button type="button" class="pf-back" onClick={() => switchLocalMode('bots')}>
                  Or play solo vs AI Bots →
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {connectingOrFailedLive && (
        <div class="pf-loading">
          <div>
            {wsStatus === 'connecting'
              ? `CONNECTING TO ROOM ${roomCode.toUpperCase()}...`
              : wsStatus === 'reconnecting'
                ? `RECONNECTING TO ROOM ${roomCode.toUpperCase()} (${Math.max(1, reconnectAttempt)}/6)...`
                : liveError || `ROOM ${roomCode.toUpperCase()} EXPIRED OR UNAVAILABLE`}
          </div>
          {(wsStatus === 'closed' || wsStatus === 'error') && (
            <div style={{ display: 'inline-flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '12px' }}>
              {canManualReconnect && (
                <button type="button" class="pf-reconnect-btn" onClick={handleManualReconnect}>
                  ↻ RECONNECT
                </button>
              )}
              <button type="button" class="pf-reconnect-btn" onClick={handleLeaveLiveRoom}>
                ← BACK TO HUB
              </button>
            </div>
          )}
        </div>
      )}

      {/* =====================================================================
         VIEW 3: LIVE MULTIPLAYER LOBBY OVER THE 360-DEGREE CORAL RING
         ===================================================================== */}
      {isActiveMatchPhase && snapshot.phase === 'lobby' && (
        <div class="pf-lobby">
          <div class="pf-lobby-title">
            <h2 class="ds-title">{snapshot.title.toUpperCase()}</h2>
            <p class="ds-tagline">
              {snapshot.isPublicMatch
                ? 'PUBLIC MATCHMAKING ARENA'
                : snapshot.customDiveCode
                  ? `CUSTOM QUIZ /D/${snapshot.customDiveCode.toUpperCase()}/`
                  : 'PRIVATE CUSTOM ARENA'}{' '}
              · {isBlitz ? '⚡ BLITZ ALL-PLAY' : '🐡 CLASSIC PASS'}
            </p>
            {snapshot.isMatchmade && autoStartSec > 0 && (
              <p class="pf-lobby-sub">⏱ AUTO-STARTING IN {autoStartSec}S</p>
            )}
          </div>

          <div class="pf-lobby-foot">
            <div class="pf-lobby-inner">
              <div class="ds-intro-meta">
                <span class="pf-seats-line">
                  SEATS <b>{snapshot.players.length}/{snapshot.rules.maxPlayers}</b> ·{' '}
                  {mode === 'live' && snapshot.players.length <= 1 ? (
                    <b>SHARE LINK SO FRIENDS CAN JOIN</b>
                  ) : (
                    <>
                      QUEUED ROUNDS: <b>{snapshot.lobbyPrompts?.length || 1}</b>
                    </>
                  )}
                </span>
                <div class="pf-meta-btns">
                  <button
                    type="button"
                    class={mode === 'live' && snapshot.players.length <= 1 ? 'pf-mini-action is-cyan' : 'pf-invite'}
                    onClick={handleCopyInvite}
                  >
                    {inviteCopied
                      ? 'INVITE COPIED ✓'
                      : mode === 'live' && snapshot.players.length <= 1
                        ? `1. COPY INVITE /P/${snapshot.code.toUpperCase()}`
                        : `COPY /P/${snapshot.code.toUpperCase()}`}
                  </button>
                  {isHost && (
                    <button
                      type="button"
                      class="pf-invite"
                      disabled={snapshot.players.length >= Math.min(8, snapshot.rules.maxPlayers)}
                      onClick={() => sendHostAction('add_bot')}
                    >
                      + ADD AI BOT
                    </button>
                  )}
                  {!snapshot.isPublicMatch && snapshot.rules.allowCrowdPrompts && (
                    <button type="button" class="pf-invite" onClick={() => setShowCrowdForm((v) => !v)}>
                      {showCrowdForm ? 'CLOSE PROMPT' : '➕ TOSS PROMPT'}
                    </button>
                  )}
                </div>
              </div>

              {showCrowdForm && !snapshot.isPublicMatch && snapshot.rules.allowCrowdPrompts && (
                <form class="pf-panel pf-crowd-form" onSubmit={handleSendCrowdPrompt}>
                  <input
                    type="text"
                    value={crowdPromptText}
                    maxLength={120}
                    onFocus={() => {
                      setCrowdInputFocused(true);
                      requestMobileKeyboardSync();
                    }}
                    onBlur={() => {
                      window.setTimeout(() => {
                        setCrowdInputFocused(false);
                        requestMobileKeyboardSync();
                      }, 120);
                    }}
                    onInput={(e) => setCrowdPromptText((e.currentTarget as HTMLInputElement).value)}
                    placeholder="Toss a round question for the group..."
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
                  <button type="submit" class="ds-dive-btn" style={{ width: '100%' }}>
                    ADD ROUND TO ROOM →
                  </button>
                </form>
              )}

              {/* Compact Mobile Lobby Rules Row (hidden >= 1100px because desktop uses .pf-side.r) */}
              <div class="pf-settings">
                <div class="pf-set">
                  <span class="label">STYLE</span>
                  <div class="val">
                    <button
                      type="button"
                      onClick={() => updateRule('gameStyle', isBlitz ? 'classic' : 'blitz')}
                      disabled={!isHost || snapshot.isMatchmade}
                      title={snapshot.isMatchmade ? 'Matchmade queue locks game style' : undefined}
                    >
                      {isBlitz ? 'BLITZ' : 'PASS'}
                    </button>
                  </div>
                </div>
                <div class="pf-set">
                  <span class="label">HEARTS</span>
                  <div class="val">
                    <button
                      type="button"
                      disabled={!isHost || rules.startingHearts <= 1}
                      onClick={() => updateRule('startingHearts', Math.max(1, rules.startingHearts - 1) as 1 | 2 | 3)}
                    >
                      ‹
                    </button>
                    <span>{rules.startingHearts}</span>
                    <button
                      type="button"
                      disabled={!isHost || rules.startingHearts >= 3}
                      onClick={() => updateRule('startingHearts', Math.min(3, rules.startingHearts + 1) as 1 | 2 | 3)}
                    >
                      ›
                    </button>
                  </div>
                </div>
                <div class="pf-set">
                  <span class="label">FUSE</span>
                  <div class="val">
                    <button
                      type="button"
                      disabled={!isHost}
                      onClick={() =>
                        updateRule(
                          'fuseSpeed',
                          rules.fuseSpeed === 'chill' ? 'standard' : rules.fuseSpeed === 'standard' ? 'chaos' : 'chill'
                        )
                      }
                    >
                      {rules.fuseSpeed.toUpperCase().slice(0, 4)}
                    </button>
                  </div>
                </div>
                <div class="pf-set">
                  <span class="label">DECK</span>
                  <div class="val">
                    <button type="button" onClick={() => setShowDeckDrawer(true)}>
                      EDIT
                    </button>
                  </div>
                </div>
              </div>

              {isHost ? (
                <button
                  type="button"
                  class="ds-begin-btn"
                  onClick={() => sendHostAction('start_match')}
                >
                  ▶ START {isBlitz ? 'BLITZ' : 'PARTY'} ({snapshot.players.length}/{snapshot.rules.maxPlayers} SEATS) ◀
                </button>
              ) : (
                <div class="pf-wait">
                  {snapshot.isMatchmade && autoStartSec > 0
                    ? `Match auto-starting in ${autoStartSec}s — get ready!`
                    : `Waiting for ${snapshot.players.find((p) => p.id === snapshot.hostId)?.name || 'host'} to start...`}
                </div>
              )}
              {inviteCopyStatus && <p class="pf-note">{inviteCopyStatus}</p>}
              {liveError && <p class="pf-err">{liveError}</p>}
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
         VIEW 4: ACTIVE MATCH / WARM STANDBY HUD (Floating .ds-card, .pf-count, .ds-dock)
         ===================================================================== */}
      {isActiveMatchPhase && snapshot.phase !== 'lobby' && snapshot.phase !== 'finished' && (
        <>
          {/* Top Floating Prompt Card (.ds-card) */}
          <div class={`ds-card${snapshot.currentPrompt.prompt.length > 42 ? ' long' : ''}`}>
            <div class="rnd">
              <span>
                {snapshot.currentPrompt.badge}
                {snapshot.currentPrompt.authorName ? ` · BY ${snapshot.currentPrompt.authorName}` : ''}
              </span>
              <span>
                {isBlitz
                  ? `${snapshot.safeCount}/${snapshot.aliveCount} SAFE · ⏱ ${blitzSecLabel}S`
                  : `RALLY ${snapshot.rallyCount}`}
                {snapshot.suddenDeathActive ? ' · ⚡ SUDDEN DEATH' : ''}
              </span>
            </div>
            <h2 class="prompt">{snapshot.currentPrompt.prompt}</h2>
            <div class="hint">
              {isBlitz
                ? snapshot.waveClaimMode === 'independent_blind'
                  ? '🔒 BLIND ROUND — NO SPOILERS UNTIL 0.0S'
                  : snapshot.waveClaimMode === 'trust_open'
                    ? '🎉 OPEN TOPIC — ANY CLEAN ANSWER PASSES'
                    : '⚡ SIMULTANEOUS BLITZ — LOCK IN FAST'
                : !snapshot.currentPrompt.openJudge && snapshot.currentPrompt.totalAnswers > 0
                  ? `${snapshot.currentPrompt.remainingAnswers} ANSWERS LEFT · RARER PULLS FORGE HEARTS`
                  : '🎉 OPEN PARTY TOPIC — ANY CLEAN ANSWER PASSES'}
            </div>
            {passRevealBanner && <div class="pf-pass-handoff">{passRevealBanner}</div>}
          </div>

          {/* Dramatic Full-Screen Category Swoosh (.pf-newcat) */}
          {newCatBanner && (
            <div key={newCatBanner.seq} class="ds-card pf-newcat" aria-hidden="true">
              <div class="rnd">
                <span>NEW CATEGORY · {newCatBanner.badge}</span>
              </div>
              <div class="prompt">{newCatBanner.prompt}</div>
            </div>
          )}

          {/* Giant Center Countdown Overlay (`3` `2` `1`) */}
          {snapshot.phase === 'countdown' && (
            <div class="pf-count" aria-live="polite">
              <div class="n">{countdownNum}</div>
              <div class="s">{isBlitz ? 'SIMULTANEOUS BLITZ STARTING' : 'HANDS ON KEYS'}</div>
            </div>
          )}

          {/* Host Override / Dispute Rescue Pills & Curated Note Toast above Dock */}
          <div class="pf-mid-toasts">
            {noteToast && (
              <div class="pf-note-toast" key={noteToast.seq}>
                💬 <strong>{noteToast.word}:</strong> “{noteToast.note}”
              </div>
            )}

            {snapshot.phase === 'exploding' && snapshot.lastExplosion?.missedGems?.length ? (
              <div class="pf-missed-gems">
                Missed gems:{' '}
                {snapshot.lastExplosion.missedGems.slice(0, 4).map((g) => (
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

            {disputeQueue.length > 0 && (snapshot.phase === 'turn' || snapshot.phase === 'exploding') && (
              <div class="pf-dispute-queue">
                {disputeQueue.map((d) => (
                  <div key={`${d.turnSeq}-${d.normalizedWord}`} class="pf-dispute-bar">
                    <span>
                      Unlisted ({d.playerName}): <strong>“{d.rawWord}”</strong>
                    </span>
                    <button
                      type="button"
                      class="pf-override-btn"
                      onClick={() => handleOverrideDispute(d.normalizedWord, d.turnSeq)}
                    >
                      {isHost || mode !== 'live'
                        ? `ACCEPT “${d.rawWord}” ✓`
                        : `VOTE (${d.votes.length}) ✓`}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Floating Status Callout above Input Dock */}
          <div class={`pf-status${kbTight || (kbOpen && Boolean(feedback.text)) ? ' gone' : ''}`}>
            {snapshot.phase === 'exploding' && snapshot.lastExplosion ? (
              snapshot.lastExplosion.squadClear ? (
                <span>🎉 <b>PERFECT SQUAD CLEAR!</b> Next wave loading...</span>
              ) : (
                <span>
                  💥 BOOM ON <b>{snapshot.lastExplosion.victimName}</b> ({snapshot.lastExplosion.heartsRemaining}♥ left)
                </span>
              )
            ) : warmStandby && mode === 'bots' ? (
              <span>🎯 TYPE ANY ANSWER &amp; HIT ENTER TO IGNITE THE PUFFER</span>
            ) : isBlitz ? (
              mePlayer?.safeThisRound ? (
                <span>✓ <b>SAFE THIS WAVE</b> — keep typing extra words for +Heart Overdrive</span>
              ) : (
                <span>
                  ⚡ EVERYONE TYPE AT ONCE — LOCK IN BEFORE <b>{blitzSecLabel}S</b>
                </span>
              )
            ) : isMyTurn ? (
              <span>
                🔥 YOUR TURN (<b>{activePlayer?.name}</b>) — ANSWER BEFORE IT POPS
              </span>
            ) : (
              <span>
                ⏳ <b>{activePlayer?.name || 'Player'}</b> IS ON THE FUSE
                {activeTypingText ? `: “${activeTypingText}_”` : '...'}
              </span>
            )}
          </div>

          {/* Rejection / Validation Feedback Banner */}
          {feedback.text && (
            <div class={`ds-reject pf-fb-${feedback.kind}`} role="status">
              {feedback.text}
            </div>
          )}

          {/* Bottom Floating Pixel Input Dock (.ds-dock + Circular Meter + .ds-fuse Strip) */}
          <div class={`ds-dock${snapshot.dangerStage === 'critical' ? ' hot' : ''}`}>
            <form class={`ds-dock-inner${rejectJolt ? ' is-jolting' : ''}`} onSubmit={handleSubmitGuess}>
              <div class="ds-sonar-wrap" aria-hidden="true">
                <div class="ds-sonar-scope">
                  <div
                    class="pf-scope-ring"
                    style={{
                      '--pf-ring': `conic-gradient(from 0deg, ${snapshot.dangerStage === 'critical' ? '#ff5d8f' : '#4de3ff'} ${Math.round((mePlayer?.heartCharge || 0) * 3.6)}deg, #12233d 0deg)`,
                    } as Record<string, string>}
                  />
                  <div class={`ds-time-digits${snapshot.dangerStage === 'critical' ? ' hot' : ''}`}>
                    {isBlitz ? blitzSecLabel.split('.')[0] : `${mePlayer?.hearts ?? rules.startingHearts}♥`}
                  </div>
                </div>
              </div>

              <div class="ds-input-col" style={{ position: 'relative' }}>
                <label for={`${uid}-guess`} class="visually-hidden">
                  Type an answer for Puffer Party
                </label>
                <input
                  ref={inputRef}
                  id={`${uid}-guess`}
                  name="pufferGuess"
                  type="text"
                  value={guessText}
                  readOnly={snapshot.phase !== 'turn' || !isMyTurn}
                  aria-readonly={snapshot.phase !== 'turn' || !isMyTurn ? 'true' : undefined}
                  onFocus={() => {
                    if (showMobileFeed) setShowMobileFeed(false);
                    requestMobileKeyboardSync();
                    window.setTimeout(() => requestMobileKeyboardSync(), 80);
                  }}
                  onBlur={() => {
                    window.setTimeout(() => requestMobileKeyboardSync(), 120);
                  }}
                  onInput={(e) => handleGuessInput((e.currentTarget as HTMLInputElement).value)}
                  placeholder={
                    isBlitz
                      ? mePlayer?.safeThisRound
                        ? isBlindRound
                          ? '🔒 Answer locked! Waiting for wave reveal...'
                          : '✓ SAFE! Type more for Overdrive hearts...'
                        : 'Type fast & hit Enter...'
                      : isMyTurn
                        ? warmStandby
                          ? 'Type a word & hit Enter to start...'
                          : 'Name an answer...'
                        : `Wait for ${activePlayer?.name || 'next'}...`
                  }
                  autocomplete="off"
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck={false}
                  enterkeyhint="send"
                  data-kb-no-scroll="1"
                  class={`ds-input${snapshot.phase !== 'turn' || !isMyTurn ? ' is-waiting' : ''}`}
                />
                <div class="ds-fuse" aria-hidden="true">
                  <div
                    class="ds-fuse-fill"
                    style={{ transform: `scaleX(${fuseFillFrac})` }}
                  />
                </div>
              </div>

              <button
                type="submit"
                class="ds-dive-btn"
                onPointerDown={(e) => {
                  e.preventDefault();
                }}
              >
                {isBlitz ? 'LOCK IN' : 'PASS'}
              </button>
            </form>
          </div>
        </>
      )}

      {/* =====================================================================
         VIEW 5: POST-MATCH VICTORY PODIUM OVER THE 360° RING
         ===================================================================== */}
      {isActiveMatchPhase && snapshot.phase === 'finished' && (
        <>
          <div class="pf-winner ds-landed">
            <img
              src={`/art/puffer/buddy-${sanitizePufferBuddy(
                snapshot.players.find((p) => p.id === winnerPlayerId)?.buddy,
                winnerPlayerId || 'p1'
              )}.png`}
              alt=""
              class="icon"
            />
            <div class="tname">👑 {snapshot.summary?.winnerName || 'SURVIVOR'} WINS!</div>
            <div class="tsub">
              {snapshot.summary?.longestRally || snapshot.longestRally} RALLY ·{' '}
              {snapshot.summary?.totalWordsPlayed || snapshot.totalWordsPlayed} ANSWERS
              {snapshot.isMatchmade && autoRematchSec > 0 ? ` · NEXT IN ${autoRematchSec}S` : ''}
            </div>
          </div>

          <div class="pf-round-end">
            <div class="pf-panel pf-end-card">
              <div class="pf-podium-stats">
                <div class="pf-stat-box is-boom">
                  <span>💥 CASUALTY</span>
                  <strong>{snapshot.summary?.biggestCasualtyName || 'Player'}</strong>
                  <small>{snapshot.summary?.biggestCasualtyHits || 0} pops</small>
                </div>
                <div class="pf-stat-box is-clutch">
                  <span>🟨 COLDEST PULL</span>
                  <strong>{snapshot.summary?.clutchWord || '—'}</strong>
                  <small>
                    by {snapshot.summary?.clutchPlayerName || 'Player'}
                    {snapshot.summary?.clutchTier ? ` (${TIER_META[snapshot.summary.clutchTier].shortLabel})` : ''}
                  </small>
                </div>
              </div>

              <div class="pf-end-buttons two" style={{ marginTop: '12px' }}>
                {(mode !== 'live' || isHost) && (
                  <button type="button" class="ds-next-btn" onClick={handleRematch}>
                    PLAY REMATCH ⟲
                  </button>
                )}
                <button type="button" class="pf-privacy pf-find-game" onClick={handleSave916Card}>
                  SAVE 9:16 PARTY CARD
                </button>
                {mode !== 'live' ? (
                  <button type="button" class="pf-privacy" onClick={() => handleHostLiveRoom()}>
                    🔒 HOST PRIVATE LIVE ROOM →
                  </button>
                ) : (
                  <button type="button" class="pf-privacy" onClick={handleCopyInvite}>
                    {inviteCopied ? 'INVITE COPIED ✓' : '🔗 COPY ROOM INVITE'}
                  </button>
                )}
                <a
                  href={customDiveCode ? `/?edit=${encodeURIComponent(customDiveCode)}#studio-workbench` : '/#studio-workbench'}
                  class="pf-privacy"
                  style={{ textAlign: 'center', textDecoration: 'none' }}
                >
                  CUSTOMIZE IN MAKER →
                </a>
              </div>
              {matchmakeNote && <p class="pf-note">{matchmakeNote}</p>}
              {cardStatus && (
                <p class="pf-note" role="status" data-card-ready={cardPreviewUrl ? '1' : '0'}>
                  {cardStatus}
                </p>
              )}
            </div>
          </div>
        </>
      )}

      {/* =====================================================================
         DESKTOP RIGHT SIDEBAR (.pf-side.r) & MOBILE DRAWER SHEET (.pf-chat-sheet)
         ===================================================================== */}
      {isActiveMatchPhase && (showRightSidebar || showMobileFeed) && (
        <aside class={showMobileFeed ? 'pf-chat-sheet' : 'pf-side r'} aria-label="Room status and live word feed">
          {/* Lobby Desktop Rules & Code Panel */}
          {snapshot.phase === 'lobby' && (
            <div class="pf-panel pf-lobby-side">
              <h3>
                ROOM CODE
                {showMobileFeed && (
                  <button type="button" class="pf-chat-x" onClick={() => setShowMobileFeed(false)}>
                    ×
                  </button>
                )}
              </h3>
              <div class="pf-code">{snapshot.code.toUpperCase()}</div>
              <button type="button" class="pf-code-sub" onClick={handleCopyInvite}>
                {inviteCopied ? 'INVITE COPIED ✓' : 'CLICK TO COPY INVITE LINK ▸'}
              </button>
              <div style={{ marginTop: '12px' }}>
                <div class="pf-set">
                  <span class="label">STYLE</span>
                  <div class="val">
                    <button
                      type="button"
                      disabled={!isHost || snapshot.isMatchmade}
                      title={snapshot.isMatchmade ? 'Matchmade queue locks game style' : undefined}
                      onClick={() => updateRule('gameStyle', isBlitz ? 'classic' : 'blitz')}
                    >
                      {isBlitz ? 'BLITZ' : 'CLASSIC'}
                    </button>
                  </div>
                </div>
                <div class="pf-set">
                  <span class="label">HEARTS</span>
                  <div class="val">
                    <button
                      type="button"
                      disabled={!isHost || rules.startingHearts <= 1}
                      onClick={() => updateRule('startingHearts', Math.max(1, rules.startingHearts - 1) as 1 | 2 | 3)}
                    >
                      ‹
                    </button>
                    <span>{rules.startingHearts}</span>
                    <button
                      type="button"
                      disabled={!isHost || rules.startingHearts >= 3}
                      onClick={() => updateRule('startingHearts', Math.min(3, rules.startingHearts + 1) as 1 | 2 | 3)}
                    >
                      ›
                    </button>
                  </div>
                </div>
                <div class="pf-set">
                  <span class="label">FUSE</span>
                  <div class="val">
                    <button
                      type="button"
                      disabled={!isHost}
                      onClick={() =>
                        updateRule(
                          'fuseSpeed',
                          rules.fuseSpeed === 'chill' ? 'standard' : rules.fuseSpeed === 'standard' ? 'chaos' : 'chill'
                        )
                      }
                    >
                      {rules.fuseSpeed.toUpperCase()}
                    </button>
                  </div>
                </div>
              </div>
              {isHost && (
                <div class="pf-chat-tools">
                  <button
                    type="button"
                    disabled={snapshot.players.length >= Math.min(8, snapshot.rules.maxPlayers)}
                    onClick={() => sendHostAction('add_bot')}
                  >
                    + ADD BOT
                  </button>
                  <button type="button" onClick={() => setShowDeckDrawer(true)}>
                    ⚙ DECK
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Queued Prompts OR Live Feed Panel */}
          <div class="pf-panel pf-chat">
            <h3>
              {snapshot.phase === 'lobby' ? 'PLAYERS & ROUNDS' : 'LIVE FEED'}
              {showMobileFeed && snapshot.phase !== 'lobby' && (
                <button type="button" class="pf-chat-x" onClick={() => setShowMobileFeed(false)}>
                  ×
                </button>
              )}
            </h3>

            {snapshot.phase === 'lobby' ? (
              <div class="pf-chat-list">
                {snapshot.players.map((p) => (
                  <p key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>
                      <b>{p.name}</b> {p.isBot ? '🤖' : p.id === snapshot.hostId ? '★' : ''}
                    </span>
                    {isHost && p.id !== myPlayerId && (
                      <button
                        type="button"
                        class="pf-pill-del"
                        onClick={() =>
                          sendHostAction(p.isBot ? 'remove_bot' : 'kick_player', p.isBot ? { botId: p.id } : { targetId: p.id })
                        }
                      >
                        ×
                      </button>
                    )}
                  </p>
                ))}
                {(snapshot.lobbyPrompts || []).map((pr, idx) => (
                  <p key={pr.id} class="sys">
                    R{idx + 1}: {pr.prompt} ({pr.openJudge ? 'Open' : `${pr.totalAnswers}`})
                  </p>
                ))}
              </div>
            ) : (
              <>
                <div class="pf-chat-list">
                  {isBlindRound &&
                    blindWaveHits.waveSeq === snapshot.turnSeq &&
                    blindWaveHits.words.map((bw, idx) => (
                      <p key={`blind-${idx}`}>
                        <b style={{ color: '#4de3ff' }}>🔒 SECRET</b> {bw}
                      </p>
                    ))}
                  {snapshot.recentWords.length === 0 ? (
                    <p class="sys">Waiting for answers...</p>
                  ) : (
                    snapshot.recentWords.slice(-8).map((w) => (
                      <p key={w.seq} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
                        <span>
                          <b style={{ color: TIER_META[w.tier].color }}>{w.word}</b>{' '}
                          <small style={{ color: 'var(--pf-drift)' }}>{w.playerName}</small>
                        </span>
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
                      </p>
                    ))
                  )}
                </div>

                {mode === 'live' && (
                  <div class="pf-taunt-grid">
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
                  </div>
                )}
              </>
            )}
          </div>
        </aside>
      )}

      {/* =====================================================================
         MODAL: DECK, CUSTOM MULTI-ROUND STUDIO & TABLE RULES
         ===================================================================== */}
      {showDeckDrawer && (
        <div
          class="pf-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Deck, Custom Builder and Party Rules"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowDeckDrawer(false);
          }}
        >
          <div class="pf-drawer pf-panel">
            <div class="pf-modal-head">
              <h3>MENU · DECK &amp; MODES ({deckLabel})</h3>
              <button type="button" class="pf-modal-close" aria-label="Close Menu" onClick={() => setShowDeckDrawer(false)}>
                ×
              </button>
            </div>

            <div class="pf-drawer-mode-bar" role="group" aria-label="Switch party mode">
              {mode === 'live' ? (
                <button type="button" class="btn-quiet ck-btn-compact" onClick={() => { setShowDeckDrawer(false); handleLeaveLiveRoom(); }}>
                  ← LEAVE LIVE ROOM
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    class={`pf-mini-chip${mode === 'bots' ? ' is-selected' : ''}`}
                    onClick={() => { switchLocalMode('bots'); setShowDeckDrawer(false); }}
                  >
                    🤖 SOLO VS BOTS
                  </button>
                  <button
                    type="button"
                    class={`pf-mini-chip${mode === 'pass' ? ' is-selected' : ''}`}
                    onClick={() => { switchLocalMode('pass'); setShowDeckDrawer(false); }}
                  >
                    🛋 PASS &amp; PLAY
                  </button>
                  <button
                    type="button"
                    class="pf-mini-chip"
                    onClick={() => { setShowDeckDrawer(false); void handleHostLiveRoom(); }}
                  >
                    🔒 HOST PRIVATE ROOM
                  </button>
                </>
              )}
              <button
                type="button"
                class={`pf-mini-chip${rules.startingHearts === 1 && rules.fuseSpeed === 'chaos' ? ' is-selected' : ''}`}
                onClick={() => {
                  const next = sanitizePufferRules({
                    ...rules,
                    gameStyle: 'blitz',
                    startingHearts: 1,
                    fuseSpeed: 'chaos',
                    suddenDeathSec: 120,
                  });
                  setRules(next);
                  if (isConnectedLiveRoom && isHost) {
                    sendHostAction('update_rules', { rules: next });
                  } else if (mode !== 'live') {
                    rebuildLocalMatch({ targetMode: mode, nextRules: next, standby: mode === 'bots' });
                  }
                }}
              >
                ⚡ 1♥ SUDDEN DEATH
              </button>
              <button
                type="button"
                class="pf-mini-chip"
                onClick={() => { setShowDeckDrawer(false); setShowHowTo(true); }}
              >
                ? HOW TO PLAY
              </button>
            </div>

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
                  <span>Mode Style:</span>
                  <button
                    type="button"
                    class={`pf-mini-chip${rules.gameStyle === 'blitz' ? ' is-selected' : ''}`}
                    onClick={() => updateRule('gameStyle', 'blitz')}
                  >
                    ⚡ BLITZ
                  </button>
                  <button
                    type="button"
                    class={`pf-mini-chip${rules.gameStyle === 'classic' ? ' is-selected' : ''}`}
                    onClick={() => updateRule('gameStyle', 'classic')}
                  >
                    🐡 CLASSIC
                  </button>
                </div>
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
                  <span style={{ minWidth: 'auto', marginLeft: '6px' }}>Fuse:</span>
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
                          onClick={() => {
                            if (cap !== rules.maxPlayers) {
                              trackEvent('puffer_max_seats_select', {
                                seats: cap,
                                prev_seats: rules.maxPlayers,
                              });
                              updateRule('maxPlayers', cap);
                            }
                          }}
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
                          placeholder="Type round prompt question..."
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
        </div>
      )}

      {/* =====================================================================
         MODAL: HOW TO PLAY PUFFER PARTY
         ===================================================================== */}
      {showHowTo && (
        <div
          class="pf-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="How to Play Puffer Party"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowHowTo(false);
          }}
        >
          <div class="pf-howto-panel">
            <div class="pf-howto-header">
              <div>
                <p>CUSTOM KRILLION · RULES</p>
                <h2>HOW TO PLAY</h2>
              </div>
              <button type="button" class="pf-modal-close" aria-label="Close Rules" onClick={() => setShowHowTo(false)}>
                ×
              </button>
            </div>
            <ol class="pf-howto-rules">
              <li>
                <b>Classic Pass vs Simultaneous Blitz:</b> In Classic, hold the swelling pufferfish on your coral perch
                until you name a valid category answer — passing it flying across the reef. In Simultaneous Blitz, up
                to 24 players race the shared wave fuse together!
              </li>
              <li>
                <b>Extra-Heart Meter &amp; Rarity Tiers:</b> Common answers pass safely (+10%), while deeper pulls fill
                your meter fast: Rare (+50%), Deep Cut (+75%), and One in a Krillion (+100% — instantly forges +1 Heart!).
              </li>
              <li>
                <b>No Spoiler &amp; Host Accept Override:</b> Inside jokes rejected? The room Host (or room vote) gets a
                one-tap Accept Anyway pill — even saving a lost heart retroactively if agreed right after a pop.
              </li>
              <li>
                <b>8-Second Mercy Floor &amp; Sudden Death:</b> Passing when fewer than 8s remain lifts the fuse back to
                8s so teammates never get unfairly insta-popped. Last survivor floating wins!
              </li>
            </ol>
            <div style={{ paddingTop: '14px' }}>
              <button type="button" class="ds-begin-btn" onClick={() => setShowHowTo(false)}>
                BACK TO THE REEF
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
