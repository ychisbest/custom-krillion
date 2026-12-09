import { useEffect, useRef } from 'preact/hooks';
import type { DangerStage, PufferRoomPhase } from '../lib/pufferEngine.ts';

export interface RingSeatLayout {
  id: string;
  x: number;
  y: number;
  faceLeft: boolean;
  scale: number;
  zIndex: number;
  overflow: boolean;
}

export interface RingLayoutResult {
  seats: RingSeatLayout[];
  centerX: number;
  centerY: number;
  rx: number;
  ry: number;
  crowded: boolean;
  tight: boolean;
}

export interface PufferArenaFxEvent {
  seq: number;
  kind: 'hit' | 'boom' | 'pass' | 'heart' | 'wake';
  x: number;
  y: number;
  toX?: number;
  toY?: number;
  color?: string;
  intense?: boolean;
}

interface Props {
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  rx: number;
  ry: number;
  phase: PufferRoomPhase;
  dangerStage: DangerStage;
  isDoor?: boolean;
  lowPower?: boolean;
  pufferPosRef: { current: { x: number; y: number; flying: boolean } };
  fxQueueRef: { current: PufferArenaFxEvent[] };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Computes 360-degree elliptical coral-perch placement inside the safe reef clearing,
 * avoiding top prompt cards, bottom input dock, and desktop right sidebar.
 * Places up to 10 seats in the primary amphitheater oval and flags overflow seats cleanly.
 */
export function computeRingLayout(
  seatIds: string[],
  width: number,
  height: number,
  opts: {
    hasRightSidebar: boolean;
    kbOpen: boolean;
    isLobby: boolean;
  }
): RingLayoutResult {
  const safeWTotal = Math.max(320, width);
  const safeHTotal = Math.max(380, height);
  const isDesktop = safeWTotal >= 1100;

  const leftPad = isDesktop ? 64 : 44;
  const rightPad = opts.hasRightSidebar && isDesktop ? 286 : isDesktop ? 64 : 44;
  const topPad = opts.kbOpen
    ? 96
    : opts.isLobby
      ? isDesktop
        ? 188
        : 164
      : isDesktop
        ? 214
        : 204;
  const bottomPad = opts.kbOpen
    ? 72
    : opts.isLobby
      ? isDesktop
        ? 142
        : 130
      : isDesktop
        ? 138
        : 122;

  const availW = Math.max(210, safeWTotal - leftPad - rightPad);
  const availH = Math.max(160, safeHTotal - topPad - bottomPad);
  const centerX = leftPad + availW * 0.5;
  const centerY = topPad + availH * 0.5;

  const rx = clamp(availW * 0.41, 92, isDesktop ? 410 : 210);
  const ry = clamp(availH * 0.39, 72, isDesktop ? 210 : 170);

  const ringCount = Math.min(seatIds.length, 10);
  const crowded = ringCount >= 7 || (!isDesktop && ringCount >= 6);
  const tight = !isDesktop && ringCount >= 5;
  const seatScale = ringCount >= 9 ? 0.86 : ringCount >= 7 ? 0.92 : 1;

  // Offset start angles so no seat sits directly dead-top (270deg) beneath the floating .ds-card prompt box
  const startAngle =
    ringCount === 2
      ? Math.PI * 0.94
      : ringCount === 3
        ? Math.PI * 0.78
        : ringCount === 4
          ? Math.PI * 0.75
          : ringCount === 5
            ? Math.PI * 0.72
            : ringCount === 6
              ? (Math.PI * 2) / 3
              : Math.PI * 0.72;

  const seats: RingSeatLayout[] = seatIds.map((id, i) => {
    if (i >= 10) {
      return {
        id,
        x: centerX,
        y: centerY,
        faceLeft: false,
        scale: seatScale,
        zIndex: 10,
        overflow: true,
      };
    }

    const frac = ringCount <= 1 ? 0 : i / ringCount;
    const ang = startAngle + frac * Math.PI * 2;
    const x = Math.round(centerX + Math.cos(ang) * rx);
    const y = Math.round(centerY + Math.sin(ang) * ry);
    const faceLeft = x > centerX + 8;

    return {
      id,
      x,
      y,
      faceLeft,
      scale: seatScale,
      zIndex: Math.max(10, Math.round(y)),
      overflow: false,
    };
  });

  return { seats, centerX, centerY, rx, ry, crowded, tight };
}

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
  gravity: number;
  drag: number;
  kind: 'pixel' | 'bubble' | 'spine' | 'heart';
  angle?: number;
}

interface ShockRing {
  x: number;
  y: number;
  r: number;
  maxR: number;
  life: number;
  maxLife: number;
  color: string;
  lineW: number;
}

interface BoltStreak {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  life: number;
  maxLife: number;
  color: string;
}

interface PlanktonMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  alpha: number;
  phase: number;
  color: string;
}

const PLANKTON_COLORS = ['#9cf5ff', '#4de3ff', '#b8d7ff', '#ff9ec4', '#ffd166'];

export default function PufferArenaCanvas({
  width,
  height,
  centerX,
  centerY,
  rx,
  ry,
  phase,
  dangerStage,
  isDoor = false,
  lowPower = false,
  pufferPosRef,
  fxQueueRef,
}: Props) {
  const seaRef = useRef<HTMLCanvasElement | null>(null);
  const foreRef = useRef<HTMLCanvasElement | null>(null);

  const dimsRef = useRef({ width, height, centerX, centerY, rx, ry });
  dimsRef.current = { width, height, centerX, centerY, rx, ry };

  const phaseRef = useRef<PufferRoomPhase>(phase);
  phaseRef.current = phase;

  const dangerRef = useRef<DangerStage>(dangerStage);
  dangerRef.current = dangerStage;

  const isDoorRef = useRef<boolean>(isDoor);
  isDoorRef.current = isDoor;

  const lowPowerRef = useRef<boolean>(lowPower);
  lowPowerRef.current = lowPower;

  useEffect(() => {
    const seaCanvas = seaRef.current;
    const foreCanvas = foreRef.current;
    if (!seaCanvas || !foreCanvas) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const applySize = () => {
      const w = Math.max(1, Math.round(dimsRef.current.width));
      const h = Math.max(1, Math.round(dimsRef.current.height));
      if (seaCanvas.width !== Math.round(w * dpr) || seaCanvas.height !== Math.round(h * dpr)) {
        seaCanvas.width = Math.round(w * dpr);
        seaCanvas.height = Math.round(h * dpr);
        foreCanvas.width = Math.round(w * dpr);
        foreCanvas.height = Math.round(h * dpr);
      }
      return { w, h };
    };

    applySize();

    const reducedMotion =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || lowPowerRef.current);

    const seaCtx = seaCanvas.getContext('2d');
    const foreCtx = foreCanvas.getContext('2d');
    if (!seaCtx || !foreCtx) return;

    // Seed ambient ocean motes & rising pixel bubbles
    const motes: PlanktonMote[] = Array.from({ length: 34 }, (_, i) => ({
      x: ((i * 97) % 1000) / 1000,
      y: ((i * 233) % 1000) / 1000,
      vx: ((i % 2 === 0 ? 1 : -1) * (4 + (i % 5))) / 1000,
      vy: -(0.008 + (i % 6) * 0.004),
      size: i % 5 === 0 ? 3 : 2,
      alpha: 0.25 + (i % 4) * 0.14,
      phase: i * 0.7,
      color: PLANKTON_COLORS[i % PLANKTON_COLORS.length],
    }));

    const sparks: SparkParticle[] = [];
    const rings: ShockRing[] = [];
    const bolts: BoltStreak[] = [];

    const spawnBurst = (ev: PufferArenaFxEvent) => {
      if (ev.kind === 'hit' || ev.kind === 'heart') {
        const count = ev.intense ? 30 : 18;
        const col = ev.color || '#4de3ff';
        rings.push({
          x: ev.x,
          y: ev.y,
          r: 8,
          maxR: ev.intense ? 82 : 56,
          life: 0,
          maxLife: 0.45,
          color: col,
          lineW: 3,
        });
        for (let i = 0; i < count; i++) {
          const ang = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
          const spd = 75 + Math.random() * (ev.intense ? 190 : 120);
          sparks.push({
            x: ev.x,
            y: ev.y,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 35,
            size: ev.intense && i % 4 === 0 ? 5 : 4,
            life: 0,
            maxLife: 0.55 + Math.random() * 0.35,
            color: i % 5 === 0 ? '#ffffff' : col,
            gravity: 110,
            drag: 0.94,
            kind: ev.kind === 'heart' && i % 3 === 0 ? 'heart' : 'pixel',
          });
        }
      } else if (ev.kind === 'boom') {
        rings.push(
          {
            x: ev.x,
            y: ev.y,
            r: 10,
            maxR: 135,
            life: 0,
            maxLife: 0.52,
            color: '#ff5d8f',
            lineW: 4,
          },
          {
            x: ev.x,
            y: ev.y,
            r: 6,
            maxR: 92,
            life: 0,
            maxLife: 0.42,
            color: '#ffd166',
            lineW: 3,
          }
        );
        const colors = ['#ff5252', '#ff5d8f', '#ffd166', '#ff9f43', '#ffffff'];
        for (let i = 0; i < 42; i++) {
          const ang = (i / 42) * Math.PI * 2 + (Math.random() - 0.5) * 0.22;
          const spd = 110 + Math.random() * 240;
          sparks.push({
            x: ev.x,
            y: ev.y,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 20,
            size: i % 3 === 0 ? 6 : 4,
            life: 0,
            maxLife: 0.65 + Math.random() * 0.35,
            color: colors[i % colors.length],
            gravity: 160,
            drag: 0.93,
            kind: i % 4 === 0 ? 'spine' : 'pixel',
            angle: ang,
          });
        }
      } else if (ev.kind === 'pass' && typeof ev.toX === 'number' && typeof ev.toY === 'number') {
        bolts.push({
          x0: ev.x,
          y0: ev.y,
          x1: ev.toX,
          y1: ev.toY,
          life: 0,
          maxLife: 0.34,
          color: ev.color || '#4de3ff',
        });
        for (let i = 0; i < 6; i++) {
          const t = (i + 1) / 7;
          sparks.push({
            x: ev.x + (ev.toX - ev.x) * t + (Math.random() - 0.5) * 10,
            y: ev.y + (ev.toY - ev.y) * t + (Math.random() - 0.5) * 10,
            vx: (Math.random() - 0.5) * 24,
            vy: -20 - Math.random() * 25,
            size: 3,
            life: 0,
            maxLife: 0.45,
            color: ev.color || '#9cf5ff',
            gravity: -20,
            drag: 0.96,
            kind: 'bubble',
          });
        }
      } else if (ev.kind === 'wake') {
        sparks.push({
          x: ev.x + (Math.random() - 0.5) * 18,
          y: ev.y + (Math.random() - 0.5) * 14,
          vx: (Math.random() - 0.5) * 16,
          vy: -18 - Math.random() * 22,
          size: Math.random() > 0.5 ? 4 : 3,
          life: 0,
          maxLife: 0.65,
          color: dangerRef.current === 'critical' ? '#ff9eb8' : '#b8f4ff',
          gravity: -18,
          drag: 0.98,
          kind: 'bubble',
        });
      }
    };

    const drawSeaFrame = (tSec: number, dt: number, w: number, h: number) => {
      const { centerX: cx, centerY: cy, rx: arx, ry: ary } = dimsRef.current;
      seaCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      seaCtx.clearRect(0, 0, w, h);

      // Soft slowly swaying volumetric water caustic beams over the central clearing
      const rayCount = 4;
      for (let i = 0; i < rayCount; i++) {
        const sway = Math.sin(tSec * 0.45 + i * 1.4) * 26;
        const topX = cx - 220 + i * 145 + sway;
        const botX = topX + 95;
        const beamW = 46 + (i % 2) * 24;
        const grad = seaCtx.createLinearGradient(topX, 0, botX, h * 0.85);
        const alpha = dangerRef.current === 'critical' ? 0.045 : 0.065;
        grad.addColorStop(0, `rgba(116, 224, 255, ${alpha})`);
        grad.addColorStop(0.55, `rgba(77, 227, 255, ${alpha * 0.45})`);
        grad.addColorStop(1, 'rgba(77, 227, 255, 0)');
        seaCtx.fillStyle = grad;
        seaCtx.beginPath();
        seaCtx.moveTo(topX, 0);
        seaCtx.lineTo(topX + beamW, 0);
        seaCtx.lineTo(botX + beamW * 1.65, h * 0.85);
        seaCtx.lineTo(botX - beamW * 0.35, h * 0.85);
        seaCtx.closePath();
        seaCtx.fill();
      }

      // Faint sandy amphitheater contour ring when perches are active (not on Door screen)
      if (!isDoorRef.current) {
        seaCtx.save();
        seaCtx.strokeStyle =
          dangerRef.current === 'critical'
            ? 'rgba(255, 93, 143, 0.22)'
            : 'rgba(130, 208, 255, 0.16)';
        seaCtx.lineWidth = 2;
        seaCtx.setLineDash([6, 10]);
        seaCtx.beginPath();
        seaCtx.ellipse(cx, cy + 10, arx, ary, 0, 0, Math.PI * 2);
        seaCtx.stroke();
        seaCtx.restore();
      }

      // Drifting underwater plankton & pixel bubbles
      for (const m of motes) {
        if (!reducedMotion) {
          m.x += m.vx * dt * 6;
          m.y += m.vy * dt;
          if (m.y < -0.02) {
            m.y = 1.02;
            m.x = Math.random();
          }
          if (m.x < 0) m.x += 1;
          if (m.x > 1) m.x -= 1;
        }
        const px = Math.round(m.x * w + Math.sin(tSec * 1.1 + m.phase) * 7);
        const py = Math.round(m.y * h);
        const pulse = 0.65 + 0.35 * Math.sin(tSec * 2.1 + m.phase);
        seaCtx.globalAlpha = m.alpha * pulse;
        seaCtx.fillStyle = m.color;
        seaCtx.fillRect(px, py, m.size, m.size);
      }
      seaCtx.globalAlpha = 1;
    };

    const drawForeFrame = (tSec: number, dt: number, w: number, h: number) => {
      foreCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      foreCtx.clearRect(0, 0, w, h);

      if (reducedMotion) return;

      // Consume queued FX events cleanly inside the RAF loop
      if (fxQueueRef.current.length > 0) {
        const queued = fxQueueRef.current.splice(0, fxQueueRef.current.length);
        for (const ev of queued) spawnBurst(ev);
      }

      // Passive wake bubbles from flying or furious pufferfish
      const pPos = pufferPosRef.current;
      if (pPos && (pPos.flying || dangerRef.current === 'critical')) {
        if (Math.random() < (pPos.flying ? 0.55 : 0.25)) {
          spawnBurst({ seq: 0, kind: 'wake', x: pPos.x, y: pPos.y });
        }
      }

      // Celebratory gold & cyan shimmer confetti in finished phase
      if (phaseRef.current === 'finished' && sparks.length < 40 && Math.random() < 0.28) {
        sparks.push({
          x: Math.random() * w,
          y: -8,
          vx: (Math.random() - 0.5) * 45,
          vy: 55 + Math.random() * 55,
          size: 4,
          life: 0,
          maxLife: 2.2,
          color: Math.random() > 0.4 ? '#ffd166' : '#4de3ff',
          gravity: 12,
          drag: 0.995,
          kind: 'pixel',
        });
      }

      // Draw & step glowing pass streaks
      for (let i = bolts.length - 1; i >= 0; i--) {
        const b = bolts[i];
        b.life += dt;
        if (b.life >= b.maxLife) {
          bolts.splice(i, 1);
          continue;
        }
        const prog = b.life / b.maxLife;
        const alpha = 1 - prog;
        foreCtx.save();
        foreCtx.globalAlpha = alpha * 0.9;
        foreCtx.strokeStyle = b.color;
        foreCtx.lineWidth = 3;
        foreCtx.setLineDash([8, 6]);
        foreCtx.beginPath();
        const curX = b.x0 + (b.x1 - b.x0) * Math.min(1, prog * 1.6);
        const curY = b.y0 + (b.y1 - b.y0) * Math.min(1, prog * 1.6);
        foreCtx.moveTo(b.x0, b.y0);
        foreCtx.lineTo(curX, curY);
        foreCtx.stroke();
        foreCtx.restore();
      }

      // Draw & step pixel shockwave rings
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i];
        r.life += dt;
        if (r.life >= r.maxLife) {
          rings.splice(i, 1);
          continue;
        }
        const p = r.life / r.maxLife;
        const curR = r.r + (r.maxR - r.r) * (1 - (1 - p) * (1 - p));
        foreCtx.save();
        foreCtx.globalAlpha = (1 - p) * 0.85;
        foreCtx.strokeStyle = r.color;
        foreCtx.lineWidth = Math.max(1.5, r.lineW * (1 - p * 0.5));
        foreCtx.beginPath();
        foreCtx.arc(Math.round(r.x), Math.round(r.y), Math.round(curR), 0, Math.PI * 2);
        foreCtx.stroke();
        foreCtx.restore();
      }

      // Draw & step crisp pixel particles (confetti, bubbles, spines, hearts)
      for (let i = sparks.length - 1; i >= 0; i--) {
        const sp = sparks[i];
        sp.life += dt;
        if (sp.life >= sp.maxLife) {
          sparks.splice(i, 1);
          continue;
        }
        sp.vx *= sp.drag;
        sp.vy = sp.vy * sp.drag + sp.gravity * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;

        const alpha = clamp(1 - Math.pow(sp.life / sp.maxLife, 1.8), 0, 1);
        foreCtx.globalAlpha = alpha;
        const rx = Math.round(sp.x);
        const ry = Math.round(sp.y);

        if (sp.kind === 'bubble') {
          foreCtx.strokeStyle = sp.color;
          foreCtx.lineWidth = 1.5;
          foreCtx.strokeRect(rx, ry, sp.size, sp.size);
        } else if (sp.kind === 'spine') {
          foreCtx.save();
          foreCtx.translate(rx, ry);
          foreCtx.rotate(sp.angle || 0);
          foreCtx.fillStyle = sp.color;
          foreCtx.fillRect(-5, -2, 10, 4);
          foreCtx.restore();
        } else if (sp.kind === 'heart') {
          foreCtx.fillStyle = '#ff5d8f';
          foreCtx.fillRect(rx - 3, ry - 2, 2, 2);
          foreCtx.fillRect(rx + 1, ry - 2, 2, 2);
          foreCtx.fillRect(rx - 3, ry, 6, 2);
          foreCtx.fillRect(rx - 1, ry + 2, 2, 2);
        } else {
          foreCtx.fillStyle = sp.color;
          foreCtx.fillRect(rx, ry, sp.size, sp.size);
        }
      }
      foreCtx.globalAlpha = 1;
      void tSec;
    };

    if (reducedMotion) {
      const { w, h } = applySize();
      drawSeaFrame(0, 0.016, w, h);
      drawForeFrame(0, 0.016, w, h);
      return;
    }

    let rafId = 0;
    let lastMs = performance.now();
    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.004, (nowMs - lastMs) / 1000));
      lastMs = nowMs;
      const { w, h } = applySize();
      drawSeaFrame(nowMs / 1000, dt, w, h);
      drawForeFrame(nowMs / 1000, dt, w, h);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [pufferPosRef, fxQueueRef]);

  return (
    <>
      <canvas ref={seaRef} class="ds-sea" aria-hidden="true" />
      <canvas ref={foreRef} class="ds-fore" aria-hidden="true" />
    </>
  );
}
