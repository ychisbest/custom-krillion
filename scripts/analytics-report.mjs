#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = {
    days: 7,
    baseUrl: 'https://customkrillion.com',
    token: (process.env.CUSTOMKRILLION_ANALYTICS_READ_TOKEN || '').trim(),
    envFile: '',
  };
  for (const arg of argv) {
    if (arg.startsWith('--days=')) {
      out.days = Math.min(90, Math.max(1, Number(arg.slice(7)) || 7));
    } else if (arg.startsWith('--url=')) {
      out.baseUrl = arg.slice(6).replace(/\/+$/, '');
    } else if (arg.startsWith('--token=')) {
      out.token = arg.slice(8).trim();
    } else if (arg.startsWith('--env-file=')) {
      out.envFile = arg.slice(11).trim();
    }
  }
  return out;
}

function readTokenFromEnvFile(filePath) {
  if (!filePath) return '';
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) return '';
  const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const clean = line.replace(/^export\s+/, '').trim();
    if (!clean || clean.startsWith('#')) continue;
    const eq = clean.indexOf('=');
    if (eq === -1) continue;
    const k = clean.slice(0, eq).trim();
    const v = clean.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (k === 'CUSTOMKRILLION_ANALYTICS_READ_TOKEN' || k === 'ANALYTICS_READ_TOKEN') {
      return v;
    }
  }
  return '';
}

function printSection(title, rows, cols) {
  console.log(`\n=== ${title} ===`);
  if (!rows || rows.length === 0) {
    console.log('  (no rows)');
    return;
  }
  for (const r of rows) {
    const parts = cols.map((c) => `${c}=${r[c] ?? ''}`);
    console.log('  ' + parts.join(' | '));
  }
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.token && opts.envFile) {
  opts.token = readTokenFromEnvFile(opts.envFile);
}
if (!opts.token) {
  console.error('Missing token. Set CUSTOMKRILLION_ANALYTICS_READ_TOKEN or pass --env-file=... / --token=...');
  process.exit(1);
}

const endpoint = `${opts.baseUrl}/api/analytics/summary?days=${opts.days}`;
const res = await fetch(endpoint, {
  headers: {
    Authorization: `Bearer ${opts.token}`,
    Accept: 'application/json',
  },
});

if (!res.ok) {
  console.error(`Request failed: HTTP ${res.status} from ${endpoint}`);
  process.exit(1);
}

const data = await res.json();
const ov = data.overview || {};
console.log(`CustomKrillion Analytics Report (${opts.days}d since ${data.since_utc})`);
console.log(
  `Overview: events=${ov.total_events || 0} | sessions=${ov.unique_sessions || 0} | views=${ov.page_views || 0} | engaged=${ov.engaged_sessions || 0} | bounce=${ov.bounce_rate_pct || 0}% | returning=${ov.returning_sessions || 0}`
);

for (const [name, steps] of Object.entries(data.funnels || {})) {
  console.log(`\n--- Funnel: ${name} ---`);
  for (const s of steps) {
    console.log(`  ${String(s.event).padEnd(24)} sessions=${String(s.sessions).padEnd(6)} count=${s.count}`);
  }
}

printSection('Route Groups', data.by_route_group, ['route_group', 'sessions', 'views']);
printSection('Traffic Sources', data.by_source, ['source', 'sessions', 'events']);
printSection('Devices', data.by_device, ['device', 'sessions', 'views']);
printSection('Countries', data.by_country, ['country', 'sessions', 'views']);
printSection('Round Outcomes / Autocorrect', data.autocorrect_breakdown, ['outcome', 'count']);
printSection('Top Templates', data.top_templates, ['template_id', 'count']);
printSection('Top Packs', data.top_packs, ['pack_id', 'count']);
printSection('Scroll Depth', data.scroll_depth, ['pct', 'sessions']);
printSection('Recent Client Errors', data.recent_errors, ['ts_utc', 'path', 'device', 'props_json']);
