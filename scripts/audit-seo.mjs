import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const SITE = 'https://customkrillion.com';

const EXPECTED_PUBLIC_URLS = [
  `${SITE}/`,
  `${SITE}/reel-studio/`,
  `${SITE}/prompts/`,
  `${SITE}/friends/`,
  `${SITE}/discord/`,
  `${SITE}/templates/`,
  `${SITE}/templates/canva-template/`,
  `${SITE}/templates/year-in-review/`,
  `${SITE}/templates/birthday-gift/`,
  `${SITE}/templates/club-pr/`,
  `${SITE}/templates/classroom/`,
  `${SITE}/templates/fandom/`,
  `${SITE}/medical-krillion/`,
  `${SITE}/law-krillion/`,
  `${SITE}/ap-gov-krillion/`,
  `${SITE}/apush-krillion/`,
  `${SITE}/chemistry-krillion/`,
  `${SITE}/science-krillion/`,
  `${SITE}/biology-krillion/`,
  `${SITE}/history-krillion/`,
  `${SITE}/mun-krillion/`,
  `${SITE}/sports-krillion/`,
  `${SITE}/nfl-krillion/`,
  `${SITE}/geography-krillion/`,
  `${SITE}/pokemon-krillion/`,
  `${SITE}/marvel-krillion/`,
  `${SITE}/music-krillion/`,
  `${SITE}/movie-krillion/`,
  `${SITE}/minecraft-krillion/`,
  `${SITE}/christmas-krillion/`,
  `${SITE}/guides/`,
  `${SITE}/guides/how-to-design-rarity-word-games/`,
  `${SITE}/guides/classroom-retrieval-warmup-playbook/`,
  `${SITE}/guides/fuzzy-spelling-matching-for-trivia/`,
  `${SITE}/puffer-party/`,
  `${SITE}/puffer-party/categories/`,
  `${SITE}/puffer-party/classroom/`,
  `${SITE}/about/`,
  `${SITE}/changelog/`,
  `${SITE}/contact/`,
  `${SITE}/privacy-policy/`,
  `${SITE}/terms/`,
];

function fail(msg) {
  console.error(`❌ SEO Audit Failed: ${msg}`);
  process.exitCode = 1;
}

function collectHtmlFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectHtmlFiles(full));
    } else if (entry.name.endsWith('.html')) {
      out.push(full);
    }
  }
  return out.sort();
}

function countMainWords(html) {
  const m = html.match(/<main[\s\S]*?>([\s\S]*?)<\/main>/i);
  let body = m ? m[1] : html;
  body = body.replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, ' ');
  body = body.replace(/<[^>]+>/g, ' ');
  body = body.replace(/&[a-z0-9#]+;/gi, ' ');
  const words = body.match(/[A-Za-z\u00C0-\u024F\u0400-\u04FF\u0600-\u06FF]+/g) || [];
  const cjk = body.match(/[\u4E00-\u9FFF\u3040-\u30FF]/g) || [];
  return words.length + cjk.length;
}

const requiredFiles = [
  '404.html',
  'sitemap-index.xml',
  'sitemap-0.xml',
  'robots.txt',
  'llms.txt',
  'llm.txt',
  'favicon.svg',
  'favicon.png',
  'apple-touch-icon.png',
  'og-default.png',
  'ads.txt',
];

const indexNowKey = (process.env.INDEXNOW_KEY || '').trim();
if (indexNowKey) {
  requiredFiles.push(`${indexNowKey}.txt`);
}

for (const rel of requiredFiles) {
  const full = path.join(DIST, rel);
  if (!fs.existsSync(full)) {
    fail(`Missing required build artifact: dist/${rel}`);
  }
}

const sitemapPath = path.join(DIST, 'sitemap-0.xml');
if (fs.existsSync(sitemapPath)) {
  const sm = fs.readFileSync(sitemapPath, 'utf8');
  const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const url of EXPECTED_PUBLIC_URLS) {
    if (!locs.includes(url)) {
      fail(`Sitemap missing public URL: ${url}`);
    }
  }
  for (const loc of locs) {
    if (loc.includes('/d/') || loc.includes('/p/') || loc.includes('/c/') || loc.includes('/404')) {
      fail(`Sitemap must exclude /d/, /p/, /c/, and /404 routes, found: ${loc}`);
    }
  }
  console.log(`✅ Sitemap verified (${locs.length} public URLs, 0 UGC/code/404 leaks)`);
}

for (const ugcRel of [path.join('d', 'index.html'), path.join('p', 'index.html'), path.join('c', 'index.html')]) {
  const full = path.join(DIST, ugcRel);
  if (!fs.existsSync(full)) {
    fail(`Missing required noindex route artifact: dist/${ugcRel}`);
    continue;
  }
  const html = fs.readFileSync(full, 'utf8');
  if (!/noindex,\s*follow/i.test(html)) {
    fail(`dist/${ugcRel} must enforce noindex, follow`);
  }
  if (/rec-shelf|data-smartlink/i.test(html)) {
    fail(`dist/${ugcRel} must contain zero ad containers/smartlinks`);
  }
}

const reelHtmlPath = path.join(DIST, 'reel-studio', 'index.html');
if (fs.existsSync(reelHtmlPath)) {
  const reelHtml = fs.readFileSync(reelHtmlPath, 'utf8');
  if (/rec-shelf|data-smartlink/i.test(reelHtml)) {
    fail('dist/reel-studio/index.html must contain zero ad containers/smartlinks');
  }
}

// AdSense verification & strict route exclusion checks
const ADSENSE_CLIENT = 'ca-pub-8738419268805262';
const adsTxtPath = path.join(DIST, 'ads.txt');
if (fs.existsSync(adsTxtPath)) {
  const adsTxt = fs.readFileSync(adsTxtPath, 'utf8');
  if (!adsTxt.includes('pub-8738419268805262')) {
    fail('dist/ads.txt missing pub-8738419268805262');
  }
}

for (const adsRel of [
  'index.html',
  path.join('about', 'index.html'),
  path.join('guides', 'index.html'),
  path.join('guides', 'how-to-design-rarity-word-games', 'index.html'),
  path.join('guides', 'classroom-retrieval-warmup-playbook', 'index.html'),
  path.join('guides', 'fuzzy-spelling-matching-for-trivia', 'index.html'),
]) {
  const full = path.join(DIST, adsRel);
  if (!fs.existsSync(full)) {
    fail(`Missing required AdSense-ready page: dist/${adsRel}`);
    continue;
  }
  const html = fs.readFileSync(full, 'utf8');
  if (!html.includes(ADSENSE_CLIENT) || !html.includes('pagead2.googlesyndication.com/pagead/js/adsbygoogle.js')) {
    fail(`dist/${adsRel} missing AdSense verification tag or adsbygoogle.js script`);
  }
}

for (const verifiedOnlyRel of [
  path.join('contact', 'index.html'),
  path.join('privacy-policy', 'index.html'),
  path.join('terms', 'index.html'),
  path.join('templates', 'classroom', 'index.html'),
  path.join('puffer-party', 'classroom', 'index.html'),
]) {
  const full = path.join(DIST, verifiedOnlyRel);
  if (!fs.existsSync(full)) {
    fail(`Missing expected verified ad-free page: dist/${verifiedOnlyRel}`);
    continue;
  }
  const html = fs.readFileSync(full, 'utf8');
  if (!html.includes(ADSENSE_CLIENT)) {
    fail(`dist/${verifiedOnlyRel} missing google-adsense-account verification meta tag`);
  }
}

for (const excludedRel of [
  path.join('d', 'index.html'),
  path.join('p', 'index.html'),
  path.join('c', 'index.html'),
  '404.html',
  path.join('reel-studio', 'index.html'),
  path.join('templates', 'classroom', 'index.html'),
  path.join('puffer-party', 'classroom', 'index.html'),
  path.join('contact', 'index.html'),
  path.join('privacy-policy', 'index.html'),
  path.join('terms', 'index.html'),
]) {
  const full = path.join(DIST, excludedRel);
  if (!fs.existsSync(full)) continue;
  const html = fs.readFileSync(full, 'utf8');
  if (/adsbygoogle\.js/i.test(html)) {
    fail(`dist/${excludedRel} must NOT load adsbygoogle.js`);
  }
  if (/rec-shelf/i.test(html)) {
    fail(`dist/${excludedRel} must NOT include .rec-shelf ad container`);
  }
}

const htmlFiles = collectHtmlFiles(DIST);
const seenTitles = new Map();

for (const file of htmlFiles) {
  const rel = path.relative(DIST, file);
  const html = fs.readFileSync(file, 'utf8');
  const is404 = rel.includes('404');
  const isAppShell =
    rel === path.join('c', 'index.html') ||
    rel === path.join('d', 'index.html') ||
    rel === path.join('p', 'index.html');

  if (/\bsr-only\b/.test(html)) {
    fail(`${rel} contains forbidden sr-only class`);
  }

  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].trim() : '';
  if (!pageTitle) {
    fail(`${rel} missing <title>`);
  } else if (seenTitles.has(pageTitle)) {
    fail(`${rel} duplicates <title> from ${seenTitles.get(pageTitle)}: "${pageTitle}"`);
  } else {
    seenTitles.set(pageTitle, rel);
  }

  if (!/<h1[\s>]/i.test(html)) {
    fail(`${rel} missing <h1>`);
  }
  if (!/<link[^>]+rel=["']canonical["']/i.test(html)) {
    fail(`${rel} missing canonical link`);
  }
  if (!/<meta[^>]+name=["']description["']/i.test(html)) {
    fail(`${rel} missing meta description`);
  }
  if (!/<(svg|img)\b/i.test(html)) {
    fail(`${rel} missing visual media (<svg> or <img>)`);
  }

  if (!is404 && !isAppShell) {
    const words = countMainWords(html);
    console.log(`  [Page] ${rel.padEnd(36)} mainWords=${words}`);
    if (words < 650) {
      fail(`${rel} <main> word count is ${words} (< 650 required)`);
    }
  }
}

if (!process.exitCode) {
  console.log('✅ All SEO & content gate checks passed!');
}
