# CustomKrillion — Custom Krillion Maker & 9:16 Promo Reel Studio

**Play & create online (free, no sign-up):** **[https://customkrillion.com/](https://customkrillion.com/)**

A retro pixel-art ocean depth word-association game maker and 9:16 promo reel studio built with Astro, Preact, and Cloudflare Workers + D1. Create custom rounds from 15 graded word packs in 30 seconds, add 4-stage smart typo autocorrect and Answer Notes, and share 6-character `/d/` short links with async friend leaderboards.

## Live Tools & Links

- **30s Custom Krillion Maker & Demo Dive**: https://customkrillion.com/
- **15 Graded Word Packs & Prompt Generator**: https://customkrillion.com/prompts/
- **9:16 Promo Reel Studio (TikTok / Club PR)**: https://customkrillion.com/reel-studio/
- **Friends 1v1 & Short Code Hub**: https://customkrillion.com/friends/
- **Ready-to-Edit Templates**:
  - [Birthday & Partner Gift Maker](https://customkrillion.com/templates/birthday-gift/)
  - [Campus Club & Rush PR Maker](https://customkrillion.com/templates/club-pr/)
  - [Classroom Bell-Ringer & Review Maker](https://customkrillion.com/templates/classroom/)
  - [Anime, Gaming & Fandom Maker](https://customkrillion.com/templates/fandom/)

## Key Features

- **Authentic Pixel-Art Abyssal UI**: Self-hosted `VT323` bitmap typography, dual-canvas procedural ocean descent (`0m` Surface to `10,900m` Challenger Deep), Web Audio API synth chimes, crisp pixel rarity sprites (`PLANKTON +10` to `ONE IN A KRILLION +120`), and accessible High-Contrast / Low-Power toggles.
- **30-Second Maker Studio**: Start from 4 templates or 15 pre-graded word packs (1,000+ categorized answers), toggle Gift Envelope + per-answer memory notes (up to 60 chars), bulk paste answers (`Word | tier | note | alias1;alias2`), import/export `.json` packs, and test drafts inline before publishing.
- **4-Stage Smart Autocorrect (`<5ms` client-side)**: Combines normalization (case/accents/articles/UK-US/plurals), creator aliases, token-sort matching, and length-gated Damerau-Levenshtein + phonetic fallback (e.g. `bartisas` -> `Barista`), with per-round Strict mode toggle.
- **Short `/d/` Links & Live Missed-Word Promotion**: Cloudflare D1 backs `/d/[code]` short links, Top 20 depth leaderboards, dynamic SVG Open Graph previews (`/og/[code]`), and a creator `editToken` console to promote friends' `no echo` guesses without changing the link.
- **9:16 Vertical Promo Reel Studio**: Pure 9:16 pixel canvas with scripted scenes, customizable typing speed, optional `no echo` suspense beats, and auto-hiding TikTok/Reels safe-zone guides for screen recording.

## Tech Stack

- **Frontend & SSG**: [Astro 5](https://astro.build/) + [Preact](https://preactjs.com/) + `@astrojs/sitemap`
- **Edge Runtime & Storage**: Cloudflare Workers + Static Assets + Cloudflare D1 (SQLite)

## Local Development

```bash
npm install
npm run dev
```

Run core matcher/import unit tests, typecheck, production build, and SEO/accessibility checks:

```bash
npm test
npm run build
npm run audit:seo
```

## Self-Hosting on Cloudflare Workers + D1

1. Copy the sanitized Wrangler template and configure your own account/D1 database:
   ```bash
   cp wrangler.example.jsonc wrangler.jsonc
   npx wrangler d1 create customkrillioncom-db
   ```
2. Update `database_id` inside your local `wrangler.jsonc` (`wrangler.jsonc` is gitignored so personal IDs are never committed), then apply the D1 schema migration:
   ```bash
   npx wrangler d1 migrations apply customkrillioncom-db --remote
   ```
3. Build static assets and deploy:
   ```bash
   npm run build
   npx wrangler deploy
   ```

> Independent fan & creator toolkit hosted at [customkrillion.com](https://customkrillion.com/) — not affiliated with `krillion.io`.
