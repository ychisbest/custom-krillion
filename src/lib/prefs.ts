export interface ClientPrefs {
  colorblindMode: boolean;
  lowPowerMode: boolean;
  answerCorrections: boolean;
  clearRejectedEntry: boolean;
}

const KEYS = {
  colorblindMode: 'ck-contrast',
  lowPowerMode: 'ck-low-power',
  answerCorrections: 'ck-corrections',
  clearRejectedEntry: 'ck-clear-rejected',
} as const;

const DEFAULTS: ClientPrefs = {
  colorblindMode: false,
  lowPowerMode: false,
  answerCorrections: true,
  clearRejectedEntry: false,
};

function readBool(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback;
  try {
    const val = window.localStorage.getItem(key);
    if (val === '1') return true;
    if (val === '0') return false;
  } catch {}
  return fallback;
}

function applyRootAttributes(prefs: ClientPrefs): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('colorblind', prefs.colorblindMode);
  if (prefs.lowPowerMode) {
    document.documentElement.setAttribute('data-low-power', '1');
  } else {
    document.documentElement.removeAttribute('data-low-power');
  }
}

export function getPrefs(): ClientPrefs {
  return {
    colorblindMode: readBool(KEYS.colorblindMode, DEFAULTS.colorblindMode),
    lowPowerMode: readBool(KEYS.lowPowerMode, DEFAULTS.lowPowerMode),
    answerCorrections: readBool(KEYS.answerCorrections, DEFAULTS.answerCorrections),
    clearRejectedEntry: readBool(KEYS.clearRejectedEntry, DEFAULTS.clearRejectedEntry),
  };
}

export function setPref<K extends keyof ClientPrefs>(key: K, val: ClientPrefs[K]): ClientPrefs {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(KEYS[key], val ? '1' : '0');
    } catch {}
  }
  const next = getPrefs();
  applyRootAttributes(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<ClientPrefs>('ck:prefs-change', { detail: next }));
  }
  return next;
}

export function subscribePrefs(cb: (prefs: ClientPrefs) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onPrefs = () => cb(getPrefs());
  const onStorage = (e: StorageEvent) => {
    if (
      e.key === null ||
      e.key === KEYS.colorblindMode ||
      e.key === KEYS.lowPowerMode ||
      e.key === KEYS.answerCorrections ||
      e.key === KEYS.clearRejectedEntry
    ) {
      const next = getPrefs();
      applyRootAttributes(next);
      cb(next);
    }
  };
  window.addEventListener('ck:prefs-change', onPrefs);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('ck:prefs-change', onPrefs);
    window.removeEventListener('storage', onStorage);
  };
}
