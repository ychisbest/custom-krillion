import { abyssalAudio } from './audio.ts';
import { TIER_META, TIER_ORDER, computeMetersForTier, type RarityTier } from './types.ts';
import {
  createInitialPlungeMotion,
  type LivePlungeMotion,
  type PlungeTierLine,
  type StageBurst,
} from '../components/OceanDiveCanvas.tsx';

export const TIER_PLUNGE_DURATION_MS: Record<RarityTier, number> = {
  plankton: 2000,
  too_clever: 2100,
  schooler: 2200,
  rare: 2600,
  deep_cut: 3000,
  krillion: 3400,
};

export interface DescentTheaterOptions {
  plungeMotionRef: { current: LivePlungeMotion };
  scheduleTimeout: (fn: () => void, ms: number) => number;
  setMainRaf: (id: number | null) => void;
  durationMs?: number;
  startCameraDepth?: number;
  endCameraDepth?: number;
  onCountdown?: (n: 3 | 2 | 1 | null) => void;
  onZap?: () => void;
  onComplete: () => void;
}

/**
 * Smooth surface-to-reef underwater plunge countdown (3 -> 2 -> 1) shared by DivePlayer and ReelStudio.
 */
export function runDescentTheater(opts: DescentTheaterOptions): void {
  const {
    plungeMotionRef,
    scheduleTimeout,
    setMainRaf,
    durationMs = 1500,
    startCameraDepth = -42,
    endCameraDepth = 90,
    onCountdown,
    onZap,
    onComplete,
  } = opts;

  plungeMotionRef.current.cameraDepth = startCameraDepth;
  onCountdown?.(3);

  scheduleTimeout(() => onCountdown?.(2), Math.round(durationMs * 0.32));
  scheduleTimeout(() => {
    onCountdown?.(1);
    onZap?.();
  }, Math.round(durationMs * 0.61));

  const t0 = performance.now();
  const stepDescent = (now: number) => {
    const p = Math.min(1, (now - t0) / durationMs);
    const eased = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
    plungeMotionRef.current.cameraDepth = startCameraDepth + (endCameraDepth - startCameraDepth) * eased;
    if (p < 1) {
      setMainRaf(window.requestAnimationFrame(stepDescent));
    } else {
      setMainRaf(null);
      plungeMotionRef.current.cameraDepth = null;
      onCountdown?.(null);
      onComplete();
    }
  };
  setMainRaf(window.requestAnimationFrame(stepDescent));
}

export interface PlungeTheaterOptions {
  tier: RarityTier;
  labelText: string;
  startDepth: number;
  targetDepth: number;
  startScore: number;
  points: number;
  totalRoundsForScale: number;
  plungeMotionRef: { current: LivePlungeMotion };
  scheduleTimeout: (fn: () => void, ms: number) => number;
  setMainRaf: (id: number | null) => void;
  setAuxRaf: (id: number | null) => void;
  onDepth: (meters: number) => void;
  onScore: (score: number) => void;
  onDepthCrank: () => void;
  onScoreSlam: () => void;
  onBurst: (kind: StageBurst['kind'], color?: string) => void;
  onFlash: (color: string, durationMs?: number) => void;
  onShake: () => void;
  onSwarm: (count: number) => void;
  onMascotAnim: (anim: '' | 'celebrate' | 'faint' | 'sad' | 'roll') => void;
  onMascotGilding: (g: boolean) => void;
  onGoldActive: (g: boolean) => void;
  onLanded: () => void;
}

/**
 * 60fps plunge camera, chip wobble, world-space tier lines, per-tier VFX/SFX, and krillion odometer crank.
 */
export function runPlungeTheater(opts: PlungeTheaterOptions): void {
  const {
    tier,
    labelText,
    startDepth,
    targetDepth,
    startScore,
    points,
    totalRoundsForScale,
    plungeMotionRef,
    scheduleTimeout,
    setMainRaf,
    setAuxRaf,
    onDepth,
    onScore,
    onDepthCrank,
    onScoreSlam,
    onBurst,
    onFlash,
    onShake,
    onSwarm,
    onMascotAnim,
    onMascotGilding,
    onGoldActive,
    onLanded,
  } = opts;

  const meters = Math.max(0, targetDepth - startDepth);
  const now0 = performance.now();
  const chipStartDepth = startDepth + Math.min(20, Math.max(8, meters * 0.04));
  const lookAheadMax = Math.min(115, Math.max(54, meters * 0.24));

  const tierLines: PlungeTierLine[] = TIER_ORDER.map((t, idx) => ({
    tier: t,
    depthMeters: startDepth + computeMetersForTier(t, totalRoundsForScale),
    label: TIER_META[t].label,
    points: TIER_META[t].points,
    color: TIER_META[t].color,
    passed: false,
    landedHidden: false,
    revealAtMs: now0 + idx * 85,
  }));

  const targetTierIdx = TIER_ORDER.indexOf(tier);
  const duration = TIER_PLUNGE_DURATION_MS[tier];

  const motion = createInitialPlungeMotion();
  motion.active = true;
  motion.chipVisible = true;
  motion.chipText = labelText.toUpperCase();
  motion.chipDepth = chipStartDepth;
  motion.cameraDepth = chipStartDepth + lookAheadMax;
  motion.youDepth = chipStartDepth;
  motion.tier = tier;
  motion.visualTier = null; // Starts neutral cyan until first tier line is crossed
  motion.tierLines = tierLines;
  motion.startedAtMs = now0;
  plungeMotionRef.current = motion;

  onGoldActive(false);
  onMascotGilding(false);
  onMascotAnim('');
  abyssalAudio.playSink(duration);

  let goldIgnited = false;
  const igniteGoldFrenzy = () => {
    if (goldIgnited || !plungeMotionRef.current.active) return;
    goldIgnited = true;
    plungeMotionRef.current.goldFrenzy = true;
    onGoldActive(true);
    onMascotGilding(true);
    onFlash('rgba(255, 209, 102, 0.44)', 460);
    abyssalAudio.playGoldIgnite();
  };

  if (tier === 'too_clever') {
    scheduleTimeout(() => {
      onFlash('rgba(255, 159, 67, 0.36)', 210);
      onShake();
      onSwarm(12);
    }, 260);
    scheduleTimeout(() => {
      onFlash('rgba(255, 159, 67, 0.3)', 210);
    }, 620);
    scheduleTimeout(() => {
      onFlash('rgba(255, 159, 67, 0.28)', 210);
      onShake();
    }, 980);
  }

  let rareMidFlashed = false;
  const holdBackKrillMeters = tier === 'krillion' ? Math.min(240, Math.round(meters * 0.14)) : 0;
  const hasDramaticBreak = tier === 'rare' || tier === 'deep_cut' || tier === 'krillion';
  let startClockMs = now0;
  let hitStopDone = false;
  let hitStopUntil = 0;
  let lastHudDepth = startDepth;

  const stepPlunge = (now: number) => {
    if (hitStopUntil > 0 && now < hitStopUntil) {
      setMainRaf(window.requestAnimationFrame(stepPlunge));
      return;
    }
    if (hitStopUntil > 0 && now >= hitStopUntil) {
      startClockMs += 70;
      hitStopUntil = 0;
    }

    const p = Math.min(1, (now - startClockMs) / duration);
    if (hasDramaticBreak && !hitStopDone && p >= 0.86 && p < 0.99) {
      hitStopDone = true;
      hitStopUntil = now + 70;
      onBurst('tierline', TIER_META[tier].color);
      setMainRaf(window.requestAnimationFrame(stepPlunge));
      return;
    }

    let eased =
      tier === 'plankton'
        ? -(Math.cos(Math.PI * p) - 1) / 2
        : p < 0.5
          ? 4 * p * p * p
          : 1 - Math.pow(-2 * p + 2, 3) / 2;

    if (hasDramaticBreak && p > 0.74 && p < 0.9) {
      // Dramatic 240ms near-miss deceleration hover right before breaching the final line
      const subT = (p - 0.74) / 0.16;
      eased = eased - 0.045 * Math.sin(subT * Math.PI);
    }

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
        onFlash('rgba(255, 82, 82, 0.34)', 360);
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

    for (let idx = 0; idx <= targetTierIdx; idx++) {
      const line = tierLines[idx];
      if (!line.passed && chipDepth >= line.depthMeters - 4) {
        line.passed = true;
        motion.visualTier = line.tier;
        onScore(startScore + line.points);
        abyssalAudio.playTierLine(idx);
        onBurst('tierline', line.color);
        if (tier === 'krillion' && line.tier === 'deep_cut') {
          igniteGoldFrenzy();
        }
      }
    }

    const shownDepthCap = targetDepth - holdBackKrillMeters;
    const nextHudDepth = Math.min(shownDepthCap, Math.round(chipDepth));
    if (Math.abs(nextHudDepth - lastHudDepth) >= 3) {
      lastHudDepth = nextHudDepth;
      onDepth(nextHudDepth);
    }

    if (p < 1) {
      setMainRaf(window.requestAnimationFrame(stepPlunge));
    } else {
      setMainRaf(null);
      if (tierLines[targetTierIdx]) {
        tierLines[targetTierIdx].passed = true;
      }
      motion.chipDepth = targetDepth;
      motion.cameraDepth = targetDepth;
      motion.youDepth = targetDepth;
      motion.chipVisible = false;
      motion.active = false;

      scheduleTimeout(() => {
        for (const l of motion.tierLines) {
          l.landedHidden = true;
        }
      }, 120);

      abyssalAudio.playHit(tier);
      onBurst(tier === 'krillion' ? 'gold' : tier === 'rare' ? 'ink' : 'land', TIER_META[tier].color);

      if (tier === 'plankton') {
        onMascotAnim('sad');
        onDepth(targetDepth);
      } else if (tier === 'too_clever') {
        onMascotAnim('faint');
        onShake();
        onDepth(targetDepth);
      } else if (tier === 'rare') {
        onMascotAnim('');
        onShake();
        onFlash('rgba(255, 82, 82, 0.44)', 450);
        onDepth(targetDepth);
      } else if (tier === 'deep_cut') {
        onMascotAnim('');
        onDepth(targetDepth);
        const spotStart = performance.now();
        const stepSpot = (tNow: number) => {
          const elapsedSpot = tNow - spotStart;
          if (elapsedSpot < 360) {
            const sp = elapsedSpot / 360;
            motion.spotlightRadius = 68 + 148 * sp;
            motion.spotlightAlpha = 1;
            setAuxRaf(window.requestAnimationFrame(stepSpot));
          } else if (elapsedSpot < 1380) {
            motion.spotlightRadius = 216;
            motion.spotlightAlpha = 1;
            setAuxRaf(window.requestAnimationFrame(stepSpot));
          } else if (elapsedSpot < 2050) {
            const fp = (elapsedSpot - 1380) / 670;
            motion.spotlightRadius = 216;
            motion.spotlightAlpha = Math.max(0, 1 - fp);
            setAuxRaf(window.requestAnimationFrame(stepSpot));
          } else {
            motion.spotlightAlpha = 0;
            setAuxRaf(null);
          }
        };
        setAuxRaf(window.requestAnimationFrame(stepSpot));
      } else if (tier === 'krillion') {
        onShake();
        onFlash('rgba(255, 209, 102, 0.56)', 580);
        onMascotAnim('celebrate');
        onMascotGilding(true);
        onScoreSlam();

        const crankFrom = lastHudDepth;
        const crankSteps = 8;
        for (let stepIdx = 1; stepIdx <= crankSteps; stepIdx++) {
          scheduleTimeout(() => {
            const val = Math.round(crankFrom + ((targetDepth - crankFrom) * stepIdx) / crankSteps);
            onDepth(val);
            onDepthCrank();
            abyssalAudio.playCrankTick();
          }, stepIdx * 88);
        }
        scheduleTimeout(() => onMascotGilding(false), 1800);
      } else {
        onMascotAnim('');
        onDepth(targetDepth);
      }

      onScore(startScore + points);
      if (tier === 'schooler' || tier === 'rare' || tier === 'deep_cut') {
        onScoreSlam();
      }
      onLanded();
    }
  };

  setMainRaf(window.requestAnimationFrame(stepPlunge));
}
