export interface RawAnalyticsRow {
  ts_utc: string;
  session_id: string;
  event: string;
  path: string;
  route_group: string;
  source: string;
  device: string;
  country: string;
  props_json: string;
}

export interface AnalyticsDayRollup {
  v: 1;
  day: string;
  overview: {
    total_events: number;
    unique_sessions: number;
    page_views: number;
    engaged_sessions: number;
    single_event_sessions: number;
    returning_sessions: number;
    viral_entry_sessions: number;
    shared_finish_sessions: number;
  };
  events: Array<{ event: string; count: number; sessions: number }>;
  routes: Array<{ route_group: string; sessions: number; views: number }>;
  sources: Array<{ source: string; sessions: number; events: number }>;
  devices: Array<{ device: string; sessions: number; views: number }>;
  countries: Array<{ country: string; sessions: number; views: number }>;
  outcomes: Array<{ outcome: string; count: number }>;
  templates: Array<{ template_id: string; count: number }>;
  packs: Array<{ pack_id: string; count: number }>;
  scroll: Array<{ pct: number; sessions: number }>;
  errors: Array<{ ts_utc: string; path: string; device: string; props_json: string }>;
}

const PASSIVE_EVENTS = new Set([
  'page_view',
  'engaged_time',
  'scroll_depth',
  'ad_rendered',
  'ad_blocked',
]);

const PROPS_PARSE_EVENTS = new Set([
  'page_view',
  'shared_dive_load',
  'dive_finish',
  'dive_round_complete',
  'maker_template_select',
  'maker_pack_load',
  'packs_copy_prompt',
  'packs_download_json',
  'packs_spin',
  'scroll_depth',
]);

const PACK_EVENTS = new Set([
  'maker_pack_load',
  'packs_copy_prompt',
  'packs_download_json',
  'packs_spin',
]);

const DAY_MS = 86_400_000;

/** Formats a UTC epoch millisecond timestamp as YYYY-MM-DD. */
export function formatUtcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Returns the next UTC calendar date string (YYYY-MM-DD) for a YYYY-MM-DD input. */
export function nextUtcDay(day: string): string {
  const parsed = Date.parse(`${day}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) return day;
  return formatUtcDay(parsed + DAY_MS);
}

/** Lists sorted UTC dates from startDay (inclusive) up to endDayExclusive (exclusive), capped at 120 days. */
export function listUtcDaysInRange(startDay: string, endDayExclusive: string): string[] {
  const out: string[] = [];
  if (!startDay || !endDayExclusive || startDay >= endDayExclusive) return out;
  let cur = startDay;
  for (let i = 0; i < 120 && cur < endDayExclusive; i += 1) {
    out.push(cur);
    const nxt = nextUtcDay(cur);
    if (nxt <= cur) break;
    cur = nxt;
  }
  return out;
}

/** Returns an empty rollup object for a given UTC date label. */
export function emptyDayRollup(day: string): AnalyticsDayRollup {
  return {
    v: 1,
    day,
    overview: {
      total_events: 0,
      unique_sessions: 0,
      page_views: 0,
      engaged_sessions: 0,
      single_event_sessions: 0,
      returning_sessions: 0,
      viral_entry_sessions: 0,
      shared_finish_sessions: 0,
    },
    events: [],
    routes: [],
    sources: [],
    devices: [],
    countries: [],
    outcomes: [],
    templates: [],
    packs: [],
    scroll: [],
    errors: [],
  };
}

function safeParseProps(raw: string): Record<string, unknown> {
  if (!raw || raw === '{}') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface SessionBucketEntry {
  total: number;
  selected: number;
  sessions: Set<string>;
}

function bumpBucket<K extends string | number>(
  map: Map<K, SessionBucketEntry>,
  key: K,
  sessionId: string,
  countSelected: boolean
): void {
  let entry = map.get(key);
  if (!entry) {
    entry = { total: 0, selected: 0, sessions: new Set<string>() };
    map.set(key, entry);
  }
  entry.total += 1;
  if (countSelected) entry.selected += 1;
  entry.sessions.add(sessionId);
}

export interface AnalyticsDayAccumulator {
  readonly count: number;
  ingest(rows: RawAnalyticsRow[]): void;
  finalize(): AnalyticsDayRollup;
}

/** Creates a streaming per-day analytics accumulator so chunked D1 scans match single-pass results identically. */
export function createAnalyticsDayAccumulator(day: string): AnalyticsDayAccumulator {
  interface SessState {
    totalCnt: number;
    nonPassiveCnt: number;
    isReturn: boolean;
    isViralEntry: boolean;
    isSharedFinish: boolean;
  }

  const sessions = new Map<string, SessState>();
  const eventMap = new Map<string, SessionBucketEntry>();
  const routeMap = new Map<string, SessionBucketEntry>();
  const sourceMap = new Map<string, SessionBucketEntry>();
  const deviceMap = new Map<string, SessionBucketEntry>();
  const countryMap = new Map<string, SessionBucketEntry>();
  const outcomeMap = new Map<string, number>();
  const templateMap = new Map<string, number>();
  const packMap = new Map<string, number>();
  const scrollMap = new Map<number, Set<string>>();
  const errors: Array<{ ts_utc: string; path: string; device: string; props_json: string }> = [];

  let totalRows = 0;
  let pageViews = 0;

  function ingest(rows: RawAnalyticsRow[]): void {
    if (!rows || rows.length === 0) return;

    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      totalRows += 1;
      const event = r.event || 'unknown';
      const sid = r.session_id || 'anon';
      const isPv = event === 'page_view';
      if (isPv) pageViews += 1;

      const props = PROPS_PARSE_EVENTS.has(event) ? safeParseProps(r.props_json) : {};

      let sess = sessions.get(sid);
      if (!sess) {
        sess = {
          totalCnt: 0,
          nonPassiveCnt: 0,
          isReturn: false,
          isViralEntry: false,
          isSharedFinish: false,
        };
        sessions.set(sid, sess);
      }
      sess.totalCnt += 1;
      if (!PASSIVE_EVENTS.has(event)) sess.nonPassiveCnt += 1;

      if (isPv && (props.is_return === true || props.is_return === 1)) {
        sess.isReturn = true;
      }
      if (
        (isPv || event === 'shared_dive_load') &&
        ((typeof props.ch === 'string' && props.ch !== '' && props.ch !== 'direct') ||
          Number(props.gen || 0) >= 1)
      ) {
        sess.isViralEntry = true;
      }
      if (event === 'dive_finish' && (r.path === '/d/:code/' || props.mode === 'shared')) {
        sess.isSharedFinish = true;
      }

      bumpBucket(eventMap, event, sid, false);
      bumpBucket(routeMap, r.route_group || 'other', sid, isPv);

      if (isPv) {
        bumpBucket(sourceMap, r.source || 'direct', sid, false);
        bumpBucket(deviceMap, r.device || 'desktop', sid, false);
        bumpBucket(countryMap, r.country || 'XX', sid, false);
      }

      if (event === 'dive_round_complete') {
        const outcome = String(props.outcome || 'unknown');
        outcomeMap.set(outcome, (outcomeMap.get(outcome) || 0) + 1);
      } else if (event === 'maker_template_select') {
        const tpl = String(props.template_id || 'unknown');
        templateMap.set(tpl, (templateMap.get(tpl) || 0) + 1);
      } else if (PACK_EVENTS.has(event)) {
        const packId = String(props.pack_id || 'unknown');
        packMap.set(packId, (packMap.get(packId) || 0) + 1);
      } else if (event === 'scroll_depth') {
        const pct = Math.trunc(Number(props.pct) || 0);
        let set = scrollMap.get(pct);
        if (!set) {
          set = new Set<string>();
          scrollMap.set(pct, set);
        }
        set.add(sid);
      } else if (event === 'client_error') {
        errors.push({
          ts_utc: r.ts_utc,
          path: r.path || '/',
          device: r.device || 'desktop',
          props_json: r.props_json || '{}',
        });
      }
    }
  }

  function finalize(): AnalyticsDayRollup {
    if (totalRows === 0) return emptyDayRollup(day);

    let engagedSessions = 0;
    let singleEventSessions = 0;
    let returningSessions = 0;
    let viralEntrySessions = 0;
    let sharedFinishSessions = 0;

    for (const s of sessions.values()) {
      if (s.nonPassiveCnt > 0) engagedSessions += 1;
      if (s.totalCnt <= 1) singleEventSessions += 1;
      if (s.isReturn) returningSessions += 1;
      if (s.isViralEntry) viralEntrySessions += 1;
      if (s.isSharedFinish) sharedFinishSessions += 1;
    }

    const sortedErrors = [...errors].sort((a, b) =>
      a.ts_utc > b.ts_utc ? -1 : a.ts_utc < b.ts_utc ? 1 : 0
    );

    return {
      v: 1,
      day,
      overview: {
        total_events: totalRows,
        unique_sessions: sessions.size,
        page_views: pageViews,
        engaged_sessions: engagedSessions,
        single_event_sessions: singleEventSessions,
        returning_sessions: returningSessions,
        viral_entry_sessions: viralEntrySessions,
        shared_finish_sessions: sharedFinishSessions,
      },
      events: Array.from(eventMap.entries())
        .map(([event, e]) => ({ event, count: e.total, sessions: e.sessions.size }))
        .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event)),
      routes: Array.from(routeMap.entries())
        .map(([route_group, e]) => ({ route_group, sessions: e.sessions.size, views: e.selected }))
        .sort((a, b) => b.views - a.views || b.sessions - a.sessions || a.route_group.localeCompare(b.route_group)),
      sources: Array.from(sourceMap.entries())
        .map(([source, e]) => ({ source, sessions: e.sessions.size, events: e.total }))
        .sort((a, b) => b.sessions - a.sessions || b.events - a.events || a.source.localeCompare(b.source)),
      devices: Array.from(deviceMap.entries())
        .map(([device, e]) => ({ device, sessions: e.sessions.size, views: e.total }))
        .sort((a, b) => b.sessions - a.sessions || b.views - a.views || a.device.localeCompare(b.device)),
      countries: Array.from(countryMap.entries())
        .map(([country, e]) => ({ country, sessions: e.sessions.size, views: e.total }))
        .sort((a, b) => b.sessions - a.sessions || b.views - a.views || a.country.localeCompare(b.country))
        .slice(0, 30),
      outcomes: Array.from(outcomeMap.entries())
        .map(([outcome, count]) => ({ outcome, count }))
        .sort((a, b) => b.count - a.count || a.outcome.localeCompare(b.outcome)),
      templates: Array.from(templateMap.entries())
        .map(([template_id, count]) => ({ template_id, count }))
        .sort((a, b) => b.count - a.count || a.template_id.localeCompare(b.template_id))
        .slice(0, 15),
      packs: Array.from(packMap.entries())
        .map(([pack_id, count]) => ({ pack_id, count }))
        .sort((a, b) => b.count - a.count || a.pack_id.localeCompare(b.pack_id))
        .slice(0, 20),
      scroll: Array.from(scrollMap.entries())
        .map(([pct, set]) => ({ pct, sessions: set.size }))
        .sort((a, b) => a.pct - b.pct),
      errors: sortedErrors.slice(0, 20),
    };
  }

  return {
    get count() {
      return totalRows;
    },
    ingest,
    finalize,
  };
}

/** Aggregates raw analytics_events rows into a single compact per-day rollup in one pass. */
export function aggregateRawAnalyticsRows(day: string, rows: RawAnalyticsRow[]): AnalyticsDayRollup {
  if (!rows || rows.length === 0) return emptyDayRollup(day);
  const acc = createAnalyticsDayAccumulator(day);
  acc.ingest(rows);
  return acc.finalize();
}

/** Merges multiple per-day rollups into an aggregate multi-day window preserving limits and sort orders. */
export function mergeDayRollups(rollups: AnalyticsDayRollup[], label = 'merged'): AnalyticsDayRollup {
  if (!rollups || rollups.length === 0) return emptyDayRollup(label);
  if (rollups.length === 1) return { ...rollups[0], day: label };

  const merged = emptyDayRollup(label);
  const eventMap = new Map<string, { count: number; sessions: number }>();
  const routeMap = new Map<string, { sessions: number; views: number }>();
  const sourceMap = new Map<string, { sessions: number; events: number }>();
  const deviceMap = new Map<string, { sessions: number; views: number }>();
  const countryMap = new Map<string, { sessions: number; views: number }>();
  const outcomeMap = new Map<string, number>();
  const templateMap = new Map<string, number>();
  const packMap = new Map<string, number>();
  const scrollMap = new Map<number, number>();
  const allErrors: Array<{ ts_utc: string; path: string; device: string; props_json: string }> = [];

  for (const r of rollups) {
    merged.overview.total_events += Number(r.overview.total_events || 0);
    merged.overview.unique_sessions += Number(r.overview.unique_sessions || 0);
    merged.overview.page_views += Number(r.overview.page_views || 0);
    merged.overview.engaged_sessions += Number(r.overview.engaged_sessions || 0);
    merged.overview.single_event_sessions += Number(r.overview.single_event_sessions || 0);
    merged.overview.returning_sessions += Number(r.overview.returning_sessions || 0);
    merged.overview.viral_entry_sessions += Number(r.overview.viral_entry_sessions || 0);
    merged.overview.shared_finish_sessions += Number(r.overview.shared_finish_sessions || 0);

    for (const item of r.events || []) {
      const cur = eventMap.get(item.event) || { count: 0, sessions: 0 };
      cur.count += Number(item.count || 0);
      cur.sessions += Number(item.sessions || 0);
      eventMap.set(item.event, cur);
    }
    for (const item of r.routes || []) {
      const cur = routeMap.get(item.route_group) || { sessions: 0, views: 0 };
      cur.sessions += Number(item.sessions || 0);
      cur.views += Number(item.views || 0);
      routeMap.set(item.route_group, cur);
    }
    for (const item of r.sources || []) {
      const cur = sourceMap.get(item.source) || { sessions: 0, events: 0 };
      cur.sessions += Number(item.sessions || 0);
      cur.events += Number(item.events || 0);
      sourceMap.set(item.source, cur);
    }
    for (const item of r.devices || []) {
      const cur = deviceMap.get(item.device) || { sessions: 0, views: 0 };
      cur.sessions += Number(item.sessions || 0);
      cur.views += Number(item.views || 0);
      deviceMap.set(item.device, cur);
    }
    for (const item of r.countries || []) {
      const cur = countryMap.get(item.country) || { sessions: 0, views: 0 };
      cur.sessions += Number(item.sessions || 0);
      cur.views += Number(item.views || 0);
      countryMap.set(item.country, cur);
    }
    for (const item of r.outcomes || []) {
      outcomeMap.set(item.outcome, (outcomeMap.get(item.outcome) || 0) + Number(item.count || 0));
    }
    for (const item of r.templates || []) {
      templateMap.set(item.template_id, (templateMap.get(item.template_id) || 0) + Number(item.count || 0));
    }
    for (const item of r.packs || []) {
      packMap.set(item.pack_id, (packMap.get(item.pack_id) || 0) + Number(item.count || 0));
    }
    for (const item of r.scroll || []) {
      const pct = Number(item.pct || 0);
      scrollMap.set(pct, (scrollMap.get(pct) || 0) + Number(item.sessions || 0));
    }
    for (const err of r.errors || []) {
      allErrors.push(err);
    }
  }

  allErrors.sort((a, b) => (a.ts_utc > b.ts_utc ? -1 : a.ts_utc < b.ts_utc ? 1 : 0));

  merged.events = Array.from(eventMap.entries())
    .map(([event, v]) => ({ event, count: v.count, sessions: v.sessions }))
    .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event));
  merged.routes = Array.from(routeMap.entries())
    .map(([route_group, v]) => ({ route_group, sessions: v.sessions, views: v.views }))
    .sort((a, b) => b.views - a.views || b.sessions - a.sessions || a.route_group.localeCompare(b.route_group));
  merged.sources = Array.from(sourceMap.entries())
    .map(([source, v]) => ({ source, sessions: v.sessions, events: v.events }))
    .sort((a, b) => b.sessions - a.sessions || b.events - a.events || a.source.localeCompare(b.source));
  merged.devices = Array.from(deviceMap.entries())
    .map(([device, v]) => ({ device, sessions: v.sessions, views: v.views }))
    .sort((a, b) => b.sessions - a.sessions || b.views - a.views || a.device.localeCompare(b.device));
  merged.countries = Array.from(countryMap.entries())
    .map(([country, v]) => ({ country, sessions: v.sessions, views: v.views }))
    .sort((a, b) => b.sessions - a.sessions || b.views - a.views || a.country.localeCompare(b.country))
    .slice(0, 30);
  merged.outcomes = Array.from(outcomeMap.entries())
    .map(([outcome, count]) => ({ outcome, count }))
    .sort((a, b) => b.count - a.count || a.outcome.localeCompare(b.outcome));
  merged.templates = Array.from(templateMap.entries())
    .map(([template_id, count]) => ({ template_id, count }))
    .sort((a, b) => b.count - a.count || a.template_id.localeCompare(b.template_id))
    .slice(0, 15);
  merged.packs = Array.from(packMap.entries())
    .map(([pack_id, count]) => ({ pack_id, count }))
    .sort((a, b) => b.count - a.count || a.pack_id.localeCompare(b.pack_id))
    .slice(0, 20);
  merged.scroll = Array.from(scrollMap.entries())
    .map(([pct, sessions]) => ({ pct, sessions }))
    .sort((a, b) => a.pct - b.pct);
  merged.errors = allErrors.slice(0, 20);

  return merged;
}
