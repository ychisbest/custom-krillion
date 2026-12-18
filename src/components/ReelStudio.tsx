import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { REEL_PRESETS } from '../data/packs.ts';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { normalizeImportedDiveJson } from '../lib/codec.ts';
import { runDescentTheater, runPlungeTheater } from '../lib/plungeTheater.ts';
import { getPrefs, subscribePrefs, type ClientPrefs } from '../lib/prefs.ts';
import { diveConfigToReelScript } from '../lib/reelBuilder.ts';
import {
  TIER_META,
  TIER_ORDER,
  computeMetersForTier,
  getDepthMilestone,
  type DiveConfig,
  type RarityTier,
  type ReelAttempt,
  type ReelScene,
  type ReelScript,
} from '../lib/types.ts';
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

interface ExitingPromptInfo {
  roundNum: number;
  totalRounds: number;
  prompt: string;
}

interface LandedHitInfo {
  tier: RarityTier;
  label: string;
  points: number;
  meters: number;
  note?: string;
}

interface Props {
  initialDive?: DiveConfig | null;
  initialDiveCode?: string | null;
}

export default function ReelStudio({ initialDive = null, initialDiveCode = null }: Props) {
  const uid = useId();
  const [script, setScript] = useState<ReelScript>(() => {
    if (initialDive && initialDive.prompts.some((p) => p.prompt.trim())) {
      return diveConfigToReelScript(initialDive, { code: initialDiveCode });
    }
    return structuredClone(REEL_PRESETS[0].script);
  });
  const [prefs, setPrefs] = useState<ClientPrefs>(() => getPrefs());
  const [loadedSourceNote, setLoadedSourceNote] = useState<string>('');
  const [canExportWebm, setCanExportWebm] = useState(false);
  const [exportingWebm, setExportingWebm] = useState(false);
  const [exportStatus, setExportStatus] = useState('');
  const [mp4ProbeVoted, setMp4ProbeVoted] = useState(false);
  const userEditedRef = useRef(false);

  function handleMp4ProbeClick(placement: 'reel_editor' | 'reel_stage') {
    if (mp4ProbeVoted) return;
    trackEvent('pro_probe_click', {
      offer: 'reel_mp4_499',
      placement,
      scenes: script.scenes.length,
      has_dive: Boolean(initialDiveCode),
    });
    setMp4ProbeVoted(true);
  }

  const [mode, setMode] = useState<'idle' | 'countdown' | 'performing' | 'cta_end'>('idle');
  const [stagePhase, setStagePhase] = useState<DiveStagePhase>('playing');
  const [countdownNum, setCountdownNum] = useState<3 | 2 | 1>(3);
  const [descentCountdown, setDescentCountdown] = useState<3 | 2 | 1 | null>(null);
  const [sceneIdx, setSceneIdx] = useState(0);
  const [cardInKey, setCardInKey] = useState(0);
  const [exitingPrompt, setExitingPrompt] = useState<ExitingPromptInfo | null>(null);

  const [typedDisplay, setTypedDisplay] = useState('');
  const [noEchoWord, setNoEchoWord] = useState('');
  const [roundTimer, setRoundTimer] = useState(25);
  const [diveBtnPressed, setDiveBtnPressed] = useState(false);

  const [displayDepth, setDisplayDepth] = useState(0);
  const [displayScore, setDisplayScore] = useState(0);
  const [depthCrankKey, setDepthCrankKey] = useState(0);
  const [scoreSlamKey, setScoreSlamKey] = useState(0);

  const [landedHit, setLandedHit] = useState<LandedHitInfo | null>(null);
  const [completedHits, setCompletedHits] = useState<RarityTier[]>([]);
  const [hasKrillionPull, setHasKrillionPull] = useState(false);
  const [plungeGoldActive, setPlungeGoldActive] = useState(false);
  const [mascotGilding, setMascotGilding] = useState(false);
  const [mascotAnim, setMascotAnim] = useState<'' | 'celebrate' | 'faint' | 'sad' | 'roll'>('');

  const [burst, setBurst] = useState<StageBurst>({ seq: 0, kind: 'type' });
  const [flashEvent, setFlashEvent] = useState<FlashEvent>({ seq: 0, color: 'transparent' });
  const [swarmEvent, setSwarmEvent] = useState<SwarmEvent>({ seq: 0 });
  const [zapSeq, setZapSeq] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dockInnerRef = useRef<HTMLDivElement | null>(null);
  const timeoutsRef = useRef<number[]>([]);
  const timerIntervalRef = useRef<number | null>(null);
  const mainRafRef = useRef<number | null>(null);
  const auxRafRef = useRef<number | null>(null);
  const plungeMotionRef = useRef<LivePlungeMotion>(createInitialPlungeMotion());
  const runIdRef = useRef(0);
  const activeWaitersRef = useRef<Array<() => void>>([]);
  const compositorRef = useRef<{
    stop: () => void;
  } | null>(null);
  const liveSnapRef = useRef({
    mode: 'idle' as 'idle' | 'countdown' | 'performing' | 'cta_end',
    stagePhase: 'playing' as DiveStagePhase,
    countdownNum: 3 as 3 | 2 | 1,
    descentCountdown: null as 3 | 2 | 1 | null,
    sceneIdx: 0,
    typedDisplay: '',
    noEchoWord: '',
    roundTimer: 25,
    displayDepth: 0,
    displayScore: 0,
    landedHit: null as LandedHitInfo | null,
    script,
  });

  useEffect(() => {
    setPrefs(getPrefs());
    const supportsRecorder =
      typeof window !== 'undefined' &&
      typeof MediaRecorder !== 'undefined' &&
      typeof HTMLCanvasElement !== 'undefined' &&
      typeof HTMLCanvasElement.prototype.captureStream === 'function';
    setCanExportWebm(supportsRecorder);

    if (typeof window !== 'undefined') {
      const rawCode = (new URLSearchParams(window.location.search).get('code') || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 16)
        .toUpperCase();
      if (rawCode.length >= 4 && !initialDive) {
        const cleanLower = rawCode.toLowerCase();
        setScript((prev) => ({
          ...prev,
          liveDiveCode: rawCode,
          ctaHandle: `customkrillion.com/c · ${rawCode}`,
        }));
        setLoadedSourceNote(`Loading script from /d/${cleanLower}/…`);
        fetch(`/api/dives/${encodeURIComponent(cleanLower)}`)
          .then((r) => r.json() as Promise<{ ok?: boolean; dive?: { config?: unknown } }>)
          .then((data) => {
            if (userEditedRef.current) return;
            const parsed = data?.ok && data.dive?.config
              ? normalizeImportedDiveJson(data.dive.config, { allowOpenPrompts: true })
              : null;
            if (parsed) {
              setScript(diveConfigToReelScript(parsed, { code: rawCode }));
              setLoadedSourceNote(`Auto-scripted from /d/${rawCode}/`);
            } else {
              setLoadedSourceNote('');
            }
          })
          .catch(() => {
            setLoadedSourceNote('');
          });
      }
    }
    return subscribePrefs(setPrefs);
  }, []);

  useEffect(() => {
    if (
      initialDive &&
      initialDive.prompts.some((p) => p.prompt.trim()) &&
      !userEditedRef.current &&
      mode === 'idle'
    ) {
      setScript(diveConfigToReelScript(initialDive, { code: initialDiveCode }));
      setLoadedSourceNote(
        initialDiveCode
          ? `Synced from /d/${initialDiveCode.toUpperCase()}/`
          : 'Auto-scripted from your active Maker draft'
      );
    }
  }, [initialDive, initialDiveCode]);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      compositorRef.current?.stop();
      clearStageTimers();
    };
  }, []);

  function scheduleTimeout(fn: () => void, ms: number): number {
    const id = window.setTimeout(fn, ms);
    timeoutsRef.current.push(id);
    return id;
  }

  function clearRoundTimerInterval() {
    if (timerIntervalRef.current !== null) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
  }

  function clearStageTimers() {
    for (const id of timeoutsRef.current) {
      window.clearTimeout(id);
    }
    timeoutsRef.current = [];
    clearRoundTimerInterval();
    if (mainRafRef.current !== null) {
      window.cancelAnimationFrame(mainRafRef.current);
      mainRafRef.current = null;
    }
    if (auxRafRef.current !== null) {
      window.cancelAnimationFrame(auxRafRef.current);
      auxRafRef.current = null;
    }
    const waiters = activeWaitersRef.current.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  function sleepCancellable(ms: number, runId: number): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        resolve(ok);
      };
      activeWaitersRef.current.push(() => done(false));
      scheduleTimeout(() => {
        done(runIdRef.current === runId);
      }, ms);
    });
  }

  function fireBurst(kind: StageBurst['kind'], color?: string) {
    setBurst((b) => ({ seq: b.seq + 1, kind, color }));
  }

  function triggerFlash(color: string, durationMs = 420) {
    setFlashEvent((f) => ({ seq: f.seq + 1, color, durationMs }));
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

  function resetVisualStageToIdle() {
    clearStageTimers();
    plungeMotionRef.current = createInitialPlungeMotion();
    setMode('idle');
    setStagePhase('playing');
    setDescentCountdown(null);
    setSceneIdx(0);
    setTypedDisplay('');
    setNoEchoWord('');
    setRoundTimer(25);
    setDiveBtnPressed(false);
    setExitingPrompt(null);
    setLandedHit(null);
    setCompletedHits([]);
    setDisplayDepth(0);
    setDisplayScore(0);
    setDepthCrankKey(0);
    setScoreSlamKey(0);
    setHasKrillionPull(false);
    setPlungeGoldActive(false);
    setMascotGilding(false);
    setMascotAnim('');
  }

  async function startAutoPerformance(opts?: { exportWebm?: boolean }) {
    const myRunId = ++runIdRef.current;
    compositorRef.current?.stop();
    clearStageTimers();
    plungeMotionRef.current = createInitialPlungeMotion();

    const isDirectExport = Boolean(opts?.exportWebm);

    setDisplayDepth(0);
    setDisplayScore(0);
    setDepthCrankKey(0);
    setScoreSlamKey(0);
    setTypedDisplay('');
    setNoEchoWord('');
    setRoundTimer(25);
    setDiveBtnPressed(false);
    setExitingPrompt(null);
    setLandedHit(null);
    setCompletedHits([]);
    setHasKrillionPull(false);
    setPlungeGoldActive(false);
    setMascotGilding(false);
    setMascotAnim('');
    setSceneIdx(0);
    setDescentCountdown(null);

    const totalHitBeats = Math.max(
      1,
      script.scenes.reduce((sum, sc) => sum + sc.attempts.filter((a) => a.outcome === 'hit').length, 0)
    );
    const skipMotion =
      prefs.lowPowerMode || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    trackEvent('reel_play', {
      scenes: script.scenes.length,
      speed: script.typingSpeed,
      safezone: script.showSafeZone,
    });

    if (isDirectExport) {
      trackEvent('reel_export_click', {
        scenes: script.scenes.length,
        speed: script.typingSpeed,
        cliffhanger: Boolean(script.cliffhangerCutoff),
        live_code: script.liveDiveCode || '',
      });
      setMode('performing');
      setStagePhase('playing');
      plungeMotionRef.current.cameraDepth = null;
      liveSnapRef.current = {
        mode: 'performing',
        stagePhase: 'playing',
        countdownNum: 3,
        descentCountdown: null,
        sceneIdx: 0,
        typedDisplay: '',
        noEchoWord: '',
        roundTimer: 25,
        displayDepth: 0,
        displayScore: 0,
        landedHit: null,
        script,
      };
      startWebmCompositor(myRunId);
      abyssalAudio.playBegin();
    } else {
      setExportingWebm(false);

      // Phase A: 3-2-1 prep countdown over ocean surface
      setMode('countdown');
      setStagePhase('intro');
      plungeMotionRef.current.cameraDepth = -42;

      for (const c of [3, 2, 1] as const) {
        if (runIdRef.current !== myRunId) return;
        setCountdownNum(c);
        abyssalAudio.playTick();
        const ok = await sleepCancellable(650, myRunId);
        if (!ok) return;
      }

      if (runIdRef.current !== myRunId) return;
      setMode('performing');
      abyssalAudio.playBegin();

      // Phase B: Surface-to-reef underwater dive transition
      if (!skipMotion) {
        setStagePhase('descending');
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            resolve();
          };
          activeWaitersRef.current.push(finish);
          runDescentTheater({
            plungeMotionRef,
            scheduleTimeout,
            setMainRaf: (id) => {
              mainRafRef.current = id;
            },
            durationMs: 1150,
            onCountdown: (n) => {
              if (runIdRef.current === myRunId) setDescentCountdown(n);
            },
            onZap: () => {
              if (runIdRef.current === myRunId) setZapSeq((z) => z + 1);
            },
            onComplete: finish,
          });
        });
        if (runIdRef.current !== myRunId) return;
      } else {
        plungeMotionRef.current.cameraDepth = null;
      }
    }

    const charDelay = script.typingSpeed === 'fast' ? 52 : script.typingSpeed === 'dramatic' ? 115 : 78;
    let runningDepth = 0;
    let runningScore = 0;

    // Phase C: Sequenced scenes and answer beats
    for (let s = 0; s < script.scenes.length; s++) {
      if (runIdRef.current !== myRunId) return;
      const scene = script.scenes[s];
      setSceneIdx(s);
      setRoundTimer(25);
      setTypedDisplay('');
      setNoEchoWord('');
      setLandedHit(null);
      setCardInKey((k) => k + 1);
      setStagePhase('playing');
      abyssalAudio.playSonarPing();

      clearRoundTimerInterval();
      timerIntervalRef.current = window.setInterval(() => {
        if (runIdRef.current !== myRunId) {
          clearRoundTimerInterval();
          return;
        }
        setRoundTimer((prev) => (prev > 1 ? prev - 1 : 1));
      }, 1000);

      if (!(await sleepCancellable(380, myRunId))) return;

      for (let aIdx = 0; aIdx < scene.attempts.length; aIdx++) {
        const att = scene.attempts[aIdx];
        if (runIdRef.current !== myRunId) return;
        const isLastScene = s === script.scenes.length - 1;
        const lastHitAttemptIdx = scene.attempts.map((a) => a.outcome).lastIndexOf('hit');
        const isCliffhanger = Boolean(
          script.cliffhangerCutoff && isLastScene && lastHitAttemptIdx >= 0 && aIdx === lastHitAttemptIdx
        );

        setStagePhase('playing');
        setLandedHit(null);
        setNoEchoWord('');
        setTypedDisplay('');
        if (!(await sleepCancellable(200, myRunId))) return;

        const targetLen = isCliffhanger
          ? Math.max(3, Math.min(att.typedText.length, Math.ceil(att.typedText.length * 0.6)))
          : att.typedText.length;

        for (let i = 1; i <= targetLen; i++) {
          if (runIdRef.current !== myRunId) return;
          setTypedDisplay(att.typedText.slice(0, i));
          abyssalAudio.playKeyTap();
          fireBurst('type');
          if (!(await sleepCancellable(charDelay, myRunId))) return;
        }

        if (isCliffhanger) {
          if (!(await sleepCancellable(480, myRunId))) return;
          triggerStageShake();
          triggerFlash('#ff5d8f', 260);
          clearRoundTimerInterval();
          abyssalAudio.playSurface();
          plungeMotionRef.current.cameraDepth = null;
          plungeMotionRef.current.youDepth = null;
          setLandedHit(null);
          setStagePhase('finished');
          setMode('cta_end');
          trackEvent('reel_complete', {
            scenes: script.scenes.length,
            speed: script.typingSpeed,
            cliffhanger: true,
            live_code: script.liveDiveCode || '',
          });
          if (compositorRef.current) {
            scheduleTimeout(() => {
              if (runIdRef.current === myRunId) {
                compositorRef.current?.stop();
              }
            }, 2200);
          }
          return;
        }

        if (!(await sleepCancellable(240, myRunId))) return;
        setDiveBtnPressed(true);
        scheduleTimeout(() => {
          if (runIdRef.current === myRunId) setDiveBtnPressed(false);
        }, 160);

        if (att.outcome === 'no_echo') {
          abyssalAudio.playNoEcho();
          fireBurst('reject');
          triggerDockJolt();
          setNoEchoWord(att.typedText.trim() || 'answer');
          if (!(await sleepCancellable(1350, myRunId))) return;
          setNoEchoWord('');
          setTypedDisplay('');
        } else {
          clearRoundTimerInterval();
          const tier = att.tier || 'krillion';
          const displayLabel = (att.typedText.trim() || att.resolvedLabel || 'KRILLION').toUpperCase();
          const meters = computeMetersForTier(tier, totalHitBeats);
          const pts = TIER_META[tier].points;
          const targetDepth = runningDepth + meters;

          abyssalAudio.playSubmit();
          fireBurst('submit');

          setExitingPrompt({
            roundNum: s + 1,
            totalRounds: script.scenes.length,
            prompt: scene.prompt,
          });
          scheduleTimeout(() => {
            if (runIdRef.current === myRunId) setExitingPrompt(null);
          }, 240);

          setStagePhase('plunging');

          if (skipMotion) {
            plungeMotionRef.current = createInitialPlungeMotion();
            plungeMotionRef.current.youDepth = targetDepth;
            plungeMotionRef.current.cameraDepth = targetDepth;
            abyssalAudio.playHit(tier);
            fireBurst(tier === 'krillion' ? 'gold' : 'land', TIER_META[tier].color);
            setMascotAnim(
              tier === 'krillion'
                ? 'celebrate'
                : tier === 'too_clever'
                  ? 'faint'
                  : tier === 'plankton'
                    ? 'sad'
                    : ''
            );
            setDisplayDepth(targetDepth);
            setDisplayScore(runningScore + pts);
            setLandedHit({
              tier,
              label: displayLabel,
              points: pts,
              meters,
              note: att.note,
            });
            setCompletedHits((prev) => [...prev, tier]);
            if (tier === 'krillion') setHasKrillionPull(true);
            setStagePhase('landed');
          } else {
            await new Promise<void>((resolve) => {
              let settled = false;
              const finish = () => {
                if (settled) return;
                settled = true;
                resolve();
              };
              activeWaitersRef.current.push(finish);

              runPlungeTheater({
                tier,
                labelText: displayLabel,
                startDepth: runningDepth,
                targetDepth,
                startScore: runningScore,
                points: pts,
                totalRoundsForScale: totalHitBeats,
                plungeMotionRef,
                scheduleTimeout,
                setMainRaf: (id) => {
                  mainRafRef.current = id;
                },
                setAuxRaf: (id) => {
                  auxRafRef.current = id;
                },
                onDepth: (m) => {
                  if (runIdRef.current === myRunId) setDisplayDepth(m);
                },
                onScore: (sc) => {
                  if (runIdRef.current === myRunId) setDisplayScore(sc);
                },
                onDepthCrank: () => {
                  if (runIdRef.current === myRunId) setDepthCrankKey((k) => k + 1);
                },
                onScoreSlam: () => {
                  if (runIdRef.current === myRunId) setScoreSlamKey((k) => k + 1);
                },
                onBurst: (k, c) => {
                  if (runIdRef.current === myRunId) fireBurst(k, c);
                },
                onFlash: (c, dur) => {
                  if (runIdRef.current === myRunId) triggerFlash(c, dur);
                },
                onShake: () => {
                  if (runIdRef.current === myRunId) triggerStageShake();
                },
                onSwarm: (cnt) => {
                  if (runIdRef.current === myRunId) setSwarmEvent((sw) => ({ seq: sw.seq + 1, count: cnt }));
                },
                onMascotAnim: (a) => {
                  if (runIdRef.current === myRunId) setMascotAnim(a);
                },
                onMascotGilding: (g) => {
                  if (runIdRef.current === myRunId) setMascotGilding(g);
                },
                onGoldActive: (g) => {
                  if (runIdRef.current === myRunId) setPlungeGoldActive(g);
                },
                onLanded: () => {
                  if (runIdRef.current !== myRunId) {
                    finish();
                    return;
                  }
                  setLandedHit({
                    tier,
                    label: displayLabel,
                    points: pts,
                    meters,
                    note: att.note,
                  });
                  setCompletedHits((prev) => [...prev, tier]);
                  if (tier === 'krillion') setHasKrillionPull(true);
                  setStagePhase('landed');
                  finish();
                },
              });
            });
            if (runIdRef.current !== myRunId) return;
          }

          const landedHoldMs = tier === 'krillion' ? 2450 : 2000;
          if (!(await sleepCancellable(landedHoldMs, myRunId))) return;

          runningDepth = targetDepth;
          runningScore += pts;
          plungeMotionRef.current = createInitialPlungeMotion();
          plungeMotionRef.current.youDepth = runningDepth;
          plungeMotionRef.current.cameraDepth = null;
          setLandedHit(null);
          setMascotAnim('');
          setPlungeGoldActive(false);
          setMascotGilding(false);
        }
      }
    }

    if (runIdRef.current !== myRunId) return;
    clearRoundTimerInterval();
    abyssalAudio.playSurface();
    plungeMotionRef.current.cameraDepth = null;
    plungeMotionRef.current.youDepth = null;
    setLandedHit(null);
    setStagePhase('finished');
    setMode('cta_end');
    trackEvent('reel_complete', {
      scenes: script.scenes.length,
      speed: script.typingSpeed,
    });
    if (compositorRef.current) {
      scheduleTimeout(() => {
        if (runIdRef.current === myRunId) {
          compositorRef.current?.stop();
        }
      }, 2200);
    }
  }

  function startWebmCompositor(myRunId: number) {
    if (typeof MediaRecorder === 'undefined') {
      trackEvent('reel_export_fail', { reason: 'unsupported_or_init' });
      setExportStatus('Direct .webm export is not supported in this browser — use 3-2-1 Auto-Play + Screen Record.');
      return;
    }
    const OUT_W = 720;
    const OUT_H = 1280;
    const W = 540;
    const H = 960;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = OUT_W;
    outCanvas.height = OUT_H;
    const ctx = outCanvas.getContext('2d');
    if (!ctx || typeof outCanvas.captureStream !== 'function') {
      trackEvent('reel_export_fail', { reason: 'unsupported_or_init' });
      setExportStatus('Direct .webm export is unavailable here — use 3-2-1 Auto-Play + Screen Record.');
      return;
    }

    const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const stream = outCanvas.captureStream(30);
    let recorder: MediaRecorder;
    try {
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    } catch {
      trackEvent('reel_export_fail', { reason: 'unsupported_or_init' });
      setExportStatus('Could not start video recorder — use 3-2-1 Auto-Play + Screen Record.');
      return;
    }

    function wrapCanvasLines(
      c: CanvasRenderingContext2D,
      raw: string,
      maxWidth: number,
      maxLines: number
    ): string[] {
      const clean = String(raw || '').trim().replace(/\s+/g, ' ');
      if (!clean) return [];
      const words = clean.split(' ');
      const lines: string[] = [];
      let current = '';
      for (let i = 0; i < words.length; i += 1) {
        const w = words[i];
        const candidate = current ? `${current} ${w}` : w;
        if (c.measureText(candidate).width <= maxWidth) {
          current = candidate;
        } else if (current) {
          lines.push(current);
          if (lines.length >= maxLines) {
            const last = lines[maxLines - 1];
            lines[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : '…';
            return lines;
          }
          current = w;
        } else {
          let trimmed = w;
          while (trimmed.length > 1 && c.measureText(`${trimmed}…`).width > maxWidth) {
            trimmed = trimmed.slice(0, -1);
          }
          lines.push(`${trimmed}…`);
          if (lines.length >= maxLines) return lines;
          current = '';
        }
      }
      if (current && lines.length < maxLines) {
        lines.push(current);
      }
      return lines;
    }

    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      setExportingWebm(false);
      if (chunks.length === 0) {
        trackEvent('reel_export_fail', { reason: 'empty_chunks', mime: mimeType || 'default' });
        return;
      }
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const slug = (script.liveDiveCode || 'custom-krillion').toLowerCase();
      a.download = `krillion-reel-${slug}.webm`;
      a.click();
      URL.revokeObjectURL(url);
      trackEvent('reel_export_ok', {
        mime: mimeType || 'default',
        scenes: script.scenes.length,
        cliffhanger: Boolean(script.cliffhangerCutoff),
        live_code: script.liveDiveCode || '',
        bytes: blob.size,
      });
      setExportStatus('Downloaded 9:16 .webm clip ✓');
    };

    let stopped = false;
    let rafId = 0;
    const drawFrame = () => {
      if (stopped || runIdRef.current !== myRunId) return;
      const srcCanvases = stageRef.current?.querySelectorAll('canvas');
      let drewCanvas = false;
      if (srcCanvases && srcCanvases.length > 0) {
        srcCanvases.forEach((srcCanvas) => {
          if (srcCanvas.width > 0 && srcCanvas.height > 0) {
            ctx.drawImage(srcCanvas, 0, 0, OUT_W, OUT_H);
            drewCanvas = true;
          }
        });
      }
      if (!drewCanvas) {
        ctx.fillStyle = '#050a14';
        ctx.fillRect(0, 0, OUT_W, OUT_H);
      }

      ctx.save();
      ctx.scale(OUT_W / W, OUT_H / H);

      const snap = liveSnapRef.current;
      const curSc = snap.script.scenes[snap.sceneIdx] || snap.script.scenes[0];
      const watermarkText = snap.script.liveDiveCode
        ? `customkrillion.com/c · ${snap.script.liveDiveCode}`
        : 'customkrillion.com';

      if (snap.mode === 'countdown') {
        ctx.fillStyle = 'rgba(5, 10, 20, 0.72)';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#4de3ff';
        ctx.font = '700 120px VT323, ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(snap.countdownNum), W / 2, H / 2);
        ctx.textAlign = 'left';
      } else if (snap.mode === 'cta_end') {
        ctx.fillStyle = 'rgba(10, 21, 35, 0.94)';
        ctx.fillRect(38, 240, W - 76, 430);
        ctx.strokeStyle = '#ff5d8f';
        ctx.lineWidth = 4;
        ctx.strokeRect(38, 240, W - 76, 430);

        ctx.fillStyle = '#4de3ff';
        ctx.font = '700 30px VT323, ui-monospace, monospace';
        ctx.fillText(`${snap.displayDepth.toLocaleString()}M · ${snap.displayScore} PTS`, 64, 298);

        ctx.fillStyle = snap.script.cliffhangerCutoff ? '#ff5d8f' : '#ffd166';
        ctx.font = '700 30px VT323, ui-monospace, monospace';
        ctx.fillText(snap.script.cliffhangerCutoff ? 'THINK YOU KNOW IT?' : 'DIVE COMPLETE', 64, 336);

        ctx.fillStyle = '#e8f1ff';
        ctx.font = '700 38px VT323, ui-monospace, monospace';
        const headLines = wrapCanvasLines(ctx, snap.script.ctaHeadline, W - 128, 2);
        headLines.forEach((line, idx) => {
          ctx.fillText(line, 64, 388 + idx * 42);
        });

        ctx.fillStyle = '#cfe0fb';
        ctx.font = '600 26px VT323, ui-monospace, monospace';
        const subLines = wrapCanvasLines(ctx, snap.script.ctaSubline, W - 128, 2);
        subLines.forEach((line, idx) => {
          ctx.fillText(line, 64, 490 + idx * 30);
        });

        ctx.fillStyle = '#ffd166';
        ctx.font = '700 30px VT323, ui-monospace, monospace';
        ctx.fillText(
          snap.script.liveDiveCode ? `CUSTOMKRILLION.COM/C · ${snap.script.liveDiveCode}` : snap.script.ctaHandle,
          64,
          616
        );
      } else {
        // HUD top depth/score
        ctx.fillStyle = 'rgba(10, 21, 35, 0.88)';
        ctx.fillRect(20, 24, 150, 56);
        ctx.fillRect(W - 170, 24, 150, 56);
        ctx.fillStyle = '#4de3ff';
        ctx.font = '700 30px VT323, ui-monospace, monospace';
        ctx.fillText(`${snap.displayDepth.toLocaleString()}m`, 34, 64);
        ctx.fillStyle = '#ffd166';
        ctx.fillText(`${snap.displayScore} PTS`, W - 154, 64);

        // Top-safe-zone brand/code watermark pill beneath HUD
        ctx.font = '600 20px VT323, ui-monospace, monospace';
        const wmTextW = ctx.measureText(watermarkText).width;
        const wmPillW = Math.min(W - 40, wmTextW + 28);
        const wmPillX = (W - wmPillW) / 2;
        ctx.fillStyle = 'rgba(5, 12, 24, 0.78)';
        ctx.fillRect(wmPillX, 84, wmPillW, 28);
        ctx.strokeStyle = 'rgba(77, 227, 255, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(wmPillX, 84, wmPillW, 28);
        ctx.fillStyle = '#d8ecff';
        ctx.textAlign = 'center';
        ctx.fillText(watermarkText, W / 2, 104);
        ctx.textAlign = 'left';

        if (snap.stagePhase === 'playing' && curSc) {
          ctx.fillStyle = 'rgba(10, 21, 35, 0.92)';
          ctx.fillRect(36, 132, W - 72, 156);
          ctx.strokeStyle = '#4de3ff';
          ctx.lineWidth = 3;
          ctx.strokeRect(36, 132, W - 72, 156);

          ctx.fillStyle = '#4de3ff';
          ctx.font = '700 22px VT323, ui-monospace, monospace';
          ctx.fillText(`PROMPT ${snap.sceneIdx + 1} OF ${snap.script.scenes.length}`, 56, 164);

          ctx.fillStyle = '#e8f1ff';
          ctx.font = '700 32px VT323, ui-monospace, monospace';
          const promptLines = wrapCanvasLines(ctx, curSc.prompt, W - 112, 3);
          promptLines.forEach((line, idx) => {
            ctx.fillText(line, 56, 202 + idx * 36);
          });

          const inputY = H - 270;
          ctx.fillStyle = '#060f1d';
          ctx.fillRect(36, inputY, W - 72, 74);
          ctx.strokeStyle = snap.noEchoWord ? '#ff5252' : '#ff5d8f';
          ctx.lineWidth = 3;
          ctx.strokeRect(36, inputY, W - 72, 74);
          ctx.fillStyle = '#e8f1ff';
          ctx.font = '700 34px VT323, ui-monospace, monospace';
          ctx.fillText(snap.typedDisplay || '...', 56, inputY + 48);

          if (snap.noEchoWord) {
            ctx.fillStyle = 'rgba(52, 8, 18, 0.95)';
            ctx.fillRect(36, 618, W - 72, 58);
            ctx.strokeStyle = '#ff5252';
            ctx.lineWidth = 3;
            ctx.strokeRect(36, 618, W - 72, 58);
            ctx.fillStyle = '#ff6b6b';
            ctx.font = '700 30px VT323, ui-monospace, monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`✕ “${snap.noEchoWord}”: NO ECHO`, W / 2, 656);
            ctx.textAlign = 'left';
          }
        } else if (snap.stagePhase === 'plunging') {
          const pm = plungeMotionRef.current;
          if (pm.chipVisible && pm.chipText) {
            const chipLabel = pm.chipText.toUpperCase();
            const chipColor = pm.visualTier ? TIER_META[pm.visualTier].color : '#4de3ff';
            ctx.font = '700 34px VT323, ui-monospace, monospace';
            const pillW = Math.min(W - 80, Math.max(220, ctx.measureText(chipLabel).width + 56));
            const pillH = 68;
            ctx.save();
            ctx.translate(W / 2, H * 0.44);
            ctx.rotate(((pm.chipRot || 0) * Math.PI) / 180);
            ctx.fillStyle = 'rgba(10, 21, 35, 0.92)';
            ctx.fillRect(-pillW / 2, -pillH / 2, pillW, pillH);
            ctx.strokeStyle = chipColor;
            ctx.lineWidth = 3;
            ctx.strokeRect(-pillW / 2, -pillH / 2, pillW, pillH);
            ctx.fillStyle = '#e8f1ff';
            ctx.textAlign = 'center';
            ctx.fillText(chipLabel, 0, 10);
            ctx.fillStyle = chipColor;
            ctx.font = '700 26px VT323, ui-monospace, monospace';
            ctx.fillText(`${Math.round(pm.chipDepth || snap.displayDepth).toLocaleString()}m`, 0, pillH / 2 + 30);
            ctx.restore();
          }
        } else if (snap.stagePhase === 'landed' && snap.landedHit) {
          const tierColor = TIER_META[snap.landedHit.tier].color;
          ctx.font = '700 40px VT323, ui-monospace, monospace';
          const ansLines = wrapCanvasLines(ctx, `“${snap.landedHit.label}”`, W - 136, 2);
          ctx.font = '600 26px VT323, ui-monospace, monospace';
          const noteLines = snap.landedHit.note
            ? wrapCanvasLines(ctx, snap.landedHit.note, W - 148, 2)
            : [];
          const hasNote = noteLines.length > 0;
          const cardH = 210 + (ansLines.length > 1 ? 42 : 0) + (hasNote ? 74 + (noteLines.length > 1 ? 28 : 0) : 0);

          ctx.fillStyle = 'rgba(10, 21, 35, 0.92)';
          ctx.fillRect(42, 240, W - 84, cardH);
          ctx.strokeStyle = tierColor;
          ctx.lineWidth = 4;
          ctx.strokeRect(42, 240, W - 84, cardH);

          ctx.fillStyle = tierColor;
          ctx.font = '700 38px VT323, ui-monospace, monospace';
          ctx.fillText(TIER_META[snap.landedHit.tier].label, 68, 298);

          ctx.fillStyle = '#e8f1ff';
          ctx.font = '700 40px VT323, ui-monospace, monospace';
          ansLines.forEach((line, idx) => {
            ctx.fillText(line, 68, 356 + idx * 42);
          });

          const ptsY = 356 + ansLines.length * 42 + 12;
          ctx.fillStyle = '#ffd166';
          ctx.font = '700 30px VT323, ui-monospace, monospace';
          ctx.fillText(`+${snap.landedHit.points} PTS · ${snap.landedHit.meters.toLocaleString()}M`, 68, ptsY);

          if (hasNote) {
            const noteY = ptsY + 22;
            const noteBoxH = 50 + (noteLines.length > 1 ? 28 : 0);
            ctx.fillStyle = 'rgba(6, 15, 29, 0.92)';
            ctx.fillRect(68, noteY, W - 136, noteBoxH);
            ctx.strokeStyle = 'rgba(77, 227, 255, 0.55)';
            ctx.lineWidth = 2;
            ctx.strokeRect(68, noteY, W - 136, noteBoxH);
            ctx.fillStyle = '#4de3ff';
            ctx.font = '700 18px VT323, ui-monospace, monospace';
            ctx.fillText('CREATOR NOTE', 82, noteY + 20);
            ctx.fillStyle = '#e8f1ff';
            ctx.font = '600 26px VT323, ui-monospace, monospace';
            noteLines.forEach((line, idx) => {
              ctx.fillText(line, 82, noteY + 46 + idx * 28);
            });
          }
        }
      }

      ctx.restore();
      rafId = window.requestAnimationFrame(drawFrame);
    };

    setExportingWebm(true);
    setExportStatus('Recording 9:16 .webm clip…');
    recorder.start(250);
    rafId = window.requestAnimationFrame(drawFrame);

    compositorRef.current = {
      stop: () => {
        if (stopped) return;
        stopped = true;
        window.cancelAnimationFrame(rafId);
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {}
        }
        compositorRef.current = null;
      },
    };
  }

  function stopPerformance(_userInitiated = true) {
    runIdRef.current += 1;
    compositorRef.current?.stop();
    setExportingWebm(false);
    resetVisualStageToIdle();
  }

  function updateScene(idx: number, patch: Partial<ReelScene>) {
    userEditedRef.current = true;
    setScript((prev) => {
      const next = structuredClone(prev);
      next.scenes[idx] = { ...next.scenes[idx], ...patch };
      return next;
    });
  }

  function updateAttempt(sIdx: number, aIdx: number, patch: Partial<ReelAttempt>) {
    userEditedRef.current = true;
    setScript((prev) => {
      const next = structuredClone(prev);
      next.scenes[sIdx].attempts[aIdx] = { ...next.scenes[sIdx].attempts[aIdx], ...patch };
      return next;
    });
  }

  function addSuspenseAttempt(sIdx: number) {
    userEditedRef.current = true;
    setScript((prev) => {
      const next = structuredClone(prev);
      next.scenes[sIdx].attempts.unshift({
        typedText: 'boring answer',
        outcome: 'no_echo',
      });
      return next;
    });
  }

  function addScene() {
    if (script.scenes.length >= 5) return;
    userEditedRef.current = true;
    setScript((prev) => ({
      ...prev,
      scenes: [
        ...prev.scenes,
        {
          id: `s-${Date.now()}`,
          prompt: 'When is our first meeting?',
          attempts: [
            {
              typedText: 'Thursday 7 PM!',
              outcome: 'hit',
              tier: 'krillion',
              resolvedLabel: 'THURSDAY 7 PM!',
              note: 'Free snacks & zero experience required',
            },
          ],
        },
      ],
    }));
  }

  const activeScene = script.scenes[sceneIdx] || script.scenes[0];
  const milestone = getDepthMilestone(displayDepth);
  const isCleanRecording = mode === 'performing' || mode === 'cta_end' || mode === 'countdown';
  liveSnapRef.current = {
    mode,
    stagePhase,
    countdownNum,
    descentCountdown,
    sceneIdx,
    typedDisplay,
    noEchoWord,
    roundTimer,
    displayDepth,
    displayScore,
    landedHit,
    script,
  };

  useEffect(() => {
    if (!isCleanRecording) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        stopPerformance(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCleanRecording]);

  const cameraDepth =
    stagePhase === 'intro' || stagePhase === 'finished'
      ? -14
      : stagePhase === 'descending'
        ? 90
        : stagePhase === 'playing'
          ? displayDepth + 90
          : displayDepth;
  const urgency =
    stagePhase === 'playing' ? Math.max(0, Math.min(1, 1 - roundTimer / 25)) : 0;

  return (
    <div class="ck-reel-layout">
      {/* Left Column: Director Script Sequencer */}
      <div class="ck-reel-controls">
        {loadedSourceNote && (
          <div class="ck-autosave-pill ck-reel-source-banner" role="status">
            <Icon name="check" size={14} /> {loadedSourceNote}
          </div>
        )}
        <div class="ck-preset-strip">
          <span class="ck-section-kicker">9:16 PROMO REEL PRESETS · TIKTOK &amp; CLUB PR</span>
          <div class="ck-preset-pills">
            {REEL_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                class="btn-quiet ck-btn-compact"
                onClick={() => {
                  stopPerformance(false);
                  trackEvent('reel_preset_select', { preset_id: p.id });
                  setScript((prev) => ({
                    ...structuredClone(p.script),
                    liveDiveCode: prev.liveDiveCode,
                    cliffhangerCutoff: prev.cliffhangerCutoff,
                  }));
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div class="ck-pixel-panel">
          <div class="ck-form-row-2">
            <div class="ck-field">
              <label for={`${uid}-rtitle`} class="ck-field-label">
                TOP HEADER LABEL
              </label>
              <input
                id={`${uid}-rtitle`}
                type="text"
                maxLength={40}
                value={script.title}
                onInput={(e) => setScript({ ...script, title: (e.currentTarget as HTMLInputElement).value })}
                class="ck-pixel-input"
              />
            </div>

            <div class="ck-field">
              <label for={`${uid}-rspeed`} class="ck-field-label">
                AUTO-TYPING CADENCE
              </label>
              <select
                id={`${uid}-rspeed`}
                value={script.typingSpeed}
                onChange={(e) => {
                  const speed = (e.currentTarget as HTMLSelectElement).value as ReelScript['typingSpeed'];
                  setScript({
                    ...script,
                    typingSpeed: speed,
                  });
                }}
                class="ck-pack-select"
              >
                <option value="fast">Snappy TikTok (52ms)</option>
                <option value="natural">Natural Human (78ms)</option>
                <option value="dramatic">Dramatic Suspense (115ms)</option>
              </select>
            </div>
          </div>

          <label class="ck-pref-row ck-pref-compact" for={`${uid}-safezone`}>
            <span class="ck-pref-copy">
              <span class="ck-pref-label">TikTok / Reels Safe-Zone Overlay</span>
              <span class="ck-pref-desc">Hides automatically during 3-2-1 screen recording</span>
            </span>
            <span class="ck-rocker">
              <input
                type="checkbox"
                id={`${uid}-safezone`}
                checked={script.showSafeZone}
                onChange={(e) => {
                  setScript({ ...script, showSafeZone: (e.currentTarget as HTMLInputElement).checked });
                }}
              />
              <span class="ck-rocker-track">
                <span class="ck-rocker-thumb">{script.showSafeZone ? 'ON' : 'OFF'}</span>
              </span>
            </span>
          </label>
        </div>

        {/* Scripted Scenes */}
        <div class="ck-scenes-list">
          {script.scenes.map((sc, sIdx) => (
            <div key={sc.id} class="ck-prompt-card">
              <div class="ck-prompt-card-top">
                <span class="ck-round-badge">SCENE {sIdx + 1}</span>
                <div class="ck-prompt-card-tools">
                  {sc.attempts.length < 3 && (
                    <button type="button" class="btn-quiet ck-btn-compact" onClick={() => addSuspenseAttempt(sIdx)}>
                      + ADD “NO ECHO” BEAT
                    </button>
                  )}
                  {script.scenes.length > 1 && (
                    <button
                      type="button"
                      class="ck-icon-btn ck-danger-icon"
                      aria-label={`Remove Scene ${sIdx + 1}`}
                      onClick={() => {
                        setScript({ ...script, scenes: script.scenes.filter((_, i) => i !== sIdx) });
                      }}
                    >
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </div>
              </div>

              <div class="ck-field">
                <label for={`${uid}-sp-${sc.id}`} class="ck-field-label">
                  ON-SCREEN PROMPT
                </label>
                <input
                  id={`${uid}-sp-${sc.id}`}
                  type="text"
                  maxLength={90}
                  value={sc.prompt}
                  onInput={(e) => updateScene(sIdx, { prompt: (e.currentTarget as HTMLInputElement).value })}
                  class="ck-pixel-input"
                />
              </div>

              {sc.attempts.map((att, aIdx) => (
                <div key={aIdx} class="ck-reel-attempt-row">
                  <label for={`${uid}-at-${sc.id}-${aIdx}`} class="visually-hidden">
                    Typed text for beat {aIdx + 1}
                  </label>
                  <input
                    id={`${uid}-at-${sc.id}-${aIdx}`}
                    type="text"
                    maxLength={48}
                    value={att.typedText}
                    onInput={(e) => {
                      const nextVal = (e.currentTarget as HTMLInputElement).value;
                      updateAttempt(sIdx, aIdx, {
                        typedText: nextVal,
                        ...(att.outcome === 'hit' ? { resolvedLabel: nextVal.toUpperCase() } : {}),
                      });
                    }}
                    placeholder="What gets typed on screen..."
                    class="ck-pixel-input"
                  />
                  <label for={`${uid}-ao-${sc.id}-${aIdx}`} class="visually-hidden">
                    Outcome for beat {aIdx + 1}
                  </label>
                  <select
                    id={`${uid}-ao-${sc.id}-${aIdx}`}
                    value={att.outcome === 'no_echo' ? 'no_echo' : att.tier || 'krillion'}
                    onChange={(e) => {
                      const val = (e.currentTarget as HTMLSelectElement).value;
                      if (val === 'no_echo') {
                        updateAttempt(sIdx, aIdx, { outcome: 'no_echo' });
                      } else {
                        updateAttempt(sIdx, aIdx, {
                          outcome: 'hit',
                          tier: val as RarityTier,
                          resolvedLabel: att.typedText.toUpperCase(),
                        });
                      }
                    }}
                    class="ck-pack-select"
                  >
                    <option value="no_echo">Shake: “no echo” (Suspense)</option>
                    {TIER_ORDER.map((t) => (
                      <option key={t} value={t}>
                        Hit: {TIER_META[t].label}
                      </option>
                    ))}
                  </select>
                  {att.outcome === 'hit' && (
                    <>
                      <label for={`${uid}-an-${sc.id}-${aIdx}`} class="visually-hidden">
                        Caption popup note
                      </label>
                      <input
                        id={`${uid}-an-${sc.id}-${aIdx}`}
                        type="text"
                        maxLength={60}
                        value={att.note || ''}
                        onInput={(e) =>
                          updateAttempt(sIdx, aIdx, { note: (e.currentTarget as HTMLInputElement).value })
                        }
                        placeholder="Popup note (e.g. Free pizza Thu 7PM!)"
                        class="ck-pixel-input"
                      />
                    </>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Finale Promo CTA Card Settings */}
        <div class="ck-pixel-panel">
          <h3 class="ck-subhead">
            <Icon name="megaphone" size={16} /> FINALE PROMO CARD
          </h3>
          <div class="ck-field">
            <label for={`${uid}-ctah`} class="ck-field-label">
              HEADLINE
            </label>
            <input
              id={`${uid}-ctah`}
              type="text"
              maxLength={60}
              value={script.ctaHeadline}
              onInput={(e) => setScript({ ...script, ctaHeadline: (e.currentTarget as HTMLInputElement).value })}
              class="ck-pixel-input"
            />
          </div>
          <div class="ck-form-row-2">
            <div class="ck-field">
              <label for={`${uid}-ctas`} class="ck-field-label">
                DETAILS / TIME &amp; ROOM
              </label>
              <input
                id={`${uid}-ctas`}
                type="text"
                maxLength={70}
                value={script.ctaSubline}
                onInput={(e) => setScript({ ...script, ctaSubline: (e.currentTarget as HTMLInputElement).value })}
                class="ck-pixel-input"
              />
            </div>
            <div class="ck-field">
              <label for={`${uid}-ctag`} class="ck-field-label">
                HANDLE / URL TAG
              </label>
              <input
                id={`${uid}-ctag`}
                type="text"
                maxLength={40}
                value={script.ctaHandle}
                onInput={(e) => setScript({ ...script, ctaHandle: (e.currentTarget as HTMLInputElement).value })}
                class="ck-pixel-input"
              />
            </div>
          </div>
          <div class="ck-form-row-2">
            <div class="ck-field">
              <label for={`${uid}-livecode`} class="ck-field-label">
                LIVE DIVE CODE (/C ENTRY)
              </label>
              <input
                id={`${uid}-livecode`}
                type="text"
                maxLength={16}
                placeholder="e.g. K7M9P2"
                value={script.liveDiveCode || ''}
                onInput={(e) => {
                  const clean = (e.currentTarget as HTMLInputElement).value
                    .replace(/[^a-zA-Z0-9_-]/g, '')
                    .toUpperCase();
                  setScript({ ...script, liveDiveCode: clean });
                }}
                class="ck-pixel-input"
              />
            </div>
            <div class="ck-field ck-field-center">
              <label class="ds-lb-remix-check">
                <input
                  type="checkbox"
                  checked={Boolean(script.cliffhangerCutoff)}
                  onChange={(e) =>
                    setScript({
                      ...script,
                      cliffhangerCutoff: (e.currentTarget as HTMLInputElement).checked,
                    })
                  }
                />
                <span>Cliffhanger cutoff (stop final word at 60%)</span>
              </label>
            </div>
          </div>
        </div>

        <div class="ck-maker-left-btns">
          <button type="button" class="btn-quiet" onClick={addScene}>
            + ADD SCENE ({script.scenes.length}/5)
          </button>
          {mode === 'idle' ? (
            <>
              <button type="button" class="btn-descend" onClick={() => startAutoPerformance()}>
                3-2-1 AUTO-PLAY (RECORD)
              </button>
              {canExportWebm && (
                <button
                  type="button"
                  class="btn-cyan"
                  disabled={exportingWebm}
                  onClick={() => startAutoPerformance({ exportWebm: true })}
                >
                  {exportingWebm ? 'RECORDING .WEBM…' : '⬇ DOWNLOAD .WEBM CLIP'}
                </button>
              )}
              <button
                type="button"
                class="btn-quiet ck-pro-probe-btn"
                aria-pressed={mp4ProbeVoted}
                onClick={() => handleMp4ProbeClick('reel_editor')}
              >
                {mp4ProbeVoted ? '✓ 1080P MP4 VOTE LOGGED' : '✨ 1080P MP4 · NO WATERMARK ($4.99)'}
              </button>
            </>
          ) : (
            <button type="button" class="btn-cyan" onClick={() => stopPerformance(true)}>
              STOP &amp; EDIT SCRIPT
            </button>
          )}
        </div>
        {exportStatus && (
          <p class="ck-copy-tip-inline" role="status">
            {exportStatus}
          </p>
        )}
        {mp4ProbeVoted && (
          <p class="ck-pro-probe-note" role="status">
            Early access vote logged! 1080p watermark-free MP4 ($4.99 one-time) is in testing — free 3-2-1 Auto-Play
            and .WEBM export stay 100% free.
          </p>
        )}
      </div>

      {/* Right Column: Live 9:16 Pixel-Ocean Recording Stage (upgrades to Clean Full-Viewport Recording Mode during play) */}
      <div class={`ck-reel-stage-wrap${isCleanRecording ? ' is-fullscreen-recording' : ''}`}>
        {isCleanRecording && (
          <div class={`ck-reel-fs-controls${mode === 'performing' ? ' is-performing' : ''}`}>
            {mode === 'cta_end' && (
              <button type="button" class="btn-descend ck-btn-compact" onClick={() => startAutoPerformance()}>
                REPLAY 3-2-1
              </button>
            )}
            <button
              type="button"
              class="btn-quiet ck-btn-compact ck-reel-fs-exit"
              onClick={() => stopPerformance(true)}
            >
              EXIT RECORDING (ESC) ×
            </button>
          </div>
        )}
        <div
          ref={stageRef}
          class="ck-reel-stage-pixel ds-root ds-root-reel"
          data-phase={stagePhase}
          aria-label="9:16 Vertical Promo Reel Stage"
        >
          <OceanDiveCanvas
            phase={stagePhase}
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
            compact
            localScanlines
          />

          {/* Prep Screen-Record Countdown Over Surface */}
          {mode === 'countdown' && (
            <div class="ck-reel-countdown" role="status" aria-live="polite">
              <span>{countdownNum}</span>
              <p>START PHONE SCREEN-RECORD NOW…</p>
            </div>
          )}

          {/* Top Notched HUD Pods (Visible During Active Dive Stages) */}
          {mode !== 'countdown' && stagePhase !== 'finished' && (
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
                  {script.scenes.map((sc, i) => (
                    <i
                      key={sc.id || i}
                      class={
                        i < sceneIdx || (i === sceneIdx && stagePhase === 'landed')
                          ? 'done'
                          : i === sceneIdx
                            ? 'cur'
                            : ''
                      }
                    />
                  ))}
                </div>
                <span class="ck-reel-tag">{script.title}</span>
                <span class="ck-reel-zone" style={{ color: milestone.accent }}>
                  {milestone.zone.replace('THE ', '')}
                </span>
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

          {/* Surface-to-Reef Plunge Transition */}
          {stagePhase === 'descending' && activeScene && (
            <>
              <div class="ds-card ds-px ds-card-in">
                <div class="rnd">
                  PROMPT 1 OF {script.scenes.length}
                </div>
                <div class="prompt">{activeScene.prompt}</div>
                <div class="hint">▼ rarer answers sink deeper ▼</div>
              </div>
              <div class="ds-preview-pill" role="status" aria-live="polite">
                descending · dive in{' '}
                <b key={descentCountdown ?? 0} class="ds-countdown-num">
                  {descentCountdown ?? 1}
                </b>
              </div>
            </>
          )}

          {/* Active Prompt Card + Bottom Auto-Typing Sonar Dock */}
          {mode !== 'countdown' && stagePhase === 'playing' && activeScene && (
            <>
              <div key={`${cardInKey}-${activeScene.id}`} class="ds-card ds-px ds-card-in">
                <div class="rnd">
                  PROMPT {sceneIdx + 1} OF {script.scenes.length}
                </div>
                <div class="prompt">{activeScene.prompt}</div>
                <div class="hint">▼ rarer answers sink deeper ▼</div>
              </div>

              <div class={`ds-dock ${roundTimer <= 5 ? 'hot' : ''}`}>
                {noEchoWord && (
                  <div class="ds-reject" role="status" aria-live="polite">
                    “{noEchoWord}”: no echo. try deeper
                  </div>
                )}

                <div ref={dockInnerRef} class="ds-dock-inner">
                  <div class="ds-sonar-wrap" aria-hidden="true">
                    <div class="ds-sonar-scope">
                      <div class="ds-sweep" />
                      <div class={`ds-time-digits ${roundTimer <= 5 ? 'hot' : ''}`}>{roundTimer}</div>
                    </div>
                  </div>

                  <div class="ds-input-col">
                    <div class="ck-reel-input-box">
                      <span>{typedDisplay || (mode === 'idle' ? activeScene.attempts[0]?.typedText : '')}</span>
                      <span class="ck-caret" aria-hidden="true" />
                    </div>
                    <div class="ds-fuse" aria-hidden="true">
                      <div class="ds-fuse-fill" style={{ transform: `scaleX(${roundTimer / 25})` }} />
                    </div>
                  </div>

                  <span class={`ds-dive-btn ck-reel-dive-btn ${diveBtnPressed ? 'is-pressing' : ''}`}>
                    DIVE
                  </span>
                </div>
              </div>
            </>
          )}

          {/* Exiting Prompt Card Dissolve During Plunge Launch */}
          {stagePhase === 'plunging' && exitingPrompt && (
            <div class="ds-card ds-px ds-card-gone" aria-hidden="true">
              <div class="rnd">
                PROMPT {exitingPrompt.roundNum} OF {exitingPrompt.totalRounds}
              </div>
              <div class="prompt">{exitingPrompt.prompt}</div>
              <div class="hint">▼ rarer answers sink deeper ▼</div>
            </div>
          )}

          {/* Floating Open-Ocean Landed Reveal */}
          {stagePhase === 'landed' && landedHit && (
            <div
              class="ds-landed"
              style={{
                '--tc': TIER_META[landedHit.tier].color,
              }}
            >
              <div class="ds-landed-core">
                <div class="ds-landed-icon">
                  <TierSprite
                    tier={landedHit.tier}
                    gold={landedHit.tier === 'krillion'}
                    size={62}
                    glow
                  />
                </div>
                <div class="tname">{TIER_META[landedHit.tier].label}</div>
                <div class="tans">“{landedHit.label}”</div>
                <div class="tpts">
                  <b>+{landedHit.points} PTS</b> · sink {landedHit.meters.toLocaleString()}m
                </div>
                <div class="tsub">{TIER_META[landedHit.tier].tagline}</div>
                {landedHit.note && (
                  <div class="ds-note-card">
                    <span class="ds-note-label">CREATOR NOTE</span>
                    <p>{landedHit.note}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Finale Promo CTA Card Over Ocean Surface */}
          {mode === 'cta_end' && (
            <div class="ck-reel-finale-wrap">
              <div class="ck-reel-finale-card ds-px">
                {completedHits.length > 0 && (
                  <div class="ds-done-tiles ck-reel-finale-tiles" aria-label="Reel rarity strip">
                    {completedHits.map((t, i) => (
                      <span key={i} class="ds-done-tile" title={TIER_META[t].label}>
                        {TIER_META[t].emoji}
                      </span>
                    ))}
                  </div>
                )}
                <div class="ck-reel-finale-stats">
                  {displayDepth.toLocaleString()}m · <strong>{displayScore} PTS</strong> ·{' '}
                  {milestone.zone.replace('THE ', '')}
                </div>
                <div class="tname" style={{ color: milestone.accent }}>
                  {script.cliffhangerCutoff
                    ? 'THINK YOU KNOW IT?'
                    : hasKrillionPull
                      ? 'ONE IN A KRILLION'
                      : milestone.zone}
                </div>
                <h3>{script.ctaHeadline}</h3>
                <p>{script.ctaSubline}</p>
                {script.liveDiveCode ? (
                  <div class="ck-reel-live-code">
                    <span>CUSTOMKRILLION.COM/C</span>
                    <strong>CODE: {script.liveDiveCode}</strong>
                  </div>
                ) : (
                  <span class="ck-reel-handle">{script.ctaHandle}</span>
                )}
              </div>
            </div>
          )}

          <span class="ck-reel-watermark" style={{ opacity: script.watermarkOpacity }}>
            {script.liveDiveCode ? `customkrillion.com/c · ${script.liveDiveCode}` : 'customkrillion.com'}
          </span>

          {!isCleanRecording && script.showSafeZone && (
            <div class="ck-safezone-overlay" aria-hidden="true">
              <div class="ck-safezone-right">TikTok Icons Zone</div>
              <div class="ck-safezone-bottom">Caption &amp; Sound Bar Safe Zone</div>
            </div>
          )}
        </div>

        {/* Recording Controls Directly Below Stage */}
        {!isCleanRecording && (
          <div class="ck-reel-stage-actions">
            <button type="button" class="btn-descend ck-btn-compact" onClick={() => startAutoPerformance()}>
              3-2-1 AUTO-PLAY (RECORD)
            </button>
            {canExportWebm && (
              <button
                type="button"
                class="btn-cyan ck-btn-compact"
                disabled={exportingWebm}
                onClick={() => startAutoPerformance({ exportWebm: true })}
              >
                ⬇ .WEBM
              </button>
            )}
            <button
              type="button"
              class="btn-quiet ck-btn-compact ck-pro-probe-btn"
              aria-pressed={mp4ProbeVoted}
              onClick={() => handleMp4ProbeClick('reel_stage')}
            >
              {mp4ProbeVoted ? '✓ MP4 VOTED' : '✨ 1080P MP4 ($4.99)'}
            </button>
          </div>
        )}

        {!isCleanRecording && mp4ProbeVoted && (
          <p class="ck-pro-probe-note" role="status">
            Early access vote logged! 1080p watermark-free MP4 ($4.99 one-time) is in testing — free 3-2-1 Auto-Play
            and .WEBM export stay 100% free.
          </p>
        )}

        {!isCleanRecording && (
          <p class="ck-reel-tip">
            Tip: Tap <strong>3-2-1 Auto-Play</strong> for clean full-screen 9:16 recording, or export a direct{' '}
            <code>.webm</code> clip on desktop.
          </p>
        )}
      </div>
    </div>
  );
}
