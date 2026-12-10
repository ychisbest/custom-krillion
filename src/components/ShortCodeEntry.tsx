import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import { TierSprite } from './PixelSprites.tsx';

function extractDiveCode(raw: string): string {
  const s = raw.trim();
  const pathMatch = s.match(/\/(?:d|c)\/([A-Za-z0-9_-]{4,16})/i);
  if (pathMatch) return pathMatch[1].toLowerCase();
  const compact = s.replace(/\s+/g, '').replace(/[^A-Za-z0-9_-]/g, '');
  return /^[A-Za-z0-9_-]{4,16}$/.test(compact) ? compact.toLowerCase() : '';
}

export default function ShortCodeEntry() {
  const uid = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [codeInput, setCodeInput] = useState('');
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth > 900) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, []);

  function handleSubmit(e: Event) {
    e.preventDefault();
    const resolved = extractDiveCode(codeInput);
    if (!resolved) {
      trackEvent('code_join_submit', { valid: false, source: 'code_page' });
      setErrMsg('Enter a 4–16 character dive code (for example K7M9P2) or paste the /d/ link.');
      return;
    }
    trackEvent('code_join_submit', { valid: true, source: 'code_page', dive_id: resolved });
    window.location.href = `/d/${encodeURIComponent(resolved)}/?ch=code`;
  }

  return (
    <section class="ck-code-stage ck-pixel-panel" aria-labelledby={`${uid}-h1`}>
      <div class="ck-code-hero-badge">
        <TierSprite tier="krillion" size={44} glow />
        <div>
          <span class="ck-section-kicker">TIKTOK · INSTAGRAM · SNAPCHAT LINK BYPASS</span>
          <h1 id={`${uid}-h1`} class="ck-code-title">
            Enter a Friend’s Dive Code
          </h1>
        </div>
      </div>

      <p class="ck-code-sub">
        In-app browser blocked the direct link? Type the 6-character code printed on your friend’s 9:16 card or video
        ending to plunge straight into their challenge.
      </p>

      <form class="ck-code-form" onSubmit={handleSubmit}>
        <label for={`${uid}-input`} class="visually-hidden">
          6-character Custom Krillion dive code
        </label>
        <input
          ref={inputRef}
          id={`${uid}-input`}
          type="text"
          value={codeInput}
          onInput={(e) => {
            setErrMsg('');
            setCodeInput((e.currentTarget as HTMLInputElement).value.toUpperCase());
          }}
          placeholder="K7M9P2"
          autocorrect="off"
          autocapitalize="characters"
          spellcheck={false}
          enterkeyhint="go"
          class="ck-pixel-input ck-code-big-input"
        />
        <button type="submit" class="btn-descend ck-code-submit-btn">
          DIVE IN →
        </button>
      </form>

      {errMsg && (
        <p class="ck-error-msg" role="alert">
          {errMsg}
        </p>
      )}

      <div class="ck-code-quick-links">
        <span>No code handy?</span>
        <a href="/minecraft-krillion/" class="btn-quiet ck-btn-compact" data-track-click="code_try_minecraft">
          PLAY MINECRAFT KRILLION
        </a>
        <a href="/#studio-workbench" class="btn-cyan ck-btn-compact" data-track-click="code_make_own">
          BUILD YOUR OWN (15s)
        </a>
      </div>
    </section>
  );
}
