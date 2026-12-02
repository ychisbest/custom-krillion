import { useId, useState } from 'preact/hooks';
import { EXTRA_PROMPT_IDEAS, WORD_PACKS } from '../data/packs.ts';
import { copyTextSafe, formatVoiceOverSafeStatus } from '../lib/clipboard.ts';
import { Icon } from './Icons.tsx';
import { PackPixelArt } from './PixelSprites.tsx';

const CATEGORIES = ['All', 'Trivia', 'Pop Culture', 'Gaming', 'Campus & Classroom', 'Gifts & Relationships'] as const;

const CATEGORY_ACCENT: Record<string, string> = {
  Trivia: '#4de3ff',
  'Pop Culture': '#ff5d8f',
  Gaming: '#30d158',
  'Campus & Classroom': '#ffd166',
  'Gifts & Relationships': '#9d7bff',
};

export default function PromptExplorer() {
  const uid = useId();
  const [category, setCategory] = useState<string>('All');
  const [query, setQuery] = useState('');
  const [spunPrompt, setSpunPrompt] = useState<{ prompt: string; hint: string; link: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState('');

  const filteredPacks = WORD_PACKS.filter((p) => {
    if (category !== 'All' && p.category !== category) return false;
    if (!query.trim()) return true;
    const q = query.trim().toLowerCase();
    return (
      p.title.toLowerCase().includes(q) ||
      p.prompt.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q) ||
      p.answers.some((a) => a.text.toLowerCase().includes(q))
    );
  });

  function spinRandomPrompt() {
    const pool = [
      ...WORD_PACKS.map((p) => ({
        prompt: p.prompt,
        hint: `Pre-graded with ${p.answers.length} answers across all 6 tiers`,
        link: `/?pack=${encodeURIComponent(p.id)}`,
      })),
      ...EXTRA_PROMPT_IDEAS.map((x) => ({
        prompt: x.prompt,
        hint: `Plankton: ${x.planktonExample} · Krillion: ${x.krillionExample}`,
        link: `/?prompt=${encodeURIComponent(x.prompt)}`,
      })),
    ];
    const pick = pool[Math.floor(Math.random() * pool.length)];
    setSpunPrompt(pick);
  }

  async function handleCopyPrompt(id: string, text: string) {
    const ok = await copyTextSafe(text);
    setCopiedId(ok ? id : null);
    setStatusMsg(formatVoiceOverSafeStatus(ok ? 'Copied prompt!' : 'Copy failed'));
    window.setTimeout(() => {
      setCopiedId(null);
      setStatusMsg('');
    }, 1800);
  }

  function downloadPackJson(packId: string) {
    const pack = WORD_PACKS.find((p) => p.id === packId);
    if (!pack) return;
    const diveJson = {
      title: `${pack.title} · Custom Krillion Pack`,
      timerSeconds: 25,
      defaultMatchMode: 'smart',
      prompts: [
        {
          id: pack.id,
          prompt: pack.prompt,
          answers: pack.answers,
        },
      ],
    };
    const blob = new Blob([JSON.stringify(diveJson, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `krillion-pack-${pack.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div class="ck-prompt-explorer">
      {/* Random Prompt Generator Bar */}
      <div class="ck-pixel-panel ck-generator-banner">
        <div>
          <span class="ck-section-kicker">INSTANT KRILLION PROMPT GENERATOR</span>
          <h2 class="ck-subhead">Need a great round idea in 2 seconds?</h2>
          {spunPrompt ? (
            <div class="ck-spun-box">
              <strong>“{spunPrompt.prompt}”</strong>
              <p>{spunPrompt.hint}</p>
              <a href={spunPrompt.link} class="ck-text-btn">
                LOAD THIS PROMPT INTO MAKER →
              </a>
            </div>
          ) : (
            <p class="ck-stage-sub">
              Spin from 15 fully graded 6-tier word packs and high-debate group chat prompts.
            </p>
          )}
        </div>
        <button type="button" class="btn-descend" onClick={spinRandomPrompt}>
          SPIN PROMPT
        </button>
      </div>

      {/* Semantic <search> Filter Controls */}
      <search class="ck-search-bar">
        <div class="ck-field">
          <label for={`${uid}-q`} class="ck-field-label">
            SEARCH PROMPTS OR ANSWERS (E.G. “MINECRAFT”, “STATES”, “ANIME”, “BIRTHDAY”)
          </label>
          <div class="ck-search-input-wrap">
            <Icon name="search" size={16} />
            <input
              id={`${uid}-q`}
              type="search"
              value={query}
              onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)}
              placeholder="Search 15 packs & 1,000+ answers…"
              class="ck-pixel-input"
            />
          </div>
        </div>
        <div class="ck-cat-pills" role="group" aria-label="Filter by prompt category">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              class={`ck-mini-tab ${category === c ? 'active' : ''}`}
              onClick={() => setCategory(c)}
            >
              {c}
            </button>
          ))}
        </div>
      </search>

      <span class="ck-copy-tip-inline" role="status">
        {statusMsg}
      </span>

      {/* Pixel-Art Pack Cards (krillion.io /packs layout) */}
      <div class="ck-packs-grid">
        {filteredPacks.map((p) => {
          const samplePlankton = p.answers.filter((a) => a.tier === 'plankton').slice(0, 3);
          const sampleKrillion = p.answers.filter((a) => a.tier === 'krillion').slice(0, 2);
          const accent = CATEGORY_ACCENT[p.category] || '#4de3ff';

          return (
            <article key={p.id} class="pack-card" style={{ '--pc': accent }}>
              <div class="pack-art">
                <PackPixelArt category={p.category} />
                <span class="pack-art-tag" style={{ borderColor: accent, color: accent }}>
                  {p.category} · {p.answers.length} ANSWERS
                </span>
              </div>

              <div class="pack-body">
                <h3 class="ck-pack-title">{p.title}</h3>
                <p class="ck-pack-prompt">“{p.prompt}”</p>
                <p class="ck-pack-desc">{p.description}</p>

                <div class="ck-pack-samples">
                  <div class="ck-sample-row">
                    <span style={{ color: '#8fa3c4' }}>PLANKTON (+10):</span>{' '}
                    {samplePlankton.map((a) => a.text).join(', ')}
                  </div>
                  <div class="ck-sample-row">
                    <span style={{ color: '#ffd166' }}>KRILLION (+120):</span>{' '}
                    {sampleKrillion.map((a) => a.text).join(', ')}
                  </div>
                </div>

                <div class="pack-footer">
                  <a href={`/?pack=${encodeURIComponent(p.id)}`} class="btn-cyan ck-btn-compact">
                    REMIX IN MAKER →
                  </a>
                  <button
                    type="button"
                    class="btn-quiet ck-btn-compact"
                    data-copied={copiedId === p.id ? '' : undefined}
                    onClick={() => handleCopyPrompt(p.id, p.prompt)}
                  >
                    {copiedId === p.id ? 'COPIED ✓' : 'COPY PROMPT'}
                  </button>
                  <button type="button" class="btn-quiet ck-btn-compact" onClick={() => downloadPackJson(p.id)}>
                    .JSON
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
