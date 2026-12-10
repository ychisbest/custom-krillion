import type { RarityTier } from './types.ts';

const MUTE_KEY = 'ck_sound_muted';

class AbyssalAudio {
  private ctx: AudioContext | null = null;
  private sfxGain: GainNode | null = null;
  private muted = false;
  private lastTapMs = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        this.muted = localStorage.getItem(MUTE_KEY) === '1';
      } catch {
        this.muted = false;
      }
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
      } catch {}
      if (this.sfxGain) {
        this.sfxGain.gain.value = this.muted ? 0 : 0.75;
      }
      window.dispatchEvent(new CustomEvent<{ muted: boolean }>('ck:audio-change', { detail: { muted: this.muted } }));
    }
    return this.muted;
  }

  private ensureCtx(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new Ctor();
      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = this.muted ? 0 : 0.75;
      this.sfxGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private env(gain: GainNode, start: number, attack: number, peak: number, dur: number): void {
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(peak, start + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + attack + dur);
  }

  private tone(opts: {
    type?: OscillatorType;
    f0: number;
    f1?: number;
    dur?: number;
    a?: number;
    peak?: number;
    lp?: number;
    delay?: number;
  }): void {
    const ctx = this.ensureCtx();
    if (!ctx || !this.sfxGain) return;
    const { type = 'sine', f0, f1, dur = 0.2, a = 0.005, peak = 0.24, lp, delay = 0 } = opts;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    if (f1 !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
    }
    const g = ctx.createGain();
    this.env(g, t, a, peak, dur);
    let node: AudioNode = osc;
    if (lp) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = lp;
      osc.connect(filter);
      node = filter;
    }
    node.connect(g);
    g.connect(this.sfxGain);
    osc.start(t);
    osc.stop(t + dur + a + 0.05);
  }

  private noise(opts: {
    dur?: number;
    lp?: number;
    hp?: number;
    peak?: number;
    a?: number;
    delay?: number;
    sweepTo?: number;
  }): void {
    const ctx = this.ensureCtx();
    if (!ctx || !this.sfxGain) return;
    const { dur = 0.3, lp = 1200, hp, peak = 0.18, a = 0.004, delay = 0, sweepTo } = opts;
    const t = ctx.currentTime + delay;
    const len = Math.max(1, Math.ceil(ctx.sampleRate * (dur + 0.1)));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const lpFilter = ctx.createBiquadFilter();
    lpFilter.type = 'lowpass';
    lpFilter.frequency.setValueAtTime(lp, t);
    if (sweepTo) {
      lpFilter.frequency.exponentialRampToValueAtTime(Math.max(40, sweepTo), t + dur);
    }
    src.connect(lpFilter);

    let lastNode: AudioNode = lpFilter;
    if (hp) {
      const hpFilter = ctx.createBiquadFilter();
      hpFilter.type = 'highpass';
      hpFilter.frequency.value = hp;
      lpFilter.connect(hpFilter);
      lastNode = hpFilter;
    }

    const g = ctx.createGain();
    this.env(g, t, a, peak, dur);
    lastNode.connect(g);
    g.connect(this.sfxGain);
    src.start(t);
    src.stop(t + dur + 0.08);
  }

  private arp(
    freqs: number[],
    opts: { type?: OscillatorType; step?: number; dur?: number; peak?: number; lp?: number; delay?: number } = {}
  ): void {
    const { type = 'triangle', step = 0.12, dur = 0.5, peak = 0.15, lp, delay = 0 } = opts;
    freqs.forEach((f, idx) => {
      this.tone({ type, f0: f, dur, peak, lp, delay: delay + idx * step });
    });
  }

  playBegin(): void {
    this.noise({ dur: 1.0, lp: 2000, sweepTo: 240, peak: 0.14 });
    this.tone({ f0: 110, f1: 48, dur: 1.0, peak: 0.24 });
    this.tone({ type: 'triangle', f0: 784, dur: 0.45, peak: 0.11, lp: 3000 });
    this.tone({ type: 'triangle', f0: 523, dur: 0.65, peak: 0.11, lp: 3000, delay: 0.2 });
  }

  playSonarPing(): void {
    this.tone({ f0: 980, f1: 640, dur: 0.35, a: 0.012, peak: 0.11 });
  }

  playSubmit(): void {
    this.tone({ f0: 1150, dur: 0.16, a: 0.003, peak: 0.14 });
  }

  playSink(durationMs = 1150): void {
    const durSec = Math.max(0.6, Math.min(3.6, durationMs / 1000));
    this.tone({ f0: 1150, f1: 180, dur: durSec * 0.85, a: 0.01, peak: 0.085 });
    this.noise({ dur: durSec, lp: 1400, sweepTo: 180, peak: 0.14 });
    this.tone({ f0: 300, f1: 52, dur: durSec, peak: 0.11 });
  }

  playTierLine(tierIdx = 0): void {
    const base = 620 + Math.min(5, Math.max(0, tierIdx)) * 115;
    this.tone({ type: 'triangle', f0: base, f1: base * 1.85, dur: 0.075, peak: 0.12, lp: 2800 });
  }

  playCrankTick(): void {
    this.tone({ type: 'square', f0: 520, f1: 280, dur: 0.032, a: 0.002, peak: 0.06, lp: 1800 });
  }

  playGoldIgnite(): void {
    this.arp([659, 880, 1175], { type: 'triangle', step: 0.055, dur: 0.28, peak: 0.09, lp: 3200 });
  }

  playBlub(): void {
    const pitch = 0.85 + Math.random() * 0.45;
    this.tone({ f0: 260 * pitch, f1: 720 * pitch, dur: 0.13, peak: 0.2, lp: 2200 });
    this.noise({ dur: 0.05, lp: 1800, hp: 700, peak: 0.05 });
  }

  playSurface(): void {
    this.noise({ dur: 1.4, lp: 300, sweepTo: 3000, peak: 0.14 });
    this.tone({ f0: 80, f1: 600, dur: 1.3, peak: 0.08 });
  }

  playHit(tier: RarityTier): void {
    if (tier === 'plankton' || tier === 'too_clever') {
      // land_small
      this.tone({ f0: 140, f1: 70, dur: 0.25, peak: 0.24, lp: 600 });
      this.noise({ dur: 0.14, lp: 500, peak: 0.09 });
      return;
    }
    if (tier === 'krillion') {
      // krillion golden fanfare
      this.tone({ f0: 60, f1: 40, dur: 1.1, peak: 0.28 });
      this.arp([784, 988, 1175, 1568], { step: 0.12, dur: 0.65, peak: 0.15, lp: 3000 });
      this.noise({ dur: 1.2, lp: 2500, hp: 1200, peak: 0.05, delay: 0.25 });
      return;
    }
    // land_big (schooler, rare, deep_cut)
    this.tone({ f0: 80, f1: 45, dur: 0.55, peak: 0.3 });
    this.noise({ dur: 0.65, lp: 900, sweepTo: 200, peak: 0.16, delay: 0.02 });
    this.tone({ type: 'triangle', f0: 523, dur: 0.38, peak: 0.09, delay: 0.14 });
  }

  playNoEcho(): void {
    this.noise({ dur: 0.2, lp: 420, peak: 0.16 });
    this.tone({ f0: 150, f1: 62, dur: 0.32, peak: 0.18, lp: 700 });
  }

  playTick(): void {
    this.tone({ f0: 880, dur: 0.07, peak: 0.13 });
    this.tone({ f0: 880, dur: 0.05, peak: 0.05, delay: 0.11 });
  }

  playKeyTap(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - this.lastTapMs < 40) return;
    this.lastTapMs = now;
    this.tone({ f0: 520 + Math.random() * 90, dur: 0.025, peak: 0.028 });
  }

  playPufferInflate(critical = false): void {
    this.tone({
      type: 'triangle',
      f0: critical ? 280 : 180,
      f1: critical ? 520 : 320,
      dur: 0.16,
      peak: 0.16,
      lp: 1600,
    });
    this.noise({ dur: 0.12, lp: critical ? 1900 : 1100, peak: 0.08 });
  }

  playPufferHeartbeat(critical = false): void {
    this.tone({ f0: critical ? 130 : 96, f1: 68, dur: 0.09, peak: critical ? 0.22 : 0.12, lp: 550 });
    this.tone({
      type: 'square',
      f0: critical ? 920 : 620,
      dur: 0.04,
      peak: critical ? 0.09 : 0.045,
      delay: 0.08,
    });
  }

  playPufferPass(tier: RarityTier, gainedHeart = false): void {
    const pitchByTier: Record<RarityTier, number> = {
      plankton: 440,
      too_clever: 523,
      schooler: 659,
      rare: 784,
      deep_cut: 988,
      krillion: 1175,
    };
    const base = pitchByTier[tier] || 523;
    this.tone({ type: 'triangle', f0: base, f1: base * 1.4, dur: 0.14, peak: 0.18, lp: 2800 });
    if (gainedHeart) {
      this.arp([659, 880, 1175, 1568], { type: 'triangle', step: 0.05, dur: 0.35, peak: 0.15, delay: 0.05 });
    }
  }

  playPufferDuplicate(): void {
    this.tone({ type: 'sawtooth', f0: 210, f1: 140, dur: 0.18, peak: 0.16, lp: 850 });
    this.tone({ type: 'sawtooth', f0: 190, f1: 120, dur: 0.18, peak: 0.14, lp: 850, delay: 0.11 });
  }

  playPufferExplode(): void {
    this.noise({ dur: 0.72, lp: 2600, sweepTo: 180, peak: 0.34 });
    this.tone({ f0: 150, f1: 38, dur: 0.65, peak: 0.32, lp: 500 });
    this.tone({ type: 'square', f0: 320, f1: 90, dur: 0.3, peak: 0.14, delay: 0.02 });
  }
}

export const abyssalAudio = new AbyssalAudio();
