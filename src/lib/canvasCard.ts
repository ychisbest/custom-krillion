import { TIER_META, getDepthMilestone, type RoundResult } from './types.ts';

export interface ShareCardPayload {
  diveTitle: string;
  playerName: string;
  totalDepth: number;
  totalScore: number;
  beatPercent: number | null;
  rounds: RoundResult[];
  shareUrl: string;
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

/**
 * Renders a crisp 1080x1920 (9:16) Retro Pixel Abyssal Result Card PNG Data URL.
 * Matches krillion.io visual language: #050a14 abyss, sharp double-pixel frames, scanlines, chromatic title.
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

  // Sharp Double-Pixel Outer Frame
  ctx.strokeStyle = '#1b3050';
  ctx.lineWidth = 8;
  ctx.strokeRect(48, 56, W - 96, H - 112);
  ctx.strokeStyle = '#4de3ff';
  ctx.lineWidth = 3;
  ctx.strokeRect(64, 72, W - 128, H - 144);

  // Chromatic Brand Wordmark
  ctx.font = '700 52px VT323, ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#ff5d8f';
  ctx.fillText('CUSTOM KRILLION', 108, 162);
  ctx.fillStyle = '#4de3ff';
  ctx.fillText('CUSTOM KRILLION', 114, 156);
  ctx.fillStyle = '#e8f1ff';
  ctx.fillText('CUSTOM KRILLION', 111, 159);

  // Dive Title
  ctx.fillStyle = '#e8f1ff';
  ctx.font = '700 48px VT323, ui-monospace, monospace';
  const titleLines = wrapText(ctx, payload.diveTitle.toUpperCase(), W - 220).slice(0, 2);
  titleLines.forEach((line, i) => {
    ctx.fillText(line, 110, 248 + i * 56);
  });

  // Giant Pixel Depth Display
  const depthY = 470;
  ctx.fillStyle = milestone.accent;
  ctx.font = '700 170px VT323, ui-monospace, monospace';
  ctx.fillText(`${payload.totalDepth.toLocaleString()}m`, 110, depthY);

  ctx.fillStyle = '#4de3ff';
  ctx.font = '700 38px VT323, ui-monospace, monospace';
  ctx.fillText(`${milestone.zone} · ${milestone.landmark.toUpperCase()}`, 110, depthY + 58);

  ctx.fillStyle = '#7d93b8';
  ctx.font = '400 34px VT323, ui-monospace, monospace';
  const statsLine =
    payload.beatPercent !== null
      ? `DIVER: ${payload.playerName || 'ANON'}  ·  ${payload.totalScore} PTS  ·  DEEPER THAN ${payload.beatPercent}%`
      : `DIVER: ${payload.playerName || 'ANON'}  ·  ${payload.totalScore} PTS  ·  ${payload.rounds.length} ROUNDS`;
  ctx.fillText(statsLine.slice(0, 58), 110, depthY + 108);

  // Sharp Pixel Rarity Tile Strip
  const swatchStartY = 630;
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

  // Round-by-round breakdown (up to 7 rows)
  let rowY = 760;
  const shownRounds = payload.rounds.slice(0, 7);
  for (const r of shownRounds) {
    ctx.fillStyle = '#0a1523';
    ctx.fillRect(110, rowY, W - 220, 112);
    ctx.strokeStyle = '#1b3050';
    ctx.lineWidth = 3;
    ctx.strokeRect(110, rowY, W - 220, 112);

    const tierColor = r.matchedAnswer ? TIER_META[r.matchedAnswer.tier].color : '#5d739c';
    ctx.fillStyle = tierColor;
    ctx.fillRect(110, rowY, 12, 112);

    ctx.fillStyle = '#7d93b8';
    ctx.font = '400 28px VT323, ui-monospace, monospace';
    ctx.fillText(`R${r.promptIdx + 1}: ${r.promptText.toUpperCase().slice(0, 48)}`, 144, rowY + 42);

    ctx.fillStyle = '#e8f1ff';
    ctx.font = '700 36px VT323, ui-monospace, monospace';
    const ansLabel = r.matchedAnswer
      ? `“${r.matchedAnswer.text}” · ${TIER_META[r.matchedAnswer.tier].label} (+${r.metersGained}m)`
      : `NOTHING LANDED · +0M`;
    ctx.fillText(ansLabel.slice(0, 46), 144, rowY + 88);

    rowY += 130;
  }

  // Footer CTA Box
  ctx.fillStyle = '#101d33';
  ctx.fillRect(110, H - 220, W - 220, 94);
  ctx.strokeStyle = '#ff5d8f';
  ctx.lineWidth = 4;
  ctx.strokeRect(110, H - 220, W - 220, 94);

  ctx.fillStyle = '#e8f1ff';
  ctx.font = '700 34px VT323, ui-monospace, monospace';
  ctx.fillText(`PLAY OR MAKE YOUR OWN → ${payload.shareUrl.replace(/^https?:\/\//, '')}`, 142, H - 162);

  return canvas.toDataURL('image/png');
}
