# CustomKrillion Behavioral Analytics Architecture

Zero-cookie, privacy-preserving first-party analytics stored directly in Cloudflare D1 (`analytics_events` in `migrations/0002_analytics.sql`) with bot filtering, per-IP rate limiting, batched `sendBeacon` / `fetch(..., { keepalive: true })` transport, and zero PII collection.

## Architecture Overview

1. **Client Collector (`src/layouts/BaseLayout.astro` + `src/lib/analytics.ts`)**
   - Generates a per-tab random `session_id` in `sessionStorage` and tracks returning visitors via `localStorage['ck_seen']`.
   - Queues events and flushes every `2500ms` (or `500ms` for priority funnel milestones like `page_view`, `dive_finish`, `maker_publish_success`, `smartlink_fire`, `ad_blocked`, `ad_viewable`, `puffer_matchmake`, `puffer_invite_copy`, `puffer_start`, `puffer_finish`), when 8 events accumulate, or immediately on `visibilitychange(hidden)` / `pagehide` using `navigator.sendBeacon` with `fetch(keepalive: true)` fallback.
   - Automatically captures `page_view`, `scroll_depth` (`25/50/75/100`), `engaged_time`, `[data-track-click]` (`ui_click`), `<details>` toggles (`howto_toggle`, `faq_toggle`), and bounded runtime errors (`client_error`, max 3/page).

2. **Edge Ingestion & Cached Snapshot Summary API (`worker/index.ts` + `src/lib/analyticsSummary.ts`)**
   - `POST /api/ev`: drops known bots/crawlers (`204`), enforces per-isolate per-IP in-memory rate limit (`360 batches/h`), normalizes `/d/<code...>` & `/p/<code...>` paths, strips sensitive property keys (`email`, `password`, `token`, etc.), and writes batches to D1 (`0003_trim_analytics_indexes.sql` keeps a single index so write amplification stays minimal).
   - Optionally forwards core cross-site events asynchronously (`ctx.waitUntil`) when the Worker secret `TELEMETRY_FORWARD_URL` is configured.
   - `GET /api/analytics/summary?days=7` (pass `&fresh=1` to bypass the 10-minute `caches.default` edge cache): protected by constant-time Bearer token comparison against Worker secret `ANALYTICS_READ_TOKEN`. Completed UTC days are persisted once into `analytics_daily_snapshots` (`0005_analytics_daily_snapshots.sql`) via bounded index-ordered cursor pagination (`createAnalyticsDayAccumulator` up to 100k rows/day, SQL fallback above), cutting multi-day D1 row-read consumption by >95%. Partial backfills (>14 missing days) bypass edge caching so follow-up calls complete seamlessly. A daily cron (`15 3 * * *`) freezes yesterday's snapshot, prunes expired `rate_limits`, and safely trims snapshotted raw `analytics_events` older than 35 days. Non-D1 routes (`/api/health`, `/api/puffer/*`) skip `ensureSchema(env.DB)` cleanly.

---

## Core Optimization Funnels

1. **Gameplay & Viral Loop**:
   `page_view` → `dive_start` → `dive_round_complete` → `dive_finish` → `dive_share_copy` / `dive_png_download` / `dive_score_post` → `dive_done_cta_make` (shared players converting to creators!)
2. **Creator Activation & Publish Funnel**:
   `hero_jump_maker` / `workbench_tab_switch` → `maker_first_edit` → `maker_template_select` / `maker_pack_load` → `maker_publish_submit` → `maker_publish_success` (`storage: d1 | fallback_hash`, `ms_since_first_edit`) → `maker_share_copy`
3. **9:16 Promo Reel Studio Funnel**:
   `reel_preset_select` → `reel_play` → `reel_complete` (vs. `reel_stop` early drop-off)
4. **Puffer Party Multiplayer Funnel**:
   `puffer_matchmake` / `puffer_room_create` → `puffer_room_join` → `puffer_invite_copy` → `puffer_start` → `puffer_pass` / `puffer_explode` → `puffer_finish` → `puffer_card_png`
5. **Prompt Packs Exploration Funnel**:
   `packs_spin` / `packs_filter` / `packs_search` → `packs_copy_prompt` / `packs_remix_click` / `packs_download_json`
6. **Monetization & Ad Health**:
   `ad_rendered` vs. `ad_blocked` (`reason: neterr | hidden | empty`) → `ad_viewable` (≥50% in viewport) + `smartlink_fire` vs. `smartlink_blocked`

---

## Complete Event Dictionary

### Global Passive & Navigation Events
| Event | Properties | Trigger |
|---|---|---|
| `page_view` | `is_return`, `vw`, `utm_medium`, `utm_campaign` | Initial page load (`source` & `route_group` stored at row level) |
| `scroll_depth` | `pct` (`25`, `50`, `75`, `100`) | First time reaching each scroll threshold |
| `engaged_time` | `active_sec`, `max_scroll`, `interactions` | Tab hidden / pagehide delta while tab was visible |
| `ui_click` | `target`, `href` | Delegated click on any `[data-track-click]` link/button (`menu_nav:*`, `menu_promo:*`, `settings_link:*`, `footer_link`, `home_tpl_card:*`, `hero_link:*`, `maker_open_live`, `packs_spun_remix`) |
| `nav_open` | `panel` (`menu` \| `settings`) | Opening top-left Menu or top-right Settings dialog |
| `pref_change` | `key`, `value` | Sound toggle & Low-Power / Colorblind / Autocorrect / Clear Rejected switches |
| `howto_toggle` | `open` | Expanding/collapsing `<details class="ds-howto">` |
| `faq_toggle` | `open`, `idx` | Expanding/collapsing any FAQ item |
| `client_error` | `kind` (`error` \| `rejection`), `msg` | Unhandled JS exception/promise rejection (capped at 3/page) |

### Gameplay & Shared Dive Events
| Event | Properties | Trigger |
|---|---|---|
| `hero_jump_maker` | `target` | Clicking hero `MAKE YOUR OWN` card above the fold |
| `dive_mascot_poke` | `phase`, `depth` | Clicking krill dive buddy (`blub!`) |
| `shared_dive_load` | `status` (`ssr_injected` \| `api_ok` \| `payload_ok` \| `demo_fallback` \| `not_found`), `plays` | Shared `/d/[code]/` shell resolution |
| `dive_start` | `mode`, `rounds`, `timer`, `match_mode`, `has_gift`, `is_replay` | Starting or replaying a dive |
| `dive_answer_attempt` | `mode`, `round`, `no_echo_seq`, `word_len`, `elapsed_ms`, `match_mode` | `no echo` wrong/unmatched guess |
| `dive_round_complete` | `mode`, `round`, `total_rounds`, `outcome` (`exact` \| `fuzzy` \| `timeout` \| `skip`), `tier`, `points`, `meters`, `no_echo_count`, `elapsed_ms` | Completing or skipping any round |
| `dive_finish` | `mode`, `rounds`, `total_depth`, `total_score`, `milestone`, `hits`, `fuzzy_hits`, `total_no_echo`, `has_krillion`, `duration_ms` | Surfacing dive log (`phase === 'finished'`) |
| `dive_catch_expand` | `round`, `matched`, `open` | Expanding full 6-tier answer sheet on DoneView |
| `dive_share_copy` | `mode`, `depth`, `ok` | Clicking `SHARE / COPY RESULT` |
| `dive_png_download` | `mode`, `depth` | Clicking `SAVE 9:16 PNG` |
| `dive_score_post` | `mode`, `depth`, `ok`, `beat_pct` | Submitting nickname to Top 20 depth leaderboard |
| `dive_done_cta_make` | `mode` | Clicking `BUILD YOUR OWN CUSTOM KRILLION` on finish screen |
| `creator_manage_open` | `missed_count` | Opening Creator Console modal via `editToken` |
| `creator_missed_promote` | `tier`, `hits`, `ok` | Promoting a friend's missed guess to live answers |

### Creator Workbench & Maker Studio Events
| Event | Properties | Trigger |
|---|---|---|
| `workbench_tab_switch` | `tab` (`maker` \| `reel`), `via` (`tab` \| `callout` \| `hero`) | Switching tabs in home Studio Workbench |
| `maker_first_edit` | `field` | First creator modification in session (baseline for time-to-publish) |
| `maker_template_select` | `template_id` | Applying a 30-second scenario template |
| `maker_pack_load` | `pack_id`, `round_idx` | Pre-filling a round from the 15 graded packs |
| `maker_config_change` | `key` (`timer` \| `smart_match` \| `gift_enabled`), `value` | Updating round timer, smart autocorrect, or gift card |
| `maker_round_action` | `action` (`add` \| `delete` \| `move` \| `mode_chips` \| `mode_bulk`), `rounds` | Managing rounds or switching bulk editor mode |
| `maker_answer_action` | `action` (`add` \| `cycle_tier` \| `save_note` \| `remove`) | Editing answer words, rarity tiers, or notes |
| `maker_preview_toggle` | `open`, `rounds` | Toggling inline Draft Test Bench |
| `maker_json_export` | `rounds` | Exporting `.json` pack |
| `maker_json_import` | `ok`, `rounds` | Importing `.json` file |
| `maker_resume_owned` | — | Clicking a previously published `/d/` chip to edit |
| `maker_publish_submit` | `is_update`, `rounds`, `total_answers`, `timer`, `has_gift`, `has_notes`, `match_mode` | Submitting publish/update form |
| `maker_publish_success` | `is_update`, `storage` (`d1` \| `fallback_hash`), `rounds`, `total_answers`, `ms_since_first_edit` | Short link generated successfully |
| `maker_publish_error` | `reason` (`missing_title` \| `empty_round`) | Validation failure on publish |
| `maker_share_copy` | `kind` (`pub` \| `edit`), `ok` | Copying public share link or secret edit link |

### Reel Studio, Prompt Packs & Friends Hub Events
| Event | Properties | Trigger |
|---|---|---|
| `reel_preset_select` | `preset_id` | Loading a 9:16 promo reel preset |
| `reel_edit_action` | `action` (`speed` \| `safezone` \| `add_suspense` \| `add_scene` \| `remove_scene`) | Adjusting reel pacing, safe zones, or scenes |
| `reel_play` | `scenes`, `speed`, `safezone` | Starting 3-2-1 auto-play performance |
| `reel_complete` | `scenes`, `speed` | Completing full reel run to Finale CTA card |
| `reel_stop` | `scene_idx` | Stopping playback before completion |
| `packs_spin` | `pack_id` | Spinning random prompt generator |
| `packs_filter` | `category`, `results_count` | Filtering word packs by category |
| `packs_search` | `query_len`, `results_count` | Debounced search query inside `/prompts/` |
| `packs_copy_prompt` | `pack_id`, `ok` | Copying prompt text |
| `packs_remix_click` | `pack_id` | Opening pack in Maker Studio (`REMIX IN MAKER`) |
| `packs_download_json` | `pack_id` | Downloading pack `.json` |
| `friends_join_submit` | `valid` | Submitting 6-char friend dive code |

### Puffer Party Multiplayer Events
| Event | Properties | Trigger |
|---|---|---|
| `puffer_matchmake` | `scope`, `style`, `room_num` | Joining public or dive auto-match queue |
| `puffer_room_create` | `source` / `custom`, `packs`, `dive_code` | Creating a private/custom Puffer Party room |
| `puffer_room_join` | `mode` (`live`), `room_code` | Connecting to a live multiplayer room via WebSocket |
| `puffer_invite_copy` | `mode` (`live`), `ok`, `room_code` | Copying `/p/<code/>` room invite link |
| `puffer_buddy_select` | `buddy`, `mode` | Selecting a reef sea-creature avatar (`krill`..`mantis`) |
| `puffer_start` | `mode`, `style`, `players`/`packs`, `public_match`, `rematch` | Starting or rematching a Puffer Party round (local & live) |
| `puffer_pass` | `mode`, `tier`, `heart`, `blind` | Passing the pufferfish with an accepted word (own seat in live) |
| `puffer_explode` | `mode`, `eliminated` | Taking a fuse explosion (own seat in live) |
| `puffer_override` | `mode` | Host/room Accept-Anyway dispute override |
| `puffer_finish` | `mode`, `style`, `words`, `longest_rally` | Reaching Victory Podium |
| `puffer_card_png` | `mode`, `rally` | Generating & downloading 9:16 Puffer Party recap PNG |

### Monetization Diagnostics
| Event | Properties | Trigger |
|---|---|---|
| `ad_rendered` | `height` | Below-fold native slot rendered cleanly after 4s |
| `ad_blocked` | `reason` (`neterr` \| `hidden` \| `empty`), `height` | Ad script network error or container suppressed (`height <= 10px`) |
| `ad_viewable` | `height`, `path` | Rendered ad reached >=50% viewport intersection |
| `smartlink_fire` | `trigger`, `clicks` | Smartlink opened on cooldown-eligible CTA click |
| `smartlink_blocked` | `trigger`, `clicks` | Browser popup blocker returned `null` for Smartlink |

---

## Querying Analytics Reports

Run the included CLI report script (append `--fresh` to bypass the 10-minute edge cache):

```bash
CUSTOMKRILLION_ANALYTICS_READ_TOKEN="<your-token>" node scripts/analytics-report.mjs --days=7 --friction
```

Or pass an `.env` file path / custom local URL:

```bash
node scripts/analytics-report.mjs --days=1 --url=http://127.0.0.1:8788 --token=test-local-token
```

Or query Cloudflare D1 directly:

```bash
npx wrangler d1 execute customkrillioncom-db --remote --command "SELECT event, COUNT(*) AS cnt, COUNT(DISTINCT session_id) AS sessions FROM analytics_events GROUP BY event ORDER BY cnt DESC;"
```
