#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = {
    days: 7,
    baseUrl: 'https://customkrillion.com',
    token: (process.env.CUSTOMKRILLION_ANALYTICS_READ_TOKEN || '').trim(),
    envFile: '',
    friction: false,
    fresh: false,
    cfEnvFile: '',
    wranglerPath: '',
    dbId: (process.env.CF_D1_DATABASE_ID || '').trim(),
    accountId: (process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID || '').trim(),
  };
  for (const arg of argv) {
    if (arg === '--friction') {
      out.friction = true;
    } else if (arg === '--fresh') {
      out.fresh = true;
    } else if (arg.startsWith('--days=')) {
      out.days = Math.min(90, Math.max(1, Number(arg.slice(7)) || 7));
    } else if (arg.startsWith('--url=')) {
      out.baseUrl = arg.slice(6).replace(/\/+$/, '');
    } else if (arg.startsWith('--token=')) {
      out.token = arg.slice(8).trim();
    } else if (arg.startsWith('--env-file=')) {
      out.envFile = arg.slice(11).trim();
    } else if (arg.startsWith('--cf-env=')) {
      out.cfEnvFile = arg.slice(9).trim();
    } else if (arg.startsWith('--wrangler=')) {
      out.wranglerPath = arg.slice(11).trim();
    } else if (arg.startsWith('--db-id=')) {
      out.dbId = arg.slice(8).trim();
    } else if (arg.startsWith('--account-id=')) {
      out.accountId = arg.slice(13).trim();
    }
  }
  return out;
}

function parseEnvFile(filePath) {
  const out = {};
  if (!filePath) return out;
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) return out;
  for (const line of fs.readFileSync(abs, 'utf8').split(/\r?\n/)) {
    const clean = line.replace(/^export\s+/, '').trim();
    if (!clean || clean.startsWith('#')) continue;
    const eq = clean.indexOf('=');
    if (eq === -1) continue;
    const k = clean.slice(0, eq).trim();
    const v = clean.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (k) out[k] = v;
  }
  return out;
}

function readDatabaseIdFromWrangler(explicitPath) {
  const candidates = explicitPath
    ? [path.resolve(explicitPath)]
    : [path.resolve(import.meta.dirname, '..', 'wrangler.jsonc')];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    const m = raw.match(/"database_id"\s*:\s*"([^"]+)"/);
    if (m?.[1] && !m[1].includes('YOUR_')) {
      return m[1].trim();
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

async function resolveCfD1Client(opts) {
  const fileEnv = parseEnvFile(opts.cfEnvFile);
  const email = (fileEnv.CF_EMAIL || fileEnv.CLOUDFLARE_EMAIL || process.env.CLOUDFLARE_EMAIL || process.env.CF_EMAIL || '').trim();
  const apiKey = (fileEnv.CF_GLOBAL_API_KEY || fileEnv.CF_API_KEY || fileEnv.CLOUDFLARE_API_KEY || process.env.CLOUDFLARE_API_KEY || process.env.CF_GLOBAL_API_KEY || '').trim();
  const apiToken = (fileEnv.CF_API_TOKEN || fileEnv.CLOUDFLARE_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN || '').trim();
  const dbId = (opts.dbId || fileEnv.CF_D1_DATABASE_ID || readDatabaseIdFromWrangler(opts.wranglerPath)).trim();

  if (!dbId || (!apiToken && !(email && apiKey))) {
    return null;
  }

  const headers = apiToken
    ? { Authorization: `Bearer ${apiToken}`, 'Content-Type': 'application/json' }
    : { 'X-Auth-Email': email, 'X-Auth-Key': apiKey, 'Content-Type': 'application/json' };

  let accountId = (opts.accountId || fileEnv.CF_ACCOUNT_ID || fileEnv.CLOUDFLARE_ACCOUNT_ID || '').trim();
  if (!accountId) {
    const accRes = await fetch('https://api.cloudflare.com/client/v4/accounts?per_page=10', { headers });
    if (!accRes.ok) return null;
    const accJson = await accRes.json();
    accountId = accJson?.result?.[0]?.id || '';
  }
  if (!accountId) return null;

  return async function queryD1(sql) {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${dbId}/query`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ sql }),
      }
    );
    if (!res.ok) {
      throw new Error(`D1 API HTTP ${res.status}`);
    }
    const payload = await res.json();
    if (!payload.success) {
      throw new Error(payload.errors?.[0]?.message || 'D1 query failed');
    }
    return payload.result?.[0]?.results || [];
  };
}

async function resolveEffectiveDays(queryD1, fallbackDays) {
  if (!queryD1) return fallbackDays;
  try {
    const sinceIso = new Date(Date.now() - fallbackDays * 86400_000).toISOString();
    const rows = await queryD1(
      `SELECT ts_utc AS first_ts FROM analytics_events WHERE ts_utc >= '${sinceIso}' ORDER BY ts_utc ASC LIMIT 1`
    );
    const firstTs = rows?.[0]?.first_ts;
    if (firstTs) {
      const elapsed = Math.max(1, (Date.now() - Date.parse(firstTs)) / 86400000);
      return Math.min(fallbackDays, elapsed);
    }
  } catch {}
  return fallbackDays;
}

function detectSummaryFriction(data, days, effectiveDays = days) {
  const findings = [];
  const sinceIso = new Date(Date.now() - days * 86400_000).toISOString();
  const ov = data.overview || {};
  const sessions = Number(ov.unique_sessions || 0);
  const dailyAvg = sessions / Math.max(1, effectiveDays);

  const funnelMap = new Map();
  for (const steps of Object.values(data.funnels || {})) {
    for (const s of steps) {
      funnelMap.set(s.event, { sessions: Number(s.sessions || 0), count: Number(s.count || 0) });
    }
  }

  const fin = funnelMap.get('dive_finish') || { sessions: 0, count: 0 };
  const makeCta = funnelMap.get('dive_done_cta_make') || { sessions: 0, count: 0 };
  const scorePost = funnelMap.get('dive_score_post') || { sessions: 0, count: 0 };

  if (fin.sessions >= 10 && makeCta.sessions / fin.sessions < 0.05) {
    findings.push({
      severity: 'P0',
      rule: 'POST_FINISH_DEAD_ZONE_CTA',
      affected: fin.sessions,
      metric: `dive_done_cta_make=${makeCta.sessions}s/${fin.sessions}s (${((makeCta.sessions / fin.sessions) * 100).toFixed(1)}%)`,
      threshold: '< 5% at >= 10 finished sessions',
      component: 'src/components/DivePlayer.tsx (DoneView action hierarchy)',
      hypothesis: 'Completed players exit without starting their own dive; audit finished-by-mode split and above-the-fold CTA competition.',
      sql: `SELECT json_extract(props_json,'$.mode') mode, COUNT(*) fin, COUNT(DISTINCT session_id) s FROM analytics_events WHERE event='dive_finish' AND ts_utc>='${sinceIso}' GROUP BY mode;`,
    });
  }

  if (fin.sessions >= 10 && scorePost.sessions / fin.sessions < 0.05) {
    findings.push({
      severity: 'P1',
      rule: 'POST_FINISH_LOW_LEADERBOARD_POST',
      affected: fin.sessions,
      metric: `dive_score_post=${scorePost.sessions}s/${fin.sessions}s (${((scorePost.sessions / fin.sessions) * 100).toFixed(1)}%)`,
      threshold: '< 5% leaderboard submit rate',
      component: 'src/components/DivePlayer.tsx (Friend leaderboard placement)',
      hypothesis: 'Score submission sits below Catch list inside nested scroll; test moving nickname/rank prompt higher or one-tap autofill.',
      sql: `SELECT e.event, COUNT(*) cnt FROM analytics_events e JOIN (SELECT session_id, MIN(ts_utc) t FROM analytics_events WHERE event='dive_finish' AND ts_utc>='${sinceIso}' GROUP BY session_id) f ON e.session_id=f.session_id AND e.ts_utc>f.t GROUP BY e.event ORDER BY cnt DESC;`,
    });
  }

  const editStart = funnelMap.get('maker_first_edit') || { sessions: 0, count: 0 };
  const pubOk = funnelMap.get('maker_publish_success') || { sessions: 0, count: 0 };
  if (editStart.sessions >= 10 && pubOk.sessions / editStart.sessions < 0.25) {
    findings.push({
      severity: 'P1',
      rule: 'MAKER_EDIT_TO_PUBLISH_DROP',
      affected: editStart.sessions - pubOk.sessions,
      metric: `publish=${pubOk.sessions}s/${editStart.sessions}s (${((pubOk.sessions / editStart.sessions) * 100).toFixed(1)}%)`,
      threshold: '< 25% edit-to-publish completion',
      component: 'src/components/MakerStudio.tsx',
      hypothesis: 'Creators start editing then abandon before publish; check template overwrite/hesitation or remove friction.',
      sql: `SELECT COUNT(DISTINCT session_id) edits, COUNT(DISTINCT CASE WHEN session_id IN (SELECT session_id FROM analytics_events WHERE event='maker_publish_success') THEN session_id END) pubs FROM analytics_events WHERE event='maker_first_edit' AND ts_utc>='${sinceIso}';`,
    });
  }

  return { dailyAvg, findings };
}

async function detectDeepD1Friction(queryD1, days) {
  const sinceIso = new Date(Date.now() - days * 86400_000).toISOString();
  const windowSql = `ts_utc >= '${sinceIso}'`;
  const findings = [];

  const [makerDiveSessionRows, rageRows, errRows] = await Promise.all([
    queryD1(`
      SELECT
        session_id,
        SUM(CASE WHEN event = 'maker_answer_action' AND json_extract(props_json,'$.action') = 'remove' THEN 1 ELSE 0 END) AS rem,
        SUM(CASE WHEN event = 'maker_answer_action' AND json_extract(props_json,'$.action') = 'add' THEN 1 ELSE 0 END) AS adds,
        SUM(CASE WHEN event = 'maker_answer_action' AND json_extract(props_json,'$.action') IN ('clear_round','clear_all_rounds') THEN 1 ELSE 0 END) AS clears,
        SUM(CASE WHEN event = 'maker_template_select' THEN 1 ELSE 0 END) AS switches,
        SUM(CASE WHEN event = 'maker_publish_success' THEN 1 ELSE 0 END) AS pub,
        MAX(CASE WHEN event = 'dive_answer_attempt' THEN CAST(COALESCE(json_extract(props_json,'$.no_echo_seq'), 0) AS INTEGER) ELSE 0 END) AS max_seq
      FROM analytics_events
      WHERE ${windowSql}
        AND event IN ('maker_answer_action','maker_template_select','maker_publish_success','dive_answer_attempt')
      GROUP BY session_id
      HAVING rem >= 5 OR switches >= 3 OR max_seq >= 4
    `),
    queryD1(`
      WITH gaps AS (
        SELECT session_id, event,
          (julianday(ts_utc) - LAG(julianday(ts_utc)) OVER (PARTITION BY session_id, event ORDER BY ts_utc)) * 86400.0 AS dt
        FROM analytics_events
        WHERE ${windowSql} AND event IN ('maker_answer_action','dive_answer_attempt','ui_click','maker_publish_submit')
      )
      SELECT session_id, event, COUNT(*) + 1 AS rapid_burst
      FROM gaps
      WHERE dt IS NOT NULL AND dt <= 3.0
      GROUP BY session_id, event
      HAVING rapid_burst >= 3
      ORDER BY rapid_burst DESC
    `),
    queryD1(`
      WITH errs AS (
        SELECT session_id, event, props_json, ts_utc
        FROM analytics_events
        WHERE ${windowSql}
          AND event IN ('client_error','maker_publish_error')
          AND COALESCE(json_extract(props_json,'$.msg'), '') NOT LIKE '%ResizeObserver loop%'
      )
      SELECT e.session_id, e.event, e.props_json
      FROM errs e
      WHERE NOT EXISTS (
        SELECT 1 FROM analytics_events a
        WHERE a.session_id = e.session_id
          AND a.ts_utc > e.ts_utc
          AND a.ts_utc <= strftime('%Y-%m-%dT%H:%M:%fZ', e.ts_utc, '+30 seconds')
      )
    `),
  ]);

  const remRows = makerDiveSessionRows
    .filter((r) => {
      const rem = Number(r.rem || 0);
      const adds = Number(r.adds || 0);
      return rem >= 10 || (rem >= 5 && adds > 0 && rem / adds > 0.35);
    })
    .sort((a, b) => Number(b.rem || 0) - Number(a.rem || 0));
  const tplRows = makerDiveSessionRows
    .filter((r) => Number(r.switches || 0) >= 3 && Number(r.pub || 0) === 0)
    .sort((a, b) => Number(b.switches || 0) - Number(a.switches || 0));
  const noEchoRows = makerDiveSessionRows
    .filter((r) => Number(r.max_seq || 0) >= 4)
    .sort((a, b) => Number(b.max_seq || 0) - Number(a.max_seq || 0));

  const unmitigatedRem = remRows.filter((r) => Number(r.clears || 0) === 0);
  if (remRows.length > 0) {
    const maxRem = Math.max(...remRows.map((r) => Number(r.rem || 0)));
    findings.push({
      severity: unmitigatedRem.length > 0 ? 'P0' : 'P2',
      rule: 'HIGH_REMOVE_LABOR',
      affected: remRows.length,
      metric: `sessions=${remRows.length} (unmitigated_no_clear=${unmitigatedRem.length}, max_single_removals=${maxRem})`,
      threshold: 'rem >= 10 OR rem/add > 0.35 (when rem >= 5)',
      component: 'src/components/MakerStudio.tsx (Clear All / Bulk Edit)',
      hypothesis:
        unmitigatedRem.length === 0
          ? 'All high-remove sessions also invoked Clear All; feature is actively mitigating mass deletion.'
          : 'Creators manually deleting many preset items one-by-one; inspect why Clear All or bulk delete was skipped.',
      sql: `SELECT session_id, SUM(CASE WHEN json_extract(props_json,'$.action')='remove' THEN 1 ELSE 0 END) rem, SUM(CASE WHEN json_extract(props_json,'$.action') IN ('clear_round','clear_all_rounds') THEN 1 ELSE 0 END) clears FROM analytics_events WHERE ${windowSql} AND event='maker_answer_action' GROUP BY session_id HAVING rem>=10;`,
    });
  }

  if (tplRows.length > 0) {
    const maxSw = Math.max(...tplRows.map((r) => Number(r.switches || 0)));
    findings.push({
      severity: 'P1',
      rule: 'TEMPLATE_HESITATION_NO_PUBLISH',
      affected: tplRows.length,
      metric: `sessions=${tplRows.length} (max_switches=${maxSw}, publishes=0)`,
      threshold: 'template_select >= 3 with 0 publish',
      component: 'src/components/MakerStudio.tsx (Scenario Switch / Overwrite Guard)',
      hypothesis: 'Users flip between presets repeatedly without shipping—either undecided on preset fit or accidentally wiped edited drafts.',
      sql: `SELECT session_id, COUNT(*) switches FROM analytics_events WHERE ${windowSql} AND event='maker_template_select' GROUP BY session_id HAVING switches>=3;`,
    });
  }

  if (noEchoRows.length > 0) {
    const maxSeq = Math.max(...noEchoRows.map((r) => Number(r.max_seq || 0)));
    findings.push({
      severity: 'P1',
      rule: 'HIGH_NO_ECHO_FRUSTRATION',
      affected: noEchoRows.length,
      metric: `sessions=${noEchoRows.length} (max_streak=${maxSeq})`,
      threshold: 'no_echo_seq >= 4 in single round',
      component: 'src/lib/matcher.ts & src/data/packs.ts (Aliases / Word coverage)',
      hypothesis: 'Players hit >=4 misses in a row; inspect Top Missed Words in D1 and expand built-in pack aliases.',
      sql: `SELECT session_id, MAX(CAST(json_extract(props_json,'$.no_echo_seq') AS INT)) max_seq FROM analytics_events WHERE ${windowSql} AND event='dive_answer_attempt' GROUP BY session_id HAVING max_seq>=4;`,
    });
  }

  if (rageRows.length > 0) {
    const byEvent = {};
    for (const r of rageRows) {
      byEvent[r.event] = (byEvent[r.event] || 0) + 1;
    }
    findings.push({
      severity: 'P1',
      rule: 'RAPID_REPEAT_ACTION_BURST',
      affected: new Set(rageRows.map((r) => r.session_id)).size,
      metric: `burst_pairs=${rageRows.length} (${Object.entries(byEvent).map(([k, v]) => `${k}:${v}`).join(', ')})`,
      threshold: '>=3 same-event fires within <=3s gaps',
      component: 'Target UI handler (check batch actions or click-feedback)',
      hypothesis: 'Rapid same-event bursts indicate manual repetitive clicking (add/remove/skip) or delayed visual feedback.',
      sql: `SELECT session_id, event, COUNT(*) c FROM analytics_events WHERE ${windowSql} GROUP BY session_id, event HAVING c>=8 ORDER BY c DESC LIMIT 10;`,
    });
  }

  if (errRows.length > 0) {
    findings.push({
      severity: 'P0',
      rule: 'ERROR_INDUCED_BOUNCE',
      affected: new Set(errRows.map((r) => r.session_id)).size,
      metric: `bounced_errors=${errRows.length} (${errRows.slice(0, 2).map((r) => r.props_json).join(' ; ')})`,
      threshold: '>0 non-ResizeObserver errors ending session within 30s',
      component: 'src/components/MakerStudio.tsx / worker/index.ts',
      hypothesis: 'Real validation/runtime errors caused immediate drop-off without recovery.',
      sql: `SELECT event, props_json, COUNT(*) c FROM analytics_events WHERE ${windowSql} AND event IN ('client_error','maker_publish_error') GROUP BY event, props_json;`,
    });
  }

  return findings;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts.token && opts.envFile) {
  const tokEnv = parseEnvFile(opts.envFile);
  opts.token = (tokEnv.CUSTOMKRILLION_ANALYTICS_READ_TOKEN || tokEnv.ANALYTICS_READ_TOKEN || '').trim();
}
if (!opts.token) {
  console.error('Missing token. Set CUSTOMKRILLION_ANALYTICS_READ_TOKEN or pass --env-file=... / --token=...');
  process.exit(1);
}

const endpoint = `${opts.baseUrl}/api/analytics/summary?days=${opts.days}${opts.fresh ? '&fresh=1' : ''}`;
const res = await fetch(endpoint, {
  headers: {
    Authorization: `Bearer ${opts.token}`,
    Accept: 'application/json',
  },
});

if (!res.ok) {
  const errText = await res.text().catch(() => '');
  console.error(
    `Request failed: HTTP ${res.status} from ${endpoint}${errText ? ` — ${errText.slice(0, 300)}` : ''}`
  );
  process.exit(1);
}

const data = await res.json();
const ov = data.overview || {};
console.log(`CustomKrillion Analytics Report (${opts.days}d since ${data.since_utc})`);
console.log(
  `Overview: events=${ov.total_events || 0} | sessions=${ov.unique_sessions || 0} | views=${ov.page_views || 0} | engaged=${ov.engaged_sessions || 0} | bounce=${ov.bounce_rate_pct || 0}% | returning=${ov.returning_sessions || 0}`
);

const vir = data.viral || {};
console.log(
  `Viral & K-Factor: K_play=${vir.k_play ?? 0} | K_create=${vir.k_create ?? 0} | total_dives=${vir.total_dives_created ?? 0} | remix_children=${vir.remix_child_dives ?? 0} | max_gen=${vir.max_gen ?? 0} | viral_entries=${vir.viral_entry_sessions ?? 0} | shared_finishes=${vir.shared_finish_sessions ?? 0}`
);
if (Array.isArray(vir.by_share_channel) && vir.by_share_channel.length > 0) {
  printSection('Viral Share Channels (Dives)', vir.by_share_channel, ['share_channel', 'count']);
}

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

if (opts.friction) {
  console.log('\n============================================================');
  console.log('=== FRICTION RADAR (Top Suspected UX Bottlenecks) ==========');
  const queryD1 = await resolveCfD1Client(opts);
  const effectiveDays = await resolveEffectiveDays(queryD1, opts.days);
  const { dailyAvg, findings: summaryFindings } = detectSummaryFriction(data, opts.days, effectiveDays);
  const allFindings = [...summaryFindings];

  if (queryD1) {
    try {
      const deepFindings = await detectDeepD1Friction(queryD1, opts.days);
      allFindings.push(...deepFindings);
    } catch (err) {
      console.log(`  [warn] Deep D1 SQL friction query skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    console.log('  [info] Running summary-only friction checks (pass --cf-env=... for deep per-session D1 SQL detectors).');
  }

  const rank = { P0: 0, P1: 1, P2: 2 };
  allFindings.sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9) || b.affected - a.affected);

  const spanNote = effectiveDays < opts.days ? ` across ${effectiveDays.toFixed(1)}d active` : '';
  if (dailyAvg < 50) {
    console.log(`  [ROI Guardrail] Daily avg = ${dailyAvg.toFixed(1)} sessions/day${spanNote} (< 50 threshold): treat small-sample findings as hypotheses before large refactors.`);
  } else {
    console.log(`  [ROI Guardrail] Daily avg = ${dailyAvg.toFixed(1)} sessions/day${spanNote} (>= 50 threshold): qualified for friction optimization.`);
  }

  if (allFindings.length === 0) {
    console.log('\n  ✅ Zero active friction bottlenecks triggered thresholds.');
  } else {
    for (const f of allFindings) {
      console.log(`\n  [${f.severity}] ${f.rule} | affected=${f.affected}s | ${f.metric} (threshold: ${f.threshold})`);
      console.log(`    Component : ${f.component}`);
      console.log(`    Hypothesis: ${f.hypothesis}`);
      console.log(`    Verify SQL: ${f.sql}`);
    }
  }
}
