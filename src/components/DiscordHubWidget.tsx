import { useId, useState } from 'preact/hooks';
import { trackEvent } from '../lib/analytics.ts';
import { copyTextSafe, formatVoiceOverSafeStatus } from '../lib/clipboard.ts';

type PufferStyle = 'blitz' | 'classic';
type PostPreset = 'voice' | 'drop' | 'spoiler';

const SAMPLE_CODE = 'k7m9p2';

function buildDiscordPost(
  preset: PostPreset,
  rawCode: string,
  rawTitle: string,
  rawDepth: string
): string {
  const cleanedCode = rawCode.trim().replace(/[^A-Za-z0-9_-]/g, '').toLowerCase() || SAMPLE_CODE;
  const title = rawTitle.trim() || 'Server Deep Dive';
  const depthNum = Number(rawDepth.replace(/[^0-9]/g, '')) || 4250;
  const url = `https://customkrillion.com/c/${cleanedCode}/`;

  if (preset === 'voice') {
    return [
      `🐡 **LIVE KRILLION IN VOICE CHAT — ${title}**`,
      `No Discord bot needed. Drop into the channel browser room & pass the puffer before it pops:`,
      `<${url}>  *(Code: \`${cleanedCode}\`)*`,
    ].join('\n');
  }
  if (preset === 'spoiler') {
    return [
      `🌊 **CUSTOM KRILLION CHALLENGE: ${title}**`,
      `Beat my dive depth: ||**${depthNum.toLocaleString()}m**|| — drop your rarest pull in replies!`,
      `${url}`,
    ].join('\n');
  }
  return [
    `🐙 **${title} — Daily Server Krillion**`,
    `Think you know deep lore? Obvious answers stay shallow (` + '`+10`' + `), true deep cuts sink ` + '`3,800m+`' + `.`,
    `Play in browser (no login): ${url}`,
  ].join('\n');
}

export default function DiscordHubWidget() {
  const uid = useId();
  const [style, setStyle] = useState<PufferStyle>('blitz');
  const [joinCode, setJoinCode] = useState('');
  const [joinErr, setJoinErr] = useState('');
  const [joining, setJoining] = useState(false);

  const [postPreset, setPostPreset] = useState<PostPreset>('voice');
  const [postCode, setPostCode] = useState('');
  const [postTitle, setPostTitle] = useState('');
  const [postDepth, setPostDepth] = useState('4250');
  const [copiedPost, setCopiedPost] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const previewPost = buildDiscordPost(postPreset, postCode, postTitle, postDepth);

  async function handleJoin(e: Event) {
    e.preventDefault();
    if (joining) return;
    const raw = joinCode.trim();
    const compact = raw.replace(/\s+/g, '');

    const explicitPuffer = raw.match(/\/p\/([A-Za-z0-9_-]{4,16})/i);
    if (explicitPuffer) {
      const code = explicitPuffer[1].toLowerCase();
      trackEvent('code_join_submit', { valid: true, source: 'discord_hub', room_code: code });
      window.location.href = `/p/${encodeURIComponent(code)}/?ch=discord_hub`;
      return;
    }

    const explicitDive = raw.match(/\/(?:d|c)\/([A-Za-z0-9_-]{4,16})/i);
    const bareMatch = compact.match(/^([A-Za-z0-9_-]{4,16})$/);
    if (!explicitDive && !bareMatch) {
      trackEvent('code_join_submit', { valid: false, source: 'discord_hub' });
      setJoinErr('Enter a 6-character code (e.g. k7m9p2) or paste any /c/, /d/, or /p/ Discord link.');
      return;
    }

    const resolved = (explicitDive ? explicitDive[1] : bareMatch![1]).toLowerCase();
    setJoining(true);
    setJoinErr('');

    if (!explicitDive) {
      try {
        const res = await fetch(`/api/puffer/rooms/${encodeURIComponent(resolved)}`);
        if (res.ok) {
          const meta = (await res.json()) as { exists?: boolean };
          if (meta.exists) {
            trackEvent('code_join_submit', { valid: true, source: 'discord_hub', room_code: resolved });
            window.location.href = `/p/${encodeURIComponent(resolved)}/?ch=discord_hub`;
            return;
          }
        }
      } catch {}
    }

    trackEvent('code_join_submit', { valid: true, source: 'discord_hub', dive_id: resolved });
    window.location.href = `/d/${encodeURIComponent(resolved)}/?ch=discord_hub`;
  }

  async function handleCopyDiscordPost() {
    const ok = await copyTextSafe(previewPost);
    trackEvent('discord_invite_copy', { preset: postPreset, ok });
    setCopiedPost(ok);
    setStatusMsg(formatVoiceOverSafeStatus(ok ? 'Copied Discord challenge post!' : 'Copy failed — select preview text manually'));
    window.setTimeout(() => {
      setCopiedPost(false);
      setStatusMsg('');
    }, 2000);
  }

  return (
    <div class="ck-friends-hub ck-discord-hub">
      <div class="ck-pixel-panel ck-sync-intent-banner">
        <div>
          <span class="ck-section-kicker">NO DISCORD BOT INSTALL · 2–24 VOICE CHAT PLAYERS</span>
          <h2 class="ck-subhead">Launch a Live Discord Server Room in 10 Seconds</h2>
        </div>
        <div class="ck-cat-pills" role="group" aria-label="Puffer Party voice room speed">
          <button
            type="button"
            class={`ck-mini-tab ${style === 'blitz' ? 'active' : ''}`}
            onClick={() => setStyle('blitz')}
          >
            Blitz (Fast Fuse)
          </button>
          <button
            type="button"
            class={`ck-mini-tab ${style === 'classic' ? 'active' : ''}`}
            onClick={() => setStyle('classic')}
          >
            Classic (Hearts)
          </button>
        </div>
        <div class="pf-hub-quick-row">
          <a
            href={`/p/?quickmatch=1&style=${style}&ch=discord_hub`}
            class="btn-descend ck-btn-compact"
            data-track-click="discord_puffer_quick"
          >
            ⚡ START VOICE ROOM →
          </a>
          <a
            href={`/p/?mode=live&style=${style}&builder=1&ch=discord_hub`}
            class="btn-cyan ck-btn-compact"
            data-track-click="discord_puffer_private"
          >
            🔒 PRIVATE SERVER ROOM
          </a>
          <a
            href="/?preset=friends-1v1#studio-workbench"
            class="btn-quiet ck-btn-compact"
            data-track-click="discord_custom_maker"
          >
            + CUSTOM SERVER DECK (30s)
          </a>
        </div>
      </div>

      <div class="ck-pixel-panel ck-join-banner">
        <div>
          <span class="ck-section-kicker">JOIN A SERVER CODE · AUTO-ROUTES DIVE OR PUFFER ROOM</span>
          <h2 class="ck-subhead">Paste a 6-Character Code or /c/, /d/, /p/ Link From Discord</h2>
        </div>
        <form class="ck-join-form" onSubmit={handleJoin}>
          <label for={`${uid}-code`} class="visually-hidden">
            6-character Discord Krillion short code
          </label>
          <input
            id={`${uid}-code`}
            type="text"
            value={joinCode}
            onInput={(e) => {
              setJoinErr('');
              setJoinCode((e.currentTarget as HTMLInputElement).value);
            }}
            placeholder="Code or /c/ link (e.g. k7m9p2)"
            autocorrect="off"
            autocapitalize="none"
            spellcheck={false}
            enterkeyhint="go"
            class="ck-pixel-input"
          />
          <button type="submit" class="btn-descend" disabled={joining}>
            {joining ? 'CHECKING...' : 'JOIN FROM DISCORD'}
          </button>
        </form>
        {joinErr && (
          <p class="ck-error-msg" role="alert">
            {joinErr}
          </p>
        )}
      </div>

      <section class="ck-pixel-panel ck-discord-formatter" aria-labelledby={`${uid}-fmt-title`}>
        <div>
          <span class="ck-section-kicker">RICH DISCORD MARKDOWN INVITE · SPOILER-SAFE</span>
          <h2 id={`${uid}-fmt-title`} class="ck-subhead">
            Format a Discord Server Challenge Post (With 1200×630 Embed Card)
          </h2>
        </div>

        <div class="ck-cat-pills" role="group" aria-label="Choose Discord challenge format">
          <button
            type="button"
            class={`ck-mini-tab ${postPreset === 'voice' ? 'active' : ''}`}
            onClick={() => setPostPreset('voice')}
          >
            Voice Chat Room
          </button>
          <button
            type="button"
            class={`ck-mini-tab ${postPreset === 'spoiler' ? 'active' : ''}`}
            onClick={() => setPostPreset('spoiler')}
          >
            Spoiler Depth Taunt
          </button>
          <button
            type="button"
            class={`ck-mini-tab ${postPreset === 'drop' ? 'active' : ''}`}
            onClick={() => setPostPreset('drop')}
          >
            Text Channel Drop
          </button>
        </div>

        <div class="ck-discord-inputs">
          <div class="ck-field">
            <label for={`${uid}-pcode`} class="ck-field-label">
              6-CHAR DIVE OR ROOM CODE
            </label>
            <input
              id={`${uid}-pcode`}
              type="text"
              value={postCode}
              onInput={(e) => setPostCode((e.currentTarget as HTMLInputElement).value)}
              placeholder="k7m9p2"
              class="ck-pixel-input"
            />
          </div>
          <div class="ck-field">
            <label for={`${uid}-ptitle`} class="ck-field-label">
              SERVER / DECK TITLE
            </label>
            <input
              id={`${uid}-ptitle`}
              type="text"
              value={postTitle}
              onInput={(e) => setPostTitle((e.currentTarget as HTMLInputElement).value)}
              placeholder="Server Deep Dive"
              class="ck-pixel-input"
            />
          </div>
          {postPreset === 'spoiler' && (
            <div class="ck-field">
              <label for={`${uid}-pdepth`} class="ck-field-label">
                YOUR DEPTH (METERS)
              </label>
              <input
                id={`${uid}-pdepth`}
                type="text"
                inputmode="numeric"
                value={postDepth}
                onInput={(e) => setPostDepth((e.currentTarget as HTMLInputElement).value)}
                placeholder="4250"
                class="ck-pixel-input"
              />
            </div>
          )}
        </div>

        <pre class="ck-discord-preview" aria-label="Discord formatted post preview">
          {previewPost}
        </pre>

        <div class="pf-hub-quick-row">
          <button type="button" class="btn-descend ck-btn-compact" onClick={handleCopyDiscordPost}>
            {copiedPost ? 'COPIED FOR DISCORD ✓' : '📋 COPY DISCORD POST'}
          </button>
          <a href="/friends/" class="btn-quiet ck-btn-compact" data-track-click="discord_to_friends">
            OPEN FRIENDS 1V1 MAKER →
          </a>
        </div>
        {statusMsg && (
          <p class="ck-live-note" role="status" aria-live="polite">
            {statusMsg}
          </p>
        )}
      </section>
    </div>
  );
}
