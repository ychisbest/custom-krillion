import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { formatViralNoEchoCallout, renderResultCardPng } from '../lib/canvasCard.ts';
import { encodeDiveFallbackPayload } from '../lib/codec.ts';
import {
  attachDialogLightDismissFallback,
  copyTextSafe,
  exportDiveScoresCsv,
  findEditTokenForDive,
  formatVoiceOverSafeStatus,
  saveOwnedDive,
} from '../lib/clipboard.ts';
import { matchGuessAgainstAnswers, normalizeGuess, type MatchOutcome } from '../lib/matcher.ts';
import {
  requestMobileKeyboardSync,
  setMobileStagePinned,
  subscribeMobileKeyboard,
} from '../lib/mobileKeyboard.ts';
import { containsBlockedContent } from '../lib/moderation.ts';
import { getPrefs, subscribePrefs, type ClientPrefs } from '../lib/prefs.ts';
import {
  TIER_META,
  TIER_ORDER,
  computeMetersForTier,
  formatPromptPoolSummary,
  getDepthMilestone,
  selectSessionPromptIndices,
  type AnswerEntry,
  type DiveConfig,
  type LeaderboardEntry,
  type MissedWordStat,
  type PromptConfig,
  type RarityTier,
  type RoundResult,
} from '../lib/types.ts';
import type { ClientLineage } from './SharedDiveShell.tsx';
import { runDescentTheater, runPlungeTheater } from '../lib/plungeTheater.ts';
import { buildCrownPromptState, buildQuickTrapSuggestions } from '../lib/viralHelpers.ts';
import { buildDefaultRemixTitle } from '../lib/shareHelpers.ts';
import { Icon } from './Icons.tsx';
import OceanDiveCanvas, {
  createInitialPlungeMotion,
  type DiveStagePhase,
  type FlashEvent,
  type LivePlungeMotion,
  type StageBurst,
  type SwarmEvent,
} from './OceanDiveCanvas.tsx';
import { TierSprite } from './PixelSprites.tsx';

interface Props {
  initialDive: DiveConfig;
  diveCode?: string | null;
  urlEditToken?: string | null;
  playsCount?: number;
  lineage?: ClientLineage | null;
  initialLeaderboard?: LeaderboardEntry[];
  initialTopMissed?: MissedWordStat[];
  initialTotalScores?: number;
  compact?: boolean;
  isHeroHome?: boolean;
  verticalEyebrow?: string;
  verticalTitle?: string;
  verticalSubline?: string;
  verticalDisclaimer?: string;
  customizeHref?: string;
  pufferClassroomHref?: string;
  onJumpToMaker?: () => void;
  onRequestMakeOwn?: () => void;
  onDivePatched?: (updated: DiveConfig) => void;
}

interface ExitingPromptInfo {
  roundNum: number;
  totalRounds: number;
  prompt: string;
  hint: string;
}

interface RemixResultData {
  id: string;
  title: string;
  playerUrl: string;
  editUrl: string;
  fallback: boolean;
  autoCopied: boolean;
}

const LAST_PLAYER_NAME_KEY = 'ck_last_player_name';
const DONE_SCENARIO_LAUNCHERS = [
  { id: 'blank', title: '+ Start Blank', sub: '1 empty round · zero cleanup', href: '/?preset=blank#studio-workbench', primary: true },
  { id: 'classroom', title: 'Classroom / Exam Review', sub: '40s timer · smart spelling', href: '/?preset=classroom#studio-workbench', primary: false },
  { id: 'club-pr', title: 'Club / Rush / Campaign', sub: 'QR short link · recruiting', href: '/?preset=club-pr#studio-workbench', primary: false },
  { id: 'friends-1v1', title: 'Friends / Group Chat', sub: 'inside jokes & 1-tap dares', href: '/?preset=friends-1v1#studio-workbench', primary: false },
] as const;
const GENERIC_HOST_NAMES = new Set([
  'diver',
  'anonymous',
  'your favorite person',
  'squad host',
  'campus exec board',
  'lore keeper',
  'teacher',
]);

function getCustomHostLabel(name?: string): string {
  const trimmed = String(name || '').trim().slice(0, 24);
  if (!trimmed || GENERIC_HOST_NAMES.has(trimmed.toLowerCase())) {
    return '';
  }
  return trimmed;
}

function makeClientRunId(): string {
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseChallengerFromSearch(search: string): { name: string; depth: number } | null {
  try {
    const sp = new URLSearchParams(search);
    const rawVs = (sp.get('vs') || '').trim();
    if (!rawVs) return null;
    let namePart = rawVs;
    let depthPart = sp.get('d') || '';
    if (rawVs.includes(':')) {
      const idx = rawVs.indexOf(':');
      namePart = rawVs.slice(0, idx);
      depthPart = rawVs.slice(idx + 1);
    }
    const cleanName = namePart.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 16);
    const cleanDepth = Math.trunc(Number(String(depthPart).replace(/[^0-9]/g, '')));
    if (!cleanName || !Number.isFinite(cleanDepth) || cleanDepth <= 0) return null;
    return { name: cleanName, depth: cleanDepth };
  } catch {
    return null;
  }
}

export default function DivePlayer({
  initialDive,
  diveCode = null,
  urlEditToken = null,
  playsCount = 0,
  lineage = null,
  initialLeaderboard = [],
  initialTopMissed = [],
  initialTotalScores = 0,
  compact = false,
  isHeroHome = false,
  verticalEyebrow,
  verticalTitle,
  verticalSubline,
  verticalDisclaimer,
  customizeHref,
  pufferClassroomHref,
  onJumpToMaker,
  onRequestMakeOwn,
  onDivePatched,
}: Props) {
  const isVerticalHero = Boolean(verticalTitle);
  const uid = useId();
  const [dive, setDive] = useState<DiveConfig>(initialDive);
  const [sessionPromptIndices, setSessionPromptIndices] = useState<number[]>(() =>
    selectSessionPromptIndices(initialDive.prompts.length, {
      shufflePrompts: false,
      roundsPerGame: initialDive.roundsPerGame,
    }),
  );
  const [phase, setPhase] = useState<DiveStagePhase>('intro');
  const [roundIdx, setRoundIdx] = useState(0);
  const [timeLeft, setTimeLeft] = useState<number>(initialDive.timerSeconds || 25);
  const [timerArmed, setTimerArmed] = useState(false);
  const [guessText, setGuessText] = useState('');
  const [noEchoCount, setNoEchoCount] = useState(0);
  const [lastNoEchoWord, setLastNoEchoWord] = useState('');
  const [lastMissClose, setLastMissClose] = useState(false);
  const [oxygenGuess, setOxygenGuess] = useState('');
  const [oxygenUnlocked, setOxygenUnlocked] = useState<AnswerEntry | null>(null);
  const [oxygenMissWord, setOxygenMissWord] = useState('');
  const [peekTiersOpen, setPeekTiersOpen] = useState(false);
  const [rounds, setRounds] = useState<RoundResult[]>([]);
  const [currentMisses, setCurrentMisses] = useState<string[]>([]);
  const [prefs, setPrefs] = useState<ClientPrefs>(() => getPrefs());
  const [clientRunId, setClientRunId] = useState<string>(() => makeClientRunId());

  // Rich dive & plunge theater state
  const [countdownNum, setCountdownNum] = useState<3 | 2 | 1 | null>(null);
  const [exitingPrompt, setExitingPrompt] = useState<ExitingPromptInfo | null>(null);
  const [cardInKey, setCardInKey] = useState(0);
  const [displayDepth, setDisplayDepth] = useState(0);
  const [displayScore, setDisplayScore] = useState(0);
  const [plungeGoldActive, setPlungeGoldActive] = useState(false);
  const [mascotGilding, setMascotGilding] = useState(false);
  const [mascotAnim, setMascotAnim] = useState<'' | 'celebrate' | 'faint' | 'sad' | 'roll'>('');
  const [burst, setBurst] = useState<StageBurst>({ seq: 0, kind: 'type' });
  const [flashEvent, setFlashEvent] = useState<FlashEvent>({ seq: 0, color: 'transparent' });
  const [swarmEvent, setSwarmEvent] = useState<SwarmEvent>({ seq: 0 });
  const [zapSeq, setZapSeq] = useState(0);
  const [depthCrankKey, setDepthCrankKey] = useState(0);
  const [scoreSlamKey, setScoreSlamKey] = useState(0);

  // Post-game social & leaderboard state
  const [playerName, setPlayerName] = useState('');
  const [scoreSubmitted, setScoreSubmitted] = useState(false);
  const [submittingScore, setSubmittingScore] = useState(false);
  const [beatPercent, setBeatPercent] = useState<number | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>(initialLeaderboard);
  const [topMissed, setTopMissed] = useState<MissedWordStat[]>(initialTopMissed);
  const [totalScores, setTotalScores] = useState<number>(initialTotalScores || initialLeaderboard.length);
  const [expandedCatchIdx, setExpandedCatchIdx] = useState<number | null>(null);
  const [showAllLeaderboard, setShowAllLeaderboard] = useState(false);
  const [autoRemixOnPost, setAutoRemixOnPost] = useState(false);
  const [nominatedKeys, setNominatedKeys] = useState<Record<string, boolean>>({});
  const [copyMsg, setCopyMsg] = useState('');
  const [copiedFlag, setCopiedFlag] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Creator live-manage modal
  const [editToken, setEditToken] = useState<string | null>(urlEditToken || null);
  const [promoteStatus, setPromoteStatus] = useState('');
  const [lastPromoted, setLastPromoted] = useState<{ word: string; tier: RarityTier } | null>(null);
  const [shoutCopied, setShoutCopied] = useState(false);
  const [shoutStatus, setShoutStatus] = useState('');
  const [privCopied, setPrivCopied] = useState(false);
  const [privStatus, setPrivStatus] = useState('');
  const [exportingCsv, setExportingCsv] = useState(false);
  const [csvExportStatus, setCsvExportStatus] = useState('');
  const [hostProbeVoted, setHostProbeVoted] = useState(false);
  const creatorDialogRef = useRef<HTMLDialogElement | null>(null);

  // 15-second inline Revenge Remix drawer
  const remixDialogRef = useRef<HTMLDialogElement | null>(null);
  const remixSubmitInFlightRef = useRef(false);
  const lastPublishedRemixRef = useRef<{ sig: string; result: RemixResultData } | null>(null);
  const [remixTitle, setRemixTitle] = useState('');
  const [remixRoundIdx, setRemixRoundIdx] = useState(0);
  const [remixTrapWord, setRemixTrapWord] = useState('');
  const [remixTrapNote, setRemixTrapNote] = useState('');
  const [remixTauntMsg, setRemixTauntMsg] = useState('');
  const [remixUsedChip, setRemixUsedChip] = useState(false);
  const [remixAdvancedOpen, setRemixAdvancedOpen] = useState(false);
  const [remixSubmitting, setRemixSubmitting] = useState(false);
  const [remixError, setRemixError] = useState('');
  const [remixResult, setRemixResult] = useState<RemixResultData | null>(null);
  const [canNativeShare, setCanNativeShare] = useState(false);
  const [remixCopiedKey, setRemixCopiedKey] = useState<'code' | 'link' | 'edit' | null>(null);
  const [remixCopyStatus, setRemixCopyStatus] = useState('');

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dockInnerRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const nextBtnRef = useRef<HTMLButtonElement | null>(null);
  const [kbOpen, setKbOpen] = useState(false);
  const [kbTight, setKbTight] = useState(false);
  const [oxygenFocused, setOxygenFocused] = useState(false);
  const [dialogRevision, setDialogRevision] = useState(0);
  const lastCompositionEndRef = useRef<number | null>(null);
  const timeoutsRef = useRef<number[]>([]);
  const mainRafRef = useRef<number | null>(null);
  const auxRafRef = useRef<number | null>(null);
  const plungeMotionRef = useRef<LivePlungeMotion>(createInitialPlungeMotion());
  const phaseRef = useRef<DiveStagePhase>(phase);
  phaseRef.current = phase;

  const diveStartMsRef = useRef<number>(0);
  const roundStartMsRef = useRef<number>(0);
  const playCountRef = useRef<number>(0);
  const statsSeqRef = useRef(0);
  const playerMode = compact ? 'preview' : diveCode ? 'shared' : 'demo';
  const [liveMatchCount, setLiveMatchCount] = useState<number>(0);
  const [vsChallenger, setVsChallenger] = useState<{ name: string; depth: number } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setVsChallenger(parseChallengerFromSearch(window.location.search));
  }, [diveCode, initialDive]);

  useEffect(() => {
    if (playerMode !== 'shared' || !diveCode) return;
    fetch(`/api/puffer/matchmake?diveCode=${encodeURIComponent(diveCode)}`)
      .then((r) => r.json() as Promise<{ ok?: boolean; activeHumans?: number }>)
      .then((d) => {
        if (d?.ok && typeof d.activeHumans === 'number') {
          setLiveMatchCount(d.activeHumans);
        }
      })
      .catch(() => {});
  }, [diveCode, playerMode]);

  function scheduleTimeout(fn: () => void, ms: number): number {
    const id = window.setTimeout(fn, ms);
    timeoutsRef.current.push(id);
    return id;
  }

  function clearStageTimers() {
    for (const id of timeoutsRef.current) {
      window.clearTimeout(id);
    }
    timeoutsRef.current = [];
    if (mainRafRef.current !== null) {
      window.cancelAnimationFrame(mainRafRef.current);
      mainRafRef.current = null;
    }
    if (auxRafRef.current !== null) {
      window.cancelAnimationFrame(auxRafRef.current);
      auxRafRef.current = null;
    }
  }

  function resetPlungeMotion() {
    plungeMotionRef.current = createInitialPlungeMotion();
  }

  function triggerStageShake() {
    const el = stageRef.current;
    if (!el) return;
    el.classList.remove('is-shaking');
    void el.offsetWidth;
    el.classList.add('is-shaking');
    scheduleTimeout(() => {
      el.classList.remove('is-shaking');
    }, 420);
  }

  function triggerDockJolt() {
    const el = dockInnerRef.current;
    if (!el) return;
    el.classList.remove('is-jolting');
    void el.offsetWidth;
    el.classList.add('is-jolting');
    scheduleTimeout(() => {
      el.classList.remove('is-jolting');
    }, 280);
  }

  function triggerFlash(color: string, durationMs = 420) {
    setFlashEvent((f) => ({ seq: f.seq + 1, color, durationMs }));
  }

  useEffect(() => {
    setPrefs(getPrefs());
    return subscribePrefs(setPrefs);
  }, []);

  useEffect(() => {
    const isCoarse =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    setCanNativeShare(isCoarse && typeof navigator !== 'undefined' && typeof navigator.share === 'function');
  }, []);

  useEffect(() => {
    clearStageTimers();
    resetPlungeMotion();
    setDive(initialDive);
    setSessionPromptIndices(
      selectSessionPromptIndices(initialDive.prompts.length, {
        shufflePrompts: false,
        roundsPerGame: initialDive.roundsPerGame,
      }),
    );
    setPhase('intro');
    setRoundIdx(0);
    setRounds([]);
    setCurrentMisses([]);
    setDisplayDepth(0);
    setDisplayScore(0);
    setPlungeGoldActive(false);
    setMascotGilding(false);
    setExitingPrompt(null);
    setCountdownNum(null);
    setScoreSubmitted(false);
    setBeatPercent(null);
    setExpandedCatchIdx(null);
    setShowAllLeaderboard(false);
    setNominatedKeys({});
    setRemixResult(null);
    setClientRunId(makeClientRunId());
    return clearStageTimers;
  }, [initialDive]);

  useEffect(() => {
    if (diveCode) {
      if (urlEditToken) {
        saveOwnedDive({
          id: diveCode,
          title: initialDive.title,
          editToken: urlEditToken,
          createdAt: new Date().toISOString(),
        });
        setEditToken(urlEditToken);
      } else {
        setEditToken(findEditTokenForDive(diveCode));
      }
      if (initialLeaderboard.length === 0 && initialTopMissed.length === 0) {
        fetchStats(diveCode);
      }
    }
  }, [diveCode, urlEditToken]);

  useEffect(() => {
    if (initialLeaderboard.length > 0 && leaderboard.length === 0) {
      setLeaderboard(initialLeaderboard);
    }
    if (initialTopMissed.length > 0 && topMissed.length === 0) {
      setTopMissed(initialTopMissed);
    }
    if (initialTotalScores > 0) {
      setTotalScores((prev) => Math.max(prev, initialTotalScores));
    }
  }, [initialLeaderboard, initialTopMissed, initialTotalScores]);

  useEffect(() => {
    if (creatorDialogRef.current) {
      attachDialogLightDismissFallback(creatorDialogRef.current);
    }
    if (remixDialogRef.current) {
      attachDialogLightDismissFallback(remixDialogRef.current);
    }
  }, []);

  useEffect(() => {
    const isCreator = Boolean(diveCode && editToken);
    setAutoRemixOnPost(false);
    const hostLabel = getCustomHostLabel(dive.creatorName);
    if (isCreator) {
      if (hostLabel) {
        setPlayerName((prev) => prev || hostLabel);
      }
      return;
    }
    try {
      const savedName = localStorage.getItem(LAST_PLAYER_NAME_KEY) || '';
      if (savedName) {
        setPlayerName((prev) => prev || savedName.slice(0, 20));
      }
    } catch {}
  }, [diveCode, editToken, dive.creatorName]);

  async function fetchStats(code: string, opts?: { fresh?: boolean }) {
    const seq = ++statsSeqRef.current;
    try {
      const qs = opts?.fresh ? '?fresh=1' : '';
      const res = await fetch(`/api/dives/${encodeURIComponent(code)}/stats${qs}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        leaderboard?: LeaderboardEntry[];
        topMissed?: MissedWordStat[];
        totalScores?: number;
      };
      if (data.ok && seq === statsSeqRef.current) {
        const nextLb = data.leaderboard || [];
        setLeaderboard(nextLb);
        setTopMissed(data.topMissed || []);
        setTotalScores(typeof data.totalScores === 'number' ? data.totalScores : nextLb.length);
      }
    } catch {}
  }

  const totalDepth = rounds.reduce((acc, r) => acc + r.metersGained, 0);
  const totalScore = rounds.reduce((acc, r) => acc + r.points, 0);
  const currentMilestone = getDepthMilestone(totalDepth);
  const sessionPrompts = sessionPromptIndices
    .map((idx) => ({ promptIdx: idx, prompt: dive.prompts[idx] }))
    .filter((item): item is { promptIdx: number; prompt: PromptConfig } => Boolean(item.prompt));
  const totalSessionRounds = Math.max(1, sessionPrompts.length);
  const activeSessionItem = sessionPrompts[roundIdx] || sessionPrompts[0] || {
    promptIdx: 0,
    prompt: dive.prompts[0],
  };
  const activePromptIdx = activeSessionItem.promptIdx;
  const activePrompt = activeSessionItem.prompt;
  const promptPoolSummary = formatPromptPoolSummary(dive.prompts.length, dive);
  const hasKrillionPull = rounds.some((r) => r.matchedAnswer?.tier === 'krillion');

  // Up to 3s keyboard/read grace before countdown arms (arms on first keystroke or 3s)
  useEffect(() => {
    if (phase !== 'playing' || dive.timerSeconds === 0) {
      setTimerArmed(false);
      return;
    }
    setTimeLeft(dive.timerSeconds);
    setTimerArmed(false);
    const graceId = window.setTimeout(() => {
      setTimerArmed(true);
    }, 3000);
    return () => window.clearTimeout(graceId);
  }, [phase, roundIdx, dive.timerSeconds]);

  useEffect(() => {
    if (phase !== 'playing' || dive.timerSeconds === 0 || !timerArmed) return;
    const id = window.setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          handleRoundComplete(null, false, '', true);
          return 0;
        }
        if (prev <= 6) {
          abyssalAudio.playTick();
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [phase, roundIdx, dive.timerSeconds, timerArmed]);

  useEffect(() => {
    if (phase === 'playing') {
      roundStartMsRef.current = performance.now();
      inputRef.current?.focus({ preventScroll: true });
      window.setTimeout(() => {
        inputRef.current?.focus({ preventScroll: true });
      }, 45);
    } else if (phase === 'landed') {
      if (typeof window !== 'undefined' && window.innerWidth > 900) {
        window.requestAnimationFrame(() => {
          nextBtnRef.current?.focus({ preventScroll: true });
        });
      }
    }
  }, [phase, roundIdx]);

  // Sync mobile soft-keyboard state & conditional stage pinning from global visualViewport controller
  useEffect(() => {
    return subscribeMobileKeyboard((snap) => {
      setKbOpen(snap.open);
      setKbTight(snap.tight);
    });
  }, []);

  useEffect(() => {
    if (phase !== 'landed') {
      setOxygenFocused(false);
    }
  }, [phase]);

  const hasOpenDialog =
    dialogRevision >= 0 && Boolean(creatorDialogRef.current?.open || remixDialogRef.current?.open);
  const canPinStage = !compact && !hasOpenDialog && (phase === 'playing' || phase === 'landed');
  const isPlayingKbPinned = !compact && !hasOpenDialog && kbOpen && phase === 'playing';
  const isOxygenKbPinned = !compact && !hasOpenDialog && kbOpen && phase === 'landed' && oxygenFocused;
  const isStageKbPinned = isPlayingKbPinned || isOxygenKbPinned;

  useEffect(() => {
    setMobileStagePinned('dive', isStageKbPinned);
    return () => setMobileStagePinned('dive', false);
  }, [isStageKbPinned]);

  function fireBurst(kind: StageBurst['kind'], color?: string) {
    setBurst((b) => ({ seq: b.seq + 1, kind, color }));
  }

  function startDive() {
    clearStageTimers();
    resetPlungeMotion();
    const nextSessionIndices = selectSessionPromptIndices(dive.prompts.length, dive);
    setSessionPromptIndices(nextSessionIndices);
    setRounds([]);
    setRoundIdx(0);
    setCurrentMisses([]);
    setGuessText('');
    setNoEchoCount(0);
    setLastNoEchoWord('');
    setLastMissClose(false);
    setOxygenGuess('');
    setOxygenUnlocked(null);
    setOxygenMissWord('');
    setPeekTiersOpen(false);
    setDisplayDepth(0);
    setDisplayScore(0);
    setPlungeGoldActive(false);
    setMascotGilding(false);
    setExitingPrompt(null);
    setCountdownNum(null);
    setMascotAnim('');
    setScoreSubmitted(false);
    setExpandedCatchIdx(null);
    setShowAllLeaderboard(false);
    setRemixResult(null);
    setClientRunId(makeClientRunId());
    abyssalAudio.playBegin();
    const isReplay = playCountRef.current > 0;
    playCountRef.current += 1;
    diveStartMsRef.current = performance.now();
    trackEvent('dive_start', {
      mode: playerMode,
      rounds: nextSessionIndices.length,
      pool_size: dive.prompts.length,
      shuffled: Boolean(dive.shufflePrompts),
      timer: dive.timerSeconds,
      match_mode: dive.defaultMatchMode || 'smart',
      has_gift: Boolean(dive.gift?.enabled),
      is_replay: isReplay,
    });

    const skipTransition =
      prefs.lowPowerMode || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (skipTransition) {
      abyssalAudio.playSonarPing();
      setCardInKey((k) => k + 1);
      setPhase('playing');
      return;
    }

    // Smooth krillion.io 1.5s surface-to-underwater plunge countdown (3 -> 2 -> 1)
    setPhase('descending');
    runDescentTheater({
      plungeMotionRef,
      scheduleTimeout,
      setMainRaf: (id) => {
        mainRafRef.current = id;
      },
      durationMs: 1500,
      onCountdown: setCountdownNum,
      onZap: () => setZapSeq((z) => z + 1),
      onComplete: () => {
        setCardInKey((k) => k + 1);
        abyssalAudio.playSonarPing();
        setPhase('playing');
      },
    });
  }

  function handleRoundComplete(
    matched: RoundResult['matchedAnswer'],
    fuzzyCorrected: boolean,
    rawUsed: string,
    timedOut: boolean,
    skipped = false
  ) {
    if (phaseRef.current !== 'playing') return;
    clearStageTimers();
    setKbOpen(false);
    inputRef.current?.blur();
    requestMobileKeyboardSync();

    const startDepth = totalDepth;
    const startScore = totalScore;
    const meters = matched ? computeMetersForTier(matched.tier, totalSessionRounds) : 0;
    const pts = matched ? TIER_META[matched.tier].points : 0;
    const targetDepth = startDepth + meters;
    const outcome = matched ? (fuzzyCorrected ? 'fuzzy' : 'exact') : skipped ? 'skip' : 'timeout';
    const elapsedMs = roundStartMsRef.current
      ? Math.max(0, Math.round(performance.now() - roundStartMsRef.current))
      : 0;
    trackEvent('dive_round_complete', {
      mode: playerMode,
      round: roundIdx + 1,
      total_rounds: totalSessionRounds,
      outcome,
      tier: matched ? matched.tier : 'miss',
      points: pts,
      meters,
      no_echo_count: currentMisses.length,
      elapsed_ms: elapsedMs,
    });

    const result: RoundResult = {
      promptIdx: activePromptIdx,
      promptText: activePrompt.prompt,
      rawInput: rawUsed,
      matchedAnswer: matched,
      fuzzyCorrected,
      points: pts,
      metersGained: meters,
      missedGuesses: [...currentMisses],
      timedOut,
    };

    const instant =
      !matched ||
      prefs.lowPowerMode ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (instant) {
      resetPlungeMotion();
      plungeMotionRef.current.youDepth = targetDepth;
      plungeMotionRef.current.cameraDepth = Math.max(145, targetDepth);
      if (!matched) {
        abyssalAudio.playNoEcho();
        setMascotAnim('sad');
      } else {
        abyssalAudio.playHit(matched.tier);
        fireBurst(matched.tier === 'krillion' ? 'gold' : 'land', TIER_META[matched.tier].color);
        setMascotAnim(
          matched.tier === 'krillion'
            ? 'celebrate'
            : matched.tier === 'too_clever'
              ? 'faint'
              : matched.tier === 'plankton'
                ? 'sad'
                : ''
        );
      }
      setRounds((prev) => [...prev, result]);
      setDisplayDepth(targetDepth);
      setDisplayScore(startScore + pts);
      setPlungeGoldActive(false);
      setMascotGilding(false);
      setExitingPrompt(null);
      setPhase('landed');
      return;
    }

    // 1. Dissolve active prompt card swiftly (`ds-card-gone`)
    setExitingPrompt({
      roundNum: roundIdx + 1,
      totalRounds: totalSessionRounds,
      prompt: activePrompt.prompt,
      hint:
        (activePrompt.matchMode || dive.defaultMatchMode) === 'strict'
          ? 'strict exact spelling · ▼ rarer answers sink deeper ▼'
          : '▼ rarer answers sink deeper · smart autocorrect on ▼',
    });
    scheduleTimeout(() => setExitingPrompt(null), 240);

    // 2. Plunge camera, world-space tier lines & per-tier theater events
    setPhase('plunging');
    runPlungeTheater({
      tier: matched.tier,
      labelText: matched.text,
      startDepth,
      targetDepth,
      startScore,
      points: pts,
      totalRoundsForScale: totalSessionRounds,
      plungeMotionRef,
      scheduleTimeout,
      setMainRaf: (id) => {
        mainRafRef.current = id;
      },
      setAuxRaf: (id) => {
        auxRafRef.current = id;
      },
      onDepth: setDisplayDepth,
      onScore: setDisplayScore,
      onDepthCrank: () => setDepthCrankKey((k) => k + 1),
      onScoreSlam: () => setScoreSlamKey((k) => k + 1),
      onBurst: fireBurst,
      onFlash: triggerFlash,
      onShake: triggerStageShake,
      onSwarm: (count) => setSwarmEvent((s) => ({ seq: s.seq + 1, count })),
      onMascotAnim: setMascotAnim,
      onMascotGilding: setMascotGilding,
      onGoldActive: setPlungeGoldActive,
      onLanded: () => {
        setRounds((prev) => [...prev, result]);
        setPhase('landed');
      },
    });
  }

  function nextRound() {
    clearStageTimers();
    const curDepth = totalDepth;
    resetPlungeMotion();
    plungeMotionRef.current.youDepth = curDepth;
    setGuessText('');
    setCurrentMisses([]);
    setNoEchoCount(0);
    setLastNoEchoWord('');
    setLastMissClose(false);
    setOxygenGuess('');
    setOxygenUnlocked(null);
    setOxygenMissWord('');
    setPeekTiersOpen(false);
    setMascotAnim('');
    setMascotGilding(false);
    setPlungeGoldActive(false);
    setExitingPrompt(null);

    const nextIdx = roundIdx + 1;
    if (nextIdx >= totalSessionRounds) {
      abyssalAudio.playSurface();
      plungeMotionRef.current.cameraDepth = null;
      plungeMotionRef.current.youDepth = null;
      setPhase('finished');
      const hits = rounds.filter((r) => Boolean(r.matchedAnswer)).length;
      const fuzzyHits = rounds.filter((r) => r.fuzzyCorrected).length;
      const totalNoEcho = rounds.reduce((s, r) => s + r.missedGuesses.length, 0);
      const durationMs = diveStartMsRef.current
        ? Math.max(0, Math.round(performance.now() - diveStartMsRef.current))
        : 0;
      trackEvent('dive_finish', {
        mode: playerMode,
        rounds: totalSessionRounds,
        pool_size: dive.prompts.length,
        shuffled: Boolean(dive.shufflePrompts),
        total_depth: totalDepth,
        total_score: totalScore,
        milestone: currentMilestone.zone,
        hits,
        fuzzy_hits: fuzzyHits,
        total_no_echo: totalNoEcho,
        has_krillion: hasKrillionPull,
        duration_ms: durationMs,
      });
      if (diveCode) {
        void fetchStats(diveCode, { fresh: true });
        void submitMissedWordsSilently(diveCode);
      }
    } else {
      setRoundIdx(nextIdx);
      setCardInKey((k) => k + 1);
      abyssalAudio.playSonarPing();
      setPhase('playing');
    }
  }

  const nextRoundRef = useRef(nextRound);
  nextRoundRef.current = nextRound;

  // Automatically surface into finished scoreboard after final round reveal (paused while inspecting Peek 6 Tiers)
  useEffect(() => {
    if (phase !== 'landed' || roundIdx + 1 < totalSessionRounds || peekTiersOpen) return;
    const lastR = rounds[rounds.length - 1];
    const hasFinalNote = Boolean(lastR?.matchedAnswer?.note || oxygenUnlocked?.note);
    const isTimedOutBonus = Boolean(lastR?.timedOut && !lastR?.matchedAnswer);
    if (isTimedOutBonus && !oxygenUnlocked && !oxygenMissWord) return;
    const delayMs = hasFinalNote ? 6500 : 2800;
    const id = window.setTimeout(() => {
      if (phaseRef.current === 'landed') {
        nextRoundRef.current();
      }
    }, delayMs);
    return () => window.clearTimeout(id);
  }, [phase, roundIdx, totalSessionRounds, peekTiersOpen, oxygenUnlocked, oxygenMissWord]);

  async function submitMissedWordsSilently(code: string) {
    const missedPayload: Array<{ promptIdx: number; word: string }> = [];
    for (const r of rounds) {
      for (const w of r.missedGuesses) {
        missedPayload.push({ promptIdx: r.promptIdx, word: w });
      }
    }
    if (missedPayload.length === 0) return;
    const baseSeq = statsSeqRef.current;
    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(code)}/scores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ missedOnly: true, missedWords: missedPayload.slice(0, 30) }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        leaderboard?: LeaderboardEntry[];
        topMissed?: MissedWordStat[];
        totalScores?: number;
      };
      if (data.ok && statsSeqRef.current === baseSeq) {
        statsSeqRef.current += 1;
        if (Array.isArray(data.leaderboard)) setLeaderboard(data.leaderboard);
        if (Array.isArray(data.topMissed)) setTopMissed(data.topMissed);
        if (typeof data.totalScores === 'number') setTotalScores(data.totalScores);
      }
    } catch {}
  }

  function onGuessSubmit(e: Event) {
    e.preventDefault();
    if (phaseRef.current !== 'playing' || !activePrompt) return;
    const trimmed = guessText.trim();
    if (!trimmed) return;

    const mode = activePrompt.matchMode || dive.defaultMatchMode || 'smart';
    let outcome: MatchOutcome;
    if (activePrompt.openJudge || activePrompt.answers.length === 0) {
      const norm = normalizeGuess(trimmed, true);
      const validOpen =
        (norm.length >= 2 || /[^\u0000-\u024f]/.test(norm)) && !containsBlockedContent(trimmed, false);
      outcome = validOpen
        ? {
            matched: true,
            entry: { text: trimmed.slice(0, 48), tier: 'schooler' },
            matchKind: 'exact',
            distance: 0,
          }
        : { matched: false, entry: null, matchKind: 'none', distance: 99 };
    } else {
      outcome = matchGuessAgainstAnswers(trimmed, activePrompt.answers, mode);
    }

    if (outcome.matched && outcome.entry) {
      setKbOpen(false);
      inputRef.current?.blur();
      requestMobileKeyboardSync();
      abyssalAudio.playSubmit();
      fireBurst('submit');
      handleRoundComplete(outcome.entry, outcome.matchKind === 'fuzzy', trimmed, false);
    } else {
      abyssalAudio.playNoEcho();
      fireBurst('reject');
      const nextNoEcho = noEchoCount + 1;
      setNoEchoCount(nextNoEcho);
      setLastNoEchoWord(trimmed);
      setLastMissClose(Boolean(outcome.closeness !== undefined && outcome.closeness >= 0.62));
      triggerDockJolt();
      setCurrentMisses((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed].slice(0, 12)));
      if (prefs.clearRejectedEntry) {
        setGuessText('');
      }
      requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
        if (!prefs.clearRejectedEntry) {
          inputRef.current?.select();
        }
      });
    }
  }

  function handleOxygenBonusSubmit(e: Event) {
    e.preventDefault();
    if (phaseRef.current !== 'landed' || !activePrompt || oxygenUnlocked) return;
    const trimmed = oxygenGuess.trim();
    if (!trimmed) return;
    const mode = activePrompt.matchMode || dive.defaultMatchMode || 'smart';
    const outcome = matchGuessAgainstAnswers(trimmed, activePrompt.answers, mode);
    const matched = Boolean(outcome.matched && outcome.entry);
    trackEvent('dive_oxygen_bonus', {
      matched,
      tier: outcome.entry?.tier ?? 'miss',
      mode: playerMode,
    });
    if (outcome.matched && outcome.entry) {
      setOxygenFocused(false);
      if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      requestMobileKeyboardSync();
      abyssalAudio.playHit(outcome.entry.tier);
      fireBurst('land', TIER_META[outcome.entry.tier].color);
      setOxygenUnlocked(outcome.entry);
      setOxygenMissWord('');
    } else {
      abyssalAudio.playNoEcho();
      fireBurst('reject');
      setOxygenMissWord(trimmed);
    }
  }

  function handleGuessKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      if (
        e.isComposing ||
        (e as unknown as { keyCode?: number }).keyCode === 229 ||
        (lastCompositionEndRef.current !== null && Math.abs(e.timeStamp - lastCompositionEndRef.current) < 50)
      ) {
        e.preventDefault();
        return;
      }
    }
  }

  const allMissedGuesses = rounds.flatMap((r) => r.missedGuesses);
  const funnyMiss = allMissedGuesses[0] || '';
  const emojiGrid = rounds
    .map((r) => (r.matchedAnswer ? TIER_META[r.matchedAnswer.tier].emoji : '⬛'))
    .join('');

  const shareUrl =
    typeof window !== 'undefined'
      ? diveCode
        ? `${window.location.origin}/d/${diveCode}/`
        : window.location.href
      : 'https://customkrillion.com/';

  function shareUrlWithCh(ch: string, includeVs = false): string {
    if (typeof window === 'undefined') return 'https://customkrillion.com/';
    const cleanPName = (playerName.trim() || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16);
    const vsVal = includeVs && totalDepth > 0 && cleanPName ? `${cleanPName}:${totalDepth}` : '';
    if (diveCode) {
      return `${window.location.origin}/d/${diveCode}/?ch=${encodeURIComponent(ch)}${vsVal ? `&vs=${encodeURIComponent(vsVal)}` : ''}`;
    }
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('ch', ch);
      if (vsVal) u.searchParams.set('vs', vsVal);
      return u.toString();
    } catch {
      return shareUrl;
    }
  }

  function buildTauntPreviewLines(): string[] {
    const viralMissLine = formatViralNoEchoCallout(funnyMiss);
    const depthSummary = `${totalDepth.toLocaleString()}m · ${emojiGrid}`;
    return [
      `🤿 ${dive.title.slice(0, 40)} · ${depthSummary}`,
      viralMissLine || `Zone: ${currentMilestone.zone}${beatPercent !== null ? ` · Deeper than ${beatPercent}%` : ` · ${totalScore} pts`}`,
      `Can you beat me? ${diveCode ? `Code ${diveCode.toUpperCase()} at customkrillion.com/c` : 'Play free at customkrillion.com'}`,
    ];
  }

  function buildShareText(): string {
    const viralMissLine = formatViralNoEchoCallout(funnyMiss);
    const depthLine = `${totalDepth.toLocaleString()}m (${currentMilestone.zone})${beatPercent !== null ? ` · Deeper than ${beatPercent}%` : ` · ${totalScore} pts`}`;
    return [
      `🤿 ${dive.title}`,
      depthLine,
      emojiGrid,
      viralMissLine || null,
      `Can you beat me? ${shareUrlWithCh('share', true)}`,
      diveCode ? `Code: ${diveCode.toUpperCase()} at customkrillion.com/c` : null,
    ]
      .filter(Boolean)
      .join('\n');
  }

  async function buildCardPngFile(): Promise<File | null> {
    if (typeof File === 'undefined') return null;
    const dataUrl = renderResultCardPng({
      diveTitle: dive.title,
      playerName: playerName.trim() || 'Abyssal Diver',
      totalDepth,
      totalScore,
      beatPercent,
      rounds,
      shareUrl: shareUrlWithCh('share', true),
      diveCode,
      funnyMiss,
    });
    if (!dataUrl) return null;
    try {
      const res = await fetch(dataUrl);
      const blob = await res.blob();
      return new File([blob], `krillion-dive-${totalDepth}m.png`, { type: 'image/png' });
    } catch {
      return null;
    }
  }

  async function handleCopyResults() {
    const text = buildShareText();
    const hasNickname = Boolean(playerName.trim());
    const isCoarseMobile =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;
    if (isCoarseMobile && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        const pngFile = await buildCardPngFile();
        if (
          pngFile &&
          typeof navigator.canShare === 'function' &&
          navigator.canShare({ files: [pngFile] })
        ) {
          await navigator.share({
            title: dive.title,
            text,
            files: [pngFile],
          });
          trackEvent('dive_native_share', {
            mode: playerMode,
            depth: totalDepth,
            ok: true,
            files: true,
            has_nickname: hasNickname,
          });
          setCopiedFlag(true);
          setCopyMsg(formatVoiceOverSafeStatus('Shared scorecard & taunt!'));
          if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
          copyTimerRef.current = window.setTimeout(() => {
            setCopiedFlag(false);
            setCopyMsg('');
          }, 2200);
          return;
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }

      try {
        await navigator.share({
          title: dive.title,
          text,
        });
        trackEvent('dive_native_share', {
          mode: playerMode,
          depth: totalDepth,
          ok: true,
          files: false,
          has_nickname: hasNickname,
        });
        setCopiedFlag(true);
        setCopyMsg(formatVoiceOverSafeStatus('Shared dive log!'));
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedFlag(false);
          setCopyMsg('');
        }, 2200);
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          trackEvent('dive_native_share', {
            mode: playerMode,
            depth: totalDepth,
            ok: false,
            has_nickname: hasNickname,
          });
          return;
        }
      }
    }

    const ok = await copyTextSafe(text);
    trackEvent('dive_share_copy', { mode: playerMode, depth: totalDepth, ok, has_nickname: hasNickname });
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    setCopiedFlag(ok);
    setCopyMsg(formatVoiceOverSafeStatus(ok ? 'Copied taunt & link!' : 'Copy failed'));
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedFlag(false);
      setCopyMsg('');
    }, 2200);
  }

  function handleDownloadPng() {
    const dataUrl = renderResultCardPng({
      diveTitle: dive.title,
      playerName: playerName.trim() || 'Abyssal Diver',
      totalDepth,
      totalScore,
      beatPercent,
      rounds,
      shareUrl,
      diveCode,
      funnyMiss,
    });
    if (!dataUrl) return;
    trackEvent('dive_png_download', {
      mode: playerMode,
      depth: totalDepth,
      has_nickname: Boolean(playerName.trim()),
    });
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `krillion-dive-${totalDepth}m.png`;
    a.click();
  }

  function openRemixDrawer(
    trigger: 'above_fold' | 'after_score' | 'bottom' | 'no_echo_wall',
    prefill?: { word: string; roundIdx: number }
  ) {
    const basePrompts = sessionPrompts.slice(0, 3).map((item) => item.prompt);
    const defaultRound =
      prefill && prefill.roundIdx >= 0 && prefill.roundIdx < basePrompts.length
        ? prefill.roundIdx
        : Math.max(
            0,
            basePrompts.findIndex((_, i) => (rounds[i]?.missedGuesses?.length || 0) > 0)
          );
    const seedWord = prefill?.word || rounds[defaultRound]?.missedGuesses?.[0] || funnyMiss || '';
    setRemixTitle(buildDefaultRemixTitle(playerName, dive.title));
    setRemixRoundIdx(defaultRound);
    setRemixTrapWord(seedWord.slice(0, 36));
    setRemixTrapNote('');
    setRemixTauntMsg(
      totalDepth > 0
        ? `Beat my ${totalDepth.toLocaleString()}m! Wait till Round ${defaultRound + 1}`
        : `Think you know our crew better than me?`
    );
    setRemixUsedChip(Boolean(prefill?.word));
    setRemixAdvancedOpen(false);
    setRemixError('');
    setRemixResult(null);
    setRemixCopiedKey(null);
    setRemixCopyStatus('');
    trackEvent('dive_remix_open', {
      trigger,
      mode: playerMode,
      parent_id: diveCode || '',
      gen: lineage?.gen ?? 0,
    });
    remixDialogRef.current?.showModal();
    setDialogRevision((n) => n + 1);
  }

  async function handleRemixSubmit(e: Event) {
    e.preventDefault();
    if (remixSubmitInFlightRef.current || remixSubmitting) return;
    setRemixError('');

    const remixedPrompts: PromptConfig[] = structuredClone(
      sessionPrompts.slice(0, 3).map((item) => item.prompt),
    );
    if (remixedPrompts.length === 0) {
      setRemixError('This dive has no prompts to remix.');
      return;
    }

    const safeIdx = Math.max(0, Math.min(remixedPrompts.length - 1, remixRoundIdx));
    const targetPrompt = remixedPrompts[safeIdx];
    const cleanTrap = remixTrapWord.trim().slice(0, 36);
    const cleanNote = remixTrapNote.trim().slice(0, 60);

    if (cleanTrap) {
      const existing = targetPrompt.answers.find(
        (a) => a.text.trim().toLowerCase() === cleanTrap.toLowerCase()
      );
      if (existing) {
        existing.tier = 'krillion';
        if (cleanNote) existing.note = cleanNote;
      } else {
        targetPrompt.answers.unshift({
          text: cleanTrap,
          tier: 'krillion',
          note: cleanNote || undefined,
        });
      }
    }

    const sender = playerName.trim().slice(0, 20) || 'Challenger';
    const taunt = remixTauntMsg.trim().slice(0, 140);
    const fallbackTitle = buildDefaultRemixTitle(playerName, dive.title).slice(0, 60);
    const remixedConfig: DiveConfig = {
      title: (remixTitle.trim() || fallbackTitle).slice(0, 60),
      subtitle: `${remixedPrompts.length} fast rounds · 25s timer · Revenge Challenge`,
      creatorName: sender,
      timerSeconds: 25,
      defaultMatchMode: dive.defaultMatchMode || 'smart',
      revealBestAfterRound: true,
      gift: taunt
        ? {
            enabled: true,
            senderName: sender,
            recipientName: dive.creatorName || 'Host',
            introMessage: taunt,
            finaleMessage: `${sender} dared you back! Beat their ${totalDepth.toLocaleString()}m.`,
          }
        : undefined,
      prompts: remixedPrompts,
    };

    const remixSig = JSON.stringify({
      parent: diveCode || '',
      title: remixedConfig.title,
      round: safeIdx,
      trap: cleanTrap.toLowerCase(),
      note: cleanNote,
      taunt,
      sender,
    });

    if (lastPublishedRemixRef.current?.sig === remixSig) {
      remixSubmitInFlightRef.current = true;
      try {
        const cached = lastPublishedRemixRef.current.result;
        const autoCopied = await copyTextSafe(cached.playerUrl);
        if (autoCopied) {
          setRemixCopiedKey('link');
          setRemixCopyStatus(formatVoiceOverSafeStatus('Link auto-copied — paste in your group chat!'));
        } else {
          setRemixCopiedKey(null);
          setRemixCopyStatus('');
        }
        setRemixResult({ ...cached, autoCopied });
      } finally {
        remixSubmitInFlightRef.current = false;
      }
      return;
    }

    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://customkrillion.com';
    remixSubmitInFlightRef.current = true;
    setRemixSubmitting(true);
    try {
      const res = await fetch('/api/dives', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: remixedConfig,
          parentDiveId: diveCode || undefined,
          shareChannel: 'remix_drawer',
          seedScore:
            totalDepth > 0
              ? {
                  playerName: sender,
                  depth: totalDepth,
                  score: totalScore,
                  gridText: emojiGrid,
                  funnyMiss: funnyMiss.slice(0, 32),
                }
              : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        id?: string;
        editToken?: string;
        error?: string;
      };
      if (data.ok && data.id && data.editToken) {
        saveOwnedDive({
          id: data.id,
          title: remixedConfig.title,
          editToken: data.editToken,
          createdAt: new Date().toISOString(),
        });
        const playerUrl = `${origin}/d/${data.id}/?ch=remix`;
        const editUrl = `${origin}/d/${data.id}/#edit=${encodeURIComponent(data.editToken)}`;
        await finalizeRemixResult({
          id: data.id,
          title: remixedConfig.title,
          playerUrl,
          editUrl,
          fallback: false,
          roundsCount: remixedPrompts.length,
          hasTrap: Boolean(cleanTrap),
          sig: remixSig,
        });
        return;
      }
      throw new Error(data.error || 'fallback');
    } catch {
      const encoded = encodeDiveFallbackPayload(remixedConfig);
      const fallbackUrl = `${origin}/d/#payload=${encoded}`;
      await finalizeRemixResult({
        id: 'OFFLINE',
        title: remixedConfig.title,
        playerUrl: fallbackUrl,
        editUrl: '',
        fallback: true,
        roundsCount: remixedPrompts.length,
        hasTrap: Boolean(cleanTrap),
        sig: remixSig,
      });
    } finally {
      remixSubmitInFlightRef.current = false;
      setRemixSubmitting(false);
    }
  }

  async function finalizeRemixResult(params: {
    id: string;
    title: string;
    playerUrl: string;
    editUrl: string;
    fallback: boolean;
    roundsCount: number;
    hasTrap: boolean;
    sig?: string;
  }) {
    const remixCopyPayload = `I hit ${totalDepth.toLocaleString()}m & planted a +120 trap on "${sessionPrompts[remixRoundIdx]?.prompt?.prompt?.slice(0, 48) || dive.title}" — try to beat me:\n${params.playerUrl}`;
    const autoCopied = await copyTextSafe(remixCopyPayload);
    if (autoCopied) {
      setRemixCopiedKey('link');
      setRemixCopyStatus(formatVoiceOverSafeStatus('Taunt + link auto-copied — paste in your group chat!'));
    } else {
      setRemixCopiedKey(null);
      setRemixCopyStatus('');
    }
    const resultPayload: RemixResultData = {
      id: params.id,
      title: params.title,
      playerUrl: params.playerUrl,
      editUrl: params.editUrl,
      fallback: params.fallback,
      autoCopied,
    };
    if (!params.fallback && params.sig) {
      lastPublishedRemixRef.current = { sig: params.sig, result: resultPayload };
    }
    setRemixResult(resultPayload);
    trackEvent('dive_remix_publish', {
      ok: true,
      parent_id: diveCode || '',
      ...(params.fallback
        ? { fallback: true }
        : {
            root_id: lineage?.rootId || diveCode || '',
            gen: (lineage?.gen ?? 0) + 1,
          }),
      trap_added: params.hasTrap,
      used_chip: remixUsedChip,
      customized: remixAdvancedOpen,
      rounds: params.roundsCount,
    });
  }

  async function copyRemixField(key: 'code' | 'link' | 'edit', text: string) {
    const ok = await copyTextSafe(text);
    setRemixCopiedKey(ok ? key : null);
    setRemixCopyStatus(formatVoiceOverSafeStatus(ok ? 'Copied!' : 'Copy failed'));
    window.setTimeout(() => {
      setRemixCopiedKey(null);
      setRemixCopyStatus('');
    }, 2200);
  }

  async function shareRemixNative() {
    if (!remixResult) return;
    const shareText = `I hit ${totalDepth.toLocaleString()}m & planted a +120 trap — try to beat me:\n`;
    if (canNativeShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: remixResult.title,
          text: shareText,
          url: remixResult.playerUrl,
        });
        setRemixCopiedKey('link');
        setRemixCopyStatus(formatVoiceOverSafeStatus('Shared to chat ✓'));
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    await copyRemixField('link', `${shareText}${remixResult.playerUrl}`);
  }

  async function handleNominateMissedWord(stat: MissedWordStat) {
    if (!diveCode) return;
    const key = `${stat.promptIdx}:${stat.word}`;
    if (nominatedKeys[key]) return;
    setNominatedKeys((prev) => ({ ...prev, [key]: true }));
    trackEvent('dive_missed_nominate', {
      prompt_idx: stat.promptIdx,
      hits: stat.hits + 1,
    });
    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(diveCode)}/scores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          missedOnly: true,
          missedWords: [{ promptIdx: stat.promptIdx, word: stat.displayWord }],
        }),
      });
      const data = (await res.json()) as { ok?: boolean; topMissed?: MissedWordStat[] };
      if (data.ok && Array.isArray(data.topMissed)) {
        setTopMissed(data.topMissed);
      }
    } catch {}
  }

  async function handlePostScore(e: Event) {
    e.preventDefault();
    const isCreator = Boolean(diveCode && editToken);
    const hostFallback = isCreator ? getCustomHostLabel(dive.creatorName) : '';
    const enteredName = playerName.trim().slice(0, 20);
    const cleanName =
      enteredName ||
      hostFallback ||
      (leaderboard.length === 0 ? 'Diver #1' : 'Anonymous Diver');
    const didBeatRecord = leaderboard.length > 0 && totalDepth > leaderboard[0].depth;
    const scorePlacement = playerMode === 'shared' ? 'above_fold' : 'board';
    if (!diveCode) {
      setLeaderboard((prev) =>
        [
          ...prev,
          {
            playerName: cleanName,
            depth: totalDepth,
            score: totalScore,
            gridText: emojiGrid,
            funnyMiss: funnyMiss.slice(0, 32),
          },
        ]
          .sort((a, b) => b.depth - a.depth || b.score - a.score)
          .slice(0, 20)
      );
      setScoreSubmitted(true);
      setBeatPercent(84);
      trackEvent('dive_score_post', {
        mode: playerMode,
        depth: totalDepth,
        ok: true,
        beat_pct: 84,
        beat_record: didBeatRecord,
        placement: scorePlacement,
      });
      return;
    }

    setSubmittingScore(true);
    statsSeqRef.current += 1;
    try {
      const missedPayload = rounds.flatMap((r) =>
        r.missedGuesses.map((w) => ({ promptIdx: r.promptIdx, word: w }))
      );
      const res = await fetch(`/api/dives/${encodeURIComponent(diveCode)}/scores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          playerName: cleanName,
          depth: totalDepth,
          score: totalScore,
          gridText: emojiGrid,
          funnyMiss: funnyMiss.slice(0, 32),
          missedWords: missedPayload.slice(0, 10),
          clientRunId,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        beatPercent?: number;
        leaderboard?: LeaderboardEntry[];
        topMissed?: MissedWordStat[];
        totalScores?: number;
      };
      if (data.ok) {
        setScoreSubmitted(true);
        if (enteredName) {
          try {
            localStorage.setItem(LAST_PLAYER_NAME_KEY, enteredName);
          } catch {}
        }
        statsSeqRef.current += 1;
        if (typeof data.beatPercent === 'number') setBeatPercent(data.beatPercent);
        if (Array.isArray(data.leaderboard)) setLeaderboard(data.leaderboard);
        if (Array.isArray(data.topMissed)) setTopMissed(data.topMissed);
        if (typeof data.totalScores === 'number') setTotalScores(data.totalScores);
        trackEvent('dive_score_post', {
          mode: playerMode,
          depth: totalDepth,
          ok: true,
          beat_pct: typeof data.beatPercent === 'number' ? data.beatPercent : -1,
          auto_remix: autoRemixOnPost,
          beat_record: didBeatRecord,
          placement: scorePlacement,
        });
        if (autoRemixOnPost && playerMode === 'shared') {
          openRemixDrawer('after_score');
        }
      } else {
        trackEvent('dive_score_post', { mode: playerMode, depth: totalDepth, ok: false });
      }
    } catch {
      trackEvent('dive_score_post', { mode: playerMode, depth: totalDepth, ok: false });
    } finally {
      setSubmittingScore(false);
    }
  }

  async function handlePromoteMissedWord(stat: MissedWordStat, chosenTier: RarityTier) {
    if (!diveCode || !editToken) return;
    const updated = structuredClone(dive);
    const targetPrompt = updated.prompts[stat.promptIdx];
    if (!targetPrompt) return;
    targetPrompt.answers.push({
      text: stat.displayWord,
      tier: chosenTier,
    });
    setPromoteStatus(`Saving "${stat.displayWord}"...`);
    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(diveCode)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Edit-Token': editToken,
        },
        body: JSON.stringify({
          config: updated,
          clearMissed: { promptIdx: stat.promptIdx, word: stat.word },
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (data.ok) {
        setDive(updated);
        onDivePatched?.(updated);
        setTopMissed((prev) =>
          prev.filter((m) => !(m.promptIdx === stat.promptIdx && m.word === stat.word))
        );
        setLastPromoted({ word: stat.displayWord, tier: chosenTier });
        setPromoteStatus(`Promoted "${stat.displayWord}" to ${TIER_META[chosenTier].label}! Same short link updated.`);
        trackEvent('creator_missed_promote', { tier: chosenTier, hits: stat.hits, ok: true });
      } else {
        setPromoteStatus(data.error || 'Could not update dive.');
        trackEvent('creator_missed_promote', { tier: chosenTier, hits: stat.hits, ok: false });
      }
    } catch {
      setPromoteStatus('Network error while saving.');
      trackEvent('creator_missed_promote', { tier: chosenTier, hits: stat.hits, ok: false });
    }
  }

  async function handleCopyGroupShoutout() {
    if (!lastPromoted || !diveCode) return;
    const msg = [
      `🔥 Just promoted "${lastPromoted.word}" to ${TIER_META[lastPromoted.tier].label} (+${TIER_META[lastPromoted.tier].points} pts) on "${dive.title}"!`,
      `Re-dive & claim the leaderboard: ${shareUrlWithCh('shoutback')}`,
      `Code: ${diveCode.toUpperCase()} at customkrillion.com/c`,
    ].join('\n');
    const ok = await copyTextSafe(msg);
    setShoutCopied(ok);
    setShoutStatus(formatVoiceOverSafeStatus(ok ? 'Copied shout-out!' : 'Copy failed'));
    trackEvent('creator_shoutback_copy', { tier: lastPromoted.tier, ok });
    window.setTimeout(() => {
      setShoutCopied(false);
      setShoutStatus('');
    }, 2200);
  }

  async function handleCopyPrivateEditLink() {
    if (!diveCode || !editToken) return;
    const url = `${window.location.origin}/d/${diveCode}/#edit=${encodeURIComponent(editToken)}`;
    const ok = await copyTextSafe(url);
    setPrivCopied(ok);
    setPrivStatus(formatVoiceOverSafeStatus(ok ? 'Copied #edit link!' : 'Copy failed'));
    trackEvent('creator_magic_link_copy', { ok, dive_id: diveCode });
    window.setTimeout(() => {
      setPrivCopied(false);
      setPrivStatus('');
    }, 2200);
  }

  async function handleExportCsv() {
    if (!diveCode || !editToken || exportingCsv) return;
    setExportingCsv(true);
    setCsvExportStatus('Exporting CSV…');
    const res = await exportDiveScoresCsv(diveCode, editToken);
    setExportingCsv(false);
    if (res.ok) {
      if (res.count > 0) {
        setTotalScores((prev) => Math.max(prev, res.count));
      }
      setCsvExportStatus(
        formatVoiceOverSafeStatus(
          res.count > 0
            ? `Downloaded ${res.count.toLocaleString()} scores to CSV.`
            : 'Downloaded CSV (0 scores recorded yet).'
        )
      );
      trackEvent('creator_csv_export', {
        dive_id: diveCode,
        placement: 'manage_modal',
        total_scores: res.count,
        has_scores: res.count > 0,
      });
    } else {
      setCsvExportStatus(formatVoiceOverSafeStatus(res.error || 'CSV export failed.'));
    }
  }

  const lastRound = rounds[rounds.length - 1];
  const bestPossibleForRound = activePrompt
    ? [...activePrompt.answers].sort((a, b) => TIER_META[b.tier].points - TIER_META[a.tier].points)[0]
    : null;

  const urgency =
    phase === 'playing' && dive.timerSeconds > 0
      ? Math.max(0, Math.min(1, 1 - timeLeft / dive.timerSeconds))
      : 0;
  const fusePct =
    dive.timerSeconds > 0 ? Math.max(0, Math.min(100, Math.round((timeLeft / dive.timerSeconds) * 100))) : 100;
  const isHot = phase === 'playing' && dive.timerSeconds > 0 && timeLeft <= 5;

  const cameraDepth =
    phase === 'intro' || phase === 'finished'
      ? -14
      : phase === 'descending'
        ? 90
        : phase === 'playing'
          ? totalDepth + 90
          : Math.max(145, totalDepth);

  const viralMakeOwnLabel =
    playerMode === 'shared'
      ? 'DARE THEM BACK · MAKE YOUR OWN →'
      : customizeHref
        ? 'CUSTOMIZE THIS DECK IN MAKER →'
        : 'BUILD YOUR OWN CUSTOM KRILLION →';

  function renderMakeOwnCta(
    className: string,
    placement: 'above_fold' | 'bottom',
    label: string,
    hrefOverride?: string,
    templateId?: string,
  ) {
    const props = {
      mode: playerMode,
      placement,
      ...(templateId ? { template: templateId } : {}),
    };
    if (onJumpToMaker) {
      return (
        <button
          type="button"
          class={className}
          onClick={() => {
            trackEvent('dive_done_cta_make', props);
            onJumpToMaker();
          }}
        >
          {label}
        </button>
      );
    }
    if (onRequestMakeOwn) {
      return (
        <button
          type="button"
          class={className}
          onClick={() => {
            trackEvent('dive_done_cta_make', props);
            onRequestMakeOwn();
          }}
        >
          {label}
        </button>
      );
    }
    return (
      <a
        href={hrefOverride || customizeHref || '/#studio-workbench'}
        class={className}
        onClick={() => trackEvent('dive_done_cta_make', props)}
      >
        {label}
      </a>
    );
  }

  return (
    <div
      ref={stageRef}
      class={`ds-root ${compact ? 'ds-root-compact' : ''} ${isHeroHome || isVerticalHero ? 'ds-root-hero' : ''}`}
      data-phase={phase}
      data-kb-pin-host={canPinStage ? '1' : undefined}
      data-kb-open={isStageKbPinned ? '1' : undefined}
      data-kb-tight={isStageKbPinned && kbTight ? '1' : undefined}
      data-kb-oxygen={isOxygenKbPinned ? '1' : undefined}
      data-kb-stage-pinned={isStageKbPinned ? '1' : undefined}
    >
      {/* Procedural Pixel Ocean Canvas + Synchronized World-Space Tier Lines & Chip */}
      <OceanDiveCanvas
        phase={phase}
        cameraDepth={cameraDepth}
        currentDepth={displayDepth}
        urgency={urgency}
        lowPower={prefs.lowPowerMode}
        mascotGold={hasKrillionPull || plungeGoldActive}
        mascotAnim={mascotAnim}
        mascotGilding={mascotGilding}
        burst={burst}
        plungeMotionRef={plungeMotionRef}
        flashEvent={flashEvent}
        swarmEvent={swarmEvent}
        zapSeq={zapSeq}
        compact={compact}
        localScanlines={compact}
      />

      {/* Top HUD Pods (visible during descending / playing / plunging / landed) */}
      {(phase === 'descending' || phase === 'playing' || phase === 'plunging' || phase === 'landed') && (
        <div class="ds-hud">
          <div class="ds-pod ds-px">
            <div class="label">DEPTH</div>
            <div class="ds-depth-num">
              <span
                key={depthCrankKey}
                class={`ds-depth-val ${depthCrankKey > 0 ? 'is-cranking' : ''}`}
              >
                {displayDepth.toLocaleString()}m
              </span>
            </div>
          </div>

          <div class="ds-hud-mid">
            <div class="ds-dots" aria-hidden="true">
              {sessionPrompts.map((item, i) => (
                <i
                  key={item.prompt.id || item.promptIdx}
                  class={
                    i < rounds.length
                      ? 'done'
                      : i === roundIdx && phase !== 'landed'
                        ? 'cur'
                        : i === roundIdx && phase === 'landed'
                          ? 'done'
                          : ''
                  }
                />
              ))}
            </div>
            <div class="ds-prompt-count">
              PROMPT {Math.min(roundIdx + 1, totalSessionRounds)} OF {totalSessionRounds}
            </div>
          </div>

          <div class="ds-pod ds-px ds-score-pod">
            <div class="label">SCORE</div>
            <div class="ds-score-num">
              <span
                key={scoreSlamKey}
                class={`ds-score-val ${scoreSlamKey > 0 ? 'is-slamming' : ''}`}
              >
                {displayScore}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Creator Manage Trigger when viewing own shared /d/ link */}
      {diveCode && editToken && phase !== 'finished' && (
        <button
          type="button"
          class="ds-manage-chip"
          onClick={() => {
            trackEvent('creator_manage_open', { missed_count: topMissed.length });
            fetchStats(diveCode, { fresh: true });
            creatorDialogRef.current?.showModal();
            setDialogRevision((n) => n + 1);
          }}
        >
          <Icon name="sliders" size={14} /> MANAGE ({topMissed.length})
        </button>
      )}

      {/* PHASE 1: INTRO SURFACE OVERLAY */}
      {phase === 'intro' && (
        <>
          <div class={`ds-surface ${isHeroHome ? '' : 'ds-surface-shared'} ${isVerticalHero ? 'ds-surface-vertical' : ''}`}>
            {isHeroHome ? (
              <>
                <div class="ds-title" aria-hidden="true">
                  {'KRILLION'.split('').map((ch, idx) => (
                    <span key={idx} style={{ animationDelay: `${idx * 0.16}s` }}>
                      {ch}
                    </span>
                  ))}
                </div>
                <h1 class="ds-tagline">CUSTOM KRILLION MAKER</h1>
                <div class="ds-subline">
                  make your own · smart autocorrect (bartisas → barista) · rarer answers sink deeper
                </div>
              </>
            ) : isVerticalHero ? (
              <>
                {verticalEyebrow && <div class="ds-eyebrow-pink">{verticalEyebrow}</div>}
                <h1 class="ds-title ds-title-sub">{verticalTitle}</h1>
                {verticalSubline && <div class="ds-subline">{verticalSubline}</div>}
                {verticalDisclaimer && <div class="ds-vertical-disclaimer">{verticalDisclaimer}</div>}
              </>
            ) : compact ? (
              <>
                <div class="ds-eyebrow-pink">DRAFT PREVIEW</div>
                <h2 class="ds-title ds-title-sub">{dive.title}</h2>
                <div class="ds-subline">
                  {promptPoolSummary} ·{' '}
                  {dive.timerSeconds === 0 ? 'untimed' : `${dive.timerSeconds}s`} ·{' '}
                  {dive.defaultMatchMode === 'strict' ? 'strict' : 'smart autocorrect'}
                </div>
              </>
            ) : (
              <>
                <div class="ds-eyebrow-pink">SHARED CUSTOM DIVE</div>
                <h2 class="ds-title ds-title-sub">{dive.title}</h2>
                <div class="ds-subline">
                  {promptPoolSummary} ·{' '}
                  {dive.timerSeconds === 0 ? 'untimed' : `${dive.timerSeconds}s each`} ·{' '}
                  {dive.defaultMatchMode === 'strict' ? 'strict spelling' : 'smart autocorrect'}
                  {playsCount > 0 ? ` · ${playsCount.toLocaleString()} ${playsCount === 1 ? 'dive' : 'dives'}` : ''}
                </div>
                {diveCode && (() => {
                  const hostLabel = getCustomHostLabel(dive.creatorName);
                  return (
                    <div class="ds-target-pill">
                      {vsChallenger
                        ? `⚔️ CHALLENGE FROM ${vsChallenger.name.toUpperCase()} · BEAT ${vsChallenger.depth.toLocaleString()}m`
                        : leaderboard.length > 0
                          ? `🏆 #1 TARGET: ${leaderboard[0].playerName} · ${leaderboard[0].depth.toLocaleString()}m`
                          : editToken
                            ? '👑 HOST TARGET OPEN — play once to lock #1 before sharing'
                            : `👑 #1 CROWN IS OPEN — set the first depth on ${hostLabel ? `${hostLabel}’s` : 'this'} board`}
                    </div>
                  );
                })()}
              </>
            )}

            {dive.gift?.enabled && (
              <div class="ds-gift-box ds-px">
                <div class="ds-gift-kicker">
                  CUSTOM GIFT DIVE{dive.gift.recipientName ? ` FOR ${dive.gift.recipientName.toUpperCase()}` : ''}
                </div>
                {dive.gift.introMessage && <p class="ds-gift-msg">“{dive.gift.introMessage}”</p>}
                {dive.gift.senderName && <div class="ds-gift-from">— FROM {dive.gift.senderName}</div>}
              </div>
            )}
          </div>

          <div
            class={
              dive.gift?.enabled
                ? 'ds-intro ds-intro-gift'
                : isVerticalHero
                  ? 'ds-intro ds-intro-vertical'
                  : 'ds-intro'
            }
          >
            <div class="ds-intro-inner">
              <details class="ds-howto">
                <summary>how to play</summary>
                <ul>
                  <li>
                    {isVerticalHero
                      ? 'play all 5 themed rounds free in 25s sprints, or clone into maker for your class.'
                      : 'build a custom prompt deck in 30 seconds or play our 5-round demo.'}
                  </li>
                  <li>
                    {dive.timerSeconds === 0 ? 'take your time' : `${dive.timerSeconds} seconds`} to type one answer.
                  </li>
                  <li>rare answers score +120 &amp; sink deep. obvious ones float at +10.</li>
                  <li>
                    {isVerticalHero
                      ? 'smart autocorrect forgives fast typos, v./vs. case formats, and common shorthand.'
                      : 'smart autocorrect rescues minor typos like “bartisas” → “Barista”.'}
                  </li>
                  <li>hit 10,900m Challenger Deep to earn a One in a Krillion badge.</li>
                </ul>
              </details>

              <div class="ds-intro-actions">
                {isHeroHome && onJumpToMaker && (
                  <button type="button" class="ck-home-maker-card" onClick={onJumpToMaker}>
                    <span class="ck-home-maker-badge">30-SEC STUDIO · FREE</span>
                    <span class="ck-home-maker-heading">
                      <Icon name="sliders" size={20} />
                      <span class="ck-home-maker-title">MAKE YOUR OWN</span>
                    </span>
                    <span class="ck-home-maker-meta">
                      <span class="ck-live-dot" aria-hidden="true" />
                      15 packs · no sign-up
                    </span>
                  </button>
                )}

                {isVerticalHero && customizeHref && (
                  <a
                    href={customizeHref}
                    class="ck-home-maker-card ck-vertical-maker-link"
                    onClick={() => trackEvent('vertical_customize_click', { title: verticalTitle || '' })}
                  >
                    <span class="ck-home-maker-badge">5 ROUNDS · REMIX FREE</span>
                    <span class="ck-home-maker-heading">
                      <Icon name="sliders" size={20} />
                      <span class="ck-home-maker-title">CUSTOMIZE DECK</span>
                    </span>
                    <span class="ck-home-maker-meta">
                      <span class="ck-live-dot" aria-hidden="true" />
                      clear or edit in maker
                    </span>
                  </a>
                )}

                {(() => {
                  const introTarget =
                    vsChallenger ??
                    (leaderboard.length > 0
                      ? { name: leaderboard[0].playerName, depth: leaderboard[0].depth }
                      : null);
                  return (
                    <button type="button" class="ds-begin-btn" data-smartlink-trigger onClick={startDive}>
                      {isHeroHome
                        ? '▼ BEGIN DEMO DIVE ▼'
                        : isVerticalHero
                          ? '▼ PLAY 5-ROUND DIVE ▼'
                          : playerMode === 'shared' && introTarget
                            ? `BEAT ${introTarget.name.slice(0, 12).toUpperCase()} (${introTarget.depth.toLocaleString()}m) ▼`
                            : '▼ BEGIN DESCENT ▼'}
                    </button>
                  );
                })()}
                {playerMode === 'shared' && diveCode && liveMatchCount >= 2 && (
                  <div class="ds-live-cta-row">
                    <a
                      href={`/p/?dive=${encodeURIComponent(diveCode)}&automatch=1`}
                      class="btn-cyan ck-btn-compact"
                      data-track-click="intro_open_puffer_automatch"
                    >
                      ⚡ {liveMatchCount} PLAYING LIVE →
                    </a>
                  </div>
                )}
              </div>

              <div class="ds-intro-meta">
                <span>
                  {isHeroHome
                    ? 'smart autocorrect · short /d/ links'
                    : `${promptPoolSummary} · ${dive.creatorName || 'customkrillion'}`}
                </span>
                <div class="ds-intro-links">
                  {isHeroHome ? (
                    <>
                      <a href="#studio-workbench" data-track-click="hero_link:maker">MAKER STUDIO</a>
                      <a href="/reel-studio/" data-track-click="hero_link:reel_studio">9:16 REEL</a>
                      <a href="/prompts/" data-track-click="hero_link:prompts">15 PACKS</a>
                      <a href="/friends/" data-track-click="hero_link:friends">FRIENDS</a>
                    </>
                  ) : (
                    <>
                      <a href="/" data-track-click="hero_link:make_own">MAKE YOUR OWN</a>
                      <a href="/prompts/" data-track-click="hero_link:prompts">WORD PACKS</a>
                      <a href="/friends/" data-track-click="hero_link:friends">FRIENDS</a>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* PHASE 2: DESCENDING SURFACE-TO-REEF GLIDE + 3->2->1 COUNTDOWN */}
      {phase === 'descending' && activePrompt && (
        <>
          <div class="ds-card ds-px ds-card-in">
            <div class="rnd">PROMPT 1 OF {totalSessionRounds}</div>
            <div class="prompt">{activePrompt.prompt}</div>
            <div class="hint">▼ rarer answers sink deeper ▼</div>
          </div>
          <div class="ds-preview-pill" role="status" aria-live="polite">
            descending · the clock starts in{' '}
            <b key={countdownNum ?? 0} class="ds-countdown-num">
              {countdownNum ?? 1}
            </b>
          </div>
        </>
      )}

      {/* PHASE 3: ACTIVE PLAYING */}
      {phase === 'playing' && activePrompt && (
        <>
          <div key={cardInKey} class="ds-card ds-px ds-card-in">
            <div class="ds-card-top">
              <div class="rnd">
                PROMPT {roundIdx + 1} OF {totalSessionRounds}
              </div>
              <button
                type="button"
                class="ds-skip-link"
                onClick={() => handleRoundComplete(null, false, '', true, true)}
              >
                Skip →
              </button>
            </div>
            <div class="prompt">{activePrompt.prompt}</div>
            <div class="hint">
              {(activePrompt.matchMode || dive.defaultMatchMode) === 'strict'
                ? 'strict exact spelling · ▼ rarer answers sink deeper ▼'
                : '▼ rarer answers sink deeper · smart autocorrect on ▼'}
            </div>
          </div>

          <div class={`ds-dock ${isHot ? 'hot' : ''}`}>
            {noEchoCount > 0 && (
              <div class={`ds-reject ${lastMissClose ? 'is-close-echo' : ''}`} role="status" aria-live="polite">
                {lastMissClose
                  ? `“${lastNoEchoWord}”: warm sonar ping — check spelling or try a close cousin`
                  : `“${lastNoEchoWord}”: no echo. try again`}
              </div>
            )}

            <form ref={dockInnerRef} class="ds-dock-inner" onSubmit={onGuessSubmit}>
              <div
                class="ds-sonar-wrap"
                aria-label={
                  dive.timerSeconds === 0
                    ? 'Untimed'
                    : !timerArmed
                      ? `Ready — starts when you type (${timeLeft}s)`
                      : `${timeLeft} seconds left`
                }
              >
                <div class={`ds-sonar-scope ${dive.timerSeconds > 0 && !timerArmed ? 'is-grace' : ''}`}>
                  <div class="ds-sweep" />
                  <div class={`ds-time-digits ${isHot ? 'hot' : ''} ${dive.timerSeconds > 0 && !timerArmed ? 'is-grace' : ''}`}>
                    {dive.timerSeconds === 0 ? '∞' : !timerArmed ? 'READY' : timeLeft}
                  </div>
                </div>
              </div>

              <div class="ds-input-col">
                <label for={`${uid}-guess`} class="visually-hidden">
                  Type an answer — rarer answers sink deeper
                </label>
                <input
                  ref={inputRef}
                  id={`${uid}-guess`}
                  name="guess"
                  type="text"
                  value={guessText}
                  onFocus={() => {
                    requestMobileKeyboardSync();
                    scheduleTimeout(() => requestMobileKeyboardSync(), 120);
                    scheduleTimeout(() => requestMobileKeyboardSync(), 320);
                  }}
                  onBlur={() => {
                    scheduleTimeout(() => requestMobileKeyboardSync(), 130);
                  }}
                  onInput={(e) => {
                    setGuessText((e.currentTarget as HTMLInputElement).value);
                    if (!timerArmed) setTimerArmed(true);
                    abyssalAudio.playKeyTap();
                    fireBurst('type');
                  }}
                  onKeyDown={handleGuessKeyDown}
                  onCompositionEnd={(e) => {
                    lastCompositionEndRef.current = e.timeStamp;
                  }}
                  placeholder="type one answer..."
                  autocorrect="off"
                  autocapitalize="none"
                  spellcheck={false}
                  enterkeyhint="go"
                  data-kb-no-scroll={!compact ? '1' : undefined}
                  class="ds-input"
                />
                <div class="ds-fuse" aria-hidden="true">
                  <div class="ds-fuse-fill" style={{ transform: `scaleX(${fusePct / 100})` }} />
                </div>
              </div>

              <button
                type="submit"
                class="ds-dive-btn"
                onPointerDown={(e) => {
                  e.preventDefault();
                }}
              >
                DIVE
              </button>
            </form>
          </div>
        </>
      )}

      {/* PHASE 4: EXITING PROMPT CARD DISSOLVING DURING PLUNGE LAUNCH */}
      {phase === 'plunging' && exitingPrompt && (
        <div class="ds-card ds-px ds-card-gone" aria-hidden="true">
          <div class="rnd">
            PROMPT {exitingPrompt.roundNum} OF {exitingPrompt.totalRounds}
          </div>
          <div class="prompt">{exitingPrompt.prompt}</div>
          <div class="hint">{exitingPrompt.hint}</div>
        </div>
      )}

      {/* PHASE 5: FLOATING OCEAN LANDED REVEAL + BOTTOM-ANCHORED CTA */}
      {phase === 'landed' && lastRound && (
        <>
          <div
            class={`ds-landed ${lastRound.matchedAnswer ? '' : 'miss'}`}
            style={{
              '--tc': lastRound.matchedAnswer
                ? TIER_META[lastRound.matchedAnswer.tier].color
                : 'var(--tier-miss-lit)',
            }}
          >
            <div class="ds-landed-core">
              <div class="ds-landed-icon">
                <TierSprite
                  tier={lastRound.matchedAnswer ? lastRound.matchedAnswer.tier : 'miss'}
                  gold={lastRound.matchedAnswer?.tier === 'krillion'}
                  size={lastRound.matchedAnswer ? 74 : 64}
                  glow={Boolean(lastRound.matchedAnswer)}
                />
              </div>
              {lastRound.matchedAnswer ? (
                <>
                  <div class="tname">{TIER_META[lastRound.matchedAnswer.tier].label}</div>
                  <div class="tans">“{lastRound.matchedAnswer.text}”</div>
                  <div class="tpts">
                    <b>+{lastRound.points} PTS</b> · sink {lastRound.metersGained.toLocaleString()}m
                  </div>
                  <div class="tsub">{TIER_META[lastRound.matchedAnswer.tier].tagline}</div>

                  {lastRound.fuzzyCorrected && prefs.answerCorrections && (
                    <div class="ds-correction-inline">
                      SMART AUTOCORRECT: “{lastRound.rawInput}” → {lastRound.matchedAnswer.text} ✓
                    </div>
                  )}

                  {lastRound.matchedAnswer.note && (
                    <div class="ds-note-card ds-note-pop">
                      <span class="ds-note-label">CREATOR NOTE</span>
                      <p>{lastRound.matchedAnswer.note}</p>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div class="tname">NOTHING LANDED</div>
                  <div class="tans">
                    {lastRound.missedGuesses.length > 0 ? `tried “${lastRound.missedGuesses[0]}”` : '—'}
                  </div>
                  <div class="tpts">
                    <b>+0 PTS</b> · surface drift
                  </div>
                  <div class="tsub">the clock beat you to the reef.</div>

                  {activePrompt && activePrompt.answers.length > 0 && (
                    <div class="ds-oxygen-box">
                      {oxygenUnlocked ? (
                        <div class="ds-oxygen-unlocked" role="status">
                          <span class="ds-note-label">OXYGEN BONUS · UNRANKED</span>
                          <p>
                            Hit <strong>“{oxygenUnlocked.text}”</strong> ({TIER_META[oxygenUnlocked.tier].label})
                            {oxygenUnlocked.note ? ` — “${oxygenUnlocked.note}”` : ' ✓'}
                          </p>
                        </div>
                      ) : (
                        <form class="ds-oxygen-form" onSubmit={handleOxygenBonusSubmit}>
                          <label for={`${uid}-oxy`} class="ds-oxygen-label">
                            LAST-BREATH SONAR (UNRANKED)
                            {bestPossibleForRound?.text ? (
                              <span class="ds-oxygen-hint">
                                {' '}· hint: {bestPossibleForRound.text.slice(0, 1).toUpperCase()}•••
                              </span>
                            ) : null}
                          </label>
                          <div class="ds-oxygen-row">
                            <input
                              id={`${uid}-oxy`}
                              type="text"
                              value={oxygenGuess}
                              maxLength={48}
                              onFocus={() => {
                                setOxygenFocused(true);
                                requestMobileKeyboardSync();
                              }}
                              onBlur={() => {
                                window.setTimeout(() => {
                                  setOxygenFocused(false);
                                  requestMobileKeyboardSync();
                                }, 120);
                              }}
                              onInput={(e) => setOxygenGuess((e.currentTarget as HTMLInputElement).value)}
                              placeholder="one quick unranked try..."
                              data-kb-no-scroll={!compact ? '1' : undefined}
                              class="ck-pixel-input"
                            />
                            <button type="submit" class="btn-cyan ck-btn-compact">
                              PING
                            </button>
                          </div>
                          {oxygenMissWord && (
                            <span class="ds-oxygen-miss" role="status">
                              “{oxygenMissWord}”: faint signal — reveal below
                            </span>
                          )}
                        </form>
                      )}
                    </div>
                  )}
                </>
              )}

              {dive.revealBestAfterRound !== false &&
                bestPossibleForRound &&
                lastRound.matchedAnswer?.text !== bestPossibleForRound.text && (
                  <p class="ds-best-peek">
                    1 IN A KRILLION PICK: <strong>{bestPossibleForRound.text}</strong>
                    {bestPossibleForRound.note ? ` — “${bestPossibleForRound.note}”` : ''}
                  </p>
                )}

              {dive.revealBestAfterRound === false ? (
                <p class="ds-best-peek">
                  Possible answers &amp; One in a Krillion picks unlock in the end summary.
                </p>
              ) : (
                activePrompt && activePrompt.answers.length > 0 && (
                <details
                  class="ds-landed-peek"
                  open={peekTiersOpen}
                  onToggle={(e) => setPeekTiersOpen((e.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary>Peek all 6 tiers for this prompt ▾</summary>
                  <div class="ds-answer-sheet ds-landed-sheet">
                    {TIER_ORDER.slice()
                      .reverse()
                      .map((tier) => {
                        const items = activePrompt.answers.filter((a) => a.tier === tier);
                        if (items.length === 0) return null;
                        return (
                          <div key={tier} class="ds-sheet-group">
                            <span class="ds-sheet-tier" style={{ color: TIER_META[tier].color }}>
                              {TIER_META[tier].label}
                            </span>
                            <span class="ds-sheet-words">
                              {items.slice(0, 6).map((a) => a.text).join(' · ')}
                              {items.length > 6 ? ` (+${items.length - 6})` : ''}
                            </span>
                          </div>
                        );
                      })}
                  </div>
                </details>
                )
              )}
            </div>
          </div>

          <div class="ds-next-wrap">
            <button ref={nextBtnRef} type="button" class="ds-next-btn" onClick={nextRound}>
              {roundIdx + 1 >= totalSessionRounds
                ? 'SEE LEADERBOARD & RESULTS ▲'
                : `NEXT PROMPT (${roundIdx + 2}/${totalSessionRounds}) ▼`}
            </button>
            {roundIdx + 1 >= totalSessionRounds && (
              <span class="ds-autosurface-hint">Surfacing automatically… tap to skip</span>
            )}
          </div>
        </>
      )}

      {/* PHASE 6: FINISHED DIVE LOG */}
      {phase === 'finished' && (() => {
        const matchedCount = rounds.filter((r) => Boolean(r.matchedAnswer)).length;
        const isCreator = Boolean(diveCode && editToken);
        const creatorEditHref =
          isCreator && diveCode ? `/?edit=${encodeURIComponent(diveCode)}#studio-workbench` : null;
        const hostLabel = getCustomHostLabel(dive.creatorName);
        const crownState = buildCrownPromptState({
          totalDepth,
          leaderboard,
          isCreator,
          hostLabel,
        });
        const crownVariantClass =
          crownState.variant === 'beat_record' || crownState.variant === 'tied_top'
            ? 'is-record'
            : crownState.variant === 'open_crown' || crownState.variant === 'host_target'
              ? 'is-open-crown'
              : '';
        const isCrownWinnerBtn = crownState.variant === 'beat_record';
        const cleanSubmitName = (
          playerName.trim() ||
          (isCreator ? hostLabel : '') ||
          (leaderboard.length === 0 ? 'Diver #1' : 'Anonymous Diver')
        ).toLowerCase();
        const visibleLbRows = showAllLeaderboard
          ? leaderboard.map((entry, idx) => ({ entry, rank: idx + 1 }))
          : leaderboard
              .map((entry, idx) => ({ entry, rank: idx + 1 }))
              .filter(({ entry, rank }) => {
                if (rank <= 3) return true;
                return (
                  scoreSubmitted &&
                  entry.depth === totalDepth &&
                  entry.playerName.trim().toLowerCase() === cleanSubmitName
                );
              });
        const remixPromptChoices = sessionPrompts.slice(0, 3).map((item) => item.prompt);
        const scoreCaptureCard = (
          <div class={playerMode === 'shared' ? `ds-done-crown-card ${crownVariantClass}` : undefined}>
            <p
              class={
                playerMode === 'shared'
                  ? 'ds-crown-kicker'
                  : `ds-lb-taunt ${leaderboard.length === 0 ? 'is-first' : ''}`
              }
            >
              {crownState.kicker}
            </p>

            {!scoreSubmitted ? (
              <form class="ds-lb-post-wrap" onSubmit={handlePostScore}>
                <div class="ds-lb-form">
                  <label for={`${uid}-pname`} class="visually-hidden">
                    Nickname for depth leaderboard
                  </label>
                  <input
                    id={`${uid}-pname`}
                    name="playerName"
                    type="text"
                    maxLength={20}
                    value={playerName}
                    onInput={(e) => setPlayerName((e.currentTarget as HTMLInputElement).value)}
                    placeholder={crownState.placeholder}
                    class="ck-pixel-input"
                  />
                  <button
                    type="submit"
                    class={`${isCrownWinnerBtn ? 'btn-descend' : 'btn-cyan'} ds-lb-claim-btn`}
                    disabled={submittingScore}
                  >
                    {submittingScore ? 'POSTING...' : crownState.ctaLabel}
                  </button>
                </div>
                {playerMode === 'shared' && remixPromptChoices.length > 0 && (
                  <label class="ds-lb-remix-check">
                    <input
                      type="checkbox"
                      checked={autoRemixOnPost}
                      onChange={(e) => setAutoRemixOnPost((e.currentTarget as HTMLInputElement).checked)}
                    />
                    <span>Also build a quick dare link to send back</span>
                  </label>
                )}
              </form>
            ) : (
              <div class="ds-posted-wrap" role="status">
                <p class="ds-posted-msg">
                  ✓ Logged at {totalDepth.toLocaleString()}m{crownState.rank ? ` · Rank #${crownState.rank}` : ''}! Send your score below to challenge the chat.
                </p>
              </div>
            )}
          </div>
        );

        const tauntLines = buildTauntPreviewLines();

        return (
          <div class="ds-done">
            <div class="ds-done-inner">
              <div class="ds-done-top">
                <div>
                  <div class="ds-done-krill">
                  CUSTOM KRILLION
                  {lineage && lineage.gen > 0 ? ` · GEN ${lineage.gen} REMATCH` : ''}
                </div>
                  <div class="ds-done-sub">
                    {dive.title} · {currentMilestone.zone}
                  </div>
                </div>
                {diveCode && editToken && (
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    onClick={() => {
                      trackEvent('creator_manage_open', { missed_count: topMissed.length });
                      fetchStats(diveCode, { fresh: true });
                      creatorDialogRef.current?.showModal();
                      setDialogRevision((n) => n + 1);
                    }}
                  >
                    MANAGE ({topMissed.length})
                  </button>
                )}
              </div>

              <div class="ds-done-hero-box">
                <div class="ds-done-depth" style={{ color: currentMilestone.accent }}>
                  {totalDepth.toLocaleString()}m
                </div>
                <div class="ds-done-landmark">
                  {currentMilestone.landmark} · <strong>{totalScore} PTS</strong>
                  {beatPercent !== null && <> · DEEPER THAN {beatPercent}%</>}
                </div>
                <div class="ds-done-tiles" aria-label="Round rarity strip">
                  {rounds.map((r, i) => (
                    <span
                      key={i}
                      class="ds-done-tile"
                      title={
                        r.matchedAnswer
                          ? `Round ${i + 1}: ${TIER_META[r.matchedAnswer.tier].label}`
                          : `Round ${i + 1}: Missed`
                      }
                      style={{
                        background: r.matchedAnswer ? TIER_META[r.matchedAnswer.tier].color : 'var(--tier-miss)',
                      }}
                    />
                  ))}
                </div>
              </div>

              {dive.gift?.enabled && dive.gift.finaleMessage && (
                <div class="ds-gift-finale">
                  <div class="ds-gift-kicker">FINALE MESSAGE</div>
                  <p>“{dive.gift.finaleMessage}”</p>
                </div>
              )}

              {scoreCaptureCard}

              <div class="ds-done-actions">
                <div class="ds-done-primary-pair">
                  <button
                    type="button"
                    class="btn-descend"
                    data-copied={copiedFlag ? '' : undefined}
                    onClick={handleCopyResults}
                  >
                    {copiedFlag
                      ? canNativeShare
                        ? 'SENT TO CHAT ✓'
                        : 'COPIED RESULT ✓'
                      : canNativeShare
                        ? 'SEND TO CHAT'
                        : 'COPY RESULT & LINK'}
                  </button>
                  {isCreator && creatorEditHref && playerMode === 'shared' ? (
                    <a
                      href={creatorEditHref}
                      class="ds-done-viral-cta"
                      onClick={() =>
                        trackEvent('creator_edit_in_maker', {
                          dive_id: diveCode || '',
                          placement: 'above_fold',
                        })
                      }
                    >
                      EDIT THIS QUIZ →
                    </a>
                  ) : playerMode === 'shared' || (!onJumpToMaker && !customizeHref) ? (
                    <button
                      type="button"
                      class="ds-done-viral-cta"
                      onClick={() => openRemixDrawer('above_fold')}
                    >
                      HIT BACK · 1-TAP REMIX →
                    </button>
                  ) : (
                    renderMakeOwnCta('ds-done-viral-cta', 'above_fold', viralMakeOwnLabel)
                  )}
                </div>
                <span class="ck-copy-tip-inline" role="status">
                  {copyMsg}
                </span>
                <div class="ds-done-subactions">
                  <button type="button" class="btn-cyan" onClick={handleDownloadPng}>
                    SAVE 9:16 CARD
                  </button>
                  {!isCreator && playerMode === 'shared' && renderMakeOwnCta('btn-cyan', 'above_fold', 'MAKE YOUR OWN →')}
                  <button type="button" class="btn-quiet" onClick={startDive}>
                    DIVE AGAIN ⟲
                  </button>
                  {isVerticalHero && pufferClassroomHref && (
                    <a
                      href={pufferClassroomHref}
                      rel="nofollow"
                      class="btn-cyan"
                      data-track-click="vertical_done_puffer"
                    >
                      🐡 HOST LIVE BLITZ →
                    </a>
                  )}
                  {diveCode && liveMatchCount >= 2 && (
                    <a
                      href={`/p/?dive=${encodeURIComponent(diveCode)}&automatch=1`}
                      class="btn-cyan"
                      data-track-click="done_open_puffer"
                    >
                      ⚡ {liveMatchCount} LIVE →
                    </a>
                  )}
                </div>
              </div>

              <div class="ds-taunt-preview" aria-label="Chat taunt preview">
                <span class="ds-taunt-kicker">GROUP CHAT PREVIEW</span>
                {tauntLines.map((line, i) => (
                  <p key={i} class="ds-taunt-line">{line}</p>
                ))}
              </div>

              <section class="ds-done-sec ds-done-lb-sec">
                <p class="fathom">
                  <span>Friend leaderboard</span>
                </p>

                {diveCode && topMissed.length > 0 && (
                  <div class="ds-missed-strip" aria-label="Wildest missed guesses to roast or trap">
                    <span class="ds-missed-kicker">NO-ECHO WALL · ROAST OR PLANT +120 TRAP:</span>
                    <div class="ds-missed-pills">
                      {topMissed.slice(0, 3).map((stat) => {
                        const key = `${stat.promptIdx}:${stat.word}`;
                        const isNom = Boolean(nominatedKeys[key]);
                        return (
                          <div key={key} class="ds-missed-card">
                            <span class="ds-missed-word">
                              “{stat.displayWord}” <small>({stat.hits}×)</small>
                            </span>
                            <div class="ds-no-echo-actions">
                              <button
                                type="button"
                                class="ds-missed-chip"
                                aria-pressed={isNom}
                                onClick={() => handleNominateMissedWord(stat)}
                              >
                                {isNom ? '🔥 ROASTED ✓' : '🔥 ROAST HOST'}
                              </button>
                              <button
                                type="button"
                                class="ds-missed-trap-btn"
                                onClick={() =>
                                  openRemixDrawer('no_echo_wall', {
                                    word: stat.displayWord,
                                    roundIdx: stat.promptIdx,
                                  })
                                }
                              >
                                ⚡ +120 TRAP
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {leaderboard.length === 0 && !scoreSubmitted && (
                  <ol class="ds-friends-board ds-friends-board-preview" aria-label="Open leaderboard preview">
                    <li class="is-ghost-you">
                      <span class="rank">#1</span>
                      <span class="name">
                        <span>
                          {playerName.trim() || (isCreator && hostLabel ? hostLabel : 'You')}{' '}
                          <span class="ds-open-crown-tag">OPEN CROWN</span>
                        </span>
                        <small>{emojiGrid}</small>
                        <em class="ds-lb-miss">
                          {funnyMiss ? `no-echo: “${funnyMiss}”` : 'tap above to lock #1'}
                        </em>
                      </span>
                      <span class="score">
                        {totalDepth.toLocaleString()}
                        <small>m</small>
                      </span>
                    </li>
                    <li class="is-par-row">
                      <span class="rank">PAR</span>
                      <span class="name">
                        <span>{totalDepth < 3800 ? 'Ocean Benchmark · Titanic' : 'Ocean Benchmark · Mariana'}</span>
                        <small>reference landmark</small>
                      </span>
                      <span class="score">
                        {totalDepth < 3800 ? '3,800' : '10,900'}
                        <small>m</small>
                      </span>
                    </li>
                  </ol>
                )}

                {visibleLbRows.length > 0 && (
                  <>
                    <ol class="ds-friends-board">
                      {visibleLbRows.map(({ entry, rank }) => (
                        <li key={`${rank}-${entry.playerName}-${entry.depth}`}>
                          <span class="rank">#{rank}</span>
                          <span class="name">
                            {entry.playerName}
                            <small>{entry.gridText}</small>
                            {entry.funnyMiss && (
                              <em class="ds-lb-miss">no-echo: “{entry.funnyMiss}”</em>
                            )}
                          </span>
                          <span class="score">
                            {entry.depth.toLocaleString()}
                            <small>m</small>
                          </span>
                        </li>
                      ))}
                    </ol>
                    {leaderboard.length > 3 && (
                      <button
                        type="button"
                        class="ds-lb-expand-btn"
                        onClick={() => setShowAllLeaderboard((s) => !s)}
                      >
                        {showAllLeaderboard ? 'SHOW TOP 3 ▲' : `SHOW ALL ${leaderboard.length} DIVERS ▾`}
                      </button>
                    )}
                    {totalScores > leaderboard.length && (
                      <p class="ds-lb-total-note">
                        Showing top {leaderboard.length} of {totalScores.toLocaleString()} saved scores
                        {editToken ? ' · Export all via Manage' : ''}
                      </p>
                    )}
                  </>
                )}
              </section>

              <details class="ds-done-sec ds-catch-details" open={dive.revealBestAfterRound === false}>
                <summary class="ds-catch-summary">
                  <span>YOUR CATCH · {matchedCount}/{rounds.length} LANDED</span>
                  <span class="ds-catch-summary-hint">REVIEW ANSWERS ▾</span>
                </summary>
                <ol class="ds-catch-list">
                  {rounds.map((r, idx) => {
                    const isOpen = expandedCatchIdx === idx;
                    const pAnswers = dive.prompts[r.promptIdx]?.answers || [];
                    const tierColor = r.matchedAnswer ? TIER_META[r.matchedAnswer.tier].color : 'var(--tier-miss-lit)';
                    return (
                      <li key={r.promptIdx} class="ds-catch-item">
                        <button
                          type="button"
                          class="ds-catch-row"
                          aria-expanded={isOpen}
                          onClick={() => setExpandedCatchIdx(!isOpen ? idx : null)}
                        >
                          <span class="ds-catch-num">{idx + 1}</span>
                          <TierSprite tier={r.matchedAnswer ? r.matchedAnswer.tier : 'miss'} size={20} />
                          <span class="ds-catch-copy">
                            <span class="ds-catch-prompt">{r.promptText}</span>
                            <span class="ds-catch-ans">
                              {r.matchedAnswer ? (
                                <>
                                  “{r.matchedAnswer.text}”
                                  {r.fuzzyCorrected ? ` (from “${r.rawInput}”)` : ''}
                                </>
                              ) : (
                                `No echo${r.missedGuesses[0] ? ` (tried “${r.missedGuesses[0]}”)` : ''}`
                              )}
                            </span>
                          </span>
                          <span class="ds-catch-pts" style={{ color: tierColor }}>
                            +{r.points}
                          </span>
                          <span class="ds-catch-toggle">{isOpen ? '−' : '+'}</span>
                        </button>

                        {r.matchedAnswer?.note && (
                          <p class="ds-catch-note">Note: {r.matchedAnswer.note}</p>
                        )}

                        {isOpen && pAnswers.length > 0 && (
                          <div class="ds-answer-sheet">
                            {TIER_ORDER.slice()
                              .reverse()
                              .map((tier) => {
                                const items = pAnswers.filter((a) => a.tier === tier);
                                if (items.length === 0) return null;
                                return (
                                  <div key={tier} class="ds-sheet-group">
                                    <span class="ds-sheet-tier" style={{ color: TIER_META[tier].color }}>
                                      {TIER_META[tier].label} (+{TIER_META[tier].points})
                                    </span>
                                    <span class="ds-sheet-words">
                                      {items.slice(0, 12).map((a) => a.text).join(' · ')}
                                      {items.length > 12 ? ` (+${items.length - 12} more)` : ''}
                                    </span>
                                  </div>
                                );
                              })}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </details>

              {isCreator && creatorEditHref && playerMode === 'shared' ? (
                <div class="ds-done-maker-cta">
                  <p class="ds-done-maker-eyebrow">CREATOR SHORTCUT · /d/{diveCode}/</p>
                  <p>
                    Need to tweak prompts or add more answers? Your <strong>/d/{diveCode}/</strong> link stays
                    identical.
                  </p>
                  <div class="ds-done-maker-links">
                    <a
                      href={creatorEditHref}
                      class="btn-cyan"
                      onClick={() =>
                        trackEvent('creator_edit_in_maker', {
                          dive_id: diveCode || '',
                          placement: 'done_bottom',
                        })
                      }
                    >
                      EDIT /d/{diveCode}/ IN MAKER →
                    </a>
                    <a
                      href="/?preset=blank#studio-workbench"
                      class="btn-quiet ck-btn-compact"
                      onClick={() =>
                        trackEvent('dive_done_cta_make', {
                          mode: playerMode,
                          placement: 'bottom_creator_new',
                          template: 'blank',
                        })
                      }
                    >
                      + NEW BLANK DECK
                    </a>
                    <a
                      href={`/reel-studio/${diveCode ? `?code=${encodeURIComponent(diveCode)}` : ''}`}
                      class="btn-quiet ck-btn-compact"
                      onClick={() => trackEvent('done_open_reel', { mode: playerMode, dive_id: diveCode || '' })}
                    >
                      RECORD 9:16 PROMO REEL ↗
                    </a>
                  </div>
                </div>
              ) : playerMode === 'shared' ? (
                <div class="ds-done-maker-cta">
                  <p class="ds-done-maker-eyebrow">MAKE YOUR OWN · 30 SEC · NO LOGIN</p>
                  <p>Build a custom Krillion for your class, club, or group chat:</p>
                  <div class="ds-done-scenario-grid">
                    {DONE_SCENARIO_LAUNCHERS.map((item) => (
                      <a
                        key={item.id}
                        href={item.href}
                        class={`ds-done-scenario-chip ${item.primary ? 'is-primary' : ''}`}
                        onClick={() =>
                          trackEvent('dive_done_cta_make', {
                            mode: playerMode,
                            placement: 'bottom_scenario',
                            template: item.id,
                            dive_id: diveCode || '',
                          })
                        }
                      >
                        <strong>{item.title}</strong>
                        <span>{item.sub}</span>
                      </a>
                    ))}
                  </div>
                  <div class="ds-done-maker-links">
                    <a
                      href={`/reel-studio/${diveCode ? `?code=${encodeURIComponent(diveCode)}` : ''}`}
                      class="btn-quiet ck-btn-compact"
                      onClick={() => trackEvent('done_open_reel', { mode: playerMode, dive_id: diveCode || '' })}
                    >
                      RECORD 9:16 PROMO REEL ↗
                    </a>
                  </div>
                </div>
              ) : (
                <div class="ds-done-maker-cta">
                  <p>Build a brand-new 3–7 round deck or film your own TikTok/Reels hook.</p>
                  <div class="ds-done-maker-links">
                    {renderMakeOwnCta('btn-cyan', 'bottom', 'FULL MAKER STUDIO →')}
                    <a
                      href={`/reel-studio/${diveCode ? `?code=${encodeURIComponent(diveCode)}` : ''}`}
                      class="btn-quiet ck-btn-compact"
                      onClick={() => trackEvent('done_open_reel', { mode: playerMode, dive_id: diveCode || '' })}
                    >
                      RECORD 9:16 PROMO REEL ↗
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* Native 15-Second Inline Revenge Remix Modal / Bottom Sheet */}
      <dialog
        ref={remixDialogRef}
        closedby="any"
        aria-labelledby={`${uid}-remix-title`}
        class="ck-site-dialog ck-remix-dialog"
        onClose={() => {
          if (remixDialogRef.current) remixDialogRef.current.returnValue = '';
          setDialogRevision((n) => n + 1);
        }}
      >
        <div class="ck-site-dialog-panel">
          <header class="ck-site-dialog-header">
            <div>
              <p class="ck-site-dialog-eyebrow">CHALLENGE YOUR FRIENDS BACK</p>
              <h2 id={`${uid}-remix-title`}>
                {remixResult ? 'Send This Link To Your Friends' : 'Make a 1-Tap Challenge Link'}
              </h2>
            </div>
            <form method="dialog">
              <button type="submit" value="close" class="ck-site-dialog-close" aria-label="Close remix dialog">
                ×
              </button>
            </form>
          </header>

          {!remixResult ? (() => {
            const quickTrapSuggestions = buildQuickTrapSuggestions({ rounds, topMissed });
            const remixPromptCount = Math.min(3, sessionPrompts.length);
            return (
              <form class="ck-remix-form" onSubmit={handleRemixSubmit}>
                <p class="ck-remix-summary">
                  ⚡ <strong>{remixPromptCount} fast round{remixPromptCount === 1 ? '' : 's'}</strong> ·{' '}
                  {totalDepth > 0
                    ? `Your ${totalDepth.toLocaleString()}m locked as #1 target for friends to beat`
                    : 'Instant challenge link for friends'}
                </p>

                {remixPromptCount > 1 && (
                  <div class="ck-remix-round-bar" role="group" aria-label="Choose round for your +120 trap">
                    {sessionPrompts.slice(0, remixPromptCount).map((_, idx) => (
                      <button
                        key={idx}
                        type="button"
                        class="ck-round-pill"
                        aria-pressed={remixRoundIdx === idx}
                        onClick={() => setRemixRoundIdx(idx)}
                      >
                        R{idx + 1}
                      </button>
                    ))}
                  </div>
                )}

                <div class="ck-remix-prompt-preview">
                  <span class="ck-field-label">ROUND {remixRoundIdx + 1} QUESTION</span>
                  <p>“{sessionPrompts[remixRoundIdx]?.prompt?.prompt || dive.title}”</p>
                </div>

                <div class="ck-field">
                  <label for={`${uid}-remix-trap`} class="ck-field-label">
                    ADD 1 BONUS ANSWER (+120 PTS · OPTIONAL)
                  </label>
                  <input
                    id={`${uid}-remix-trap`}
                    type="text"
                    maxLength={36}
                    value={remixTrapWord}
                    onInput={(e) => {
                      setRemixUsedChip(false);
                      setRemixTrapWord((e.currentTarget as HTMLInputElement).value);
                    }}
                    placeholder="optional custom answer — or skip to share as-is"
                    class="ck-pixel-input"
                  />
                </div>

                {quickTrapSuggestions.length > 0 ? (
                  <div class="ck-remix-quick-wrap">
                    <span class="ck-field-label">1-TAP INSIDER PICKS FROM NO-ECHOES:</span>
                    <div class="ck-remix-quick-chips">
                      {quickTrapSuggestions.map((chip) => {
                        const isSelected =
                          remixTrapWord.trim().toLowerCase() === chip.word.toLowerCase() &&
                          remixRoundIdx === chip.roundIdx;
                        return (
                          <button
                            key={`${chip.roundIdx}:${chip.word}`}
                            type="button"
                            class="ck-remix-chip"
                            aria-pressed={isSelected}
                            onClick={() => {
                              if (isSelected) {
                                setRemixTrapWord('');
                                setRemixUsedChip(false);
                              } else {
                                setRemixTrapWord(chip.word);
                                setRemixRoundIdx(chip.roundIdx);
                                setRemixUsedChip(true);
                              }
                            }}
                          >
                            <span>“{chip.word}”</span>
                            <small>{chip.badge}</small>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <p class="ck-remix-zero-tip">
                    No typing needed — tap below to mint your 1-tap challenge link with your score as #1.
                  </p>
                )}

                {remixError && (
                  <p class="ck-error-msg" role="alert">
                    {remixError}
                  </p>
                )}

                <button
                  type="submit"
                  class="btn-descend ck-remix-launch-btn"
                  disabled={remixSubmitting}
                >
                  {remixSubmitting
                    ? 'CREATING LINK...'
                    : remixTrapWord.trim()
                      ? 'CREATE & SHARE LINK (+BONUS) →'
                      : 'CREATE & SHARE CHALLENGE LINK →'}
                </button>

                <details
                  class="ck-remix-more"
                  onToggle={(e) => setRemixAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
                >
                  <summary class="ck-remix-more-summary">
                    <span>CUSTOMIZE TITLE, ROUND, NOTE &amp; DARE</span>
                    <span>{remixAdvancedOpen ? '▴' : '▾'}</span>
                  </summary>
                  <div class="ck-remix-more-body">
                    <div class="ck-field">
                      <label for={`${uid}-remix-name`} class="ck-field-label">
                        CHALLENGE TITLE
                      </label>
                      <input
                        id={`${uid}-remix-name`}
                        type="text"
                        maxLength={60}
                        value={remixTitle}
                        onInput={(e) => setRemixTitle((e.currentTarget as HTMLInputElement).value)}
                        class="ck-pixel-input"
                        required
                      />
                    </div>

                    <div class="ck-field">
                      <label for={`${uid}-remix-note`} class="ck-field-label">
                        POP-UP NOTE (OPTIONAL)
                      </label>
                      <input
                        id={`${uid}-remix-note`}
                        type="text"
                        maxLength={60}
                        value={remixTrapNote}
                        onInput={(e) => setRemixTrapNote((e.currentTarget as HTMLInputElement).value)}
                        placeholder="only our squad knows this!"
                        class="ck-pixel-input"
                      />
                    </div>

                    <div class="ck-field">
                      <label for={`${uid}-remix-taunt`} class="ck-field-label">
                        ENVELOPE DARE TO {dive.creatorName ? dive.creatorName.toUpperCase() : 'FRIENDS'}
                      </label>
                      <input
                        id={`${uid}-remix-taunt`}
                        type="text"
                        maxLength={140}
                        value={remixTauntMsg}
                        onInput={(e) => setRemixTauntMsg((e.currentTarget as HTMLInputElement).value)}
                        class="ck-pixel-input"
                      />
                    </div>
                  </div>
                </details>

                <div class="ck-dialog-actions-end">
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    onClick={() => remixDialogRef.current?.close()}
                  >
                    CANCEL
                  </button>
                </div>
              </form>
            );
          })() : (
            <div class="ck-remix-done">
              <div class={`ck-remix-status-banner ${remixResult.autoCopied || remixCopiedKey === 'link' ? 'is-copied' : ''}`}>
                {remixResult.autoCopied || remixCopiedKey === 'link'
                  ? '✓ LINK COPIED — READY TO PASTE IN GROUP CHAT'
                  : `SEND BACK TO YOUR GROUP CHAT · BEAT ${totalDepth.toLocaleString()}m`}
              </div>

              <div class="ck-remix-share-cta-stack">
                {canNativeShare ? (
                  <>
                    <button type="button" class="btn-descend ck-remix-launch-btn" onClick={shareRemixNative}>
                      SHARE TO GROUP CHAT →
                    </button>
                    <button
                      type="button"
                      class="btn-cyan ck-btn-compact"
                      data-copied={remixCopiedKey === 'link' ? '' : undefined}
                      onClick={() =>
                        copyRemixField(
                          'link',
                          `I hit ${totalDepth.toLocaleString()}m & planted a +120 trap on "${sessionPrompts[remixRoundIdx]?.prompt?.prompt?.slice(0, 48) || dive.title}" — try to beat me:\n${remixResult.playerUrl}`,
                        )
                      }
                    >
                      {remixCopiedKey === 'link' ? 'TAUNT + LINK COPIED ✓' : 'COPY TAUNT + LINK'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    class="btn-descend ck-remix-launch-btn"
                    data-copied={remixCopiedKey === 'link' ? '' : undefined}
                    onClick={() =>
                      copyRemixField(
                        'link',
                        `I hit ${totalDepth.toLocaleString()}m & planted a +120 trap on "${sessionPrompts[remixRoundIdx]?.prompt?.prompt?.slice(0, 48) || dive.title}" — try to beat me:\n${remixResult.playerUrl}`,
                      )
                    }
                  >
                    {remixCopiedKey === 'link' ? 'TAUNT + LINK COPIED ✓ — PASTE IN CHAT' : 'COPY TAUNT + LINK →'}
                  </button>
                )}
              </div>

              <input
                id={`${uid}-rm-url`}
                type="text"
                readOnly
                value={remixResult.playerUrl}
                class="ck-pixel-input ck-remix-url-preview"
                aria-label="Revenge challenge link"
                onFocus={(e) => (e.currentTarget as HTMLInputElement).select()}
              />

              {(!remixResult.fallback || Boolean(remixResult.editUrl)) && (
                <details class="ck-remix-more">
                  <summary class="ck-remix-more-summary">
                    <span>
                      {!remixResult.fallback ? '6-CHAR SHORT CODE & #EDIT RECOVERY' : 'PRIVATE #EDIT RECOVERY'}
                    </span>
                    <span aria-hidden="true">▾</span>
                  </summary>
                  <div class="ck-remix-more-body">
                    {!remixResult.fallback && (
                      <div class="ck-share-field-box">
                        <label for={`${uid}-rm-code`} class="ck-field-label">
                          6-CHAR SHORT CODE (CUSTOMKRILLION.COM/C)
                        </label>
                        <div class="ck-score-input-row">
                          <input
                            id={`${uid}-rm-code`}
                            type="text"
                            readOnly
                            value={remixResult.id.toUpperCase()}
                            class="ck-pixel-input ck-code-readonly"
                          />
                          <button
                            type="button"
                            class="btn-cyan ck-btn-compact"
                            data-copied={remixCopiedKey === 'code' ? '' : undefined}
                            onClick={() => copyRemixField('code', remixResult.id.toUpperCase())}
                          >
                            {remixCopiedKey === 'code' ? 'COPIED ✓' : 'COPY CODE'}
                          </button>
                        </div>
                      </div>
                    )}

                    {remixResult.editUrl && (
                      <div class="ck-share-field-box ck-secret-box">
                        <label for={`${uid}-rm-edit`} class="ck-field-label">
                          PRIVATE #EDIT RECOVERY LINK (WEBVIEW SAFE)
                        </label>
                        <div class="ck-score-input-row">
                          <input
                            id={`${uid}-rm-edit`}
                            type="text"
                            readOnly
                            value={remixResult.editUrl}
                            class="ck-pixel-input"
                          />
                          <button
                            type="button"
                            class="btn-quiet ck-btn-compact"
                            data-copied={remixCopiedKey === 'edit' ? '' : undefined}
                            onClick={() => copyRemixField('edit', remixResult.editUrl)}
                          >
                            {remixCopiedKey === 'edit' ? 'SAVED ✓' : 'COPY #EDIT'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              )}

              <span class="ck-copy-tip-inline" role="status">
                {remixCopyStatus}
              </span>

              <div class="ck-dialog-actions-end">
                <a href={remixResult.playerUrl} class="ck-remix-preview-link">
                  Preview link ↗
                </a>
                <button
                  type="button"
                  class="btn-quiet ck-btn-compact"
                  onClick={() => remixDialogRef.current?.close()}
                >
                  DONE
                </button>
              </div>
            </div>
          )}
        </div>
      </dialog>

      {/* Native Light-Dismiss Creator Manage Dialog */}
      <dialog
        ref={creatorDialogRef}
        closedby="any"
        aria-labelledby={`${uid}-creator-title`}
        class="ck-site-dialog"
        onClose={() => {
          if (creatorDialogRef.current) creatorDialogRef.current.returnValue = '';
          setDialogRevision((n) => n + 1);
        }}
      >
        <div class="ck-site-dialog-panel">
          <header class="ck-site-dialog-header">
            <div>
              <p class="ck-site-dialog-eyebrow">CREATOR CONSOLE</p>
              <h2 id={`${uid}-creator-title`}>Manage Dive &amp; Export Results</h2>
            </div>
            <form method="dialog">
              <button type="submit" value="close" class="ck-site-dialog-close" aria-label="Close creator dashboard">
                ×
              </button>
            </form>
          </header>

          {diveCode && editToken && (
            <div class="ck-creator-export-box">
              <div class="ck-creator-export-meta">
                <strong>
                  {Math.max(totalScores, leaderboard.length).toLocaleString()} SAVED{' '}
                  {Math.max(totalScores, leaderboard.length) === 1 ? 'SCORE' : 'SCORES'}
                </strong>
                <span>Public board shows top 20 · CSV exports all saved entries (capacity 10,000/dive).</span>
              </div>
              <div class="ck-creator-export-actions">
                <button
                  type="button"
                  class="btn-cyan ck-btn-compact"
                  disabled={exportingCsv}
                  onClick={handleExportCsv}
                >
                  {exportingCsv ? 'EXPORTING…' : '⬇ EXPORT ALL SCORES (CSV)'}
                </button>
                {csvExportStatus && (
                  <span class="ck-copy-tip-inline" role="status">
                    {csvExportStatus}
                  </span>
                )}
              </div>
            </div>
          )}

          <div class="ck-pro-probe-strip is-compact">
            <div class="ck-pro-probe-copy">
              <span class="ck-pro-probe-eyebrow">Host Pass ($9.99 one-time · optional)</span>
              <span>
                Cloud deck library, multi-session reports, 50 rounds, private room lock &amp; watermark-free 1080p MP4.
              </span>
              {hostProbeVoted && (
                <p class="ck-pro-probe-note" role="status">
                  Early access vote recorded — all current tools &amp; CSV export stay 100% free.
                </p>
              )}
            </div>
            <button
              type="button"
              class="ck-pro-probe-cta"
              aria-pressed={hostProbeVoted}
              onClick={() => {
                if (hostProbeVoted) return;
                trackEvent('pro_probe_click', {
                  offer: 'host_pass_999',
                  placement: 'creator_console',
                  dive_id: diveCode || '',
                  total_scores: Math.max(totalScores, leaderboard.length),
                });
                setHostProbeVoted(true);
              }}
            >
              {hostProbeVoted ? '✓ VOTE RECORDED — current tools stay free' : 'VOTE FOR HOST PASS ($9.99)'}
            </button>
          </div>

          <p class="ck-dialog-copy">
            See what friends typed that got <code>no echo</code>. Approve any answer live — your{' '}
            <strong>/d/{diveCode}/</strong> short link never changes.
          </p>

          {promoteStatus && (
            <div class="ck-shoutback-bar">
              <p class="ck-status-msg" role="status">
                {promoteStatus}
              </p>
              {lastPromoted && diveCode && (
                <div class="ck-shoutback-actions">
                  <button
                    type="button"
                    class="btn-descend ck-btn-compact"
                    data-copied={shoutCopied ? '' : undefined}
                    onClick={handleCopyGroupShoutout}
                  >
                    {shoutCopied ? 'COPIED SHOUT-OUT ✓' : 'COPY GROUP SHOUT-OUT'}
                  </button>
                  <span class="ck-copy-tip-inline" role="status">
                    {shoutStatus}
                  </span>
                </div>
              )}
            </div>
          )}

          {topMissed.length === 0 ? (
            <p class="ck-empty-copy">No missed words logged yet — share your short link first!</p>
          ) : (
            <div class="ck-missed-list">
              {topMissed.map((m) => (
                <div key={`${m.promptIdx}-${m.word}`} class="ck-missed-row">
                  <div class="ck-missed-meta">
                    <span class="ck-missed-q">
                      R{m.promptIdx + 1}: {dive.prompts[m.promptIdx]?.prompt || ''}
                    </span>
                    <strong class="ck-missed-word">
                      “{m.displayWord}” <span>({m.hits}× tried)</span>
                    </strong>
                  </div>
                  <div class="ck-missed-actions">
                    {(['plankton', 'schooler', 'rare', 'krillion'] as RarityTier[]).map((t) => (
                      <button
                        key={t}
                        type="button"
                        class="ck-tier-promote-btn"
                        style={{ borderColor: TIER_META[t].color, color: TIER_META[t].color }}
                        onClick={() => handlePromoteMissedWord(m, t)}
                      >
                        + {TIER_META[t].shortLabel}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div class="ck-dialog-actions-end">
            {diveCode && editToken && (
              <>
                <a
                  href={`/?edit=${encodeURIComponent(diveCode)}#studio-workbench`}
                  class="btn-descend ck-btn-compact"
                  onClick={() =>
                    trackEvent('creator_edit_in_maker', {
                      dive_id: diveCode,
                      placement: 'manage_modal',
                    })
                  }
                >
                  EDIT QUESTIONS IN MAKER →
                </a>
                <button
                  type="button"
                  class="btn-cyan ck-btn-compact"
                  data-copied={privCopied ? '' : undefined}
                  onClick={handleCopyPrivateEditLink}
                >
                  {privCopied ? 'SAVED #EDIT LINK ✓' : 'COPY PRIVATE #EDIT LINK'}
                </button>
                <span class="ck-copy-tip-inline" role="status">
                  {privStatus}
                </span>
              </>
            )}
            <form method="dialog">
              <button type="submit" value="done" class="btn-quiet">
                CLOSE
              </button>
            </form>
          </div>
        </div>
      </dialog>
    </div>
  );
}
