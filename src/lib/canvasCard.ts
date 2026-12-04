import { TIER_META, getDepthMilestone, type RoundResult } from './types.ts';

export interface ShareCardPayload {
  diveTitle: string;
  playerName: string;
  totalDepth: number;
  totalScore: number;
  beatPercent: number | null;
  rounds: RoundResult[];
  shareUrl: string;
  diveCode?: string | null;
  funnyMiss?: string;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && cur) {
      lines.push(cur);
      cur = w;
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function maskFunnyMiss(raw: string | undefined): string {
  const clean = String(raw || '').trim();
  if (clean.length <= 2) return '';
  return `${clean.slice(0, 2)}${'•'.repeat(Math.min(5, clean.length - 2))}`;
}

/**
 * Renders a crisp 1080x1920 (9:16) Spoiler-Free Retro Pixel Result Card PNG Data URL.
 * Hides exact winning words to preserve mystery while lifting the 6-char /c code above social safe zones.
 */
export function renderResultCardPng(payload: ShareCardPayload): string {
  const canvas = document.createElement('canvas');
  const W = 1080;
  const H = 1920;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // 1. Deep abyssal vertical ocean gradient
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#0d1e38');
  grad.addColorStop(0.28, '#0b1526');
  grad.addColorStop(0.65, '#050a14');
  grad.addColorStop(1, '#020409');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle CRT horizontal scanlines
  ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
  for (let y = 0; y < H; y += 6) {
    ctx.fillRect(0, y, W, 2);
  }

  const milestone = getDepthMilestone(payload.totalDepth);
  const cleanCode = (payload.diveCode || '').trim().toUpperCase();

  // Sharp Double-Pixel Outer Frame
  ctx.strokeStyle = '#1b3050';
  ctx.lineWidth = 8;
  ctx.strokeRect(48, 56, W - 96, H - 112);
  ctx.strokeStyle = '#4de3ff';
  ctx.lineWidth = 3;
  ctx.strokeRect(64, 72, W - 128, H - 144);

  // Chromatic Brand Wordmark + Optional Top Code Chip
  ctx.font = '700 50px VT323, ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#ff5d8f';
  ctx.fillText('CUSTOM KRILLION', 108, 158);
  ctx.fillStyle = '#4de3ff';
  ctx.fillText('CUSTOM KRILLION', 114, 152);
  ctx.fillStyle = '#e8f1ff';
  ctx.fillText('CUSTOM KRILLION', 111, 155);

  if (cleanCode) {
    ctx.fillStyle = '#0e223d';
    ctx.fillRect(W - 350, 110, 242, 54);
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 3;
    ctx.strokeRect(W - 350, 110, 242, 54);
    ctx.fillStyle = '#ffd166';
    ctx.font = '700 32px VT323, ui-monospace, monospace';
    ctx.fillText(`CODE: ${cleanCode}`, W - 332, 146);
  }

  // Dive Title
  ctx.fillStyle = '#e8f1ff';
  ctx.font = '700 48px VT323, ui-monospace, monospace';
  const titleLines = wrapText(ctx, payload.diveTitle.toUpperCase(), W - 220).slice(0, 2);
  titleLines.forEach((line, i) => {
    ctx.fillText(line, 110, 240 + i * 54);
  });

  // Giant Pixel Depth Display
  const depthY = 456;
  ctx.fillStyle = milestone.accent;
  ctx.font = '700 172px VT323, ui-monospace, monospace';
  ctx.fillText(`${payload.totalDepth.toLocaleString()}m`, 110, depthY);

  ctx.fillStyle = '#4de3ff';
  ctx.font = '700 38px VT323, ui-monospace, monospace';
  ctx.fillText(`${milestone.zone} · ${milestone.landmark.toUpperCase()}`, 110, depthY + 56);

  ctx.fillStyle = '#7d93b8';
  ctx.font = '400 34px VT323, ui-monospace, monospace';
  const statsLine =
    payload.beatPercent !== null
      ? `DIVER: ${payload.playerName || 'ANON'}  ·  ${payload.totalScore} PTS  ·  BEAT ${payload.beatPercent}%`
      : `DIVER: ${payload.playerName || 'ANON'}  ·  ${payload.totalScore} PTS  ·  ${payload.rounds.length} ROUNDS`;
  ctx.fillText(statsLine.slice(0, 58), 110, depthY + 104);

  // Sharp Pixel Rarity Tile Strip
  const swatchStartY = 604;
  const maxCells = Math.min(10, payload.rounds.length);
  const cellSize = 68;
  const gap = 16;
  for (let i = 0; i < maxCells; i++) {
    const r = payload.rounds[i];
    const color = r.matchedAnswer ? TIER_META[r.matchedAnswer.tier].color : '#3d4f6e';
    ctx.fillStyle = '#050a14';
    ctx.fillRect(108 + i * (cellSize + gap), swatchStartY - 2, cellSize + 4, cellSize + 4);
    ctx.fillStyle = color;
    ctx.fillRect(110 + i * (cellSize + gap), swatchStartY, cellSize, cellSize);
  }

  // Spoiler-Free Round-by-Round Bar Breakdown (max 5 rows; NEVER prints exact answer words!)
  let rowY = 720;
  const shownRounds = payload.rounds.slice(0, 5);
  for (const r of shownRounds) {
    ctx.fillStyle = '#0a1523';
    ctx.fillRect(110, rowY, W - 220, 112);
    ctx.strokeStyle = '#1b3050';
    ctx.lineWidth = 3;
    ctx.strokeRect(110, rowY, W - 220, 112);

    const tierColor = r.matchedAnswer ? TIER_META[r.matchedAnswer.tier].color : '#5d739c';
    ctx.fillStyle = tierColor;
    ctx.fillRect(110, rowY, 14, 112);

    ctx.fillStyle = '#9bb0d3';
    ctx.font = '400 28px VT323, ui-monospace, monospace';
    ctx.fillText(`R${r.promptIdx + 1}: ${r.promptText.toUpperCase().slice(0, 50)}`, 144, rowY + 40);

    // Draw proportional depth meter bar + tier label (spoiler-free)
    const pctFill = r.matchedAnswer
      ? Math.max(0.18, Math.min(1, TIER_META[r.matchedAnswer.tier].points / 120))
      : 0.08;
    ctx.fillStyle = '#050a14';
    ctx.fillRect(144, rowY + 60, 320, 26);
    ctx.fillStyle = tierColor;
    ctx.fillRect(144, rowY + 60, Math.round(320 * pctFill), 26);

    ctx.fillStyle = r.matchedAnswer ? tierColor : '#7d93b8';
    ctx.font = '700 32px VT323, ui-monospace, monospace';
    const tierSummary = r.matchedAnswer
      ? `${TIER_META[r.matchedAnswer.tier].label} · +${r.metersGained.toLocaleString()}M (ANSWER SEALED)`
      : `NO ECHO · +0M`;
    ctx.fillText(tierSummary.slice(0, 38), 482, rowY + 83);

    rowY += 128;
  }

  if (payload.rounds.length > 5) {
    ctx.fillStyle = '#7d93b8';
    ctx.font = '400 28px VT323, ui-monospace, monospace';
    ctx.fillText(`+ ${payload.rounds.length - 5} MORE ROUNDS SEALED IN LIVE CHALLENGE`, 110, rowY + 12);
    rowY += 42;
  }

  // Optional Masked Wildest No-Echo Taunt Line
  const maskedMiss = maskFunnyMiss(payload.funnyMiss);
  if (maskedMiss) {
    ctx.fillStyle = '#12192b';
    ctx.fillRect(110, Math.min(1396, rowY + 8), W - 220, 62);
    ctx.strokeStyle = '#ff9f43';
    ctx.lineWidth = 2;
    ctx.strokeRect(110, Math.min(1396, rowY + 8), W - 220, 62);
    ctx.fillStyle = '#ff9f43';
    ctx.font = '700 32px VT323, ui-monospace, monospace';
    ctx.fillText(`WILDEST NO-ECHO: "${maskedMiss.toUpperCase()}" · THINK YOU CAN BEAT THAT?`, 134, Math.min(1396, rowY + 8) + 42);
  }

  // Anti-Link-Blocking Footer Code Box Lifted Safely Above Bottom TikTok/IG Safe Zone (y=1476..1616)
  ctx.fillStyle = '#101d33';
  ctx.fillRect(110, 1476, W - 220, 142);
  ctx.strokeStyle = '#ff5d8f';
  ctx.lineWidth = 5;
  ctx.strokeRect(110, 1476, W - 220, 142);

  if (cleanCode) {
    ctx.fillStyle = '#ffd166';
    ctx.font = '700 54px VT323, ui-monospace, monospace';
    ctx.fillText(`PLAY AT CUSTOMKRILLION.COM/C`, 144, 1538);
    ctx.fillStyle = '#4de3ff';
    ctx.font = '700 44px VT323, ui-monospace, monospace';
    ctx.fillText(`SHORT CODE: ${cleanCode} · BEAT ${payload.totalDepth.toLocaleString()}M`, 144, 1594);
  } else {
    ctx.fillStyle = '#e8f1ff';
    ctx.font = '700 42px VT323, ui-monospace, monospace';
    ctx.fillText('PLAY OR MAKE YOUR OWN IN 15 SECONDS', 144, 1538);
    ctx.fillStyle = '#4de3ff';
    ctx.font = '700 36px VT323, ui-monospace, monospace';
    ctx.fillText(payload.shareUrl.replace(/^https?:\/\//, '').slice(0, 44).toUpperCase(), 144, 1592);
  }

  return canvas.toDataURL('image/png');
}
