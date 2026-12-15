import { useState } from 'preact/hooks';
import { createBlankDiveConfig, SCENARIO_TEMPLATES } from '../data/packs.ts';
import { VERTICAL_DECK_LIST, type VerticalDeckCategory } from '../data/verticalDecks.ts';
import { trackEvent } from '../lib/analytics.ts';
import { copyTextSafe, formatVoiceOverSafeStatus } from '../lib/clipboard.ts';

type HubCategory = 'all' | VerticalDeckCategory;

const TEMPLATE_CATEGORY: Record<string, VerticalDeckCategory> = {
  'birthday-gift': 'friends',
  'friends-1v1': 'friends',
  'club-pr': 'clubs',
  classroom: 'school',
  fandom: 'fandom',
};

interface HubItem {
  key: string;
  kindLabel: string;
  title: string;
  subtitle: string;
  category: VerticalDeckCategory | 'all';
  accent: string;
  roundsCount: number;
  timerText: string;
  previewHref: string;
  previewLabel: string;
  makerHref: string;
  jsonPayload: unknown;
}

const HUB_ITEMS: HubItem[] = [
  {
    key: 'blank-diy',
    kindLabel: 'ZERO CLUTTER',
    title: '+ Start Blank (Pure DIY)',
    subtitle: 'Clean 1-round starter shell — add 1 to 30 custom prompts with zero sample words to delete.',
    category: 'all',
    accent: '#4de3ff',
    roundsCount: 1,
    timerText: '25s',
    previewHref: '/?blank=1#studio-workbench',
    previewLabel: 'Open Blank Maker',
    makerHref: '/?blank=1#studio-workbench',
    jsonPayload: createBlankDiveConfig(1),
  },
  ...SCENARIO_TEMPLATES.map((tpl) => ({
    key: `tpl-${tpl.id}`,
    kindLabel: tpl.badge.toUpperCase(),
    title: tpl.title,
    subtitle: tpl.subtitle,
    category: TEMPLATE_CATEGORY[tpl.id] || 'friends',
    accent: tpl.accent,
    roundsCount: tpl.config.prompts.length,
    timerText: tpl.config.timerSeconds > 0 ? `${tpl.config.timerSeconds}s` : 'Untimed',
    previewHref: tpl.route,
    previewLabel: 'Preview Guide',
    makerHref: `/?template=${encodeURIComponent(tpl.id)}#studio-workbench`,
    jsonPayload: tpl.config,
  })),
  ...VERTICAL_DECK_LIST.map((deck) => ({
    key: `deck-${deck.id}`,
    kindLabel: '5-ROUND PLAYABLE DECK',
    title: deck.shortLabel,
    subtitle: deck.heroSubline,
    category: deck.category,
    accent: deck.accent,
    roundsCount: deck.dive.prompts.length,
    timerText: `${deck.dive.timerSeconds}s`,
    previewHref: deck.route,
    previewLabel: '▶ Play 5 Rounds',
    makerHref: `/?deck=${encodeURIComponent(deck.id)}#studio-workbench`,
    jsonPayload: deck.dive,
  })),
];

const CATEGORIES: Array<{ id: HubCategory; label: string }> = [
  { id: 'all', label: `All Templates (${HUB_ITEMS.length})` },
  { id: 'friends', label: 'Friends & Party' },
  { id: 'school', label: 'School & Study' },
  { id: 'clubs', label: 'Clubs & Brands' },
  { id: 'fandom', label: 'Fandom & Gaming' },
];

export default function TemplatesHub() {
  const [cat, setCat] = useState<HubCategory>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('');

  const visibleItems = HUB_ITEMS.filter((item) => {
    if (cat === 'all') return true;
    return item.category === 'all' || item.category === cat;
  });

  async function handleCopyJson(item: HubItem) {
    const raw = JSON.stringify(item.jsonPayload, null, 2);
    const ok = await copyTextSafe(raw);
    trackEvent('templates_json_copy', { id: item.key, ok });
    setCopiedKey(ok ? item.key : null);
    setStatusMsg(formatVoiceOverSafeStatus(ok ? `Copied starter JSON for ${item.title}!` : 'Copy failed'));
    window.setTimeout(() => {
      setCopiedKey(null);
      setStatusMsg('');
    }, 2000);
  }

  return (
    <div class="ck-templates-hub">
      <div class="ck-pixel-panel ck-templates-toolbar">
        <div>
          <span class="ck-section-kicker">NO .HTML DOWNLOADS · INSTANT 6-CHAR /D/ LINKS</span>
          <h2 class="ck-subhead">Pick a Starter Template or Copy Modded JSON Into Maker</h2>
        </div>
        <div class="ck-cat-pills" role="group" aria-label="Filter templates by scenario">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              class={`ck-mini-tab ${cat === c.id ? 'active' : ''}`}
              onClick={() => {
                setCat(c.id);
                trackEvent('templates_filter', { category: c.id });
              }}
            >
              {c.label}
            </button>
          ))}
        </div>
        {statusMsg && (
          <p class="ck-live-note" role="status" aria-live="polite">
            {statusMsg}
          </p>
        )}
      </div>

      <div class="ck-templates-hub-grid">
        {visibleItems.map((item) => (
          <article
            key={item.key}
            class="ck-tpl-hub-card"
            style={`--tc: ${item.accent};`}
          >
            <div class="ck-tpl-hub-meta">
              <span class="ck-tpl-hub-tag">{item.kindLabel}</span>
              <span class="ck-tpl-hub-stats">
                {item.roundsCount} {item.roundsCount === 1 ? 'round' : 'rounds'} · {item.timerText}
              </span>
            </div>
            <h3>{item.title}</h3>
            <p>{item.subtitle}</p>
            <div class="ck-tpl-hub-actions">
              <a
                href={item.makerHref}
                class="btn-descend ck-btn-compact"
                data-track-click={`tpl_hub_maker:${item.key}`}
              >
                ⚡ OPEN IN MAKER
              </a>
              <a
                href={item.previewHref}
                class="btn-cyan ck-btn-compact"
                data-track-click={`tpl_hub_preview:${item.key}`}
              >
                {item.previewLabel}
              </a>
              <button
                type="button"
                class="btn-quiet ck-btn-compact"
                onClick={() => handleCopyJson(item)}
              >
                {copiedKey === item.key ? 'COPIED JSON ✓' : '📋 COPY JSON'}
              </button>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
