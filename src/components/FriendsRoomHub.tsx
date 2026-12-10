import { useId, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import MakerStudio from './MakerStudio.tsx';

export default function FriendsRoomHub() {
  const uid = useId();
  const [joinCode, setJoinCode] = useState('');
  const [joinErr, setJoinErr] = useState('');
  const [joining, setJoining] = useState(false);

  async function handleJoin(e: Event) {
    e.preventDefault();
    if (joining) return;
    const raw = joinCode.trim();
    const compact = raw.replace(/\s+/g, '');

    const explicitPuffer = raw.match(/\/p\/([A-Za-z0-9_-]{4,16})/i);
    if (explicitPuffer) {
      const code = explicitPuffer[1].toLowerCase();
      trackEvent('code_join_submit', { valid: true, source: 'friends_page', room_code: code });
      window.location.href = `/p/${encodeURIComponent(code)}/?ch=friends_code`;
      return;
    }

    const explicitDive = raw.match(/\/(?:d|c)\/([A-Za-z0-9_-]{4,16})/i);
    const bareMatch = compact.match(/^([A-Za-z0-9_-]{4,16})$/);
    if (!explicitDive && !bareMatch) {
      trackEvent('code_join_submit', { valid: false, source: 'friends_page' });
      setJoinErr('Enter a valid 6-character code (e.g. k7m9p2) or paste a full /d/ or /p/ link.');
      return;
    }

    const resolved = (explicitDive ? explicitDive[1] : bareMatch![1]).toLowerCase();
    setJoining(true);
    setJoinErr('');

    // If a bare code matches a live Puffer Party room, route directly to /p/:code/
    if (!explicitDive) {
      try {
        const res = await fetch(`/api/puffer/rooms/${encodeURIComponent(resolved)}`);
        if (res.ok) {
          const meta = (await res.json()) as { exists?: boolean };
          if (meta.exists) {
            trackEvent('code_join_submit', { valid: true, source: 'friends_page', room_code: resolved });
            window.location.href = `/p/${encodeURIComponent(resolved)}/?ch=friends_code`;
            return;
          }
        }
      } catch {}
    }

    trackEvent('code_join_submit', { valid: true, source: 'friends_page', dive_id: resolved });
    window.location.href = `/d/${encodeURIComponent(resolved)}/?ch=friends_code`;
  }

  return (
    <div class="ck-friends-hub">
      <div class="ck-pixel-panel ck-sync-intent-banner">
        <div>
          <span class="ck-section-kicker">INSTANT LIVE SQUAD PARTY · ZERO APP</span>
          <h2 class="ck-subhead">Want everyone typing live at once on voice chat?</h2>
        </div>
        <div class="pf-hub-quick-row">
          <a href="/p/?quickmatch=1" class="btn-descend ck-btn-compact" data-track-click="friends_to_puffer">
            ⚡ LAUNCH LIVE PUFFER PARTY →
          </a>
          <a href="/p/?mode=live&builder=1" class="btn-cyan ck-btn-compact" data-track-click="friends_private_puffer">
            🔒 PRIVATE SQUAD ROOM
          </a>
        </div>
      </div>

      <div class="ck-pixel-panel ck-join-banner">
        <div>
          <span class="ck-section-kicker">JOIN A FRIEND’S DIVE OR PUFFER PARTY ROOM</span>
          <h2 class="ck-subhead">Have a 6-character short code or /d/ or /p/ link from Discord or iMessage?</h2>
        </div>
        <form class="ck-join-form" onSubmit={handleJoin}>
          <label for={`${uid}-code`} class="visually-hidden">
            6-character Custom Krillion dive or Puffer Party room code
          </label>
          <input
            id={`${uid}-code`}
            type="text"
            value={joinCode}
            onInput={(e) => {
              setJoinErr('');
              setJoinCode((e.currentTarget as HTMLInputElement).value);
            }}
            placeholder="Code or /d/ or /p/ link (e.g. k7m9p2)"
            autocorrect="off"
            autocapitalize="none"
            spellcheck={false}
            enterkeyhint="go"
            class="ck-pixel-input"
          />
          <button type="submit" class="btn-descend" disabled={joining}>
            {joining ? 'CHECKING...' : 'JOIN ROOM / DIVE'}
          </button>
        </form>
        {joinErr && (
          <p class="ck-error-msg" role="alert">
            {joinErr}
          </p>
        )}
      </div>

      <MakerStudio presetId="friends-1v1" />
    </div>
  );
}
