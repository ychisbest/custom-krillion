# CustomKrillion Behavioral Analytics Architecture

Zero-cookie, privacy-preserving first-party analytics stored in Cloudflare D1 (`analytics_events` in `migrations/0002_analytics.sql`) with bot filtering, per-IP rate limiting, batched `sendBeacon` / `fetch(..., { keepalive: true })` transport, and zero PII collection.

## Architecture Overview

1. **Client Collector (`src/layouts/BaseLayout.astro` + `src/lib/analytics.ts`)**
   - Generates a per-tab random `session_id` in `sessionStorage` and tracks returning visitors via `localStorage['ck_seen']`.
   - Queues only high-signal funnel milestones (18 core events + diagnostic clicks/errors) and flushes every `2500ms` (or `500ms` for priority events), when 8 events accumulate, or immediately on `visibilitychange(hidden)` / `pagehide` using `navigator.sendBeacon` with `fetch(keepalive: true)` fallback.
   - Automatically captures `page_view`, delegated `[data-track-click]` (`ui_click`), and bounded runtime errors (`client_error`, max 3/page). High-volume micro-noise (`engaged_time`, `scroll_depth`, `howto_toggle`, `faq_toggle`, `nav_open`, `pref_change`, `maker_answer_action`, `maker_round_action`, `maker_config_change`, `maker_overwrite_guard`, `dive_answer_attempt`, `dive_catch_expand`, `puffer_pass`, `puffer_explode`, `reel_edit_action`, `dive_mascot_poke`) is intentionally excluded to keep D1 writes lean and insights crisp.

2. **Edge Ingestion & Cached Snapshot Summary API (`worker/index.ts` + `src/lib/analyticsSummary.ts`)**
   - `POST /api/ev`: drops known bots/crawlers (`204`), enforces per-isolate per-IP in-memory rate limit (`360 batches/h`), normalizes `/d/<code...>` & `/p/<code...>` paths, strips sensitive property keys (`email`, `password`, `token`, etc.), and writes batches to D1 (`0003_trim_analytics_indexes.sql` keeps a single index so write amplification stays minimal).
   - Optionally forwards core cross-site events asynchronously (`ctx.waitUntil`) when the Worker secret `TELEMETRY_FORWARD_URL` is configured.
   - `GET /api/analytics/summary?days=7` (pass `&fresh=1` to bypass the 10-minute `caches.default` edge cache): protected by constant-time Bearer token comparison against Worker secret `ANALYTICS_READ_TOKEN`. Completed UTC days are persisted once into `analytics_daily_snapshots` (`0005_analytics_daily_snapshots.sql`) via bounded index-ordered cursor pagination (`createAnalyticsDayAccumulator` up to 100k rows/day, SQL fallback above), cutting multi-day D1 row-read consumption by >95%.

---

## Core Optimization Funnels

1. **Gameplay & Viral Loop**:
   `page_view` -> `shared_dive_load` -> `dive_start` -> `dive_round_complete` -> `dive_finish` -> `dive_score_post` / `dive_share_copy` / `dive_native_share` / `dive_png_download` -> `dive_remix_open` -> `dive_remix_publish`
2. **Creator Activation & Publish Funnel**:
   `maker_first_edit` -> `maker_template_select` / `maker_pack_load` -> `maker_publish_submit` -> `maker_publish_success` (`storage: d1 | fallback_hash`, `ms_since_first_edit`) / `maker_publish_error`
3. **Puffer Party & 9:16 Reel Funnel**:
   `puffer_matchmake` / `puffer_room_create` -> `puffer_start` -> `puffer_finish` | `reel_play` -> `reel_complete`

---

## Slim High-Signal Event Dictionary

| Event | Properties | Trigger |
|---|---|---|
| `page_view` | `is_return`, `vw`, `utm_medium`, `utm_campaign`, `ch` | Initial page load (`source` & `route_group` stored at row level) |
| `ui_click` | `target`, `href` | Delegated navigation & primary CTA click (`[data-track-click]`) |
| `client_error` | `kind` (`error` \| `rejection`), `msg` | Unhandled JS exception/promise rejection (capped at 3/page) |
| `shared_dive_load` | `status` (`ssr_injected` \| `api_ok` \| `payload_ok` \| `demo_fallback` \| `not_found`), `plays`, `ch` | Shared `/d/[code]/` shell resolution |
| `dive_start` | `mode`, `rounds`, `timer`, `match_mode`, `has_gift`, `is_replay` | Starting or replaying a dive |
| `dive_round_complete` | `mode`, `round`, `total_rounds`, `outcome` (`exact` \| `fuzzy` \| `timeout` \| `skip`), `tier`, `points`, `meters`, `no_echo_count`, `elapsed_ms` | Completing or skipping any round |
| `dive_finish` | `mode`, `rounds`, `total_depth`, `total_score`, `milestone`, `hits`, `fuzzy_hits`, `total_no_echo`, `has_krillion`, `duration_ms` | Surfacing dive log (`phase === 'finished'`) |
| `dive_score_post` | `mode`, `depth`, `ok`, `beat_pct` | Submitting nickname to Top 20 depth leaderboard |
| `dive_share_copy` | `mode`, `depth`, `ok` | Copying share taunt & link |
| `dive_native_share` | `mode`, `depth`, `ok`, `files` | Native OS/Web Share invocation (including PNG file share) |
| `dive_png_download` | `mode`, `depth` | Downloading 9:16 scorecard PNG |
| `dive_remix_open` | `trigger` (`above_fold` \| `after_score` \| `bottom` \| `no_echo_wall`), `parent_id`, `depth` | Opening 1-Tap Remix drawer |
| `dive_remix_publish` | `ok`, `parent_id`, `root_id`, `gen`, `trap_added`, `used_chip`, `rounds` | Minting & auto-copying remix challenge link |
| `maker_first_edit` | `field` | First creator edit in session (baseline for time-to-publish) |
| `maker_template_select` | `template_id`, `via` | Applying a template or blank starter |
| `maker_pack_load` | `pack_id`, `round_idx` | Pre-filling a round from word packs |
| `maker_publish_submit` | `is_update`, `rounds`, `total_answers`, `timer`, `has_gift`, `has_notes`, `match_mode` | Submitting publish/update form |
| `maker_publish_success` | `is_update`, `storage`, `rounds`, `total_answers`, `ms_since_first_edit` | Short link generated successfully |
| `maker_publish_error` | `reason` (`missing_title` \| `empty_round`) | Validation failure on publish |
| `maker_ai_prompt_copy` | `round_idx`, `ok` | Copying the AI prompt generator template for a round |
| `creator_csv_export` | `dive_id`, `placement`, `total_scores`, `has_scores` | Exporting leaderboard scores CSV from Creator Console or Owned Dives |
| `puffer_matchmake` | `scope`, `style`, `room_num` | Joining public or dive auto-match queue |
| `puffer_room_create` | `has_custom_dive` / `source`, `style`, `max_players` / `packs` | Creating a private/custom Puffer Party room |
| `puffer_max_seats_select` | `seats`, `prev_seats` | Selecting room max capacity chip (`8` \| `16` \| `24`) |
| `puffer_finish` | `mode`, `style`, `words`, `longest_rally` | Reaching Victory Podium |
| `reel_play` | `scenes`, `speed`, `safezone` | Starting 9:16 promo reel performance |
| `code_join_submit` | `valid`, `source`, `dive_id` / `room_code` | Submitting code on `/c/` or `/friends/` |
| `pro_probe_click` | `offer` (`reel_mp4_499` \| `host_pass_999`), `placement` | Non-blocking monetization intent probe click |

*(Note: Ad diagnostics `ad_rendered`, `ad_blocked`, `ad_viewable`, `smartlink_fire`, `smartlink_blocked` remain active strictly on indexable editorial pages and never run on `noindex` game routes.)*

---

## Querying Analytics Reports

Run the CLI report script (append `--fresh` to bypass the 10-minute edge cache):

```bash
CUSTOMKRILLION_ANALYTICS_READ_TOKEN="<your-token>" node scripts/analytics-report.mjs --days=7 --friction
```

Or query Cloudflare D1 directly (**always filter by `ts_utc`** so queries hit `idx_analytics_ts_event` instead of full-scanning `analytics_events`; prefer `/api/analytics/summary` for historical rollups):

```bash
npx wrangler d1 execute customkrillioncom-db --remote --command "SELECT event, COUNT(*) AS cnt, COUNT(DISTINCT session_id) AS sessions FROM analytics_events WHERE ts_utc >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days') GROUP BY event ORDER BY cnt DESC;"
```
