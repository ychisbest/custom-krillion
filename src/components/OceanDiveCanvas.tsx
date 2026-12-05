import { useEffect, useRef, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { TIER_META, TIER_ORDER, type RarityTier } from '../lib/types.ts';
import { TierSprite } from './PixelSprites.tsx';

export type DiveStagePhase = 'intro' | 'descending' | 'playing' | 'plunging' | 'landed' | 'finished';

export interface StageBurst {
  seq: number;
  kind: 'type' | 'submit' | 'reject' | 'tierline' | 'land' | 'ink' | 'gold' | 'poke';
  color?: string;
}

export interface PlungeTierLine {
  tier: RarityTier;
  depthMeters: number;
  label: string;
  points: number;
  color: string;
  passed: boolean;
  landedHidden: boolean;
  revealAtMs: number;
}

export interface LivePlungeMotion {
  active: boolean;
  chipVisible: boolean;
  chipText: string;
  chipDepth: number;
  chipXOff: number;
  chipRot: number;
  cameraDepth: number | null;
  youDepth: number | null;
  tier: RarityTier | null;
  visualTier: RarityTier | null;
  progress: number;
  goldFrenzy: boolean;
  spotlightAlpha: number;
  spotlightRadius: number;
  tierLines: PlungeTierLine[];
  startedAtMs: number;
}

export function createInitialPlungeMotion(): LivePlungeMotion {
  return {
    active: false,
    chipVisible: false,
    chipText: '',
    chipDepth: 0,
    chipXOff: 0,
    chipRot: 0,
    cameraDepth: null,
    youDepth: null,
    tier: null,
    visualTier: null,
    progress: 0,
    goldFrenzy: false,
    spotlightAlpha: 0,
    spotlightRadius: 72,
    tierLines: [],
    startedAtMs: 0,
  };
}

export interface FlashEvent {
  seq: number;
  color: string;
  durationMs?: number;
}

export interface SwarmEvent {
  seq: number;
  count?: number;
}

interface OceanDiveCanvasProps {
  phase: DiveStagePhase;
  cameraDepth: number; // actual meters (0..10900) or negative (-42..-14 in surface/intro)
  currentDepth: number; // player's current landed depth in meters
  urgency: number; // 0..1
  lowPower: boolean;
  mascotGold: boolean;
  mascotAnim: '' | 'celebrate' | 'faint' | 'sad' | 'roll';
  mascotGilding?: boolean;
  burst: StageBurst;
  plungeMotionRef?: { current: LivePlungeMotion };
  flashEvent?: FlashEvent;
  swarmEvent?: SwarmEvent;
  zapSeq?: number;
  compact?: boolean;
  localScanlines?: boolean;
}

const DEPTH_STOPS: Array<[number, [number, number, number]]> = [
  [0, [29, 85, 128]],     // #1d5580
  [180, [18, 58, 94]],    // #123a5e
  [450, [11, 21, 38]],    // #0b1526
  [1100, [8, 16, 32]],    // #081020
  [2400, [5, 10, 20]],    // #050a14
  [4800, [3, 7, 15]],     // #03070f
  [8500, [2, 5, 11]],     // #02050b
];

const AMBIENT_FACTS: Array<{ meters: number; text: string; side: 'L' | 'R'; major?: boolean }> = [
  { meters: 60, text: 'light begins to fade', side: 'L' },
  { meters: 200, text: 'most sunlight stops here', side: 'R' },
  { meters: 332, text: 'deepest scuba dive ever — 332m', side: 'R' },
  { meters: 460, text: 'sperm whales hunt below here', side: 'L' },
  { meters: 680, text: 'pressure: 67x the surface', side: 'L' },
  { meters: 1000, text: 'THE MIDNIGHT ZONE', side: 'L', major: true },
  { meters: 1240, text: 'anglerfish territory', side: 'R' },
  { meters: 2200, text: 'sperm whales duel giant squid here', side: 'L' },
  { meters: 2800, text: 'the water is 2°C and utterly black', side: 'R' },
  { meters: 3200, text: 'THE ABYSSAL ZONE', side: 'L', major: true },
  { meters: 3800, text: 'the Titanic rests here — 3,800m', side: 'R' },
  { meters: 5200, text: 'deeper than most submarines survive', side: 'L' },
  { meters: 6000, text: 'THE HADAL ZONE', side: 'R', major: true },
  { meters: 8400, text: 'named for Hades. fitting.', side: 'L' },
  { meters: 10900, text: 'Challenger Deep — trench floor', side: 'R', major: true },
];

// Scale canvas world depth smoothly: 0..400m at crisp 1.55px/m for classic ruler density,
// and deep ocean compressed smoothly above 400m so 10,900m Challenger Deep arrives around 6,400 visual units.
function toWorldUnits(meters: number): number {
  if (meters <= 400) return meters;
  return 400 + (meters - 400) * 0.52;
}

function fromWorldUnits(units: number): number {
  if (units <= 400) return units;
  return 400 + (units - 400) / 0.52;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getOceanColor(meters: number): string {
  const m = Math.max(0, meters);
  for (let i = 0; i < DEPTH_STOPS.length - 1; i++) {
    const [m0, c0] = DEPTH_STOPS[i];
    const [m1, c1] = DEPTH_STOPS[i + 1];
    if (m <= m1) {
      const t = (m - m0) / (m1 - m0);
      return `rgb(${Math.round(lerp(c0[0], c1[0], t))},${Math.round(lerp(c0[1], c1[1], t))},${Math.round(lerp(c0[2], c1[2], t))})`;
    }
  }
  const last = DEPTH_STOPS[DEPTH_STOPS.length - 1][1];
  return `rgb(${last[0]},${last[1]},${last[2]})`;
}

function getTargetMascotPos(
  phase: DiveStagePhase,
  w: number,
  h: number,
  surfaceY: number,
  chipX: number,
  chipY: number,
  chipVisible: boolean,
  mascotGold: boolean,
  mascotAnim: '' | 'celebrate' | 'faint' | 'sad' | 'roll'
): { x: number; y: number; rot: number } {
  const isMobile = w < 640;
  switch (phase) {
    case 'intro':
      return isMobile
        ? { x: w * 0.78, y: h - 94, rot: -8 }
        : { x: w * 0.72, y: surfaceY + 74, rot: -4 };
    case 'descending':
      return { x: w * (isMobile ? 0.2 : 0.22), y: h * (isMobile ? 0.56 : 0.54), rot: 14 };
    case 'playing':
      return isMobile
        ? { x: Math.max(40, w * 0.14), y: h < 520 ? Math.max(h * 0.6, h - 102) : h - 134, rot: -4 }
        : { x: Math.max(54, w * 0.16), y: h - 168, rot: -4 };
    case 'plunging':
      if (chipVisible) {
        return {
          x: Math.min(chipX + (isMobile ? 76 : 112), w - (isMobile ? 42 : 56)),
          y: Math.max(76, Math.min(h - 86, chipY - 14)),
          rot: 24,
        };
      }
      return isMobile
        ? { x: Math.min(w * 0.78, w - 46), y: h * 0.44, rot: 22 }
        : { x: Math.min(w * 0.7, w - 58), y: h * 0.44, rot: 22 };
    case 'landed':
      if (mascotGold && mascotAnim === 'celebrate') {
        return isMobile
          ? { x: w * 0.82, y: h - 134, rot: -10 }
          : { x: Math.min(w - 64, w * 0.76), y: Math.max(118, h * 0.30), rot: -10 };
      }
      return isMobile
        ? { x: Math.max(44, w * 0.15), y: h - 134, rot: -8 }
        : { x: w * 0.16, y: h * 0.32, rot: -8 };
    case 'finished':
      return isMobile
        ? { x: w - 42, y: 76, rot: -6 }
        : { x: w * 0.82, y: Math.max(88, h * 0.16), rot: -6 };
  }
}

export default function OceanDiveCanvas({
  phase,
  cameraDepth,
  currentDepth,
  urgency,
  lowPower,
  mascotGold,
  mascotAnim,
  mascotGilding = false,
  burst,
  plungeMotionRef,
  flashEvent,
  swarmEvent,
  zapSeq = 0,
  compact = false,
  localScanlines = false,
}: OceanDiveCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const seaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const foreCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mascotRef = useRef<HTMLButtonElement | null>(null);
  const chipRef = useRef<HTMLDivElement | null>(null);
  const dimRef = useRef<HTMLDivElement | null>(null);
  const tierRefs = useRef<Array<HTMLDivElement | null>>([]);
  const tierTagTextRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const ambRefs = useRef<Array<HTMLDivElement | null>>([]);
  const renderOnceRef = useRef<((now: number) => void) | null>(null);

  const [blubKey, setBlubKey] = useState(0);
  const [pokeRoll, setPokeRoll] = useState(false);

  const stateRef = useRef({
    phase,
    targetUnits: toWorldUnits(cameraDepth),
    smoothUnits: toWorldUnits(cameraDepth),
    currentDepth,
    lowPower,
    mascotGold,
    mascotAnim,
    reducedMotion: false,
    w: 960,
    h: 720,
    pxPerUnit: 1.55,
    mascotX: 600,
    mascotY: 320,
    mascotRot: 0,
    lastChipX: 480,
    lastChipY: 340,
    lastChipText: '',
    emitAccum: 0,
    plungeMotionRef,
    snowBg: [] as Array<{ x: number; y: number; r: number; a: number; par: number; ph: number }>,
    snowFg: [] as Array<{ x: number; y: number; r: number; a: number; par: number; ph: number }>,
    fish: [] as Array<{ x: number; depthOff: number; sp: number; s: number; ph: number }>,
    swarmFish: [] as Array<{ x: number; y: number; vx: number; s: number; color: string; life: number }>,
    krillOrbit: [] as Array<{
      ang: number;
      rad: number;
      spd: number;
      phase: number;
      exploded: boolean;
      x: number;
      y: number;
      vx: number;
      vy: number;
      life: number;
    }>,
    bubbles: [] as Array<{ x: number; y: number; vy: number; r: number; life: number; wob: number; tint?: string }>,
    sparks: [] as Array<{ x: number; y: number; vx: number; vy: number; r: number; life: number; t: number; color: string }>,
    inkClouds: [] as Array<{ x: number; y: number; vx: number; vy: number; r: number; life: number; t: number }>,
  });

  stateRef.current.phase = phase;
  stateRef.current.targetUnits = toWorldUnits(cameraDepth);
  stateRef.current.currentDepth = currentDepth;
  stateRef.current.lowPower = lowPower;
  stateRef.current.mascotGold = mascotGold;
  stateRef.current.mascotAnim = mascotAnim;
  stateRef.current.plungeMotionRef = plungeMotionRef;

  // Handle burst triggers (bubbles, sparks, ink, orbiting krill explosion)
  useEffect(() => {
    if (!burst.seq) return;
    const s = stateRef.current;
    if (s.reducedMotion && burst.kind !== 'submit') return;

    const useChipCoords =
      burst.kind === 'tierline' ||
      burst.kind === 'land' ||
      burst.kind === 'ink' ||
      burst.kind === 'gold';
    const cx = useChipCoords ? s.lastChipX || s.w * 0.5 : s.w * 0.5;
    const cy = useChipCoords ? s.lastChipY || s.h * 0.52 : s.h * 0.5;

    const addBubble = (x: number, y: number, count: number) => {
      for (let i = 0; i < count && s.bubbles.length < 90; i++) {
        s.bubbles.push({
          x: x + (Math.random() - 0.5) * 28,
          y: y + (Math.random() - 0.5) * 14,
          vy: 38 + Math.random() * 52,
          r: 1.4 + Math.random() * 2.6,
          life: 2.6,
          wob: Math.random() * 9,
        });
      }
    };
    const addSparks = (x: number, y: number, color: string, count: number, spread = 125) => {
      for (let i = 0; i < count && s.sparks.length < 220; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 34 + Math.random() * spread;
        s.sparks.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: 2 + Math.random() * 3.2,
          life: 0.6 + Math.random() * 0.72,
          t: 0,
          color,
        });
      }
    };

    if (burst.kind === 'type') {
      addBubble(s.w * 0.5 + (Math.random() - 0.5) * 140, s.h - 72, 1);
    } else if (burst.kind === 'submit') {
      addBubble(s.w * 0.5, s.h - 70, 9);
      addSparks(s.w * 0.5, s.h * 0.34, '#4de3ff', 12, 130);
    } else if (burst.kind === 'reject') {
      addBubble(s.w * 0.5 - 38, s.h - 105, 3);
      addBubble(s.w * 0.5 + 38, s.h - 105, 3);
    } else if (burst.kind === 'tierline') {
      addSparks(cx, cy, burst.color || '#4de3ff', 10, 105);
    } else if (burst.kind === 'land') {
      addSparks(cx, cy, burst.color || '#4de3ff', 24, 155);
    } else if (burst.kind === 'gold') {
      addSparks(cx, cy, '#ffd166', 32, 190);
      addSparks(cx, cy, '#ff5d8f', 10, 135);
      addSparks(s.mascotX, s.mascotY, '#ffe9a8', 16, 120);
      for (const k of s.krillOrbit) {
        if (!k.exploded) {
          k.exploded = true;
          const ang = k.ang + (Math.random() - 0.5) * 0.35;
          const spd = 160 + Math.random() * 140;
          k.vx = Math.cos(ang) * spd;
          k.vy = Math.sin(ang) * spd - 20;
          k.life = 1.25;
        }
      }
    } else if (burst.kind === 'ink') {
      for (let i = 0; i < 14 && s.inkClouds.length < 36; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 16 + Math.random() * 64;
        s.inkClouds.push({
          x: cx,
          y: cy,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: 16 + Math.random() * 34,
          life: 1.35 + Math.random() * 0.85,
          t: 0,
        });
      }
    } else if (burst.kind === 'poke') {
      addBubble(s.mascotX + 8, s.mascotY - 12, 6);
      addSparks(s.mascotX, s.mascotY, mascotGold ? '#ffd166' : '#ff5d8f', 10, 95);
    }
  }, [burst.seq]);

  // Spawn horizontal pixel fish swarm (used by `too_clever` plunge theater)
  useEffect(() => {
    if (!swarmEvent?.seq) return;
    const s = stateRef.current;
    if (s.reducedMotion || s.lowPower) return;
    const count = swarmEvent.count ?? 12;
    const palette = ['#2a5c84', '#3876a3', '#ffb469', '#214769'];
    for (let i = 0; i < count && s.swarmFish.length < 28; i++) {
      const fromLeft = i % 2 === 0;
      s.swarmFish.push({
        x: fromLeft ? -28 - Math.random() * 110 : s.w + 28 + Math.random() * 110,
        y: s.h * (0.18 + Math.random() * 0.62),
        vx: (fromLeft ? 1 : -1) * (195 + Math.random() * 155),
        s: 9 + Math.round(Math.random() * 6),
        color: palette[i % palette.length],
        life: 2.6,
      });
    }
  }, [swarmEvent?.seq]);

  // Trigger a clean single-frame repaint in low-power / reduced-motion mode without tearing down RAF or ResizeObserver
  useEffect(() => {
    if (lowPower || stateRef.current.reducedMotion) {
      const fid = window.requestAnimationFrame((now) => {
        renderOnceRef.current?.(now);
      });
      return () => window.cancelAnimationFrame(fid);
    }
  }, [phase, cameraDepth, currentDepth, lowPower, mascotGold, mascotAnim]);

  useEffect(() => {
    const host = hostRef.current;
    const sea = seaCanvasRef.current;
    const fore = foreCanvasRef.current;
    if (!host || !sea || !fore) return;
    const seaCtx = sea.getContext('2d');
    const foreCtx = fore.getContext('2d');
    if (!seaCtx || !foreCtx) return;

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    stateRef.current.reducedMotion = mq.matches;
    const onMq = () => {
      stateRef.current.reducedMotion = mq.matches;
      renderOnceRef.current?.(performance.now());
    };
    mq.addEventListener('change', onMq);

    const initParticles = (w: number, h: number) => {
      const s = stateRef.current;
      const bgCount = s.reducedMotion ? 0 : s.lowPower ? 24 : 58;
      const fgCount = s.reducedMotion ? 0 : s.lowPower ? 10 : 22;
      s.snowBg = Array.from({ length: bgCount }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 1 + Math.random() * 1.4,
        a: 0.14 + Math.random() * 0.24,
        par: 0.35 + Math.random() * 0.45,
        ph: Math.random() * 9,
      }));
      s.snowFg = Array.from({ length: fgCount }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 1.4 + Math.random() * 1.8,
        a: 0.18 + Math.random() * 0.28,
        par: 1.1 + Math.random() * 0.4,
        ph: Math.random() * 9,
      }));
      if (s.fish.length === 0) {
        s.fish = [
          { x: w * 0.18, depthOff: 80, sp: 18, s: 10, ph: 0.4 },
          { x: w * 0.45, depthOff: 105, sp: -22, s: 12, ph: 1.9 },
          { x: w * 0.72, depthOff: 135, sp: 15, s: 9, ph: 3.1 },
          { x: w * 0.56, depthOff: 225, sp: -19, s: 13, ph: 4.5 },
        ];
      }
    };

    const resize = () => {
      const w = host.clientWidth || 960;
      const h = host.clientHeight || 680;
      const dpr = Math.min(window.devicePixelRatio || 1, stateRef.current.lowPower ? 1 : 2);
      stateRef.current.w = w;
      stateRef.current.h = h;
      stateRef.current.pxPerUnit = w < 640 ? 1.45 : 1.55;
      sea.width = Math.floor(w * dpr);
      sea.height = Math.floor(h * dpr);
      sea.style.width = `${w}px`;
      sea.style.height = `${h}px`;
      seaCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      fore.width = Math.floor(w * dpr);
      fore.height = Math.floor(h * dpr);
      fore.style.width = `${w}px`;
      fore.style.height = `${h}px`;
      foreCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      initParticles(w, h);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(host);

    const drawPixelFish = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      size: number,
      dir: number,
      fill: string
    ) => {
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      ctx.scale(dir >= 0 ? 1 : -1, 1);
      ctx.fillStyle = fill;
      const bw = Math.round(size * 1.4);
      const bh = Math.round(size * 0.65);
      ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
      ctx.fillRect(-bw / 2 + 2, -bh / 2 - 2, bw - 4, 2);
      ctx.fillRect(-bw / 2 + 2, bh / 2, bw - 4, 2);
      ctx.fillRect(-bw / 2 - 4, -bh / 2 - 1, 4, bh + 2);
      ctx.restore();
    };

    const drawPixelKrill = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      rot: number,
      alpha: number
    ) => {
      ctx.save();
      ctx.translate(Math.round(x), Math.round(y));
      ctx.rotate(rot);
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      // Warm glowing krill carapace + tail + pink eye
      ctx.fillStyle = '#ffd166';
      ctx.fillRect(-6, -2, 10, 4);
      ctx.fillRect(-8, -1, 3, 2);
      ctx.fillStyle = '#fff3c4';
      ctx.fillRect(-4, -3, 6, 1);
      ctx.fillStyle = '#ff5d8f';
      ctx.fillRect(3, -2, 2, 2);
      ctx.fillStyle = 'rgba(255, 209, 102, 0.32)';
      ctx.fillRect(-9, -4, 16, 8);
      ctx.restore();
    };

    const drawKelpColumn = (
      ctx: CanvasRenderingContext2D,
      baseX: number,
      surfaceY: number,
      h: number,
      t: number,
      side: number
    ) => {
      const kelpTop = Math.max(surfaceY + 26, h * 0.42);
      if (kelpTop >= h) return;
      ctx.fillStyle = 'rgba(13, 39, 46, 0.72)';
      for (let y = h; y >= kelpTop; y -= 12) {
        const sway = Math.round(Math.sin(y * 0.03 + t * 1.6) * 5 * side);
        ctx.fillRect(baseX + sway, y - 10, 6, 12);
        if (((Math.round(y / 12) % 3) === 0)) {
          ctx.fillRect(baseX + sway + side * 6, y - 8, 8, 5);
        }
      }
    };

    let rafId = 0;
    let lastNow = performance.now();
    let elapsed = 0;

    const frame = (now: number) => {
      const s = stateRef.current;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;
      const staticMode = s.lowPower || s.reducedMotion;
      if (!staticMode) elapsed += dt;

      const motion = s.plungeMotionRef?.current;
      const hasLiveCam = Boolean(motion && motion.cameraDepth !== null);
      const effectiveTargetDepth = hasLiveCam ? (motion!.cameraDepth as number) : fromWorldUnits(s.targetUnits);
      const effectiveTargetUnits = toWorldUnits(effectiveTargetDepth);
      const effectiveYouDepth =
        motion && motion.youDepth !== null ? motion.youDepth : s.currentDepth;

      const prevSmooth = s.smoothUnits;
      if (staticMode) {
        s.smoothUnits = effectiveTargetUnits;
      } else {
        const camEase = hasLiveCam ? 1 - Math.exp(-16 * dt) : 1 - Math.exp(-4.2 * dt);
        s.smoothUnits += (effectiveTargetUnits - s.smoothUnits) * camEase;
        if (Math.abs(effectiveTargetUnits - s.smoothUnits) < 0.08) {
          s.smoothUnits = effectiveTargetUnits;
        }
      }
      const camUnits = s.smoothUnits;
      const deltaPx = (camUnits - prevSmooth) * s.pxPerUnit;

      const { w, h, pxPerUnit } = s;
      const anchorY = s.phase === 'intro' ? h * 0.40 : h * 0.52;
      const unitToY = (u: number) => (u - camUnits) * pxPerUnit + anchorY;
      const meterToY = (m: number) => unitToY(toWorldUnits(m));

      // Live chip coordinates in viewport
      const chipScreenX = w * 0.5 + (motion?.chipXOff || 0);
      const chipScreenY = meterToY(motion?.chipDepth ?? effectiveYouDepth);
      s.lastChipX = chipScreenX;
      s.lastChipY = chipScreenY;

      // 1. Background Ocean Gradient
      const camMeters = fromWorldUnits(camUnits);
      const topUnits = camUnits - anchorY / pxPerUnit;
      const botUnits = camUnits + (h - anchorY) / pxPerUnit;
      const topM = topUnits <= 0 ? 0 : fromWorldUnits(topUnits);
      const botM = botUnits <= 0 ? 0 : fromWorldUnits(botUnits);

      const seaGrad = seaCtx.createLinearGradient(0, 0, 0, h);
      seaGrad.addColorStop(0, getOceanColor(topM));
      seaGrad.addColorStop(0.5, getOceanColor(Math.max(0, camMeters)));
      seaGrad.addColorStop(1, getOceanColor(botM));
      seaCtx.fillStyle = seaGrad;
      seaCtx.fillRect(0, 0, w, h);

      // 2. Volumetric Sunbeams near surface (0..380m)
      const surfaceY = unitToY(0);
      if (surfaceY > -360 && surfaceY < h) {
        const beamFade = Math.max(0, Math.min(1, 1 - camMeters / 360));
        if (beamFade > 0.02) {
          seaCtx.save();
          seaCtx.fillStyle = `rgba(140, 215, 255, ${(0.048 * beamFade).toFixed(3)})`;
          const beamTop = Math.max(0, surfaceY);
          const beamBot = Math.min(h, meterToY(360));
          for (let i = 0; i < 4; i++) {
            const bx = w * (0.14 + i * 0.24) + (staticMode ? 0 : Math.sin(elapsed * 0.35 + i) * 14);
            seaCtx.beginPath();
            seaCtx.moveTo(bx, beamTop);
            seaCtx.lineTo(bx + 54, beamTop);
            seaCtx.lineTo(bx + 150, beamBot);
            seaCtx.lineTo(bx + 26, beamBot);
            seaCtx.closePath();
            seaCtx.fill();
          }
          seaCtx.restore();
        }
      }

      // 3. Pixel Sky, Sun, Clouds, Animated Waves & Boat when Surface is visible
      if (surfaceY > -30) {
        const skyGrad = seaCtx.createLinearGradient(0, Math.max(0, surfaceY - 420), 0, surfaceY + 6);
        skyGrad.addColorStop(0, '#7dc8e6');
        skyGrad.addColorStop(0.55, '#b6e2f5');
        skyGrad.addColorStop(1, '#dcf2ff');
        seaCtx.fillStyle = skyGrad;
        seaCtx.fillRect(0, 0, w, Math.max(0, surfaceY + 6));

        const sunX = Math.round(w * 0.84);
        const sunY =
          s.phase === 'intro'
            ? Math.round(Math.max(36, surfaceY - 290))
            : Math.round(surfaceY - 345);
        if (sunY + 56 > 0 && sunY - 56 < surfaceY) {
          seaCtx.fillStyle = 'rgba(255, 224, 130, 0.25)';
          seaCtx.fillRect(sunX - 42, sunY - 42, 84, 84);
          seaCtx.fillStyle = 'rgba(255, 224, 130, 0.5)';
          seaCtx.fillRect(sunX - 32, sunY - 32, 64, 64);
          seaCtx.fillStyle = '#ffe588';
          seaCtx.fillRect(sunX - 24, sunY - 24, 48, 48);
        }

        const clouds = [
          { bx: 0.16, y: surfaceY - 260, bw: 96, sp: 6 },
          { bx: 0.56, y: surfaceY - 295, bw: 118, sp: 4.5 },
          { bx: 0.78, y: surfaceY - 195, bw: 84, sp: 7 },
        ];
        seaCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        for (const cl of clouds) {
          const cx = Math.round(((w * cl.bx + (staticMode ? 0 : elapsed * cl.sp)) % (w + 180)) - 90);
          const cy = Math.round(cl.y);
          if (cy + 30 > 0 && cy < surfaceY - 16) {
            seaCtx.fillRect(cx - cl.bw / 2, cy + 12, cl.bw, 10);
            seaCtx.fillRect(cx - cl.bw * 0.34, cy + 4, cl.bw * 0.68, 10);
            seaCtx.fillRect(cx - cl.bw * 0.18, cy - 2, cl.bw * 0.36, 8);
          }
        }

        const boatX = Math.round(w * (w < 640 ? 0.30 : 0.29));
        const waveAt = (x: number) =>
          surfaceY +
          3 * Math.sin(0.02 * x + elapsed * 1.5) +
          2 * Math.sin(0.011 * x - elapsed * 0.9);
        const boatY = Math.round(waveAt(boatX));
        const tilt = staticMode ? 0 : 0.04 * Math.sin(elapsed * 1.4);

        seaCtx.save();
        seaCtx.translate(boatX, boatY);
        seaCtx.rotate(tilt);
        seaCtx.fillStyle = '#081426';
        seaCtx.fillRect(-38, -8, 76, 12);
        seaCtx.fillRect(-30, 4, 60, 5);
        seaCtx.fillRect(36, -12, 10, 6);
        seaCtx.fillRect(-16, -24, 28, 16);
        seaCtx.fillRect(-8, -30, 14, 6);
        seaCtx.fillStyle = '#4de3ff';
        seaCtx.fillRect(-11, -19, 6, 6);
        seaCtx.fillRect(-1, -19, 6, 6);
        seaCtx.fillStyle = '#081426';
        seaCtx.fillRect(0, -52, 4, 24);
        const flagFlutter = staticMode ? 0 : Math.round(Math.sin(elapsed * 5) * 2);
        seaCtx.fillStyle = '#ff5d8f';
        seaCtx.fillRect(-18, -50, 18, 9);
        seaCtx.fillRect(-24, -49 + flagFlutter, 6, 6);
        seaCtx.restore();

        seaCtx.beginPath();
        seaCtx.moveTo(0, surfaceY);
        for (let x = 0; x <= w; x += 8) {
          seaCtx.lineTo(x, waveAt(x));
        }
        seaCtx.lineTo(w, surfaceY + 34);
        seaCtx.lineTo(0, surfaceY + 34);
        seaCtx.closePath();
        seaCtx.fillStyle = getOceanColor(0);
        seaCtx.fill();

        seaCtx.beginPath();
        for (let x = 0; x <= w; x += 8) {
          const wy = waveAt(x);
          if (x === 0) seaCtx.moveTo(x, wy);
          else seaCtx.lineTo(x, wy);
        }
        seaCtx.strokeStyle = 'rgba(232, 241, 255, 0.65)';
        seaCtx.lineWidth = 2;
        seaCtx.stroke();
      }

      // 4. Pixel Kelp Silhouettes near surface shores
      if (camMeters < 320) {
        drawKelpColumn(seaCtx, 14, surfaceY, h, staticMode ? 0 : elapsed, 1);
        drawKelpColumn(seaCtx, w - 34, surfaceY, h, staticMode ? 0 : elapsed, -1);
      }

      // 5. Swimming Dark Pixel Fish Schools (60..240m)
      for (const f of s.fish) {
        if (!staticMode) {
          f.x += f.sp * dt;
          if (f.sp > 0 && f.x > w + 40) f.x = -40;
          if (f.sp < 0 && f.x < -40) f.x = w + 40;
        }
        const fy = meterToY(f.depthOff) + (staticMode ? 0 : 8 * Math.sin(elapsed * 1.4 + f.ph));
        if (fy > surfaceY + 18 && fy < h + 20) {
          drawPixelFish(seaCtx, f.x, fy, f.s, f.sp, 'rgba(4, 9, 18, 0.72)');
        }
      }

      // 6. Bioluminescent Dots & Pixel Titanic Wreck (800..3800m)
      const bioY = meterToY(820);
      if (bioY > -80 && bioY < h + 80) {
        for (let i = 0; i < 18; i++) {
          const bx = w * (0.08 + i * 0.05);
          const by = bioY + Math.sin(i * 1.7 + (staticMode ? 0 : elapsed * 0.8)) * 22;
          const al = 0.16 + 0.2 * Math.sin((staticMode ? 0 : elapsed * 2.5) + i);
          seaCtx.fillStyle = `rgba(77, 227, 255, ${Math.max(0.06, al).toFixed(2)})`;
          seaCtx.fillRect(Math.round(bx), Math.round(by), 3, 3);
        }
      }

      const titanicY = meterToY(3800);
      if (titanicY > -120 && titanicY < h + 120) {
        seaCtx.save();
        seaCtx.translate(Math.round(w * 0.5), Math.round(titanicY));
        seaCtx.rotate(0.05);
        seaCtx.fillStyle = 'rgba(4, 9, 18, 0.92)';
        seaCtx.fillRect(-110, -8, 140, 22);
        seaCtx.fillRect(58, -4, 62, 18);
        for (let k = 0; k < 3; k++) {
          seaCtx.fillRect(-90 + k * 34, -24, 9, 16);
        }
        seaCtx.restore();
      }

      // 7. Ambient Background Marine Snow
      for (const p of s.snowBg) {
        if (!staticMode) {
          p.y -= deltaPx * p.par - 7 * dt;
          p.x += 8 * Math.sin(elapsed * 0.6 + p.ph) * dt;
          if (p.y > h + 8) p.y -= h + 16;
          if (p.y < -8) p.y += h + 16;
          if (p.x > w + 8) p.x = -8;
          if (p.x < -8) p.x = w + 8;
        }
        seaCtx.fillStyle = `rgba(200, 224, 255, ${p.a})`;
        seaCtx.fillRect(Math.round(p.x), Math.round(p.y), Math.ceil(p.r), Math.ceil(p.r));
      }

      // 7b. Continuous Per-Tier Plunge Particle Streams + Orbiting Pixel Krill
      if (!staticMode && motion?.active && motion.chipVisible) {
        s.emitAccum += dt;
        const intervalByTier: Record<RarityTier, number> = {
          plankton: 0.14,
          too_clever: 0.085,
          schooler: 0.065,
          rare: 0.052,
          deep_cut: 0.078,
          krillion: motion.goldFrenzy ? 0.048 : 0.062,
        };
        const stepSec = intervalByTier[motion.tier || 'schooler'];
        if (s.emitAccum >= stepSec) {
          s.emitAccum = 0;
          const tier = motion.tier || 'schooler';
          if (tier === 'plankton') {
            if (s.bubbles.length < 90) {
              s.bubbles.push({
                x: chipScreenX + (Math.random() - 0.5) * 34,
                y: chipScreenY + (Math.random() - 0.5) * 10,
                vy: 28 + Math.random() * 24,
                r: 1.4 + Math.random() * 1.6,
                life: 2.1,
                wob: Math.random() * 9,
                tint: 'rgba(150, 175, 200, 0.55)',
              });
            }
          } else if (tier === 'too_clever') {
            if (s.bubbles.length < 90) {
              s.bubbles.push({
                x: chipScreenX + (Math.random() - 0.5) * 32,
                y: chipScreenY,
                vy: 52 + Math.random() * 45,
                r: 1.8 + Math.random() * 2.2,
                life: 1.8,
                wob: Math.random() * 9,
                tint: 'rgba(255, 190, 120, 0.65)',
              });
            }
            if (s.sparks.length < 220) {
              s.sparks.push({
                x: chipScreenX + (Math.random() - 0.5) * 28,
                y: chipScreenY,
                vx: (Math.random() - 0.5) * 90,
                vy: -25 - Math.random() * 55,
                r: 2.4,
                life: 0.52,
                t: 0,
                color: '#ff9f43',
              });
            }
          } else if (tier === 'schooler') {
            if (s.bubbles.length < 90) {
              s.bubbles.push({
                x: chipScreenX + (Math.random() - 0.5) * 44,
                y: chipScreenY + 4,
                vy: 48 + Math.random() * 44,
                r: 1.6 + Math.random() * 2.4,
                life: 2.2,
                wob: Math.random() * 9,
              });
            }
          } else if (tier === 'rare') {
            if (s.inkClouds.length < 40) {
              s.inkClouds.push({
                x: chipScreenX + (Math.random() - 0.5) * 24,
                y: chipScreenY - 6,
                vx: (Math.random() - 0.5) * 36,
                vy: -22 - Math.random() * 34,
                r: 14 + Math.random() * 22,
                life: 1.05 + Math.random() * 0.55,
                t: 0,
              });
            }
            if (s.sparks.length < 220 && Math.random() < 0.6) {
              s.sparks.push({
                x: chipScreenX + (Math.random() - 0.5) * 30,
                y: chipScreenY,
                vx: (Math.random() - 0.5) * 54,
                vy: -30 - Math.random() * 40,
                r: 2.5,
                life: 0.48,
                t: 0,
                color: '#ff5252',
              });
            }
          } else if (tier === 'deep_cut') {
            if (s.sparks.length < 220) {
              s.sparks.push({
                x: chipScreenX + (Math.random() - 0.5) * 42,
                y: chipScreenY + (Math.random() - 0.5) * 18,
                vx: (Math.random() - 0.5) * 34,
                vy: -36 - Math.random() * 48,
                r: 2.2 + Math.random() * 1.8,
                life: 0.72,
                t: 0,
                color: Math.random() < 0.6 ? '#8c7bff' : '#4de3ff',
              });
            }
          } else if (tier === 'krillion') {
            if (motion.goldFrenzy) {
              if (s.sparks.length < 240) {
                s.sparks.push({
                  x: chipScreenX + (Math.random() - 0.5) * 86,
                  y: chipScreenY + (Math.random() - 0.5) * 36,
                  vx: (Math.random() - 0.5) * 95,
                  vy: -55 - Math.random() * 75,
                  r: 2.4 + Math.random() * 2.4,
                  life: 0.68,
                  t: 0,
                  color: Math.random() < 0.72 ? '#ffd166' : '#fff3c4',
                });
              }
            } else if (s.bubbles.length < 90) {
              s.bubbles.push({
                x: chipScreenX + (Math.random() - 0.5) * 44,
                y: chipScreenY + 4,
                vy: 52 + Math.random() * 44,
                r: 1.6 + Math.random() * 2.4,
                life: 2.2,
                wob: Math.random() * 9,
              });
            }
          }
        }
      }

      // Ensure 18 orbiting pixel krill exist during golden frenzy
      if (!staticMode && motion?.active && motion.goldFrenzy) {
        const activeOrbitCount = s.krillOrbit.filter((k) => !k.exploded).length;
        if (activeOrbitCount === 0) {
          for (let i = 0; i < 18; i++) {
            const ang = (Math.PI * 2 * i) / 18;
            const rad = 52 + (i % 3) * 24;
            s.krillOrbit.push({
              ang,
              rad,
              spd: 2.8 + (i % 4) * 0.55,
              phase: i * 0.65,
              exploded: false,
              x: chipScreenX + Math.cos(ang) * rad,
              y: chipScreenY + Math.sin(ang) * rad * 0.56,
              vx: 0,
              vy: 0,
              life: 1.2,
            });
          }
        }
      }

      // 8. Foreground Canvas: Snow, Swarm Fish, Ink, Bubbles, Krill Orbit, Sparks & Depth Ruler
      foreCtx.clearRect(0, 0, w, h);

      for (const p of s.snowFg) {
        if (!staticMode) {
          p.y -= deltaPx * p.par - 11 * dt;
          p.x += 12 * Math.sin(elapsed * 0.5 + p.ph) * dt;
          if (p.y > h + 10) p.y -= h + 20;
          if (p.y < -10) p.y += h + 20;
          if (p.x > w + 10) p.x = -10;
          if (p.x < -10) p.x = w + 10;
        }
        foreCtx.fillStyle = `rgba(220, 238, 255, ${p.a})`;
        foreCtx.fillRect(Math.round(p.x), Math.round(p.y), Math.ceil(p.r), Math.ceil(p.r));
      }

      for (let i = s.swarmFish.length - 1; i >= 0; i--) {
        const sf = s.swarmFish[i];
        sf.x += sf.vx * dt;
        sf.y += Math.sin(elapsed * 7 + i) * 14 * dt;
        sf.life -= dt;
        if (sf.life <= 0 || (sf.vx > 0 && sf.x > w + 60) || (sf.vx < 0 && sf.x < -60)) {
          s.swarmFish.splice(i, 1);
          continue;
        }
        drawPixelFish(foreCtx, sf.x, sf.y, sf.s, sf.vx, sf.color);
      }

      for (let i = s.bubbles.length - 1; i >= 0; i--) {
        const b = s.bubbles[i];
        b.y -= b.vy * dt + deltaPx * 0.9;
        b.life -= dt;
        if (b.life <= 0 || b.y < -20) {
          s.bubbles.splice(i, 1);
          continue;
        }
        const bx = b.x + Math.sin(elapsed * 3.5 + b.wob) * 3;
        foreCtx.strokeStyle =
          b.tint || `rgba(200, 238, 255, ${Math.min(0.75, b.life * 0.45)})`;
        foreCtx.lineWidth = 1.2;
        foreCtx.beginPath();
        foreCtx.arc(bx, b.y, b.r, 0, Math.PI * 2);
        foreCtx.stroke();
      }

      for (let i = s.inkClouds.length - 1; i >= 0; i--) {
        const c = s.inkClouds[i];
        c.t += dt;
        const p = c.t / c.life;
        if (p >= 1) {
          s.inkClouds.splice(i, 1);
          continue;
        }
        c.x += c.vx * dt;
        c.y += c.vy * dt - deltaPx * 0.65;
        foreCtx.globalAlpha = 0.56 * (1 - p);
        const rad = c.r * (0.45 + p);
        const gr = foreCtx.createRadialGradient(c.x, c.y, 0, c.x, c.y, rad);
        gr.addColorStop(0, 'rgba(72, 6, 18, 0.96)');
        gr.addColorStop(1, 'rgba(20, 0, 6, 0)');
        foreCtx.fillStyle = gr;
        foreCtx.beginPath();
        foreCtx.arc(c.x, c.y, rad, 0, Math.PI * 2);
        foreCtx.fill();
      }
      foreCtx.globalAlpha = 1;

      for (let i = s.krillOrbit.length - 1; i >= 0; i--) {
        const k = s.krillOrbit[i];
        if (!k.exploded) {
          if (!motion?.active || !motion.goldFrenzy) {
            s.krillOrbit.splice(i, 1);
            continue;
          }
          k.ang += k.spd * dt;
          const wobbleRad = k.rad + Math.sin(elapsed * 5 + k.phase) * 8;
          k.x = chipScreenX + Math.cos(k.ang) * wobbleRad;
          k.y = chipScreenY + Math.sin(k.ang) * wobbleRad * 0.56;
          drawPixelKrill(foreCtx, k.x, k.y, k.ang + Math.PI / 2, 0.96);
        } else {
          k.x += k.vx * dt;
          k.y += k.vy * dt;
          k.vx *= 1 - 1.5 * dt;
          k.vy *= 1 - 1.5 * dt;
          k.life -= dt;
          if (k.life <= 0) {
            s.krillOrbit.splice(i, 1);
            continue;
          }
          drawPixelKrill(foreCtx, k.x, k.y, Math.atan2(k.vy, k.vx), k.life);
        }
      }

      for (let i = s.sparks.length - 1; i >= 0; i--) {
        const sp = s.sparks[i];
        sp.t += dt;
        if (sp.t >= sp.life) {
          s.sparks.splice(i, 1);
          continue;
        }
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= 1 - 2.2 * dt;
        sp.vy *= 1 - 2.2 * dt;
        foreCtx.globalAlpha = 1 - sp.t / sp.life;
        foreCtx.fillStyle = sp.color;
        foreCtx.fillRect(Math.round(sp.x - sp.r / 2), Math.round(sp.y - sp.r / 2), Math.ceil(sp.r), Math.ceil(sp.r));
      }
      foreCtx.globalAlpha = 1;

      // 9. Right-Edge Vertical Pixel Depth Ruler & YOU Triangle
      const isCompactRuler = w < 640;
      const rulerX = isCompactRuler ? w - 8 : w - 12;
      const startLineY = Math.max(0, surfaceY);
      if (startLineY < h) {
        foreCtx.strokeStyle = 'rgba(125, 147, 184, 0.48)';
        foreCtx.lineWidth = 2;
        foreCtx.beginPath();
        foreCtx.moveTo(rulerX, startLineY);
        foreCtx.lineTo(rulerX, h);
        foreCtx.stroke();
      }

      const tickStep = camMeters > 600 ? 100 : 10;
      const majorStep = camMeters > 600 ? 500 : 100;
      const minTickM = Math.max(0, Math.floor(topM / tickStep) * tickStep);
      const maxTickM = Math.min(12500, Math.ceil(botM / tickStep) * tickStep);
      const youY = meterToY(effectiveYouDepth);

      foreCtx.font = isCompactRuler
        ? '12px VT323, ui-monospace, monospace'
        : '14px VT323, ui-monospace, monospace';
      foreCtx.textAlign = 'right';
      for (let m = minTickM; m <= maxTickM; m += tickStep) {
        const ty = meterToY(m);
        if (ty < -4 || ty > h + 4) continue;
        const isMajor = m % majorStep === 0;
        const isMid = !isMajor && m % (majorStep / 2) === 0;
        const tw = isCompactRuler
          ? isMajor
            ? 10
            : isMid
              ? 6
              : 3
          : isMajor
            ? 15
            : isMid
              ? 9
              : 4;
        foreCtx.strokeStyle = isMajor ? 'rgba(125, 147, 184, 0.72)' : 'rgba(125, 147, 184, 0.4)';
        foreCtx.lineWidth = isMajor ? 2 : 1;
        foreCtx.beginPath();
        foreCtx.moveTo(rulerX - tw, Math.round(ty));
        foreCtx.lineTo(rulerX, Math.round(ty));
        foreCtx.stroke();

        if (isMajor && !(effectiveYouDepth > 0 && Math.abs(ty - youY) < 16)) {
          foreCtx.fillStyle = 'rgba(125, 147, 184, 0.9)';
          foreCtx.fillText(m === 0 ? '0m' : `-${m.toLocaleString()}m`, rulerX - tw - 4, Math.round(ty) + 4);
        }
      }

      if (effectiveYouDepth > 0 && youY > -20 && youY < h + 20) {
        foreCtx.fillStyle = '#ff5d8f';
        foreCtx.beginPath();
        foreCtx.moveTo(rulerX + 2, youY);
        foreCtx.lineTo(rulerX + 8, youY - 5);
        foreCtx.lineTo(rulerX + 8, youY + 5);
        foreCtx.closePath();
        foreCtx.fill();
        foreCtx.strokeStyle = 'rgba(255, 93, 143, 0.9)';
        foreCtx.lineWidth = 2;
        foreCtx.beginPath();
        foreCtx.moveTo(rulerX - (isCompactRuler ? 12 : 18), youY);
        foreCtx.lineTo(rulerX + 2, youY);
        foreCtx.stroke();
        foreCtx.fillText('YOU', rulerX - (isCompactRuler ? 15 : 22), youY + 4);
      }

      // 10. Position Ambient Depth Facts directly via transform
      AMBIENT_FACTS.forEach((fact, idx) => {
        const el = ambRefs.current[idx];
        if (!el) return;
        const fy = meterToY(fact.meters);
        const hideForMobileOverlap = isCompactRuler && (s.phase === 'intro' || s.phase === 'landed');
        const hideForRightOverlap = fact.side === 'R' && (s.phase === 'plunging' || s.phase === 'landed');
        if (hideForMobileOverlap || hideForRightOverlap || fy < 92 || fy > h - 104) {
          el.style.display = 'none';
        } else {
          el.style.display = '';
          el.style.transform = `translate3d(0, ${Math.round(fy)}px, 0)`;
        }
      });

      // 10b. Sync World-Space Tier Lines, Sinking Chip & Radial Spotlight with Depth Camera
      const lines = motion?.tierLines || [];
      for (let i = 0; i < TIER_ORDER.length; i++) {
        const el = tierRefs.current[i];
        if (!el) continue;
        const line = lines[i];
        if (!line) {
          el.style.display = 'none';
          continue;
        }
        const ly = meterToY(line.depthMeters);
        if (ly < -48 || ly > h + 48) {
          el.style.display = 'none';
          continue;
        }
        el.style.display = '';
        el.style.transform = `translate3d(0, ${Math.round(ly)}px, 0)`;
        el.style.setProperty('--tc', line.color);
        const isRevealed = staticMode || now >= line.revealAtMs;
        el.classList.toggle('revealed', isRevealed);
        el.classList.toggle('passed', line.passed);
        el.classList.toggle('landed-hidden', line.landedHidden);
        const span = tierTagTextRefs.current[i];
        if (span) {
          const desiredText = `${line.label} · +${line.points}`;
          if (span.textContent !== desiredText) span.textContent = desiredText;
        }
      }

      const chipEl = chipRef.current;
      if (chipEl) {
        if (motion?.chipVisible) {
          chipEl.style.display = '';
          const chipColor = motion.visualTier ? TIER_META[motion.visualTier].color : '#4de3ff';
          chipEl.style.setProperty('--cc', chipColor);
          chipEl.style.transform = `translate3d(calc(-50% + ${motion.chipXOff.toFixed(1)}px), ${Math.round(chipScreenY - 18)}px, 0) rotate(${motion.chipRot.toFixed(1)}deg)`;
          chipEl.classList.toggle('gold', motion.goldFrenzy);
          if (s.lastChipText !== motion.chipText) {
            chipEl.textContent = motion.chipText;
            s.lastChipText = motion.chipText;
          }
        } else {
          chipEl.style.display = 'none';
        }
      }

      const dimEl = dimRef.current;
      if (dimEl) {
        if (motion && motion.spotlightAlpha > 0.01) {
          const r0 = Math.round(motion.spotlightRadius);
          dimEl.style.opacity = motion.spotlightAlpha.toFixed(3);
          dimEl.style.background = `radial-gradient(circle at ${Math.round(chipScreenX)}px ${Math.round(chipScreenY)}px, transparent ${r0}px, rgba(2, 4, 10, 0.72) ${r0 + 90}px, rgba(2, 4, 10, 0.96) ${r0 + 260}px)`;
        } else {
          dimEl.style.opacity = '0';
        }
      }

      // 11. Smooth Mascot Position + Gentle Swim Bob
      const mascotEl = mascotRef.current;
      if (mascotEl) {
        const target = getTargetMascotPos(
          s.phase,
          w,
          h,
          surfaceY,
          chipScreenX,
          chipScreenY,
          Boolean(motion?.chipVisible),
          s.mascotGold,
          s.mascotAnim
        );
        if (staticMode) {
          s.mascotX = target.x;
          s.mascotY = target.y;
          s.mascotRot = target.rot;
        } else {
          const trackSpeed = s.phase === 'plunging' ? 7.2 : 3.2;
          const ease = 1 - Math.exp(-trackSpeed * dt);
          s.mascotX += (target.x - s.mascotX) * ease;
          s.mascotY += (target.y - s.mascotY) * ease;
          s.mascotRot += (target.rot - s.mascotRot) * ease;
        }
        const swimBob = staticMode ? 0 : Math.sin(elapsed * 1.9) * 5;
        const swimRot = staticMode ? 0 : Math.sin(elapsed * 1.2) * 3;
        mascotEl.style.transform = `translate3d(${Math.round(s.mascotX - 32)}px, ${Math.round(s.mascotY - 32 + swimBob)}px, 0) rotate(${(s.mascotRot + swimRot).toFixed(1)}deg)`;
      }

      if (!staticMode) {
        rafId = window.requestAnimationFrame(frame);
      }
    };

    renderOnceRef.current = frame;
    rafId = window.requestAnimationFrame(frame);

    return () => {
      renderOnceRef.current = null;
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      mq.removeEventListener('change', onMq);
    };
  }, [lowPower]);

  function handleMascotPoke() {
    abyssalAudio.playBlub();
    setBlubKey((k) => k + 1);
    setPokeRoll(true);
    window.setTimeout(() => setPokeRoll(false), 900);
    trackEvent('dive_mascot_poke', { phase, depth: Math.round(currentDepth) });
  }

  const vignetteOpacity = Math.min(0.75, 0.25 + Math.max(0, cameraDepth) / 4800).toFixed(3);
  const effectiveAnim = pokeRoll ? 'roll' : mascotAnim;
  const revealAmbient = phase === 'plunging' || phase === 'landed';

  return (
    <div
      ref={hostRef}
      class={`ds-stage-bg ${compact ? 'ds-compact' : ''} ${revealAmbient ? 'ds-reveal' : ''}`}
    >
      <canvas ref={seaCanvasRef} class="ds-sea" />

      <div class={`ds-world-amb ${revealAmbient ? 'ds-reveal' : ''}`} aria-hidden="true">
        {AMBIENT_FACTS.map((fact, idx) => (
          <div
            key={fact.meters}
            ref={(el) => {
              ambRefs.current[idx] = el;
            }}
            class={`ds-amb ${fact.side} ${fact.major ? 'major' : ''}`}
            style={{ display: 'none' }}
          >
            {fact.side === 'L' ? (
              <>
                <span class="dash">──</span> {fact.text}
              </>
            ) : (
              <>
                {fact.text} <span class="dash">──</span>
              </>
            )}
          </div>
        ))}
      </div>

      {/* World-Space Tier Threshold Lines & Sinking Answer Chip (synchronized with depth camera) */}
      <div class="ds-tierlines-world" aria-hidden="true">
        {TIER_ORDER.map((tier, idx) => (
          <div
            key={tier}
            ref={(el) => {
              tierRefs.current[idx] = el;
            }}
            class="ds-tierline"
            style={{ display: 'none' }}
          >
            <div class="ds-tierline-tag">
              <TierSprite tier={tier} size={15} />
              <span
                ref={(el) => {
                  tierTagTextRefs.current[idx] = el;
                }}
              >
                {TIER_META[tier].label} · +{TIER_META[tier].points}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div ref={chipRef} class="ds-chip" style={{ display: 'none' }} aria-hidden="true" />
      <div ref={dimRef} class="ds-dim" style={{ opacity: 0 }} aria-hidden="true" />

      <canvas ref={foreCanvasRef} class="ds-fore" />
      <div class="ds-vignette" style={{ opacity: vignetteOpacity }} aria-hidden="true" />
      <div class={`ds-edge ${urgency > 0.72 ? 'danger' : ''}`} aria-hidden="true" />
      {localScanlines && <div class="ds-crt" aria-hidden="true" />}
      {zapSeq > 0 && <div key={zapSeq} class="ds-crt-zap" aria-hidden="true" />}
      {flashEvent && flashEvent.seq > 0 && (
        <div
          key={flashEvent.seq}
          class="ds-flash"
          style={{
            background: flashEvent.color,
            '--flash-dur': `${flashEvent.durationMs || 420}ms`,
          }}
          aria-hidden="true"
        />
      )}

      <button
        ref={mascotRef}
        type="button"
        class={`ds-mascot ${mascotGold ? 'gold' : ''} ${mascotGilding ? 'gilding' : ''} ${effectiveAnim ? `anim-${effectiveAnim}` : ''}`}
        aria-label="Krill dive buddy — click to say blub"
        onClick={handleMascotPoke}
      >
        <span class="ds-mascot-sprite">
          <TierSprite tier="krillion" gold={mascotGold} size={62} glow />
        </span>
        {blubKey > 0 && (
          <span key={blubKey} class="ds-blub show" aria-hidden="true">
            blub!
          </span>
        )}
      </button>
    </div>
  );
}
