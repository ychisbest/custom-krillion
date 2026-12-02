import { useEffect, useState } from 'preact/hooks';
import { DEMO_DIVE } from '../data/packs.ts';
import { trackEvent } from '../lib/analytics.ts';
import { decodeDiveFallbackPayload, normalizeImportedDiveJson } from '../lib/codec.ts';
import type { DiveConfig } from '../lib/types.ts';
import DivePlayer from './DivePlayer.tsx';
import { TierSprite } from './PixelSprites.tsx';

export default function SharedDiveShell() {
  const [status, setStatus] = useState<'loading' | 'ready' | 'not_found'>('loading');
  const [dive, setDive] = useState<DiveConfig | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [editToken, setEditToken] = useState<string | null>(null);
  const [plays, setPlays] = useState<number>(0);

  useEffect(() => {
    const url = new URL(window.location.href);
    const tokenParam = url.searchParams.get('editToken') || url.searchParams.get('token');
    if (tokenParam) setEditToken(tokenParam);

    if (window.__INITIAL_DIVE__) {
      const parsed = normalizeImportedDiveJson(window.__INITIAL_DIVE__);
      if (parsed) {
        setDive(parsed);
        setCode(window.__INITIAL_DIVE_CODE__ || null);
        const rawPlays = Number((window.__INITIAL_DIVE__ as Record<string, unknown>).plays || 0);
        setPlays(rawPlays);
        setStatus('ready');
        trackEvent('shared_dive_load', { status: 'ssr_injected', plays: rawPlays });
        return;
      }
    }

    const hash = window.location.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(hash);
    const fallbackPayload = hashParams.get('payload') || url.searchParams.get('payload');
    if (fallbackPayload) {
      const decoded = decodeDiveFallbackPayload(fallbackPayload);
      if (decoded) {
        setDive(decoded);
        setStatus('ready');
        trackEvent('shared_dive_load', { status: 'payload_ok', plays: 0 });
        return;
      }
    }

    const match = url.pathname.match(/\/d\/([A-Za-z0-9_-]{4,16})/);
    const resolvedCode = match?.[1] || url.searchParams.get('c');
    if (!resolvedCode) {
      setDive(DEMO_DIVE);
      setStatus('ready');
      trackEvent('shared_dive_load', { status: 'demo_fallback', plays: 0 });
      return;
    }

    setCode(resolvedCode);
    fetch(`/api/dives/${encodeURIComponent(resolvedCode)}`)
      .then((r) => r.json() as Promise<{ ok?: boolean; dive?: { config?: unknown; plays?: number } }>)
      .then((data) => {
        if (data.ok && data.dive?.config) {
          const parsed = normalizeImportedDiveJson(data.dive.config);
          if (parsed) {
            const p = Number(data.dive.plays || 0);
            setDive(parsed);
            setPlays(p);
            setStatus('ready');
            trackEvent('shared_dive_load', { status: 'api_ok', plays: p });
            return;
          }
        }
        setStatus('not_found');
        trackEvent('shared_dive_load', { status: 'not_found', plays: 0 });
      })
      .catch(() => {
        setStatus('not_found');
        trackEvent('shared_dive_load', { status: 'not_found', plays: 0 });
      });
  }, []);

  if (status === 'loading') {
    return (
      <div class="ds-boot-inline" role="status">
        <div class="ds-boot-krill">
          <TierSprite tier="krillion" size={64} glow />
        </div>
        <p class="ds-boot-label">PINGING ABYSSAL SONAR…</p>
      </div>
    );
  }

  if (status === 'not_found' || !dive) {
    return (
      <div class="ds-boot-inline">
        <p class="ds-boot-title">NO ECHO AT THIS COORDINATE</p>
        <p class="ds-boot-msg">
          This short link wasn’t found or may have been mistyped. Play our demo or build your own in 30 seconds.
        </p>
        <div class="ck-share-actions">
          <a href="/" class="btn-descend">
            MAKE YOUR OWN KRILLION
          </a>
          <a href="/friends/" class="btn-quiet">
            JOIN FRIEND CODE
          </a>
        </div>
      </div>
    );
  }

  return (
    <DivePlayer
      initialDive={dive}
      diveCode={code}
      urlEditToken={editToken}
      playsCount={plays}
      onDivePatched={(updated) => setDive(updated)}
    />
  );
}
