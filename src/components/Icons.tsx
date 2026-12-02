import type { JSX } from 'preact';

export type IconName =
  | 'sparkles'
  | 'sliders'
  | 'play'
  | 'film'
  | 'gift'
  | 'megaphone'
  | 'users'
  | 'graduation'
  | 'layers'
  | 'plus'
  | 'eye'
  | 'eyeOff'
  | 'download'
  | 'upload'
  | 'link'
  | 'key'
  | 'check'
  | 'copy'
  | 'volume'
  | 'mute'
  | 'arrowUp'
  | 'arrowDown'
  | 'close'
  | 'trophy'
  | 'shuffle'
  | 'search'
  | 'chevronRight'
  | 'chevronDown'
  | 'refresh'
  | 'image'
  | 'menu'
  | 'settings'
  | 'diveDown'
  | 'question';

interface IconProps {
  name: IconName;
  size?: number;
  class?: string;
}

const PATHS: Record<IconName, JSX.Element> = {
  menu: <path d="M2 3h16v3H2zm0 6h16v3H2zm0 6h16v3H2z" />,
  settings: (
    <path
      fillRule="evenodd"
      d="M6 4H14V6H16V14H14V16H6V14H4V6H6Z M8 1H12V4H8Z M8 16H12V19H8Z M1 8H4V12H1Z M16 8H19V12H16Z M3 3H6V6H3Z M14 3H17V6H14Z M3 14H6V17H3Z M14 14H17V17H14Z M8 8H12V12H8Z"
    />
  ),
  diveDown: <path fillRule="evenodd" d="M9 2h2v10h5v2h-2v2h-2v2H8v-2H6v-2H4v-2h5z" />,
  question: <path fillRule="evenodd" d="M5 2h10v2h2v6h-2v2h-4v2H8v-4h5V6H7v2H3V4h2z M8 16h3v3H8z" />,
  sparkles: (
    <>
      <rect x="9" y="2" width="2" height="16" />
      <rect x="2" y="9" width="16" height="2" />
      <rect x="7" y="7" width="6" height="6" />
      <rect x="3" y="3" width="2" height="2" />
      <rect x="15" y="15" width="2" height="2" />
    </>
  ),
  sliders: (
    <>
      <rect x="2" y="4" width="16" height="2" />
      <rect x="6" y="2" width="4" height="6" />
      <rect x="2" y="10" width="16" height="2" />
      <rect x="11" y="8" width="4" height="6" />
      <rect x="2" y="16" width="16" height="2" />
      <rect x="5" y="14" width="4" height="6" />
    </>
  ),
  play: (
    <>
      <rect x="5" y="3" width="2" height="14" />
      <rect x="7" y="5" width="3" height="10" />
      <rect x="10" y="7" width="3" height="6" />
      <rect x="13" y="9" width="3" height="2" />
    </>
  ),
  film: (
    <path
      fillRule="evenodd"
      d="M2 3h16v14H2V3zm2 2v2h2V5H4zm0 4v2h2V9H4zm0 4v2h2v-2H4zm10-8v2h2V5h-2zm0 4v2h2V9h-2zm0 4v2h2v-2h-2zM8 5v10h4V5H8z"
    />
  ),
  gift: (
    <path
      fillRule="evenodd"
      d="M4 2h4v2h4V2h4v3h2v4h-2v9H4V9H2V5h2V2zm2 5H4v1h5V7H6zm5 0v1h5V7h-5zM6 10v6h3v-6H6zm5 0v6h3v-6h-3z"
    />
  ),
  megaphone: (
    <>
      <rect x="2" y="7" width="4" height="6" />
      <rect x="6" y="5" width="4" height="10" />
      <rect x="10" y="3" width="3" height="14" />
      <rect x="4" y="13" width="3" height="4" />
      <rect x="15" y="7" width="2" height="6" />
      <rect x="17" y="5" width="2" height="10" />
    </>
  ),
  users: (
    <path
      fillRule="evenodd"
      d="M3 3h5v6H3z M12 3h5v6h-5z M1 12h9v6H1z M11 12h8v6h-8z"
    />
  ),
  graduation: (
    <>
      <rect x="6" y="3" width="8" height="2" />
      <rect x="2" y="5" width="16" height="3" />
      <rect x="5" y="9" width="10" height="5" />
      <rect x="16" y="8" width="2" height="7" />
    </>
  ),
  layers: <path fillRule="evenodd" d="M2 2h6v6H2z M12 2h6v6h-6z M2 12h6v6H2z M12 12h6v6h-6z" />,
  plus: (
    <>
      <rect x="9" y="3" width="2" height="14" />
      <rect x="3" y="9" width="14" height="2" />
    </>
  ),
  eye: (
    <path
      fillRule="evenodd"
      d="M4 5h12v2h2v6h-2v2H4v-2H2V7h2V5zm2 2v6h8V7H6zm2 2h4v2H8V9z"
    />
  ),
  eyeOff: (
    <>
      <rect x="3" y="3" width="2" height="2" />
      <rect x="5" y="5" width="2" height="2" />
      <rect x="7" y="7" width="2" height="2" />
      <rect x="9" y="9" width="2" height="2" />
      <rect x="11" y="11" width="2" height="2" />
      <rect x="13" y="13" width="2" height="2" />
      <rect x="15" y="15" width="2" height="2" />
      <rect x="2" y="9" width="5" height="2" />
      <rect x="13" y="9" width="5" height="2" />
    </>
  ),
  download: (
    <>
      <rect x="9" y="2" width="2" height="10" />
      <rect x="5" y="9" width="10" height="2" />
      <rect x="7" y="11" width="6" height="2" />
      <rect x="9" y="13" width="2" height="1" />
      <rect x="3" y="15" width="14" height="3" />
    </>
  ),
  upload: (
    <>
      <rect x="9" y="4" width="2" height="10" />
      <rect x="7" y="4" width="6" height="2" />
      <rect x="5" y="6" width="10" height="2" />
      <rect x="3" y="15" width="14" height="3" />
    </>
  ),
  link: (
    <path
      fillRule="evenodd"
      d="M1 4h10v2H1z M1 10h10v2H1z M1 6h2v4H1z M9 6h2v2H9z M9 8h10v2H9z M9 14h10v2H9z M9 12h2v2H9z M17 10h2v4h-2z"
    />
  ),
  key: (
    <>
      <rect x="2" y="6" width="6" height="8" />
      <rect x="4" y="8" width="2" height="4" fill="#050a14" />
      <rect x="8" y="9" width="10" height="2" />
      <rect x="13" y="11" width="2" height="3" />
      <rect x="16" y="11" width="2" height="2" />
    </>
  ),
  check: (
    <>
      <rect x="3" y="10" width="3" height="2" />
      <rect x="5" y="12" width="3" height="3" />
      <rect x="8" y="10" width="3" height="3" />
      <rect x="11" y="7" width="3" height="3" />
      <rect x="14" y="4" width="3" height="3" />
    </>
  ),
  copy: (
    <path
      fillRule="evenodd"
      d="M3 2h9v2H5v9H3V2zm4 4h10v12H7V6zm2 2v8h6V8H9z"
    />
  ),
  volume: (
    <>
      <path d="M2 7h3l4-4v14l-4-4H2z" />
      <rect x="11" y="7" width="2" height="6" />
      <rect x="15" y="4" width="2" height="12" />
    </>
  ),
  mute: (
    <>
      <path d="M2 7h3l4-4v14l-4-4H2z" />
      <rect x="11" y="6" width="2" height="2" />
      <rect x="13" y="8" width="2" height="2" />
      <rect x="15" y="10" width="2" height="2" />
      <rect x="15" y="6" width="2" height="2" />
      <rect x="11" y="10" width="2" height="2" />
    </>
  ),
  arrowUp: (
    <>
      <rect x="9" y="5" width="2" height="12" />
      <rect x="7" y="6" width="6" height="2" />
      <rect x="5" y="8" width="10" height="2" />
      <rect x="9" y="3" width="2" height="2" />
    </>
  ),
  arrowDown: (
    <>
      <rect x="9" y="3" width="2" height="12" />
      <rect x="5" y="10" width="10" height="2" />
      <rect x="7" y="12" width="6" height="2" />
      <rect x="9" y="15" width="2" height="2" />
    </>
  ),
  close: (
    <>
      <rect x="4" y="4" width="3" height="3" />
      <rect x="13" y="4" width="3" height="3" />
      <rect x="7" y="7" width="6" height="6" />
      <rect x="4" y="13" width="3" height="3" />
      <rect x="13" y="13" width="3" height="3" />
    </>
  ),
  trophy: (
    <>
      <rect x="5" y="3" width="10" height="7" />
      <rect x="2" y="4" width="3" height="4" />
      <rect x="15" y="4" width="3" height="4" />
      <rect x="7" y="10" width="6" height="2" />
      <rect x="9" y="12" width="2" height="3" />
      <rect x="6" y="15" width="8" height="3" />
    </>
  ),
  shuffle: (
    <>
      <rect x="2" y="5" width="5" height="2" />
      <rect x="7" y="7" width="3" height="2" />
      <rect x="10" y="9" width="3" height="2" />
      <rect x="13" y="11" width="4" height="2" />
      <rect x="2" y="13" width="5" height="2" />
      <rect x="13" y="5" width="4" height="2" />
      <rect x="15" y="3" width="3" height="5" />
      <rect x="15" y="10" width="3" height="5" />
    </>
  ),
  search: (
    <path
      fillRule="evenodd"
      d="M4 3h8v2H4z M4 11h8v2H4z M2 5h2v6H2z M12 5h2v6h-2z M12 11h3v2h-3z M14 13h3v3h-3z"
    />
  ),
  chevronRight: (
    <>
      <rect x="7" y="4" width="2" height="2" />
      <rect x="9" y="6" width="2" height="2" />
      <rect x="11" y="8" width="2" height="4" />
      <rect x="9" y="12" width="2" height="2" />
      <rect x="7" y="14" width="2" height="2" />
    </>
  ),
  chevronDown: (
    <>
      <rect x="4" y="7" width="2" height="2" />
      <rect x="6" y="9" width="2" height="2" />
      <rect x="8" y="11" width="4" height="2" />
      <rect x="12" y="9" width="2" height="2" />
      <rect x="14" y="7" width="2" height="2" />
    </>
  ),
  refresh: (
    <>
      <rect x="5" y="3" width="10" height="2" />
      <rect x="3" y="5" width="2" height="4" />
      <rect x="13" y="4" width="4" height="4" />
      <rect x="5" y="15" width="10" height="2" />
      <rect x="15" y="11" width="2" height="4" />
      <rect x="3" y="12" width="4" height="4" />
    </>
  ),
  image: (
    <path
      fillRule="evenodd"
      d="M2 3h16v14H2V3zm2 2v8l3-3 3 3 2-2 4 4V5H4zm8 2h2v2h-2V7z"
    />
  ),
};

export function Icon({ name, size = 16, class: className }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="currentColor"
      shapeRendering="crispEdges"
      aria-hidden="true"
      class={className ? `ck-svg-icon ${className}` : 'ck-svg-icon'}
      style={{ flexShrink: 0 }}
    >
      {PATHS[name]}
    </svg>
  );
}
