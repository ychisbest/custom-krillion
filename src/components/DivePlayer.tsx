import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { renderResultCardPng } from '../lib/canvasCard.ts';
import {
  attachDialogLightDismissFallback,
  copyTextSafe,
  findEditTokenForDive,
  formatVoiceOverSafeStatus,
  saveOwnedDive,
} from '../lib/clipboard.ts';
import { matchGuessAgainstAnswers } from '../lib/matcher.ts';
import { getPrefs, subscribePrefs, type ClientPrefs } from '../lib/prefs.ts';
import {
  TIER_META,
  TIER_ORDER,
  computeMetersForTier,
  getDepthMilestone,
  type DiveConfig,
  type LeaderboardEntry,
  type MissedWordStat,
  type RarityTier,
  type RoundResult,
} from '../lib/types.ts';
import { Icon } from './Icons.tsx';
import OceanDiveCanvas, {
  createInitialPlungeMotion,
  type DiveStagePhase,
  type FlashEvent,
  type LivePlungeMotion,
  type PlungeTierLine,
  type StageBurst,
  type SwarmEvent,
} from './OceanDiveCanvas.tsx';
import { TierSprite } from './PixelSprites.tsx';

interface Props {
  initialDive: DiveConfig;
  diveCode?: string | null;
  urlEditToken?: string | null;
  playsCount?: number;
  compact?: boolean;
  isHeroHome?: boolean;
  verticalEyebrow?: string;
  verticalTitle?: string;
  verticalSubline?: string;
  verticalDisclaimer?: string;
  customizeHref?: string;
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

export default function DivePlayer({
  initialDive,
  diveCode = null,
  urlEditToken = null,
  playsCount = 0,
  compact = false,
  isHeroHome = false,
  verticalEyebrow,
  verticalTitle,
  verticalSubline,
  verticalDisclaimer,
  customizeHref,
  onJumpToMaker,
  onRequestMakeOwn,
  onDivePatched,
}: Props) {
  const isVerticalHero = Boolean(verticalTitle);
  const uid = useId();
  const [dive, setDive] = useState<DiveConfig>(initialDive);
  const [phase, setPhase] = useState<DiveStagePhase>('intro');
  const [roundIdx, setRoundIdx] = useState(0);
  const [timeLeft, setTimeLeft] = useState<number>(initialDive.timerSeconds || 25);
  const [guessText, setGuessText] = useState('');
  const [noEchoCount, setNoEchoCount] = useState(0);
  const [lastNoEchoWord, setLastNoEchoWord] = useState('');
  const [rounds, setRounds] = useState<RoundResult[]>([]);
  const [currentMisses, setCurrentMisses] = useState<string[]>([]);
  const [prefs, setPrefs] = useState<ClientPrefs>(() => getPrefs());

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
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [topMissed, setTopMissed] = useState<MissedWordStat[]>([]);
  const [expandedCatchIdx, setExpandedCatchIdx] = useState<number | null>(null);
  const [copyMsg, setCopyMsg] = useState('');
  const [copiedFlag, setCopiedFlag] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Creator live-manage modal
  const [editToken, setEditToken] = useState<string | null>(urlEditToken || null);
  const [promoteStatus, setPromoteStatus] = useState('');
  const creatorDialogRef = useRef<HTMLDialogElement | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dockInnerRef = useRef<HTMLFormElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputFocusedRef = useRef(false);
  const blurTimerRef = useRef<number | null>(null);
  const baselineHeightRef = useRef<number>(0);
  const lastWidthRef = useRef<number>(0);
  const syncKbRef = useRef<() => void>(() => {});
  const [kbOpen, setKbOpen] = useState(false);
  const [kbTight, setKbTight] = useState(false);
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
  const playerMode = compact ? 'preview' : diveCode ? 'shared' : 'demo';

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
    clearStageTimers();
    resetPlungeMotion();
    setDive(initialDive);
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
      fetchStats(diveCode);
    }
  }, [diveCode, urlEditToken]);

  useEffect(() => {
    if (creatorDialogRef.current) {
      attachDialogLightDismissFallback(creatorDialogRef.current);
    }
  }, []);

  async function fetchStats(code: string) {
    try {
      const res = await fetch(`/api/dives/${encodeURIComponent(code)}/stats`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        ok?: boolean;
        leaderboard?: LeaderboardEntry[];
        topMissed?: MissedWordStat[];
      };
      if (data.ok) {
        setLeaderboard(data.leaderboard || []);
        setTopMissed(data.topMissed || []);
      }
    } catch {}
  }

  const totalDepth = rounds.reduce((acc, r) => acc + r.metersGained, 0);
  const totalScore = rounds.reduce((acc, r) => acc + r.points, 0);
  const currentMilestone = getDepthMilestone(totalDepth);
  const activePrompt = dive.prompts[roundIdx] || dive.prompts[0];
  const hasKrillionPull = rounds.some((r) => r.matchedAnswer?.tier === 'krillion');

  // Countdown timer loop during active playing phase
  useEffect(() => {
    if (phase !== 'playing' || dive.timerSeconds === 0) return;
    setTimeLeft(dive.timerSeconds);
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
  }, [phase, roundIdx, dive.timerSeconds]);

  useEffect(() => {
    if (phase === 'playing') {
      roundStartMsRef.current = performance.now();
      window.setTimeout(() => {
        inputRef.current?.focus({ preventScroll: true });
      }, 45);
    }
  }, [phase, roundIdx]);

  // Sync mobile soft-keyboard height (supports both resizes-content & overlay visualViewport)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stageEl = stageRef.current;

    const clearKbState = () => {
      stageRef.current?.style.removeProperty('--ds-vv-h');
      setKbOpen(false);
      setKbTight(false);
    };

    if (compact || phase !== 'playing') {
      syncKbRef.current = clearKbState;
      clearKbState();
      return;
    }

    const syncKeyboardViewport = () => {
      if (window.innerWidth > 900 || phaseRef.current !== 'playing') {
        clearKbState();
        return;
      }

      const w = window.innerWidth;
      if (Math.abs(w - lastWidthRef.current) > 40) {
        lastWidthRef.current = w;
        baselineHeightRef.current = 0;
      }

      const vv = window.visualViewport;
      const vvH = vv ? vv.height : window.innerHeight;
      const vvTop = vv ? vv.offsetTop : 0;
      const layoutH = window.innerHeight;

      if (!inputFocusedRef.current || vvH > baselineHeightRef.current) {
        baselineHeightRef.current = Math.max(baselineHeightRef.current, layoutH, vvH);
      }

      const overlayKb = layoutH - vvH > 95;
      const resizedKb =
        inputFocusedRef.current &&
        ((baselineHeightRef.current > 0 && vvH < baselineHeightRef.current - 95) || vvH <= 560);
      const isOpen = overlayKb || resizedKb;

      if (isOpen) {
        const visH = Math.max(260, Math.round(vvH));
        stageRef.current?.style.setProperty('--ds-vv-h', `${visH}px`);
        setKbOpen(true);
        setKbTight(visH <= 420);

        const el = stageRef.current;
        if (el) {
          const rectTop = el.getBoundingClientRect().top;
          if (Math.abs(rectTop) > 4 || vvTop > 2) {
            window.scrollTo({
              top: Math.max(0, Math.round(window.scrollY + rectTop)),
              behavior: 'auto',
            });
          }
        }
      } else {
        clearKbState();
      }
    };

    syncKbRef.current = syncKeyboardViewport;
    syncKeyboardViewport();

    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncKeyboardViewport);
    vv?.addEventListener('scroll', syncKeyboardViewport);
    window.addEventListener('resize', syncKeyboardViewport);

    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
      vv?.removeEventListener('resize', syncKeyboardViewport);
      vv?.removeEventListener('scroll', syncKeyboardViewport);
      window.removeEventListener('resize', syncKeyboardViewport);
      stageEl?.style.removeProperty('--ds-vv-h');
      setKbOpen(false);
    };
  }, [phase, compact]);

  function fireBurst(kind: StageBurst['kind'], color?: string) {
    setBurst((b) => ({ seq: b.seq + 1, kind, color }));
  }

  function startDive() {
    clearStageTimers();
    resetPlungeMotion();
    setRounds([]);
    setRoundIdx(0);
    setCurrentMisses([]);
    setGuessText('');
    setNoEchoCount(0);
    setLastNoEchoWord('');
    setDisplayDepth(0);
    setDisplayScore(0);
    setPlungeGoldActive(false);
    setMascotGilding(false);
    setExitingPrompt(null);
    setCountdownNum(null);
    setMascotAnim('');
    setScoreSubmitted(false);
    setExpandedCatchIdx(null);
    abyssalAudio.playBegin();
    const isReplay = playCountRef.current > 0;
    playCountRef.current += 1;
    diveStartMsRef.current = performance.now();
    trackEvent('dive_start', {
      mode: playerMode,
      rounds: dive.prompts.length,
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
    setCountdownNum(3);
    setPhase('descending');
    plungeMotionRef.current.cameraDepth = -42;

    scheduleTimeout(() => setCountdownNum(2), 480);
    scheduleTimeout(() => {
      setCountdownNum(1);
      setZapSeq((z) => z + 1);
    }, 920);

    const t0 = performance.now();
    const descDur = 1500;
    const stepDescent = (now: number) => {
      const p = Math.min(1, (now - t0) / descDur);
      const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
      plungeMotionRef.current.cameraDepth = -42 + (90 - -42) * eased;
      if (p < 1) {
        mainRafRef.current = window.requestAnimationFrame(stepDescent);
      } else {
        mainRafRef.current = null;
        plungeMotionRef.current.cameraDepth = null;
        setCountdownNum(null);
        setCardInKey((k) => k + 1);
        abyssalAudio.playSonarPing();
        setPhase('playing');
      }
    };
    mainRafRef.current = window.requestAnimationFrame(stepDescent);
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

    const startDepth = totalDepth;
    const startScore = totalScore;
    const meters = matched ? computeMetersForTier(matched.tier, dive.prompts.length) : 0;
    const pts = matched ? TIER_META[matched.tier].points : 0;
    const targetDepth = startDepth + meters;
    const outcome = matched ? (fuzzyCorrected ? 'fuzzy' : 'exact') : skipped ? 'skip' : 'timeout';
    const elapsedMs = roundStartMsRef.current
      ? Math.max(0, Math.round(performance.now() - roundStartMsRef.current))
      : 0;
    trackEvent('dive_round_complete', {
      mode: playerMode,
      round: roundIdx + 1,
      total_rounds: dive.prompts.length,
      outcome,
      tier: matched ? matched.tier : 'miss',
      points: pts,
      meters,
      no_echo_count: currentMisses.length,
      elapsed_ms: elapsedMs,
    });

    const result: RoundResult = {
      promptIdx: roundIdx,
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
      plungeMotionRef.current.cameraDepth = targetDepth;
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
      totalRounds: dive.prompts.length,
      prompt: activePrompt.prompt,
      hint:
        (activePrompt.matchMode || dive.defaultMatchMode) === 'strict'
          ? 'strict exact spelling · ▼ rarer answers sink deeper ▼'
          : '▼ rarer answers sink deeper · smart autocorrect on ▼',
    });
    scheduleTimeout(() => setExitingPrompt(null), 240);

    // 2. Build ALL 6 world-space tier lines (no spoiler on Frame 0!)
    const now0 = performance.now();
    const chipStartDepth = startDepth + Math.min(20, Math.max(8, meters * 0.04));
    const lookAheadMax = Math.min(115, Math.max(54, meters * 0.24));
    const tierLines: PlungeTierLine[] = TIER_ORDER.map((t, idx) => ({
      tier: t,
      depthMeters: startDepth + computeMetersForTier(t, dive.prompts.length),
      label: TIER_META[t].label,
      points: TIER_META[t].points,
      color: TIER_META[t].color,
      passed: false,
      landedHidden: false,
      revealAtMs: now0 + idx * 85,
    }));

    const tier = matched.tier;
    const targetTierIdx = TIER_ORDER.indexOf(tier);
    const tierDurMap: Record<RarityTier, number> = {
      plankton: 2000,
      too_clever: 2100,
      schooler: 2200,
      rare: 2600,
      deep_cut: 3000,
      krillion: 3400,
    };
    const duration = tierDurMap[tier];

    const motion = createInitialPlungeMotion();
    motion.active = true;
    motion.chipVisible = true;
    motion.chipText = matched.text.toUpperCase();
    motion.chipDepth = chipStartDepth;
    motion.cameraDepth = chipStartDepth + lookAheadMax;
    motion.youDepth = chipStartDepth;
    motion.tier = tier;
    motion.visualTier = null; // Starts neutral cyan until first tier line is crossed!
    motion.tierLines = tierLines;
    motion.startedAtMs = now0;
    plungeMotionRef.current = motion;

    setPlungeGoldActive(false);
    setMascotGilding(false);
    setMascotAnim('');
    setPhase('plunging');
    abyssalAudio.playSink();

    // Per-tier mid-plunge theater events
    let goldIgnited = false;
    const igniteGoldFrenzy = () => {
      if (goldIgnited || !plungeMotionRef.current.active) return;
      goldIgnited = true;
      plungeMotionRef.current.goldFrenzy = true;
      setPlungeGoldActive(true);
      setMascotGilding(true);
      triggerFlash('rgba(255, 209, 102, 0.44)', 460);
      abyssalAudio.playGoldIgnite();
    };

    if (tier === 'too_clever') {
      scheduleTimeout(() => {
        triggerFlash('rgba(255, 159, 67, 0.36)', 210);
        triggerStageShake();
        setSwarmEvent((s) => ({ seq: s.seq + 1, count: 12 }));
      }, 260);
      scheduleTimeout(() => {
        triggerFlash('rgba(255, 159, 67, 0.3)', 210);
      }, 620);
      scheduleTimeout(() => {
        triggerFlash('rgba(255, 159, 67, 0.28)', 210);
        triggerStageShake();
      }, 980);
    }

    let rareMidFlashed = false;
    const holdBackKrillMeters = tier === 'krillion' ? Math.min(240, Math.round(meters * 0.14)) : 0;
    let lastHudDepth = startDepth;
    let lastHudScore = startScore;

    const stepPlunge = (now: number) => {
      const p = Math.min(1, (now - now0) / duration);
      const eased =
        tier === 'plankton'
          ? -(Math.cos(Math.PI * p) - 1) / 2
          : p < 0.5
            ? 4 * p * p * p
            : 1 - Math.pow(-2 * p + 2, 3) / 2;

      const chipDepth = chipStartDepth + (targetDepth - chipStartDepth) * eased;
      const lookAhead = lookAheadMax * (1 - p * p);

      let xOff = 0;
      let rot = 0;
      if (tier === 'plankton') {
        xOff = 30 * Math.sin(7 * p) * (1 - 0.25 * p);
        rot = 0.55 * xOff;
      } else if (tier === 'too_clever') {
        xOff = 7 * Math.sin(42 * p) + (Math.random() - 0.5) * 4;
        rot = 0.9 * xOff;
      } else if (tier === 'schooler') {
        xOff = 14 * Math.sin(16 * p) * (1 - p);
        rot = 0.45 * xOff;
      } else if (tier === 'rare') {
        xOff = 16 * Math.sin(18 * p) * (1 - p);
        rot = 0.48 * xOff;
        if (!rareMidFlashed && p >= 0.28) {
          rareMidFlashed = true;
          triggerFlash('rgba(255, 82, 82, 0.34)', 360);
        }
      } else if (tier === 'deep_cut') {
        xOff = 18 * Math.sin(18 * p) * (1 - p);
        rot = 0.45 * xOff;
        motion.spotlightAlpha = Math.min(1, Math.max(0, (p - 0.1) / 0.26));
        motion.spotlightRadius = 68;
      } else if (tier === 'krillion') {
        xOff = 24 * Math.sin(24 * p) * (1 - p);
        rot = 0.5 * xOff;
        if (!goldIgnited && p >= 0.72) {
          igniteGoldFrenzy();
        }
      }

      motion.progress = eased;
      motion.chipDepth = chipDepth;
      motion.chipXOff = xOff;
      motion.chipRot = rot;
      motion.cameraDepth = chipDepth + lookAhead;
      motion.youDepth = chipDepth;

      // Cross world-space tier lines at true depths!
      for (let idx = 0; idx <= targetTierIdx; idx++) {
        const line = tierLines[idx];
        if (!line.passed && chipDepth >= line.depthMeters - 4) {
          line.passed = true;
          motion.visualTier = line.tier;
          abyssalAudio.playTierLine(idx);
          fireBurst('tierline', line.color);
          if (tier === 'krillion' && line.tier === 'deep_cut') {
            igniteGoldFrenzy();
          }
        }
      }

      const shownDepthCap = targetDepth - holdBackKrillMeters;
      const nextHudDepth = Math.min(shownDepthCap, Math.round(chipDepth));
      if (Math.abs(nextHudDepth - lastHudDepth) >= 3) {
        lastHudDepth = nextHudDepth;
        setDisplayDepth(nextHudDepth);
      }
      const nextHudScore = Math.round(startScore + pts * eased);
      if (Math.abs(nextHudScore - lastHudScore) >= 2 || nextHudScore === startScore + pts) {
        lastHudScore = nextHudScore;
        setDisplayScore(nextHudScore);
      }

      if (p < 1) {
        mainRafRef.current = window.requestAnimationFrame(stepPlunge);
      } else {
        mainRafRef.current = null;
        if (tierLines[targetTierIdx]) {
          tierLines[targetTierIdx].passed = true;
        }
        motion.chipDepth = targetDepth;
        motion.cameraDepth = targetDepth;
        motion.youDepth = targetDepth;
        motion.chipVisible = false;
        motion.active = false;

        // Smoothly fade tier lines out right after reveal lands
        scheduleTimeout(() => {
          for (const l of motion.tierLines) {
            l.landedHidden = true;
          }
        }, 120);

        abyssalAudio.playHit(tier);
        fireBurst(tier === 'krillion' ? 'gold' : tier === 'rare' ? 'ink' : 'land', TIER_META[tier].color);

        if (tier === 'plankton') {
          setMascotAnim('sad');
          setDisplayDepth(targetDepth);
        } else if (tier === 'too_clever') {
          setMascotAnim('faint');
          triggerStageShake();
          setDisplayDepth(targetDepth);
        } else if (tier === 'rare') {
          setMascotAnim('');
          triggerStageShake();
          triggerFlash('rgba(255, 82, 82, 0.44)', 450);
          setDisplayDepth(targetDepth);
        } else if (tier === 'deep_cut') {
          setMascotAnim('');
          setDisplayDepth(targetDepth);
          // Expand spotlight radius then gently dissolve darkness into open abyss
          const spotStart = performance.now();
          const stepSpot = (tNow: number) => {
            const elapsedSpot = tNow - spotStart;
            if (elapsedSpot < 360) {
              const sp = elapsedSpot / 360;
              motion.spotlightRadius = 68 + 148 * sp;
              motion.spotlightAlpha = 1;
              auxRafRef.current = window.requestAnimationFrame(stepSpot);
            } else if (elapsedSpot < 1380) {
              motion.spotlightRadius = 216;
              motion.spotlightAlpha = 1;
              auxRafRef.current = window.requestAnimationFrame(stepSpot);
            } else if (elapsedSpot < 2050) {
              const fp = (elapsedSpot - 1380) / 670;
              motion.spotlightRadius = 216;
              motion.spotlightAlpha = Math.max(0, 1 - fp);
              auxRafRef.current = window.requestAnimationFrame(stepSpot);
            } else {
              motion.spotlightAlpha = 0;
              auxRafRef.current = null;
            }
          };
          auxRafRef.current = window.requestAnimationFrame(stepSpot);
        } else if (tier === 'krillion') {
          triggerStageShake();
          triggerFlash('rgba(255, 209, 102, 0.56)', 580);
          setMascotAnim('celebrate');
          setMascotGilding(true);
          setScoreSlamKey((k) => k + 1);

          // 8-step mechanical odometer crank for the final abyssal push
          const crankFrom = lastHudDepth;
          const crankSteps = 8;
          for (let stepIdx = 1; stepIdx <= crankSteps; stepIdx++) {
            scheduleTimeout(() => {
              const val = Math.round(crankFrom + ((targetDepth - crankFrom) * stepIdx) / crankSteps);
              setDisplayDepth(val);
              setDepthCrankKey((k) => k + 1);
              abyssalAudio.playCrankTick();
            }, stepIdx * 88);
          }
          scheduleTimeout(() => setMascotGilding(false), 1800);
        } else {
          setMascotAnim('');
          setDisplayDepth(targetDepth);
        }

        setDisplayScore(startScore + pts);
        setRounds((prev) => [...prev, result]);
        setPhase('landed');
      }
    };

    mainRafRef.current = window.requestAnimationFrame(stepPlunge);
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
    setMascotAnim('');
    setMascotGilding(false);
    setPlungeGoldActive(false);
    setExitingPrompt(null);

    const nextIdx = roundIdx + 1;
    if (nextIdx >= dive.prompts.length) {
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
        rounds: dive.prompts.length,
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
        submitMissedWordsSilently(diveCode);
      }
    } else {
      setRoundIdx(nextIdx);
      setCardInKey((k) => k + 1);
      abyssalAudio.playSonarPing();
      setPhase('playing');
    }
  }

  async function submitMissedWordsSilently(code: string) {
    const missedPayload: Array<{ promptIdx: number; word: string }> = [];
    for (const r of rounds) {
      for (const w of r.missedGuesses) {
        missedPayload.push({ promptIdx: r.promptIdx, word: w });
      }
    }
    if (missedPayload.length === 0) return;
    try {
      await fetch(`/api/dives/${encodeURIComponent(code)}/scores`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ missedOnly: true, missedWords: missedPayload.slice(0, 30) }),
      });
      fetchStats(code);
    } catch {}
  }

  function onGuessSubmit(e: Event) {
    e.preventDefault();
    if (phaseRef.current !== 'playing' || !activePrompt) return;
    const trimmed = guessText.trim();
    if (!trimmed) return;

    const mode = activePrompt.matchMode || dive.defaultMatchMode || 'smart';
    const outcome = matchGuessAgainstAnswers(trimmed, activePrompt.answers, mode);

    if (outcome.matched && outcome.entry) {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
        blurTimerRef.current = null;
      }
      inputFocusedRef.current = false;
      setKbOpen(false);
      stageRef.current?.style.removeProperty('--ds-vv-h');
      inputRef.current?.blur();
      abyssalAudio.playSubmit();
      fireBurst('submit');
      handleRoundComplete(outcome.entry, outcome.matchKind === 'fuzzy', trimmed, false);
    } else {
      abyssalAudio.playNoEcho();
      fireBurst('reject');
      const nextNoEcho = noEchoCount + 1;
      const elapsedMs = roundStartMsRef.current
        ? Math.max(0, Math.round(performance.now() - roundStartMsRef.current))
        : 0;
      trackEvent('dive_answer_attempt', {
        mode: playerMode,
        round: roundIdx + 1,
        no_echo_seq: nextNoEcho,
        word_len: trimmed.length,
        elapsed_ms: elapsedMs,
        match_mode: mode,
      });
      setNoEchoCount(nextNoEcho);
      setLastNoEchoWord(trimmed);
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

  function buildShareText(): string {
    const maskedMiss =
      funnyMiss.length > 2 ? `${funnyMiss.slice(0, 2)}${'•'.repeat(Math.min(5, funnyMiss.length - 2))}` : '';
    return [
      `🌊 ${dive.title}`,
      `Depth: ${totalDepth.toLocaleString()}m (${currentMilestone.zone}) · ${totalScore} pts`,
      emojiGrid,
      maskedMiss ? `Funniest no-echo: "${maskedMiss}"` : null,
      `Play or make your own: ${shareUrl}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  async function handleCopyResults() {
    const ok = await copyTextSafe(buildShareText());
    trackEvent('dive_share_copy', { mode: playerMode, depth: totalDepth, ok });
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    setCopiedFlag(ok);
    setCopyMsg(formatVoiceOverSafeStatus(ok ? 'Copied dive log!' : 'Copy failed'));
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
    });
    if (!dataUrl) return;
    trackEvent('dive_png_download', { mode: playerMode, depth: totalDepth });
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `krillion-dive-${totalDepth}m.png`;
    a.click();
  }

  async function handlePostScore(e: Event) {
    e.preventDefault();
    const cleanName = playerName.trim().slice(0, 20) || 'Anonymous Diver';
    if (!diveCode) {
      setLeaderboard((prev) =>
        [...prev, { playerName: cleanName, depth: totalDepth, score: totalScore, gridText: emojiGrid }]
          .sort((a, b) => b.depth - a.depth || b.score - a.score)
          .slice(0, 20)
      );
      setScoreSubmitted(true);
      setBeatPercent(84);
      trackEvent('dive_score_post', { mode: playerMode, depth: totalDepth, ok: true, beat_pct: 84 });
      return;
    }

    setSubmittingScore(true);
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
          missedWords: missedPayload.slice(0, 25),
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        beatPercent?: number;
        leaderboard?: LeaderboardEntry[];
        topMissed?: MissedWordStat[];
      };
      if (data.ok) {
        setScoreSubmitted(true);
        if (typeof data.beatPercent === 'number') setBeatPercent(data.beatPercent);
        if (Array.isArray(data.leaderboard)) setLeaderboard(data.leaderboard);
        if (Array.isArray(data.topMissed)) setTopMissed(data.topMissed);
        trackEvent('dive_score_post', {
          mode: playerMode,
          depth: totalDepth,
          ok: true,
          beat_pct: typeof data.beatPercent === 'number' ? data.beatPercent : -1,
        });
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
          : totalDepth;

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
  ) {
    if (onJumpToMaker) {
      return (
        <button
          type="button"
          class={className}
          onClick={() => {
            trackEvent('dive_done_cta_make', { mode: playerMode, placement });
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
            trackEvent('dive_done_cta_make', { mode: playerMode, placement });
            onRequestMakeOwn();
          }}
        >
          {label}
        </button>
      );
    }
    return (
      <a
        href={customizeHref || '/#studio-workbench'}
        class={className}
        onClick={() => trackEvent('dive_done_cta_make', { mode: playerMode, placement })}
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
      data-kb-open={kbOpen && phase === 'playing' ? '1' : undefined}
      data-kb-tight={kbOpen && kbTight && phase === 'playing' ? '1' : undefined}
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
              {dive.prompts.map((p, i) => (
                <i
                  key={p.id || i}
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
              PROMPT {Math.min(roundIdx + 1, dive.prompts.length)} OF {dive.prompts.length}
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
            fetchStats(diveCode);
            creatorDialogRef.current?.showModal();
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
                <h1 class="ds-title" aria-label="CUSTOM KRILLION">
                  {'KRILLION'.split('').map((ch, idx) => (
                    <span key={idx} style={{ animationDelay: `${idx * 0.16}s` }}>
                      {ch}
                    </span>
                  ))}
                </h1>
                <div class="ds-tagline">CUSTOM DIVE MAKER</div>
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
                  {dive.prompts.length} prompts · {dive.timerSeconds === 0 ? 'untimed' : `${dive.timerSeconds}s`} ·{' '}
                  {dive.defaultMatchMode === 'strict' ? 'strict' : 'smart autocorrect'}
                </div>
              </>
            ) : (
              <>
                <div class="ds-eyebrow-pink">SHARED CUSTOM DIVE</div>
                <h2 class="ds-title ds-title-sub">{dive.title}</h2>
                <div class="ds-subline">
                  {dive.prompts.length} prompts · {dive.timerSeconds === 0 ? 'untimed' : `${dive.timerSeconds}s each`} ·{' '}
                  {dive.defaultMatchMode === 'strict' ? 'strict spelling' : 'smart autocorrect'}
                  {playsCount > 0 ? ` · ${playsCount.toLocaleString()} dives` : ''}
                </div>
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
                  <li>build a custom prompt deck in 30 seconds or play our 5-round demo.</li>
                  <li>
                    {dive.timerSeconds === 0 ? 'take your time' : `${dive.timerSeconds} seconds`} to type one answer.
                  </li>
                  <li>rare answers score +120 &amp; sink deep. obvious ones float at +10.</li>
                  <li>smart autocorrect rescues minor typos like “bartisas” → “Barista”.</li>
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
                    data-track-click="vertical_customize_click"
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

                <button type="button" class="ds-begin-btn" data-smartlink-trigger onClick={startDive}>
                  {isHeroHome
                    ? '▼ BEGIN DEMO DIVE ▼'
                    : isVerticalHero
                      ? '▼ PLAY 5-ROUND DIVE ▼'
                      : '▼ BEGIN DESCENT ▼'}
                </button>
              </div>

              <div class="ds-intro-meta">
                <span>
                  {isHeroHome
                    ? 'smart autocorrect · short /d/ links'
                    : `${dive.prompts.length} prompts · ${dive.creatorName || 'customkrillion'}`}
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
            <div class="rnd">PROMPT 1 OF {dive.prompts.length}</div>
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
                PROMPT {roundIdx + 1} OF {dive.prompts.length}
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
              <div class="ds-reject" role="status" aria-live="polite">
                “{lastNoEchoWord}”: no echo. try again
              </div>
            )}

            <form ref={dockInnerRef} class="ds-dock-inner" onSubmit={onGuessSubmit}>
              <div class="ds-sonar-wrap" aria-label={dive.timerSeconds === 0 ? 'Untimed' : `${timeLeft} seconds left`}>
                <div class="ds-sonar-scope">
                  <div class="ds-sweep" />
                  <div class={`ds-time-digits ${isHot ? 'hot' : ''}`}>
                    {dive.timerSeconds === 0 ? '∞' : timeLeft}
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
                    if (blurTimerRef.current !== null) {
                      window.clearTimeout(blurTimerRef.current);
                      blurTimerRef.current = null;
                    }
                    inputFocusedRef.current = true;
                    if (compact) {
                      scheduleTimeout(() => {
                        dockInnerRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
                      }, 180);
                    } else {
                      syncKbRef.current();
                      scheduleTimeout(() => syncKbRef.current(), 120);
                      scheduleTimeout(() => syncKbRef.current(), 320);
                    }
                  }}
                  onBlur={() => {
                    if (blurTimerRef.current !== null) {
                      window.clearTimeout(blurTimerRef.current);
                    }
                    blurTimerRef.current = window.setTimeout(() => {
                      blurTimerRef.current = null;
                      inputFocusedRef.current = false;
                      syncKbRef.current();
                    }, 130);
                  }}
                  onInput={(e) => {
                    setGuessText((e.currentTarget as HTMLInputElement).value);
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
                    <div class="ds-note-card">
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
            </div>
          </div>

          <div class="ds-next-wrap">
            <button type="button" class="ds-next-btn" onClick={nextRound} autofocus>
              {roundIdx + 1 >= dive.prompts.length
                ? 'SURFACE DIVE LOG ▲'
                : `NEXT PROMPT (${roundIdx + 2}/${dive.prompts.length}) ▼`}
            </button>
          </div>
        </>
      )}

      {/* PHASE 6: FINISHED DIVE LOG */}
      {phase === 'finished' && (
        <div class="ds-done">
          <div class="ds-done-inner">
            <div class="ds-done-top">
              <div>
                <div class="ds-done-krill">CUSTOM KRILLION</div>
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
                    fetchStats(diveCode);
                    creatorDialogRef.current?.showModal();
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

            <div class="ds-done-actions">
              <button
                type="button"
                class="btn-descend"
                data-copied={copiedFlag ? '' : undefined}
                onClick={handleCopyResults}
              >
                {copiedFlag ? 'COPIED DIVE LOG ✓' : 'SHARE / COPY RESULT'}
              </button>
              <span class="ck-copy-tip-inline" role="status">
                {copyMsg}
              </span>
              <div class="ds-done-subactions">
                <button type="button" class="btn-cyan" onClick={handleDownloadPng}>
                  SAVE 9:16 PNG
                </button>
                <button type="button" class="btn-quiet" onClick={startDive}>
                  DIVE AGAIN ⟲
                </button>
              </div>
              {renderMakeOwnCta('ds-done-viral-cta', 'above_fold', viralMakeOwnLabel)}
            </div>

            <section class="ds-done-sec">
              <p class="fathom">
                <span>Your catch</span>
              </p>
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
                        onClick={() => {
                          const nextOpen = !isOpen;
                          setExpandedCatchIdx(nextOpen ? idx : null);
                          trackEvent('dive_catch_expand', {
                            round: idx + 1,
                            matched: Boolean(r.matchedAnswer),
                            open: nextOpen,
                          });
                        }}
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
            </section>

            <section class="ds-done-sec">
              <p class="fathom">
                <span>Friend leaderboard</span>
              </p>
              {!scoreSubmitted ? (
                <form class="ds-lb-form" onSubmit={handlePostScore}>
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
                    placeholder="your nickname..."
                    class="ck-pixel-input"
                  />
                  <button type="submit" class="btn-quiet" disabled={submittingScore}>
                    {submittingScore ? 'POSTING...' : 'POST DEPTH'}
                  </button>
                </form>
              ) : (
                <p class="ds-posted-msg" role="status">
                  Depth logged on the board. Share this link to challenge friends.
                </p>
              )}

              {leaderboard.length > 0 && (
                <ol class="ds-friends-board">
                  {leaderboard.slice(0, 10).map((entry, idx) => (
                    <li key={idx}>
                      <span class="rank">#{idx + 1}</span>
                      <span class="name">
                        {entry.playerName}
                        <small>{entry.gridText}</small>
                      </span>
                      <span class="score">
                        {entry.depth.toLocaleString()}
                        <small>m</small>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            <div class="ds-done-maker-cta">
              <p>Challenge friends back with your own custom prompts &amp; inside jokes.</p>
              <div class="ds-done-maker-links">
                {renderMakeOwnCta('btn-cyan', 'bottom', 'BUILD YOUR OWN CUSTOM KRILLION →')}
                <a
                  href="/reel-studio/"
                  class="btn-quiet ck-btn-compact"
                  data-track-click="done_open_reel"
                  onClick={() => trackEvent('done_open_reel', { mode: playerMode })}
                >
                  RECORD 9:16 PROMO REEL ↗
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Native Light-Dismiss Creator Manage Dialog */}
      <dialog
        ref={creatorDialogRef}
        closedby="any"
        aria-labelledby={`${uid}-creator-title`}
        class="ck-site-dialog"
        onClose={() => {
          if (creatorDialogRef.current) creatorDialogRef.current.returnValue = '';
        }}
      >
        <div class="ck-site-dialog-panel">
          <header class="ck-site-dialog-header">
            <div>
              <p class="ck-site-dialog-eyebrow">CREATOR CONSOLE</p>
              <h2 id={`${uid}-creator-title`}>Top Missed Words</h2>
            </div>
            <form method="dialog">
              <button type="submit" value="close" class="ck-site-dialog-close" aria-label="Close creator dashboard">
                ×
              </button>
            </form>
          </header>

          <p class="ck-dialog-copy">
            See what friends typed that got <code>no echo</code>. Approve any answer live — your{' '}
            <strong>/d/{diveCode}/</strong> short link never changes.
          </p>

          {promoteStatus && (
            <p class="ck-status-msg" role="status">
              {promoteStatus}
            </p>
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

          <form method="dialog" class="ck-dialog-actions-end">
            <button type="submit" value="done" class="btn-quiet">
              CLOSE
            </button>
          </form>
        </div>
      </dialog>
    </div>
  );
}
