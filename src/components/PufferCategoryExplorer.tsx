import { useId, useMemo, useState } from 'preact/hooks';
import { PUFFER_PACKS } from '../data/pufferPacks.ts';
import { trackEvent } from '../lib/analytics.ts';
import { Icon } from './Icons.tsx';

type FilterMode = 'all' | 'classroom' | 'global' | 'gaming_pop';

export default function PufferCategoryExplorer() {
  const uid = useId();
  const [filter, setFilter] = useState<FilterMode>('all');
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([
    'world-countries-full',
    'animals-creatures',
    'foods-dishes-drinks',
  ]);
  const [hosting, setHosting] = useState(false);
  const [hostError, setHostError] = useState('');

  const visiblePacks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PUFFER_PACKS.filter((p) => {
      if (filter === 'classroom' && !p.classroomSafe) return false;
      if (filter === 'global' && !p.globalFriendly) return false;
      if (
        filter === 'gaming_pop' &&
        !['video-games-characters', 'anime-cartoon-shows', 'movies-music-pop'].includes(p.id)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        p.prompt.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.answers.some((a) => a.text.toLowerCase().includes(q))
      );
    });
  }, [filter, query]);

  function toggleSelect(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((x) => x !== id)
          : prev
        : [...prev, id]
    );
  }

  async function hostRoomWithSelection() {
    if (hosting) return;
    setHosting(true);
    setHostError('');
    try {
      const res = await fetch('/api/puffer/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hostName: 'Host',
          title: `Custom Playlist (${selectedIds.length} Packs)`,
          packIds: selectedIds,
          initialBots: 1,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        code?: string;
        sessionToken?: string;
        roomUrl?: string;
        error?: string;
      };
      if (data.ok && data.code && data.sessionToken) {
        trackEvent('puffer_room_create', { source: 'category_explorer', packs: selectedIds.length });
        try {
          window.sessionStorage.setItem(`ck_puffer_tok_${data.code}`, data.sessionToken);
        } catch {}
        window.location.href = data.roomUrl || `/p/${encodeURIComponent(data.code)}/`;
        return;
      }
      setHostError(data.error || 'Could not create private room right now. Retry shortly.');
    } catch {
      setHostError('Network error creating room. Please try again.');
    }
    setHosting(false);
  }

  const playHref = `/puffer-party/?packs=${encodeURIComponent(selectedIds.join(','))}`;

  return (
    <div class="pf-cat-explorer">
      <div class="ck-pixel-panel pf-cat-toolbar">
        <div>
          <span class="ck-section-kicker">10 HIGH-CAPACITY PUFFER PARTY PACKS (1,460+ GRADED ANSWERS)</span>
          <h2 class="ck-subhead">
            Playlist: {selectedIds.length} Pack{selectedIds.length > 1 ? 's' : ''} Selected
          </h2>
        </div>
        <div class="pf-cat-launch-btns">
          <a href={playHref} rel="nofollow" class="btn-descend ck-btn-compact">
            PLAY SELECTED VS BOTS →
          </a>
          <button
            type="button"
            class="btn-cyan ck-btn-compact"
            disabled={hosting}
            onClick={hostRoomWithSelection}
          >
            {hosting ? 'CREATING...' : 'HOST PRIVATE ROOM →'}
          </button>
        </div>
        {hostError && (
          <p class="pf-err" role="alert" style={{ width: '100%', margin: '4px 0 0' }}>
            {hostError}
          </p>
        )}
      </div>

      <div class="pf-cat-filters">
        <div class="pf-cat-tabs" role="group" aria-label="Filter Puffer categories">
          {(
            [
              ['all', 'All 10 Packs'],
              ['classroom', 'Classroom Safe'],
              ['global', 'Global Friendly (No U.S.-Only)'],
              ['gaming_pop', 'Gaming, Anime & Pop'],
            ] as Array<[FilterMode, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              class={`pf-mode-pill${filter === key ? ' is-active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div class="pf-cat-search">
          <label for={`${uid}-search`} class="visually-hidden">
            Search Puffer Party prompts or sample answers
          </label>
          <Icon name="search" size={16} />
          <input
            id={`${uid}-search`}
            type="search"
            value={query}
            onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
            placeholder="Filter by prompt or word (e.g. Nauru, Oganesson)..."
            class="ck-pixel-input"
          />
        </div>
      </div>

      <div class="pf-cat-grid">
        {visiblePacks.map((pack) => {
          const isSelected = selectedIds.includes(pack.id);
          const plankton = pack.answers.filter((a) => a.tier === 'plankton').slice(0, 3).map((a) => a.text).join(', ');
          const rare = pack.answers.filter((a) => a.tier === 'krillion' || a.tier === 'deep_cut').slice(0, 3).map((a) => a.text).join(', ');
          return (
            <article key={pack.id} class={`ck-pixel-panel pf-cat-card${isSelected ? ' is-selected' : ''}`}>
              <div class="pf-cat-card-top">
                <span class="pf-cat-badge">{pack.badge}</span>
                {!pack.globalFriendly && <span class="pf-cat-badge is-us">U.S. FOCUS</span>}
              </div>
              <h3>{pack.title}</h3>
              <p class="pf-cat-prompt">“{pack.prompt}”</p>
              <p class="pf-cat-desc">{pack.description}</p>
              <div class="pf-cat-samples">
                <div>
                  <small>COMMON (+10%):</small> {plankton}
                </div>
                <div>
                  <small>RARE HEART BOOST (+100%):</small> {rare}
                </div>
              </div>
              <div class="pf-cat-actions">
                <button
                  type="button"
                  class={`ck-btn-compact ${isSelected ? 'btn-cyan' : 'btn-quiet'}`}
                  aria-pressed={isSelected ? 'true' : 'false'}
                  onClick={() => toggleSelect(pack.id)}
                >
                  {isSelected ? '✓ IN PLAYLIST' : '+ ADD TO PLAYLIST'}
                </button>
                <a
                  href={`/puffer-party/?packs=${encodeURIComponent(pack.id)}`}
                  rel="nofollow"
                  class="btn-descend ck-btn-compact"
                >
                  PLAY NOW →
                </a>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
