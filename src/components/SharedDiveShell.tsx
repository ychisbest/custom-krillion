import { useEffect, useState } from 'preact/hooks';
import { DEMO_DIVE } from '../data/packs.ts';
import { trackEvent } from '../lib/analytics.ts';
import { copyTextSafe, formatVoiceOverSafeStatus, saveOwnedDive } from '../lib/clipboard.ts';
import { decodeDiveFallbackPayload, normalizeImportedDiveJson } from '../lib/codec.ts';
import type { DiveConfig, LeaderboardEntry, MissedWordStat } from '../lib/types.ts';
import DivePlayer from './DivePlayer.tsx';
import { TierSprite } from './PixelSprites.tsx';

export interface ClientLineage {
  diveId: string;
  parentId: string | null;
  rootId: string;
  gen: number;
  ch: string;
}

const IN_APP_UA_RE = /BytedanceWebview|TikTok|Instagram|FBAN|FBAV|Snapchat/i;

function sanitizeChannel(raw: string | null): string {
  const s = String(raw || 'direct')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
  return s || 'direct';
}

function scrubSecretUrlParams(url: URL): void {
  let changed = false;
  if (url.searchParams.has('editToken')) {
    url.searchParams.delete('editToken');
    changed = true;
  }
  if (url.searchParams.has('token')) {
    url.searchParams.delete('token');
    changed = true;
  }
  const hashRaw = url.hash.replace(/^#/, '');
  let nextHash = url.hash;
  if (hashRaw.includes('edit=')) {
    const hp = new URLSearchParams(hashRaw);
    if (hp.has('edit')) {
      hp.delete('edit');
      const rem = hp.toString();
      nextHash = rem ? `#${rem}` : '';
      changed = true;
    }
  }
  if (changed) {
    const clean = `${url.pathname}${url.search}${nextHash}`;
    try {
      window.history.replaceState(null, '', clean);
    } catch {}
  }
}

export default function SharedDiveShell() {
  const [status, setStatus] = useState<'loading' | 'ready' | 'not_found'>('loading');
  const [dive, setDive] = useState<DiveConfig | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [editToken, setEditToken] = useState<string | null>(null);
  const [plays, setPlays] = useState<number>(0);
  const [lineage, setLineage] = useState<ClientLineage | null>(null);
  const [isWebview, setIsWebview] = useState(false);
  const [webviewDismissed, setWebviewDismissed] = useState(false);
  const [magicCopied, setMagicCopied] = useState(false);
  const [magicStatus, setMagicStatus] = useState('');
  const [initialLeaderboard, setInitialLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [initialTopMissed, setInitialTopMissed] = useState<MissedWordStat[]>([]);
  const [initialTotalScores, setInitialTotalScores] = useState<number>(0);

  useEffect(() => {
    const url = new URL(window.location.href);
    const hashRaw = url.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(hashRaw);

    const tokenParam =
      hashParams.get('edit') ||
      url.searchParams.get('editToken') ||
      url.searchParams.get('token');
    if (tokenParam) {
      setEditToken(tokenParam);
    }
    if (tokenParam) {
      scrubSecretUrlParams(url);
    }

    setIsWebview(IN_APP_UA_RE.test(navigator.userAgent || ''));

    const chParam = sanitizeChannel(url.searchParams.get('ch'));

    if (window.__INITIAL_DIVE__) {
      const parsed = normalizeImportedDiveJson(window.__INITIAL_DIVE__);
      if (parsed) {
        const ssrCode = window.__INITIAL_DIVE_CODE__ || null;
        if (ssrCode && tokenParam) {
          saveOwnedDive({
            id: ssrCode,
            title: parsed.title,
            editToken: tokenParam,
            createdAt: new Date().toISOString(),
          });
        }
        const lin: ClientLineage | null =
          window.__LINEAGE__ ||
          (ssrCode
            ? {
                diveId: ssrCode,
                parentId: null,
                rootId: ssrCode,
                gen: 0,
                ch: chParam,
              }
            : null);
        if (lin) {
          setLineage(lin);
          try {
            sessionStorage.setItem('ck_last_lineage', JSON.stringify(lin));
          } catch {}
        }
        setDive(parsed);
        setCode(ssrCode);
        if (window.__INITIAL_STATS__) {
          if (Array.isArray(window.__INITIAL_STATS__.leaderboard)) {
            setInitialLeaderboard(window.__INITIAL_STATS__.leaderboard);
          }
          if (Array.isArray(window.__INITIAL_STATS__.topMissed)) {
            setInitialTopMissed(window.__INITIAL_STATS__.topMissed);
          }
          if (typeof window.__INITIAL_STATS__.totalScores === 'number') {
            setInitialTotalScores(window.__INITIAL_STATS__.totalScores);
          }
        }
        const rawPlays = Number((window.__INITIAL_DIVE__ as Record<string, unknown>).plays || 0);
        setPlays(rawPlays);
        setStatus('ready');
        trackEvent('shared_dive_load', {
          status: 'ssr_injected',
          plays: rawPlays,
          dive_id: ssrCode || '',
          parent_id: lin?.parentId || '',
          gen: lin?.gen ?? 0,
          ch: lin?.ch || chParam,
        });
        return;
      }
    }

    const fallbackPayload = hashParams.get('payload') || url.searchParams.get('payload');
    if (fallbackPayload) {
      const decoded = decodeDiveFallbackPayload(fallbackPayload);
      if (decoded) {
        setDive(decoded);
        setStatus('ready');
        trackEvent('shared_dive_load', { status: 'payload_ok', plays: 0, ch: chParam });
        return;
      }
    }

    const match = url.pathname.match(/\/d\/([A-Za-z0-9_-]{4,16})/);
    const resolvedCode = (match?.[1] || url.searchParams.get('c') || '').toLowerCase() || null;
    if (!resolvedCode) {
      setDive(DEMO_DIVE);
      setStatus('ready');
      trackEvent('shared_dive_load', { status: 'demo_fallback', plays: 0, ch: chParam });
      return;
    }

    setCode(resolvedCode);
    fetch(`/api/dives/${encodeURIComponent(resolvedCode)}`)
      .then(
        (r) =>
          r.json() as Promise<{
            ok?: boolean;
            dive?: { config?: unknown; plays?: number; lineage?: ClientLineage };
          }>
      )
      .then((data) => {
        if (data.ok && data.dive?.config) {
          const parsed = normalizeImportedDiveJson(data.dive.config);
          if (parsed) {
            if (tokenParam) {
              saveOwnedDive({
                id: resolvedCode,
                title: parsed.title,
                editToken: tokenParam,
                createdAt: new Date().toISOString(),
              });
            }
            const lin: ClientLineage = data.dive.lineage
              ? { ...data.dive.lineage, ch: chParam !== 'direct' ? chParam : data.dive.lineage.ch }
              : { diveId: resolvedCode, parentId: null, rootId: resolvedCode, gen: 0, ch: chParam };
            setLineage(lin);
            try {
              sessionStorage.setItem('ck_last_lineage', JSON.stringify(lin));
            } catch {}
            const p = Number(data.dive.plays || 0);
            setDive(parsed);
            setPlays(p);
            setStatus('ready');
            trackEvent('shared_dive_load', {
              status: 'api_ok',
              plays: p,
              dive_id: resolvedCode,
              parent_id: lin.parentId || '',
              gen: lin.gen,
              ch: lin.ch,
            });
            return;
          }
        }
        setStatus('not_found');
        trackEvent('shared_dive_load', { status: 'not_found', plays: 0, ch: chParam });
      })
      .catch(() => {
        setStatus('not_found');
        trackEvent('shared_dive_load', { status: 'not_found', plays: 0, ch: chParam });
      });
  }, []);

  async function handleCopyMagicEditLink() {
    if (!code || !editToken) return;
    const magicUrl = `${window.location.origin}/d/${code}/#edit=${encodeURIComponent(editToken)}`;
    const ok = await copyTextSafe(magicUrl);
    setMagicCopied(ok);
    setMagicStatus(formatVoiceOverSafeStatus(ok ? 'Copied #edit link' : 'Copy failed'));
    trackEvent('creator_magic_link_copy', { ok, dive_id: code });
    window.setTimeout(() => {
      setMagicCopied(false);
      setMagicStatus('');
    }, 2200);
  }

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
          This short link wasn’t found or may have been mistyped. Enter a 6-character code or build your own in 15
          seconds.
        </p>
        <div class="ck-share-actions">
          <a href="/c/" class="btn-descend">
            ENTER 6-CHAR CODE
          </a>
          <a href="/" class="btn-quiet">
            MAKE YOUR OWN KRILLION
          </a>
        </div>
      </div>
    );
  }

  return (
    <>
      {isWebview && editToken && code && !webviewDismissed && (
        <div class="ck-webview-bar" role="region" aria-label="In-app browser recovery">
          <span class="ck-webview-copy">
            In-app browser detected — save your creator key before leaving:
          </span>
          <div class="ck-webview-actions">
            <button
              type="button"
              class="btn-cyan ck-btn-compact"
              data-copied={magicCopied ? '' : undefined}
              onClick={handleCopyMagicEditLink}
            >
              {magicCopied ? 'COPIED ✓' : 'COPY #EDIT LINK'}
            </button>
            <span class="ck-copy-tip-inline" role="status">
              {magicStatus}
            </span>
            <button
              type="button"
              class="ck-webview-close"
              aria-label="Dismiss browser notice"
              onClick={() => setWebviewDismissed(true)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      <DivePlayer
        initialDive={dive}
        diveCode={code}
        urlEditToken={editToken}
        playsCount={plays}
        lineage={lineage}
        initialLeaderboard={initialLeaderboard}
        initialTopMissed={initialTopMissed}
        initialTotalScores={initialTotalScores}
        onDivePatched={(updated) => setDive(updated)}
      />
    </>
  );
}
