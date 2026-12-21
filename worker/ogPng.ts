/**
 * Zero-dependency 1200x630 Dynamic Pixel-Art PNG Generator for Custom Krillion /og/:code.png.
 * Renders crisp 600x315 virtual pixels upscaled 2x using Web-standard CompressionStream('deflate').
 * Strictly avoids rendering unmoderated funny_miss strings to prevent social CDN abuse.
 */

export interface DynamicOgOptions {
  code: string;
  title: string;
  creator: string;
  promptCount: number;
  plays: number;
  topDepth: number;
  playerCount: number;
  topLeader?: string;
  firstPrompt?: string;
  vsParam?: string;
}

const VW = 600;
const VH = 315;
const OUT_W = VW * 2; // 1200
const OUT_H = VH * 2; // 630

const BLOCKED_OG_RE = /\b(porn|xxx|nigger|faggot|kys|child\s*porn|fuck|shit|bitch|cunt|whore|slut)\b/i;
const URL_LIKE_RE = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|co|me|gg|tv|app|xyz|link|us|uk|ca|info|ly)\S*/gi;

// Compact 5x7 uppercase bitmap font (each string is 7 rows of 5 bits, '1' = lit pixel)
const FONT_5X7: Record<string, readonly string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '10000', '11110', '00001', '00001', '11110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00100', '00100'],
  ',': ['00000', '00000', '00000', '00000', '00100', '00100', '01000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  "'": ['00100', '00100', '01000', '00000', '00000', '00000', '00000'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '>': ['10000', '01000', '00100', '00010', '00100', '01000', '10000'],
  '|': ['00100', '00100', '00100', '00100', '00100', '00100', '00100'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '"': ['01010', '01010', '00000', '00000', '00000', '00000', '00000'],
};

type RGBA = readonly [number, number, number, number];

function parseHex(hex: string, alpha = 255): RGBA {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
    alpha,
  ];
}

const COL = {
  borderOut: parseHex('#1b3050'),
  borderIn: parseHex('#4de3ff', 140),
  panel: parseHex('#0a1523'),
  panelAlt: parseHex('#101d33'),
  codeBg: parseHex('#0e223d'),
  pink: parseHex('#ff5d8f'),
  cyan: parseHex('#4de3ff'),
  gold: parseHex('#ffd166'),
  lavender: parseHex('#9d7bff'),
  red: parseHex('#ff5252'),
  slate: parseHex('#8fa3c4'),
  muted: parseHex('#7d93b8'),
  white: parseHex('#e8f1ff'),
  shadow: parseHex('#030712'),
  black: parseHex('#050a14'),
} as const;

function sanitizeOgText(raw: string, fallback: string, maxLen: number): string {
  const cleaned = String(raw || '')
    .replace(/[—–]/g, '-')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, ' ')
    .replace(URL_LIKE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || BLOCKED_OG_RE.test(cleaned)) {
    return fallback;
  }
  const upper = cleaned.toUpperCase();
  let ascii = '';
  for (let i = 0; i < upper.length && ascii.length < maxLen; i += 1) {
    const ch = upper[i];
    ascii += FONT_5X7[ch] ? ch : ' ';
  }
  const collapsed = ascii.replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return collapsed || fallback;
}

function wrapBitmapText(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const word = w.length > maxCharsPerLine ? w.slice(0, maxCharsPerLine) : w;
    const candidate = cur ? `${cur} ${word}` : word;
    if (candidate.length > maxCharsPerLine && cur) {
      lines.push(cur);
      cur = word;
      if (lines.length >= maxLines) break;
    } else {
      cur = candidate;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }
  return lines.slice(0, maxLines);
}

function fillRect(buf: Uint8Array, x: number, y: number, w: number, h: number, c: RGBA): void {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(VW, Math.round(x + w));
  const y1 = Math.min(VH, Math.round(y + h));
  const [r, g, b, a] = c;
  if (a <= 0) return;

  for (let py = y0; py < y1; py += 1) {
    for (let px = x0; px < x1; px += 1) {
      const idx = (py * VW + px) * 4;
      if (a >= 255) {
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = 255;
      } else {
        const inv = 255 - a;
        buf[idx] = (buf[idx] * inv + r * a) >> 8;
        buf[idx + 1] = (buf[idx + 1] * inv + g * a) >> 8;
        buf[idx + 2] = (buf[idx + 2] * inv + b * a) >> 8;
        buf[idx + 3] = 255;
      }
    }
  }
}

function strokeRect(
  buf: Uint8Array,
  x: number,
  y: number,
  w: number,
  h: number,
  t: number,
  c: RGBA
): void {
  fillRect(buf, x, y, w, t, c);
  fillRect(buf, x, y + h - t, w, t, c);
  fillRect(buf, x, y, t, h, c);
  fillRect(buf, x + w - t, y, t, h, c);
}

function drawText(
  buf: Uint8Array,
  text: string,
  x: number,
  y: number,
  scale: number,
  color: RGBA
): void {
  const step = 6 * scale;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const glyph = FONT_5X7[ch] || FONT_5X7[' '];
    const gx = x + i * step;
    for (let row = 0; row < 7; row += 1) {
      const bits = glyph[row];
      for (let col = 0; col < 5; col += 1) {
        if (bits[col] === '1') {
          fillRect(buf, gx + col * scale, y + row * scale, scale, scale, color);
        }
      }
    }
  }
}

function measureTextWidth(text: string, scale: number): number {
  if (!text) return 0;
  return (text.length * 6 - 1) * scale;
}

function drawBackground(buf: Uint8Array): void {
  const stops: Array<[number, number, number, number]> = [
    [0, 13, 30, 56], // #0d1e38
    [0.55, 5, 10, 20], // #050a14
    [1, 2, 4, 9], // #020409
  ];
  for (let y = 0; y < VH; y += 1) {
    const t = y / (VH - 1);
    const s0 = t <= 0.55 ? stops[0] : stops[1];
    const s1 = t <= 0.55 ? stops[1] : stops[2];
    const localT = t <= 0.55 ? t / 0.55 : (t - 0.55) / 0.45;
    let r = Math.round(s0[1] + (s1[1] - s0[1]) * localT);
    let g = Math.round(s0[2] + (s1[2] - s0[2]) * localT);
    let b = Math.round(s0[3] + (s1[3] - s0[3]) * localT);
    // Crisp CRT horizontal scanlines
    if (y % 3 === 0) {
      r = (r * 204) >> 8;
      g = (g * 204) >> 8;
      b = (b * 204) >> 8;
    }
    for (let x = 0; x < VW; x += 1) {
      const idx = (y * VW + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function writeU32BE(out: Uint8Array, offset: number, val: number): void {
  out[offset] = (val >>> 24) & 0xff;
  out[offset + 1] = (val >>> 16) & 0xff;
  out[offset + 2] = (val >>> 8) & 0xff;
  out[offset + 3] = val & 0xff;
}

function makeChunk(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + payload.length);
  writeU32BE(out, 0, payload.length);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  const crc = crc32(out.subarray(4, 8 + payload.length));
  writeU32BE(out, 8 + payload.length, crc);
  return out;
}

async function zlibCompress(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const compressedPromise = new Response(cs.readable).arrayBuffer();
  await writer.write(raw as unknown as BufferSource);
  await writer.close();
  return new Uint8Array(await compressedPromise);
}

export async function renderDynamicOgPng(opts: DynamicOgOptions): Promise<Uint8Array> {
  const vBuf = new Uint8Array(VW * VH * 4);
  drawBackground(vBuf);

  // Double-pixel outer frame
  fillRect(vBuf, 18, 18, VW - 36, VH - 36, [10, 21, 35, 220]);
  strokeRect(vBuf, 18, 18, VW - 36, VH - 36, 4, COL.borderOut);
  strokeRect(vBuf, 26, 26, VW - 52, VH - 52, 1, COL.borderIn);

  const safeCode = sanitizeOgText(opts.code, 'KRIL26', 10);
  const safeTitle = sanitizeOgText(opts.title, 'CUSTOM KRILLION DEEP-SEA DIVE', 52);
  const safeCreator = sanitizeOgText(opts.creator, 'DIVER', 18);
  const safePrompts = Math.max(1, Math.min(100, Math.round(Number(opts.promptCount) || 5)));
  const safePlays = Math.max(0, Math.round(Number(opts.plays) || 0));
  const safeTopDepth = Math.max(0, Math.round(Number(opts.topDepth) || 0));
  const safePlayers = Math.max(0, Math.round(Number(opts.playerCount) || 0));
  const safeLeader = sanitizeOgText(opts.topLeader || '', '', 18);
  const safeFirstPrompt = sanitizeOgText(opts.firstPrompt || '', '', 72);
  const safeVs = sanitizeOgText(opts.vsParam || '', '', 28);

  // Header Row: Brand pill (left) + 6-char Short Code badge (right)
  fillRect(vBuf, 42, 38, 208, 26, COL.panelAlt);
  strokeRect(vBuf, 42, 38, 208, 26, 2, COL.pink);
  drawText(vBuf, 'CUSTOM KRILLION', 56, 45, 2, COL.cyan);
  drawText(vBuf, 'CUSTOM KRILLION', 55, 44, 2, COL.pink);

  const codeLabel = `CODE: ${safeCode}`;
  const codeBoxW = Math.max(156, measureTextWidth(codeLabel, 2) + 28);
  const codeBoxX = VW - 42 - codeBoxW;
  fillRect(vBuf, codeBoxX, 38, codeBoxW, 26, COL.codeBg);
  strokeRect(vBuf, codeBoxX, 38, codeBoxW, 26, 2, COL.gold);
  drawText(vBuf, codeLabel, codeBoxX + 14, 44, 2, COL.gold);

  // Main Title (compact 1-2 lines at scale 3)
  const titleLines = wrapBitmapText(safeTitle, 28, 2);
  const titleStartY = titleLines.length === 1 ? 84 : 74;
  titleLines.forEach((line, idx) => {
    const ty = titleStartY + idx * 24;
    drawText(vBuf, line, 44, ty + 2, 3, COL.shadow);
    drawText(vBuf, line, 42, ty, 3, COL.white);
  });

  // Challenge Hook Banner (?vs=Name:Depth or Top Leader Depth, plus Round/Player count pills)
  let hookLabel = `BEAT ${safeCreator}'S DIVE`;
  if (safeVs && safeVs.includes(':')) {
    const [vsNameRaw, vsDepthRaw] = safeVs.split(':');
    const vsDepthNum = Number(String(vsDepthRaw || '').replace(/\D+/g, ''));
    if (vsNameRaw && vsDepthNum > 0) {
      hookLabel = `BEAT ${vsNameRaw}'S ${vsDepthNum.toLocaleString()}M`;
    }
  } else if (safeLeader && safeTopDepth > 0) {
    hookLabel = `BEAT ${safeLeader}'S ${safeTopDepth.toLocaleString()}M`;
  } else if (safeTopDepth > 0) {
    hookLabel = `TARGET TO BEAT: ${safeTopDepth.toLocaleString()}M`;
  }

  const pills: Array<{ text: string; color: RGBA }> = [
    { text: hookLabel, color: safeTopDepth > 0 || safeVs ? COL.gold : COL.cyan },
    {
      text: `${safePrompts} ${safePrompts === 1 ? 'ROUND' : 'ROUNDS'}`,
      color: COL.lavender,
    },
    ...(safePlayers > 0
      ? [{ text: `${safePlayers} ${safePlayers === 1 ? 'DIVER' : 'DIVERS'}`, color: COL.cyan }]
      : safePlays > 0
        ? [{ text: `${safePlays} DIVES`, color: COL.cyan }]
        : []),
  ];

  let pillX = 42;
  const pillY = 132;
  for (const p of pills) {
    const pw = measureTextWidth(p.text, 2) + 20;
    if (pillX + pw > VW - 42) break;
    fillRect(vBuf, pillX, pillY, pw, 26, COL.black);
    strokeRect(vBuf, pillX, pillY, pw, 26, 1, p.color);
    fillRect(vBuf, pillX, pillY, 4, 26, p.color);
    drawText(vBuf, p.text, pillX + 11, pillY + 6, 2, p.color);
    pillX += pw + 10;
  }

  // Hero Prompt Teaser Box (shows actual Round 1 prompt to hook friends immediately)
  fillRect(vBuf, 42, 170, VW - 84, 58, COL.panel);
  strokeRect(vBuf, 42, 170, VW - 84, 58, 2, COL.cyan);
  fillRect(vBuf, 42, 170, 6, 58, COL.pink);
  if (safeFirstPrompt) {
    const qLines = wrapBitmapText(`Q1: "${safeFirstPrompt}"`, 38, 2);
    const qY = qLines.length === 1 ? 192 : 181;
    qLines.forEach((ql, idx) => {
      drawText(vBuf, ql, 58, qY + idx * 20, 2, idx === 0 ? COL.white : COL.cyan);
    });
  } else {
    drawText(vBuf, 'SKIP THE OBVIOUS GUESS & SINK DEEPER!', 58, 192, 2, COL.white);
  }

  // Bottom CTA Bar: Anti-link-blocking /c entry + Creator Attribution
  fillRect(vBuf, 42, 242, VW - 84, 30, COL.panelAlt);
  strokeRect(vBuf, 42, 242, VW - 84, 30, 2, COL.cyan);
  drawText(vBuf, 'PLAY AT CUSTOMKRILLION.COM/C', 56, 250, 2, COL.cyan);

  const byText = `BY ${safeCreator}`;
  const byW = measureTextWidth(byText, 2);
  if (56 + measureTextWidth('PLAY AT CUSTOMKRILLION.COM/C', 2) + 18 + byW <= VW - 52) {
    drawText(vBuf, byText, VW - 56 - byW, 250, 2, COL.white);
  }

  // Upscale 600x315 virtual canvas -> 1200x630 PNG scanlines (filter=0 per row)
  const stride = 1 + OUT_W * 4;
  const raw = new Uint8Array(OUT_H * stride);
  for (let oy = 0; oy < OUT_H; oy += 1) {
    const vy = oy >> 1;
    const dstRow = oy * stride;
    raw[dstRow] = 0; // filter None
    const srcRow = vy * VW * 4;
    for (let vx = 0; vx < VW; vx += 1) {
      const s = srcRow + vx * 4;
      const r = vBuf[s];
      const g = vBuf[s + 1];
      const b = vBuf[s + 2];
      const a = vBuf[s + 3];
      const d0 = dstRow + 1 + vx * 8;
      raw[d0] = r;
      raw[d0 + 1] = g;
      raw[d0 + 2] = b;
      raw[d0 + 3] = a;
      raw[d0 + 4] = r;
      raw[d0 + 5] = g;
      raw[d0 + 6] = b;
      raw[d0 + 7] = a;
    }
  }

  const idatPayload = await zlibCompress(raw);

  // IHDR payload (13 bytes)
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, OUT_W);
  writeU32BE(ihdr, 4, OUT_H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const cIhdr = makeChunk('IHDR', ihdr);
  const cIdat = makeChunk('IDAT', idatPayload);
  const cIend = makeChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  png.set(sig, off);
  off += sig.length;
  png.set(cIhdr, off);
  off += cIhdr.length;
  png.set(cIdat, off);
  off += cIdat.length;
  png.set(cIend, off);
  return png;
}

export interface PufferOgOptions {
  code: string;
  title: string;
  host: string;
  humanCount: number;
  botCount: number;
  promptCount: number;
  phase: string;
}

/**
 * Renders a 1200x630 Dynamic Pixel-Art PNG Invite Card for /og/puffer-:code.png.
 */
export async function renderPufferOgPng(opts: PufferOgOptions): Promise<Uint8Array> {
  const vBuf = new Uint8Array(VW * VH * 4);
  drawBackground(vBuf);

  fillRect(vBuf, 18, 18, VW - 36, VH - 36, [12, 22, 42, 225]);
  strokeRect(vBuf, 18, 18, VW - 36, VH - 36, 4, COL.borderOut);
  strokeRect(vBuf, 26, 26, VW - 52, VH - 52, 2, parseHex('#ff9f43', 180));

  const safeCode = sanitizeOgText(opts.code, 'PUFFER', 10);
  const safeTitle = sanitizeOgText(opts.title, 'CUSTOM PUFFER PARTY ARENA', 46);
  const safeHost = sanitizeOgText(opts.host, 'HOST', 16);
  const totalSeats = Math.max(1, Math.min(8, Math.round(Number(opts.humanCount || 1) + Number(opts.botCount || 0))));
  const safePrompts = Math.max(1, Math.min(100, Math.round(Number(opts.promptCount) || 5)));

  // Header Badge + Room Code
  fillRect(vBuf, 42, 42, 240, 28, COL.panelAlt);
  strokeRect(vBuf, 42, 42, 240, 28, 2, parseHex('#ff9f43'));
  drawText(vBuf, 'PUFFER PARTY LIVE', 56, 49, 2, COL.gold);

  const codeLabel = `ROOM: ${safeCode}`;
  const codeBoxW = Math.max(156, measureTextWidth(codeLabel, 2) + 28);
  const codeBoxX = VW - 42 - codeBoxW;
  fillRect(vBuf, codeBoxX, 42, codeBoxW, 28, COL.codeBg);
  strokeRect(vBuf, codeBoxX, 42, codeBoxW, 28, 2, COL.cyan);
  drawText(vBuf, codeLabel, codeBoxX + 14, 49, 2, COL.cyan);

  // Crisp pixel puffer illustration on the right side
  const px = 446;
  const py = 96;
  const pOrange = parseHex('#ff7b3b');
  const pBelly = parseHex('#ffe6b8');
  const pSpike = COL.gold;
  const pRed = COL.red;
  fillRect(vBuf, px + 36, py - 10, 12, 10, pSpike);
  fillRect(vBuf, px + 36, py + 76, 12, 10, pRed);
  fillRect(vBuf, px - 10, py + 32, 10, 12, pSpike);
  fillRect(vBuf, px + 84, py + 32, 10, 12, pRed);
  fillRect(vBuf, px + 6, py + 6, 72, 64, pOrange);
  fillRect(vBuf, px, py + 16, 84, 44, pOrange);
  fillRect(vBuf, px + 14, py + 44, 56, 22, pBelly);
  fillRect(vBuf, px + 16, py + 20, 14, 14, COL.white);
  fillRect(vBuf, px + 54, py + 20, 14, 14, COL.white);
  fillRect(vBuf, px + 20, py + 24, 6, 6, COL.black);
  fillRect(vBuf, px + 58, py + 24, 6, 6, COL.black);
  fillRect(vBuf, px + 36, py + 40, 12, 6, parseHex('#631b0e'));

  // Title on left
  const titleLines = wrapBitmapText(safeTitle, 21, 2);
  const titleStartY = titleLines.length === 1 ? 104 : 88;
  titleLines.forEach((line, idx) => {
    const ty = titleStartY + idx * 30;
    drawText(vBuf, line, 44, ty + 2, 3, COL.shadow);
    drawText(vBuf, line, 42, ty, 3, COL.white);
  });

  // Metric pills
  const pills: Array<{ text: string; color: RGBA }> = [
    { text: `${totalSeats}/8 PLAYERS`, color: COL.cyan },
    { text: `${safePrompts} ${safePrompts === 1 ? 'DECK' : 'DECKS'}`, color: COL.gold },
    { text: sanitizeOgText(opts.phase === 'turn' ? 'IN MATCH' : 'OPEN LOBBY', 'OPEN LOBBY', 12), color: COL.pink },
  ];
  let pillX = 42;
  const pillY = 172;
  for (const p of pills) {
    const pw = measureTextWidth(p.text, 2) + 20;
    if (pillX + pw > 420) break;
    fillRect(vBuf, pillX, pillY, pw, 26, COL.black);
    strokeRect(vBuf, pillX, pillY, pw, 26, 1, p.color);
    fillRect(vBuf, pillX, pillY, 4, 26, p.color);
    drawText(vBuf, p.text, pillX + 11, pillY + 6, 2, p.color);
    pillX += pw + 10;
  }

  // Bottom CTA Bar
  fillRect(vBuf, 42, 240, VW - 84, 32, COL.panelAlt);
  strokeRect(vBuf, 42, 240, VW - 84, 32, 2, COL.cyan);
  const joinTxt = `JOIN > CUSTOMKRILLION.COM/P/${safeCode}`;
  drawText(vBuf, joinTxt, 56, 249, 2, COL.cyan);

  const byText = `HOST ${safeHost}`;
  const byW = measureTextWidth(byText, 2);
  if (56 + measureTextWidth(joinTxt, 2) + 16 + byW <= VW - 52) {
    drawText(vBuf, byText, VW - 56 - byW, 249, 2, COL.gold);
  }

  const stride = 1 + OUT_W * 4;
  const raw = new Uint8Array(OUT_H * stride);
  for (let oy = 0; oy < OUT_H; oy += 1) {
    const vy = oy >> 1;
    const dstRow = oy * stride;
    raw[dstRow] = 0;
    const srcRow = vy * VW * 4;
    for (let vx = 0; vx < VW; vx += 1) {
      const s = srcRow + vx * 4;
      const d0 = dstRow + 1 + vx * 8;
      raw[d0] = raw[d0 + 4] = vBuf[s];
      raw[d0 + 1] = raw[d0 + 5] = vBuf[s + 1];
      raw[d0 + 2] = raw[d0 + 6] = vBuf[s + 2];
      raw[d0 + 3] = raw[d0 + 7] = vBuf[s + 3];
    }
  }

  const idatPayload = await zlibCompress(raw);
  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, OUT_W);
  writeU32BE(ihdr, 4, OUT_H);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const cIhdr = makeChunk('IHDR', ihdr);
  const cIdat = makeChunk('IDAT', idatPayload);
  const cIend = makeChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  png.set(sig, off);
  off += sig.length;
  png.set(cIhdr, off);
  off += cIhdr.length;
  png.set(cIdat, off);
  off += cIdat.length;
  png.set(cIend, off);
  return png;
}
