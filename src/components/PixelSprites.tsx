import type { RarityTier } from '../lib/types.ts';

export type SpriteTier = RarityTier | 'miss';

const TIER_CSS_VAR: Record<SpriteTier, string> = {
  plankton: 'var(--tier-plankton, #8fa3c4)',
  too_clever: 'var(--tier-tooclever, #ff9f43)',
  schooler: 'var(--tier-schooler, #4de3ff)',
  rare: 'var(--tier-rare, #ff5252)',
  deep_cut: 'var(--tier-deepcut, #9d7bff)',
  krillion: 'var(--tier-krillion, #ffd166)',
  miss: 'var(--tier-miss, #5d739c)',
};

interface TierSpriteProps {
  tier: SpriteTier;
  size?: number;
  gold?: boolean;
  glow?: boolean;
  class?: string;
}

export function TierSprite({
  tier,
  size = 24,
  gold = false,
  glow = false,
  class: className,
}: TierSpriteProps) {
  const glowColor = tier === 'krillion' && !gold ? '#ff5d8f' : TIER_CSS_VAR[tier];
  const filter = glow ? `drop-shadow(0 0 ${Math.max(4, Math.round(size / 4))}px ${glowColor})` : undefined;

  if (tier === 'miss') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="var(--tier-miss-lit, #5d739c)"
        strokeWidth={1.8}
        strokeLinecap="round"
        aria-hidden="true"
        class={className}
        style={filter ? { filter, flexShrink: 0 } : { flexShrink: 0 }}
      >
        <circle cx="12" cy="12" r="7.5" strokeDasharray="2.8 4" />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      shapeRendering="crispEdges"
      aria-hidden="true"
      class={className ? `ck-pixel-sprite ${className}` : 'ck-pixel-sprite'}
      style={{ imageRendering: 'pixelated', flexShrink: 0, ...(filter ? { filter } : {}) }}
    >
      {tier === 'plankton' && (
        <>
          <rect x="6" y="2" width="4" height="2" fill="#cfe0fa" />
          <rect x="5" y="4" width="6" height="4" fill="#8fa3c4" />
          <rect x="4" y="5" width="8" height="2" fill="#8fa3c4" />
          <rect x="6" y="4" width="2" height="2" fill="#e8f1ff" />
          <rect x="9" y="5" width="1" height="1" fill="#050a14" />
          <rect x="5" y="8" width="1" height="4" fill="#637ba3" />
          <rect x="7" y="8" width="2" height="5" fill="#8fa3c4" />
          <rect x="10" y="8" width="1" height="4" fill="#637ba3" />
          <rect x="3" y="4" width="1" height="2" fill="#cfe0fa" />
          <rect x="12" y="4" width="1" height="2" fill="#cfe0fa" />
        </>
      )}

      {tier === 'too_clever' && (
        <>
          {/* Spikes */}
          <rect x="7" y="1" width="2" height="2" fill="#ffd89b" />
          <rect x="7" y="13" width="2" height="2" fill="#b3661f" />
          <rect x="1" y="7" width="2" height="2" fill="#ffd89b" />
          <rect x="13" y="7" width="2" height="2" fill="#ff9f43" />
          <rect x="3" y="3" width="1" height="1" fill="#ffd89b" />
          <rect x="12" y="3" width="1" height="1" fill="#ffd89b" />
          <rect x="3" y="12" width="1" height="1" fill="#b3661f" />
          <rect x="12" y="12" width="1" height="1" fill="#b3661f" />
          {/* Round puffed body */}
          <rect x="4" y="3" width="8" height="10" fill="#ff9f43" />
          <rect x="3" y="4" width="10" height="8" fill="#ff9f43" />
          <rect x="5" y="4" width="6" height="3" fill="#ffbe76" />
          <rect x="5" y="9" width="6" height="3" fill="#ffe6b8" />
          {/* Eyes & mouth */}
          <rect x="5" y="6" width="2" height="2" fill="#ffffff" />
          <rect x="6" y="6" width="1" height="2" fill="#050a14" />
          <rect x="9" y="6" width="2" height="2" fill="#ffffff" />
          <rect x="10" y="6" width="1" height="2" fill="#050a14" />
          <rect x="7" y="9" width="2" height="1" fill="#7a3e0e" />
        </>
      )}

      {tier === 'schooler' && (
        <>
          {/* Tail fin */}
          <rect x="1" y="5" width="2" height="6" fill="#1b8fb3" />
          <rect x="2" y="6" width="2" height="4" fill="#4de3ff" />
          {/* Body */}
          <rect x="4" y="5" width="8" height="6" fill="#4de3ff" />
          <rect x="5" y="4" width="5" height="8" fill="#4de3ff" />
          {/* Top dorsal fin */}
          <rect x="6" y="2" width="3" height="2" fill="#b8f4ff" />
          {/* Highlight & stripes */}
          <rect x="6" y="5" width="4" height="2" fill="#b8f4ff" />
          <rect x="6" y="6" width="1" height="4" fill="#136c8a" />
          <rect x="8" y="6" width="1" height="4" fill="#136c8a" />
          {/* Snout & eye */}
          <rect x="12" y="6" width="2" height="4" fill="#4de3ff" />
          <rect x="11" y="6" width="1" height="2" fill="#050a14" />
          <rect x="11" y="6" width="1" height="1" fill="#ffffff" />
        </>
      )}

      {tier === 'rare' && (
        <>
          {/* Squid mantle & fins */}
          <rect x="6" y="1" width="4" height="2" fill="#ff5252" />
          <rect x="4" y="3" width="8" height="2" fill="#ff8585" />
          <rect x="5" y="5" width="6" height="4" fill="#ff5252" />
          <rect x="6" y="4" width="2" height="3" fill="#ffb8b8" />
          {/* Eyes */}
          <rect x="5" y="7" width="2" height="2" fill="#ffe8e8" />
          <rect x="6" y="7" width="1" height="2" fill="#050a14" />
          <rect x="9" y="7" width="2" height="2" fill="#ffe8e8" />
          <rect x="9" y="7" width="1" height="2" fill="#050a14" />
          {/* Tentacles */}
          <rect x="4" y="9" width="2" height="4" fill="#d92b2b" />
          <rect x="3" y="12" width="1" height="2" fill="#ff5252" />
          <rect x="7" y="9" width="2" height="5" fill="#ff5252" />
          <rect x="10" y="9" width="2" height="4" fill="#d92b2b" />
          <rect x="12" y="12" width="1" height="2" fill="#ff5252" />
        </>
      )}

      {tier === 'deep_cut' && (
        <>
          {/* Glowing esca lure */}
          <rect x="9" y="1" width="3" height="1" fill="#9d7bff" />
          <rect x="12" y="2" width="1" height="2" fill="#9d7bff" />
          <rect x="12" y="4" width="2" height="2" fill="#ffd166" />
          <rect x="11" y="4" width="1" height="1" fill="#fff5cc" />
          {/* Angler body */}
          <rect x="3" y="5" width="8" height="7" fill="#7048e8" />
          <rect x="4" y="4" width="6" height="8" fill="#9d7bff" />
          <rect x="2" y="7" width="2" height="4" fill="#5538ad" />
          <rect x="1" y="6" width="1" height="5" fill="#9d7bff" />
          {/* Eye */}
          <rect x="8" y="6" width="2" height="2" fill="#ffd166" />
          <rect x="9" y="6" width="1" height="1" fill="#050a14" />
          {/* Fang teeth */}
          <rect x="7" y="10" width="5" height="2" fill="#050a14" />
          <rect x="8" y="9" width="1" height="2" fill="#e8f1ff" />
          <rect x="10" y="9" width="1" height="2" fill="#e8f1ff" />
          <rect x="9" y="11" width="1" height="1" fill="#e8f1ff" />
        </>
      )}

      {tier === 'krillion' && (
        <>
          {/* Antennae */}
          <rect x="4" y="2" width="3" height="1" fill={gold ? '#fff2b2' : '#ffa3bf'} />
          <rect x="3" y="3" width="2" height="1" fill={gold ? '#ffd166' : '#ff5d8f'} />
          {/* Curved shrimp/krill segments */}
          <rect x="6" y="3" width="5" height="2" fill={gold ? '#ffd166' : '#ff5d8f'} />
          <rect x="4" y="4" width="4" height="2" fill={gold ? '#ffd166' : '#ff5d8f'} />
          <rect x="3" y="6" width="3" height="3" fill={gold ? '#ffd166' : '#ff5d8f'} />
          <rect x="7" y="4" width="3" height="1" fill={gold ? '#fff2b2' : '#ffa3bf'} />
          <rect x="5" y="5" width="2" height="2" fill={gold ? '#fff2b2' : '#ffa3bf'} />
          {/* Eye */}
          <rect x="9" y="4" width="1" height="1" fill="#050a14" />
          {/* Tail */}
          <rect x="4" y="9" width="3" height="2" fill={gold ? '#ffd166' : '#ff5d8f'} />
          <rect x="6" y="10" width="4" height="2" fill={gold ? '#ffd166' : '#ff5d8f'} />
          <rect x="9" y="11" width="3" height="1" fill={gold ? '#fff2b2' : '#ffa3bf'} />
          <rect x="10" y="12" width="3" height="2" fill={gold ? '#c28a18' : '#cf3a6b'} />
          {/* Legs */}
          <rect x="6" y="7" width="1" height="2" fill={gold ? '#c28a18' : '#cf3a6b'} />
          <rect x="8" y="8" width="1" height="2" fill={gold ? '#c28a18' : '#cf3a6b'} />
        </>
      )}
    </svg>
  );
}

interface PackArtProps {
  category: string;
}

export function PackPixelArt({ category }: PackArtProps) {
  return (
    <svg
      viewBox="0 0 80 30"
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMid slice"
      shapeRendering="crispEdges"
      aria-hidden="true"
      class="ck-pack-art-svg"
    >
      {category === 'Trivia' && (
        <>
          <rect width="80" height="30" fill="#09152b" />
          <rect x="0" y="19" width="80" height="11" fill="#2a1a12" />
          <rect x="0" y="19" width="80" height="1" fill="#4f3322" />
          {/* Stars */}
          <rect x="10" y="4" width="1" height="1" fill="#4de3ff" />
          <rect x="24" y="7" width="1" height="1" fill="#ffd166" />
          <rect x="64" y="5" width="1" height="1" fill="#e8f1ff" />
          {/* Open Logbook */}
          <rect x="21" y="14" width="34" height="11" fill="#1b3050" />
          <rect x="23" y="13" width="14" height="10" fill="#f2dfb6" />
          <rect x="39" y="13" width="14" height="10" fill="#e8cfa4" />
          <rect x="37" y="14" width="2" height="10" fill="#8c6d46" />
          <rect x="25" y="16" width="9" height="1" fill="#a88b62" />
          <rect x="25" y="18" width="10" height="1" fill="#a88b62" />
          <rect x="25" y="20" width="8" height="1" fill="#a88b62" />
          <rect x="41" y="16" width="9" height="1" fill="#a88b62" />
          <rect x="41" y="18" width="10" height="1" fill="#a88b62" />
          <rect x="41" y="20" width="7" height="1" fill="#a88b62" />
          {/* Golden ink plume */}
          <rect x="37" y="8" width="2" height="5" fill="#ffd166" />
          <rect x="39" y="5" width="2" height="3" fill="#ffe9a8" />
          <rect x="36" y="3" width="2" height="2" fill="#ffd166" />
          {/* Inkwell */}
          <rect x="61" y="16" width="7" height="7" fill="#8f7236" />
          <rect x="62" y="14" width="5" height="2" fill="#c29a2e" />
          <rect x="62" y="17" width="2" height="4" fill="#ffd166" />
        </>
      )}

      {category === 'Pop Culture' && (
        <>
          <rect width="80" height="30" fill="#120922" />
          <rect x="0" y="10" width="80" height="9" fill="#2a113c" />
          {/* Spotlights */}
          <polygon points="18,22 6,0 14,0" fill="#4de3ff" fill-opacity="0.28" />
          <polygon points="62,22 66,0 74,0" fill="#ff5d8f" fill-opacity="0.28" />
          {/* Ridge & Stage */}
          <rect x="0" y="21" width="80" height="9" fill="#070a14" />
          <rect x="16" y="17" width="48" height="5" fill="#18122b" />
          <rect x="26" y="12" width="28" height="5" fill="#1b3050" />
          <rect x="28" y="13" width="24" height="3" fill="#ffd166" />
          <rect x="30" y="14" width="3" height="1" fill="#050a14" />
          <rect x="35" y="14" width="4" height="1" fill="#050a14" />
          <rect x="41" y="14" width="3" height="1" fill="#050a14" />
          <rect x="46" y="14" width="4" height="1" fill="#050a14" />
          {/* Stars */}
          <rect x="28" y="4" width="1" height="1" fill="#e8f1ff" />
          <rect x="44" y="6" width="1" height="1" fill="#ffd166" />
          <rect x="54" y="3" width="1" height="1" fill="#4de3ff" />
        </>
      )}

      {category === 'Gaming' && (
        <>
          <rect width="80" height="30" fill="#071821" />
          <rect x="0" y="21" width="80" height="9" fill="#0c2b2e" />
          <rect x="0" y="21" width="80" height="2" fill="#30d158" fill-opacity="0.55" />
          {/* Pixel Blocks & Dungeon Pillars */}
          <rect x="12" y="9" width="8" height="12" fill="#133845" />
          <rect x="60" y="9" width="8" height="12" fill="#133845" />
          <rect x="15" y="7" width="2" height="2" fill="#ff9f43" />
          <rect x="63" y="7" width="2" height="2" fill="#ff9f43" />
          {/* Floating mystery block */}
          <rect x="35" y="8" width="10" height="10" fill="#ffd166" />
          <rect x="36" y="9" width="8" height="8" fill="#c28a18" />
          <rect x="38" y="11" width="4" height="2" fill="#fff2b2" />
          <rect x="40" y="13" width="2" height="2" fill="#fff2b2" />
          <rect x="39" y="16" width="2" height="1" fill="#fff2b2" />
          {/* Collectible gems */}
          <rect x="26" y="16" width="3" height="3" fill="#4de3ff" />
          <rect x="51" y="16" width="3" height="3" fill="#ff5d8f" />
        </>
      )}

      {category === 'Campus & Classroom' && (
        <>
          <rect width="80" height="30" fill="#0b1526" />
          <rect x="0" y="22" width="80" height="8" fill="#10243d" />
          {/* Quad Hall Silhouette */}
          <rect x="14" y="13" width="52" height="10" fill="#172b4a" />
          <rect x="34" y="5" width="12" height="18" fill="#1b3459" />
          <rect x="36" y="2" width="8" height="3" fill="#ff5d8f" />
          {/* Glowing Clock & Windows */}
          <rect x="38" y="8" width="4" height="4" fill="#ffd166" />
          <rect x="18" y="16" width="3" height="4" fill="#4de3ff" />
          <rect x="24" y="16" width="3" height="4" fill="#4de3ff" />
          <rect x="53" y="16" width="3" height="4" fill="#4de3ff" />
          <rect x="59" y="16" width="3" height="4" fill="#4de3ff" />
          <rect x="38" y="17" width="4" height="6" fill="#050a14" />
        </>
      )}

      {category !== 'Trivia' &&
        category !== 'Pop Culture' &&
        category !== 'Gaming' &&
        category !== 'Campus & Classroom' && (
          <>
            <rect width="80" height="30" fill="#120b24" />
            <rect x="0" y="18" width="80" height="12" fill="#0b1b36" />
            <rect x="0" y="18" width="80" height="1" fill="#4de3ff" fill-opacity="0.55" />
            {/* Moon & Stars */}
            <rect x="58" y="4" width="6" height="6" fill="#ffd166" />
            <rect x="14" y="5" width="1" height="1" fill="#e8f1ff" />
            <rect x="28" y="8" width="1" height="1" fill="#ff5d8f" />
            {/* Pier & Floating Bottle */}
            <rect x="0" y="14" width="26" height="2" fill="#2c3e5e" />
            <rect x="6" y="16" width="2" height="5" fill="#1b2c47" />
            <rect x="18" y="16" width="2" height="5" fill="#1b2c47" />
            {/* Pixel Heart / Message Bottle */}
            <rect x="38" y="17" width="8" height="5" fill="#ff5d8f" />
            <rect x="46" y="18" width="3" height="3" fill="#ffd166" />
            <rect x="40" y="19" width="4" height="2" fill="#ffe0ec" />
            <rect x="36" y="13" width="2" height="2" fill="#ff5d8f" />
            <rect x="39" y="13" width="2" height="2" fill="#ff5d8f" />
            <rect x="37" y="14" width="3" height="2" fill="#ff5d8f" />
          </>
        )}
    </svg>
  );
}

export interface PufferMascotProps {
  stage: 'calm' | 'swelling' | 'critical' | 'exploded';
  size?: number;
  suddenDeath?: boolean;
  isTyping?: boolean;
  class?: string;
}

/**
 * 32x32 4-Stage Pixel Pufferfish Mascot for Puffer Party:
 * calm -> swelling -> critical (trembling) -> exploded!
 */
export function PufferMascot({
  stage,
  size = 112,
  suddenDeath = false,
  isTyping = false,
  class: className = '',
}: PufferMascotProps) {
  const stageClass =
    stage === 'critical'
      ? 'ck-puffer-mascot is-critical'
      : stage === 'swelling'
        ? 'ck-puffer-mascot is-swelling'
        : stage === 'exploded'
          ? 'ck-puffer-mascot is-exploded'
          : `ck-puffer-mascot is-calm${isTyping ? ' is-typing' : ''}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      shapeRendering="crispEdges"
      aria-hidden="true"
      class={[stageClass, suddenDeath ? 'is-sudden-death' : '', className].filter(Boolean).join(' ')}
      style={{ imageRendering: 'pixelated', flexShrink: 0 }}
    >
      {stage === 'calm' && (
        <>
          {/* Compact orange-gold puffer with gentle fins */}
          <rect x="15" y="5" width="2" height="2" fill="#ffe6b8" />
          <rect x="15" y="24" width="2" height="2" fill="#b3661f" />
          <rect x="6" y="14" width="2" height="4" fill="#ffb86b" />
          <rect x="24" y="13" width="3" height="6" fill="#ff9f43" />
          <rect x="27" y="14" width="2" height="4" fill="#ffd89b" />

          <rect x="9" y="8" width="14" height="15" fill="#ff9f43" />
          <rect x="8" y="10" width="16" height="11" fill="#ff9f43" />
          <rect x="10" y="9" width="11" height="4" fill="#ffbe76" />
          <rect x="10" y="18" width="11" height="5" fill="#ffe6b8" />

          {/* Cheek & eyes */}
          <rect x="11" y="12" width="3" height="3" fill="#ffffff" />
          <rect x="12" y="13" width="2" height="2" fill="#050a14" />
          <rect x="17" y="12" width="3" height="3" fill="#ffffff" />
          <rect x="18" y="13" width="2" height="2" fill="#050a14" />
          <rect x="14" y="17" width="4" height="2" fill="#7a3e0e" />
          <rect x="15" y="17" width="2" height="1" fill="#ff5d8f" />
        </>
      )}

      {stage === 'swelling' && (
        <>
          {/* Extended radial spikes */}
          <rect x="15" y="1" width="2" height="3" fill="#ffd166" />
          <rect x="15" y="28" width="2" height="3" fill="#c95b1e" />
          <rect x="1" y="15" width="3" height="2" fill="#ffd166" />
          <rect x="28" y="15" width="3" height="2" fill="#ff9f43" />
          <rect x="5" y="5" width="2" height="2" fill="#ffd166" />
          <rect x="25" y="5" width="2" height="2" fill="#ffd166" />
          <rect x="5" y="25" width="2" height="2" fill="#c95b1e" />
          <rect x="25" y="25" width="2" height="2" fill="#c95b1e" />

          {/* Puffed coral-orange body */}
          <rect x="6" y="5" width="20" height="22" fill="#ff7b3b" />
          <rect x="4" y="7" width="24" height="18" fill="#ff7b3b" />
          <rect x="8" y="6" width="16" height="5" fill="#ffab66" />
          <rect x="8" y="20" width="16" height="6" fill="#ffd89b" />

          {/* Sweat bead */}
          <rect x="23" y="8" width="2" height="3" fill="#4de3ff" />
          <rect x="23" y="7" width="1" height="1" fill="#b8f4ff" />

          {/* Wide tense eyes & mouth */}
          <rect x="9" y="11" width="4" height="4" fill="#ffffff" />
          <rect x="11" y="12" width="2" height="2" fill="#050a14" />
          <rect x="18" y="11" width="4" height="4" fill="#ffffff" />
          <rect x="20" y="12" width="2" height="2" fill="#050a14" />
          <rect x="14" y="18" width="4" height="2" fill="#631b0e" />
        </>
      )}

      {stage === 'critical' && (
        <>
          {/* Danger spikes all around */}
          <rect x="15" y="0" width="2" height="4" fill="#ffd166" />
          <rect x="15" y="28" width="2" height="4" fill="#ff3b6b" />
          <rect x="0" y="15" width="4" height="2" fill="#ffd166" />
          <rect x="28" y="15" width="4" height="2" fill="#ff3b6b" />
          <rect x="3" y="4" width="3" height="2" fill="#ff9f43" />
          <rect x="26" y="4" width="3" height="2" fill="#ff9f43" />
          <rect x="3" y="26" width="3" height="2" fill="#ff3b6b" />
          <rect x="26" y="26" width="3" height="2" fill="#ff3b6b" />
          <rect x="9" y="2" width="2" height="2" fill="#ff3b6b" />
          <rect x="21" y="2" width="2" height="2" fill="#ff3b6b" />

          {/* Over-inflated crimson core */}
          <rect x="4" y="4" width="24" height="24" fill="#ff3b6b" />
          <rect x="2" y="7" width="28" height="18" fill="#ff3b6b" />
          <rect x="6" y="5" width="20" height="5" fill="#ff7aa2" />
          <rect x="7" y="21" width="18" height="6" fill="#ffd166" />

          {/* Panicked eyes */}
          <rect x="8" y="10" width="5" height="5" fill="#ffffff" />
          <rect x="10" y="12" width="2" height="2" fill="#050a14" />
          <rect x="19" y="10" width="5" height="5" fill="#ffffff" />
          <rect x="20" y="12" width="2" height="2" fill="#050a14" />
          {/* Screaming O mouth */}
          <rect x="13" y="18" width="6" height="4" fill="#050a14" />
          <rect x="14" y="19" width="4" height="2" fill="#ff9f43" />
        </>
      )}

      {stage === 'exploded' && (
        <>
          {/* Starburst flash + flying pixel spikes */}
          <rect x="14" y="1" width="4" height="5" fill="#ffd166" />
          <rect x="14" y="26" width="4" height="5" fill="#ff5252" />
          <rect x="1" y="14" width="5" height="4" fill="#ffd166" />
          <rect x="26" y="14" width="5" height="4" fill="#ff5252" />
          <rect x="4" y="4" width="4" height="4" fill="#ff9f43" />
          <rect x="24" y="4" width="4" height="4" fill="#ff9f43" />
          <rect x="4" y="24" width="4" height="4" fill="#4de3ff" />
          <rect x="24" y="24" width="4" height="4" fill="#4de3ff" />

          {/* Deflated dizzy puffer */}
          <rect x="9" y="11" width="14" height="10" fill="#ff5252" />
          <rect x="11" y="9" width="10" height="14" fill="#ff7aa2" />
          {/* X eyes */}
          <rect x="11" y="13" width="1" height="1" fill="#050a14" />
          <rect x="13" y="13" width="1" height="1" fill="#050a14" />
          <rect x="12" y="14" width="1" height="1" fill="#050a14" />
          <rect x="11" y="15" width="1" height="1" fill="#050a14" />
          <rect x="13" y="15" width="1" height="1" fill="#050a14" />
          <rect x="18" y="13" width="1" height="1" fill="#050a14" />
          <rect x="20" y="13" width="1" height="1" fill="#050a14" />
          <rect x="19" y="14" width="1" height="1" fill="#050a14" />
          <rect x="18" y="15" width="1" height="1" fill="#050a14" />
          <rect x="20" y="15" width="1" height="1" fill="#050a14" />
          <rect x="13" y="19" width="6" height="2" fill="#050a14" />
        </>
      )}
    </svg>
  );
}
