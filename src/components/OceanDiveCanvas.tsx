import { useEffect, useRef, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import { abyssalAudio } from '../lib/audio.ts';
import { TierSprite } from './PixelSprites.tsx';

export type DiveStagePhase = 'intro' | 'descending' | 'playing' | 'plunging' | 'landed' | 'finished';

export interface StageBurst {
  seq: number;
  kind: 'type' | 'submit' | 'reject' | 'tierline' | 'land' | 'ink' | 'gold' | 'poke';
  color?: string;
}

interface OceanDiveCanvasProps {
  phase: DiveStagePhase;
  cameraDepth: number; // actual meters (0..10900) or negative (-18 in intro)
  currentDepth: number; // player's current landed depth in meters
  urgency: number; // 0..1
  lowPower: boolean;
  mascotGold: boolean;
  mascotAnim: '' | 'celebrate' | 'faint' | 'sad' | 'roll';
  burst: StageBurst;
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
  surfaceY: number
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
        ? { x: Math.max(44, w * 0.14), y: h - 134, rot: -4 }
        : { x: Math.max(54, w * 0.16), y: h - 168, rot: -4 };
    case 'plunging':
      return isMobile
        ? { x: Math.min(w * 0.78, w - 46), y: h * 0.44, rot: 22 }
        : { x: Math.min(w * 0.7, w - 58), y: h * 0.44, rot: 22 };
    case 'landed':
      return isMobile
        ? { x: w * 0.14, y: Math.max(122, h * 0.17), rot: -8 }
        : { x: w * 0.18, y: h * 0.28, rot: -8 };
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
  burst,
  compact = false,
  localScanlines = false,
}: OceanDiveCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const seaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const foreCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mascotRef = useRef<HTMLButtonElement | null>(null);
  const ambRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [blubKey, setBlubKey] = useState(0);
  const [pokeRoll, setPokeRoll] = useState(false);

  const stateRef = useRef({
    phase,
    targetUnits: toWorldUnits(cameraDepth),
    smoothUnits: toWorldUnits(cameraDepth),
    currentDepth,
    lowPower,
    reducedMotion: false,
    w: 960,
    h: 720,
    pxPerUnit: 1.55,
    mascotX: 600,
    mascotY: 320,
    mascotRot: 0,
    snowBg: [] as Array<{ x: number; y: number; r: number; a: number; par: number; ph: number }>,
    snowFg: [] as Array<{ x: number; y: number; r: number; a: number; par: number; ph: number }>,
    fish: [] as Array<{ x: number; depthOff: number; sp: number; s: number; ph: number }>,
    bubbles: [] as Array<{ x: number; y: number; vy: number; r: number; life: number; wob: number }>,
    sparks: [] as Array<{ x: number; y: number; vx: number; vy: number; r: number; life: number; t: number; color: string }>,
    inkClouds: [] as Array<{ x: number; y: number; vx: number; vy: number; r: number; life: number; t: number }>,
  });

  stateRef.current.phase = phase;
  stateRef.current.targetUnits = toWorldUnits(cameraDepth);
  stateRef.current.currentDepth = currentDepth;
  stateRef.current.lowPower = lowPower;

  // Handle burst triggers (bubbles, sparks, ink)
  useEffect(() => {
    if (!burst.seq) return;
    const s = stateRef.current;
    if (s.reducedMotion && burst.kind !== 'submit') return;

    const cx = s.w * 0.5;
    const cy = s.h * 0.5;
    const addBubble = (x: number, y: number, count: number) => {
      for (let i = 0; i < count && s.bubbles.length < 75; i++) {
        s.bubbles.push({
          x: x + (Math.random() - 0.5) * 28,
          y: y + (Math.random() - 0.5) * 14,
          vy: 35 + Math.random() * 48,
          r: 1.4 + Math.random() * 2.6,
          life: 2.8,
          wob: Math.random() * 9,
        });
      }
    };
    const addSparks = (x: number, y: number, color: string, count: number, spread = 120) => {
      for (let i = 0; i < count && s.sparks.length < 180; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 30 + Math.random() * spread;
        s.sparks.push({
          x,
          y,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: 2 + Math.random() * 3,
          life: 0.65 + Math.random() * 0.7,
          t: 0,
          color,
        });
      }
    };

    if (burst.kind === 'type') {
      addBubble(cx + (Math.random() - 0.5) * 140, s.h - 72, 1);
    } else if (burst.kind === 'submit') {
      addBubble(cx, s.h - 70, 8);
    } else if (burst.kind === 'reject') {
      addBubble(cx - 35, s.h - 105, 3);
      addBubble(cx + 35, s.h - 105, 3);
    } else if (burst.kind === 'tierline') {
      addSparks(cx, cy, burst.color || '#4de3ff', 8, 90);
    } else if (burst.kind === 'land') {
      addSparks(cx, cy - 20, burst.color || '#4de3ff', 22, 150);
    } else if (burst.kind === 'gold') {
      addSparks(cx, cy - 20, '#ffd166', 28, 170);
      addSparks(s.mascotX, s.mascotY, '#ffe9a8', 14, 110);
    } else if (burst.kind === 'ink') {
      for (let i = 0; i < 12 && s.inkClouds.length < 24; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 12 + Math.random() * 52;
        s.inkClouds.push({
          x: cx,
          y: cy,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: 14 + Math.random() * 32,
          life: 1.4 + Math.random() * 0.8,
          t: 0,
        });
      }
    } else if (burst.kind === 'poke') {
      addBubble(s.mascotX + 8, s.mascotY - 12, 6);
      addSparks(s.mascotX, s.mascotY, mascotGold ? '#ffd166' : '#ff5d8f', 10, 95);
    }
  }, [burst.seq]);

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

    const drawKelpColumn = (
      ctx: CanvasRenderingContext2D,
      baseX: number,
      waveY: number,
      h: number,
      t: number,
      flip: number
    ) => {
      const startY = Math.max(waveY + 46, h - 20);
      if (waveY > h - 30) return;
      ctx.fillStyle = 'rgba(4, 11, 24, 0.55)';
      const stalks = [
        { ox: 0, segs: 15 },
        { ox: 26 * flip, segs: 11 },
        { ox: 48 * flip, segs: 8 },
      ];
      for (const st of stalks) {
        let cx = baseX + st.ox;
        let cy = startY;
        for (let i = 0; i < st.segs; i++) {
          const sway = Math.round(Math.sin(t * 1.2 + i * 0.55 + st.ox) * 3);
          ctx.fillRect(Math.round(cx + sway), Math.round(cy - 14), 10, 14);
          if (i % 2 === 0) {
            ctx.fillRect(Math.round(cx + sway + 8 * flip), Math.round(cy - 11), 8, 6);
          }
          cy -= 14;
          if (cy < waveY + 12) break;
        }
      }
    };

    let rafId = 0;
    let lastTs = performance.now();
    let elapsed = 0;

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const s = stateRef.current;
      const staticMode = s.reducedMotion || s.lowPower;
      if (!staticMode) {
        elapsed += dt;
      }

      const prevSmooth = s.smoothUnits;
      if (staticMode) {
        s.smoothUnits = s.targetUnits;
      } else {
        s.smoothUnits += (s.targetUnits - s.smoothUnits) * (1 - Math.exp(-5.8 * dt));
      }
      const bobUnits = staticMode ? 0 : 1.4 * Math.sin(elapsed * 0.45);
      const camUnits = s.smoothUnits + bobUnits;
      const deltaPx = (camUnits - prevSmooth) * s.pxPerUnit;

      const { w, h, pxPerUnit } = s;
      const anchorY = s.phase === 'intro' ? h * 0.40 : h * 0.52;
      const unitToY = (u: number) => (u - camUnits) * pxPerUnit + anchorY;
      const meterToY = (m: number) => unitToY(toWorldUnits(m));

      // 1. Background Ocean Gradient
      const camMeters = fromWorldUnits(camUnits);
      const topM = Math.max(0, camMeters - anchorY / pxPerUnit);
      const botM = Math.max(0, camMeters + (h - anchorY) / pxPerUnit);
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

        // Pixel Sun (upper right)
        const sunX = Math.round(w * 0.84);
        const sunY = Math.round(Math.max(24, surfaceY - 320));
        if (sunY + 56 > 0 && sunY - 56 < surfaceY) {
          seaCtx.fillStyle = 'rgba(255, 224, 130, 0.25)';
          seaCtx.fillRect(sunX - 42, sunY - 42, 84, 84);
          seaCtx.fillStyle = 'rgba(255, 224, 130, 0.5)';
          seaCtx.fillRect(sunX - 32, sunY - 32, 64, 64);
          seaCtx.fillStyle = '#ffe588';
          seaCtx.fillRect(sunX - 24, sunY - 24, 48, 48);
        }

        // Pixel Clouds (stepped blocks drifting slowly)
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

        // Pixel Fishing Boat on Wave Surface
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
        // Hull
        seaCtx.fillStyle = '#081426';
        seaCtx.fillRect(-38, -8, 76, 12);
        seaCtx.fillRect(-30, 4, 60, 5);
        seaCtx.fillRect(36, -12, 10, 6); // bow
        // Cabin & glowing cyan cabin windows
        seaCtx.fillRect(-16, -24, 28, 16);
        seaCtx.fillRect(-8, -30, 14, 6);
        seaCtx.fillStyle = '#4de3ff';
        seaCtx.fillRect(-11, -19, 6, 6);
        seaCtx.fillRect(-1, -19, 6, 6);
        // Mast + Fluttering Pink Krillion Flag
        seaCtx.fillStyle = '#081426';
        seaCtx.fillRect(0, -52, 4, 24);
        const flagFlutter = staticMode ? 0 : Math.round(Math.sin(elapsed * 5) * 2);
        seaCtx.fillStyle = '#ff5d8f';
        seaCtx.fillRect(-18, -50, 18, 9);
        seaCtx.fillRect(-24, -49 + flagFlutter, 6, 6);
        seaCtx.restore();

        // Wave Fill & Crisp Foam Crest Line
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

      // 8. Foreground Canvas: Snow, Bubbles, Ink, Sparks & Depth Ruler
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

      for (let i = s.bubbles.length - 1; i >= 0; i--) {
        const b = s.bubbles[i];
        b.y -= b.vy * dt + deltaPx * 0.9;
        b.life -= dt;
        if (b.life <= 0 || b.y < -20) {
          s.bubbles.splice(i, 1);
          continue;
        }
        const bx = b.x + Math.sin(elapsed * 3.5 + b.wob) * 3;
        foreCtx.strokeStyle = `rgba(200, 238, 255, ${Math.min(0.75, b.life * 0.45)})`;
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
        c.y += c.vy * dt;
        foreCtx.globalAlpha = 0.5 * (1 - p);
        const rad = c.r * (0.45 + p);
        const gr = foreCtx.createRadialGradient(c.x, c.y, 0, c.x, c.y, rad);
        gr.addColorStop(0, 'rgba(60, 4, 14, 0.95)');
        gr.addColorStop(1, 'rgba(20, 0, 6, 0)');
        foreCtx.fillStyle = gr;
        foreCtx.beginPath();
        foreCtx.arc(c.x, c.y, rad, 0, Math.PI * 2);
        foreCtx.fill();
      }
      foreCtx.globalAlpha = 1;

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
      const maxTickM = Math.min(11500, Math.ceil(botM / tickStep) * tickStep);
      const youY = meterToY(s.currentDepth);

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

        if (isMajor && !(s.currentDepth > 0 && Math.abs(ty - youY) < 16)) {
          foreCtx.fillStyle = 'rgba(125, 147, 184, 0.9)';
          foreCtx.fillText(m === 0 ? '0m' : `-${m.toLocaleString()}m`, rulerX - tw - 4, Math.round(ty) + 4);
        }
      }

      if (s.currentDepth > 0 && youY > -20 && youY < h + 20) {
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

      // 10. Position Ambient Depth Facts directly via transform (avoid HUD/dock collisions)
      AMBIENT_FACTS.forEach((fact, idx) => {
        const el = ambRefs.current[idx];
        if (!el) return;
        const fy = meterToY(fact.meters);
        const hideForMobileOverlap = isCompactRuler && (s.phase === 'intro' || s.phase === 'landed');
        if (hideForMobileOverlap || fy < 92 || fy > h - 104) {
          el.style.display = 'none';
        } else {
          el.style.display = '';
          el.style.transform = `translate3d(0, ${Math.round(fy)}px, 0)`;
        }
      });

      // 11. Smooth Mascot Position + Gentle Swim Bob
      const mascotEl = mascotRef.current;
      if (mascotEl) {
        const target = getTargetMascotPos(s.phase, w, h, surfaceY);
        if (staticMode) {
          s.mascotX = target.x;
          s.mascotY = target.y;
          s.mascotRot = target.rot;
        } else {
          const ease = 1 - Math.exp(-3.2 * dt);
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

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      mq.removeEventListener('change', onMq);
    };
  }, [lowPower, phase, Math.round(cameraDepth / 25)]);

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

      <canvas ref={foreCanvasRef} class="ds-fore" />
      <div class="ds-vignette" style={{ opacity: vignetteOpacity }} aria-hidden="true" />
      <div class={`ds-edge ${urgency > 0.72 ? 'danger' : ''}`} aria-hidden="true" />
      {localScanlines && <div class="ds-crt" aria-hidden="true" />}

      <button
        ref={mascotRef}
        type="button"
        class={`ds-mascot ${mascotGold ? 'gold' : ''} ${effectiveAnim ? `anim-${effectiveAnim}` : ''}`}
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
