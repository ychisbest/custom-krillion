import { useId, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import MakerStudio from './MakerStudio.tsx';

export default function FriendsRoomHub() {
  const uid = useId();
  const [joinCode, setJoinCode] = useState('');
  const [joinErr, setJoinErr] = useState('');

  function handleJoin(e: Event) {
    e.preventDefault();
    const raw = joinCode.trim();
    const compact = raw.replace(/\s+/g, '');
    const match =
      raw.match(/\/(?:d|c)\/([A-Za-z0-9_-]{4,16})/i) ||
      compact.match(/^([A-Za-z0-9_-]{4,16})$/);
    if (!match) {
      trackEvent('code_join_submit', { valid: false, source: 'friends_page' });
      trackEvent('friends_join_submit', { valid: false });
      setJoinErr('Enter a valid 6-character dive code (e.g. k7m9p2) or paste a full /d/ link.');
      return;
    }
    const resolved = match[1].toLowerCase();
    trackEvent('code_join_submit', { valid: true, source: 'friends_page', dive_id: resolved });
    trackEvent('friends_join_submit', { valid: true });
    window.location.href = `/d/${encodeURIComponent(resolved)}/?ch=friends_code`;
  }

  return (
    <div class="ck-friends-hub">
      <div class="ck-pixel-panel ck-join-banner">
        <div>
          <span class="ck-section-kicker">JOIN A FRIEND’S DIVE</span>
          <h2 class="ck-subhead">Have a 6-character short code from Discord or iMessage?</h2>
        </div>
        <form class="ck-join-form" onSubmit={handleJoin}>
          <label for={`${uid}-code`} class="visually-hidden">
            6-character Custom Krillion dive code
          </label>
          <input
            id={`${uid}-code`}
            type="text"
            value={joinCode}
            onInput={(e) => {
              setJoinErr('');
              setJoinCode((e.currentTarget as HTMLInputElement).value);
            }}
            placeholder="Code or /d/ link (e.g. k7m9p2)"
            autocorrect="off"
            autocapitalize="none"
            spellcheck={false}
            enterkeyhint="go"
            class="ck-pixel-input"
          />
          <button type="submit" class="btn-descend">
            JOIN DIVE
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
