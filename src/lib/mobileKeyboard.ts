export interface MobileKeyboardInput {
  innerWidth: number;
  layoutHeight: number;
  vvHeight: number;
  vvTop: number;
  vvLeft: number;
  vvWidth: number;
  baselineHeight: number;
  focusedEditable: boolean;
}

export interface MobileKeyboardSnapshot {
  open: boolean;
  tight: boolean;
  vvHeight: number;
  vvTop: number;
  vvLeft: number;
  vvWidth: number;
  overlayKbHeight: number;
  kbHeight: number;
  focusedEditable: boolean;
}

export interface KeyboardScrollDeltaOpts {
  rectTop: number;
  rectBottom: number;
  vvTop: number;
  vvHeight: number;
  containerTop?: number;
  containerBottom?: number;
  padTop?: number;
  padBottom?: number;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'range',
  'color',
  'hidden',
  'image',
]);

/**
 * Returns true if the DOM element accepts soft-keyboard text entry.
 */
export function isTextEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA') {
    const ta = el as HTMLTextAreaElement;
    return !ta.disabled && !ta.readOnly;
  }
  if (tag === 'INPUT') {
    const inp = el as HTMLInputElement;
    if (inp.disabled || inp.readOnly) return false;
    const type = (inp.getAttribute('type') || inp.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  const ce = el.getAttribute?.('contenteditable');
  return ce === '' || ce === 'true' || ce === 'plaintext-only';
}

/**
 * Pure detector supporting both Android Chrome resizes-content viewports and iOS Safari overlay visualViewport offsets.
 */
export function computeMobileKeyboardSnapshot(input: MobileKeyboardInput): MobileKeyboardSnapshot {
  const safeLayoutH = Math.max(240, Math.round(input.layoutHeight || input.vvHeight || 600));
  const visH = Math.max(240, Math.round(input.vvHeight || safeLayoutH));
  const visW = Math.max(240, Math.round(input.vvWidth || input.innerWidth || 360));

  if (input.innerWidth > 900) {
    return {
      open: false,
      tight: false,
      vvHeight: visH,
      vvTop: 0,
      vvLeft: 0,
      vvWidth: visW,
      overlayKbHeight: 0,
      kbHeight: 0,
      focusedEditable: false,
    };
  }

  const overlayDiff = Math.max(0, Math.round(input.layoutHeight - input.vvHeight));
  const overlayKb = overlayDiff > 95;
  const baselineDrop =
    input.baselineHeight > 0 ? Math.max(0, Math.round(input.baselineHeight - input.vvHeight)) : 0;
  const resizedKb = input.focusedEditable && (baselineDrop > 95 || input.vvHeight <= 540);
  const open = overlayKb || resizedKb;

  const visTop = open ? Math.max(0, Math.round(input.vvTop || 0)) : 0;
  const visLeft = open ? Math.max(0, Math.round(input.vvLeft || 0)) : 0;
  const overlayKbHeight = open && overlayKb ? overlayDiff : 0;
  const kbHeight = open ? Math.max(overlayKbHeight, baselineDrop) : 0;
  const tight = open && visH <= 420;

  return {
    open,
    tight,
    vvHeight: visH,
    vvTop: visTop,
    vvLeft: visLeft,
    vvWidth: visW,
    overlayKbHeight,
    kbHeight,
    focusedEditable: Boolean(input.focusedEditable),
  };
}

/**
 * Computes scroll adjustment needed so a focused element stays inside the unobstructed band of the visual viewport.
 */
export function computeKeyboardScrollDelta(opts: KeyboardScrollDeltaOpts): number {
  const padTop = opts.padTop ?? 16;
  const padBottom = opts.padBottom ?? 20;
  const visTop = Math.max(opts.vvTop, opts.containerTop ?? opts.vvTop) + padTop;
  const visBottom =
    Math.min(opts.vvTop + opts.vvHeight, opts.containerBottom ?? opts.vvTop + opts.vvHeight) - padBottom;

  if (visBottom <= visTop) return 0;
  if (opts.rectTop >= visTop && opts.rectBottom <= visBottom) return 0;

  const targetCenter = visTop + (visBottom - visTop) * 0.44;
  const elCenter = (opts.rectTop + opts.rectBottom) * 0.5;
  return Math.round(elCenter - targetCenter);
}

const DEFAULT_SNAPSHOT: MobileKeyboardSnapshot = {
  open: false,
  tight: false,
  vvHeight: 700,
  vvTop: 0,
  vvLeft: 0,
  vvWidth: 390,
  overlayKbHeight: 0,
  kbHeight: 0,
  focusedEditable: false,
};

let initialized = false;
let lastWidth = 0;
let baselineHeight = 0;
let focusedEditable = false;
let blurTimer: number | null = null;
let scrollTimers: number[] = [];
let currentSnapshot: MobileKeyboardSnapshot = { ...DEFAULT_SNAPSHOT };
const pinnedOwners = new Set<string>();
const subscribers = new Set<(snap: MobileKeyboardSnapshot) => void>();

function snapshotsEqual(a: MobileKeyboardSnapshot, b: MobileKeyboardSnapshot): boolean {
  return (
    a.open === b.open &&
    a.tight === b.tight &&
    a.vvHeight === b.vvHeight &&
    a.vvTop === b.vvTop &&
    a.vvLeft === b.vvLeft &&
    a.vvWidth === b.vvWidth &&
    a.overlayKbHeight === b.overlayKbHeight &&
    a.kbHeight === b.kbHeight &&
    a.focusedEditable === b.focusedEditable
  );
}

function clearScrollTimers(): void {
  if (typeof window === 'undefined') return;
  for (const id of scrollTimers) {
    window.clearTimeout(id);
  }
  scrollTimers = [];
}

function findScrollParent(el: Element): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const overflowY = window.getComputedStyle(cur).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 2) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function ensureFocusedInputVisible(el: Element): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.innerWidth > 900) return;
  if (document.activeElement !== el) return;
  if (pinnedOwners.size > 0 && el.closest('[data-kb-stage-pinned="1"]')) return;
  if (el.getAttribute('data-kb-no-scroll') === '1') return;

  const vv = window.visualViewport;
  const vvTop = vv ? vv.offsetTop : 0;
  const vvHeight = vv ? vv.height : window.innerHeight;
  const rect = el.getBoundingClientRect();
  const scrollParent = findScrollParent(el);

  if (scrollParent) {
    const cRect = scrollParent.getBoundingClientRect();
    const delta = computeKeyboardScrollDelta({
      rectTop: rect.top,
      rectBottom: rect.bottom,
      vvTop,
      vvHeight,
      containerTop: cRect.top,
      containerBottom: cRect.bottom,
    });
    if (Math.abs(delta) > 6) {
      scrollParent.scrollBy({ top: delta, behavior: 'smooth' });
    }
    return;
  }

  const delta = computeKeyboardScrollDelta({
    rectTop: rect.top,
    rectBottom: rect.bottom,
    vvTop,
    vvHeight,
  });
  if (Math.abs(delta) > 6) {
    window.scrollBy({ top: delta, behavior: 'smooth' });
  }
}

function scheduleScrollIntoView(el: Element): void {
  if (typeof window === 'undefined') return;
  clearScrollTimers();
  scrollTimers.push(window.setTimeout(() => ensureFocusedInputVisible(el), 120));
  scrollTimers.push(window.setTimeout(() => ensureFocusedInputVisible(el), 320));
}

function applyRootAttributes(snap: MobileKeyboardSnapshot): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (snap.open) {
    root.setAttribute('data-kb-open', '1');
    if (snap.tight) {
      root.setAttribute('data-kb-tight', '1');
    } else {
      root.removeAttribute('data-kb-tight');
    }
    root.style.setProperty('--ck-vv-h', `${snap.vvHeight}px`);
    root.style.setProperty('--ck-vv-top', `${snap.vvTop}px`);
    root.style.setProperty('--ck-vv-left', `${snap.vvLeft}px`);
    root.style.setProperty('--ck-vv-w', `${snap.vvWidth}px`);
    root.style.setProperty('--ck-kb-h', `${snap.kbHeight}px`);
    root.style.setProperty('--ck-kb-overlay-h', `${snap.overlayKbHeight}px`);
  } else {
    root.removeAttribute('data-kb-open');
    root.removeAttribute('data-kb-tight');
    root.style.removeProperty('--ck-vv-h');
    root.style.removeProperty('--ck-vv-top');
    root.style.removeProperty('--ck-vv-left');
    root.style.removeProperty('--ck-vv-w');
    root.style.removeProperty('--ck-kb-h');
    root.style.removeProperty('--ck-kb-overlay-h');
  }
}

function syncKeyboardState(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const w = window.innerWidth;
  if (Math.abs(w - lastWidth) > 40) {
    lastWidth = w;
    baselineHeight = 0;
  }

  const vv = window.visualViewport;
  const layoutH = window.innerHeight;
  const vvH = vv ? vv.height : layoutH;
  const vvTop = vv ? vv.offsetTop : 0;
  const vvLeft = vv ? vv.offsetLeft : 0;
  const vvWidth = vv ? vv.width : w;
  const activeEditable = focusedEditable || isTextEditableElement(document.activeElement);

  if (!activeEditable || vvH > baselineHeight) {
    baselineHeight = Math.max(baselineHeight, layoutH, vvH);
  }

  const prevOpen = currentSnapshot.open;
  const nextSnap = computeMobileKeyboardSnapshot({
    innerWidth: w,
    layoutHeight: layoutH,
    vvHeight: vvH,
    vvTop,
    vvLeft,
    vvWidth,
    baselineHeight,
    focusedEditable: activeEditable,
  });

  applyRootAttributes(nextSnap);

  if (!snapshotsEqual(currentSnapshot, nextSnap)) {
    currentSnapshot = nextSnap;
    for (const fn of subscribers) {
      fn(currentSnapshot);
    }
  }

  if (!prevOpen && nextSnap.open && isTextEditableElement(document.activeElement)) {
    scheduleScrollIntoView(document.activeElement as Element);
  }
}

/**
 * Initializes the global mobile soft-keyboard visualViewport & scroll guard once per page load.
 */
export function initMobileKeyboardGuard(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (initialized) {
    syncKeyboardState();
    return;
  }
  initialized = true;
  lastWidth = window.innerWidth;
  baselineHeight = window.innerHeight;

  const onFocusIn = (ev: FocusEvent) => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
    const target = ev.target as Element | null;
    if (isTextEditableElement(target)) {
      focusedEditable = true;
      syncKeyboardState();
      if (target) scheduleScrollIntoView(target);
    } else if (focusedEditable) {
      focusedEditable = false;
      syncKeyboardState();
    }
  };

  const onFocusOut = () => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
    }
    blurTimer = window.setTimeout(() => {
      blurTimer = null;
      focusedEditable = isTextEditableElement(document.activeElement);
      syncKeyboardState();
    }, 120);
  };

  const vv = window.visualViewport;
  vv?.addEventListener('resize', syncKeyboardState);
  vv?.addEventListener('scroll', syncKeyboardState);
  window.addEventListener('resize', syncKeyboardState);
  window.addEventListener('orientationchange', syncKeyboardState);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);

  syncKeyboardState();
}

export function subscribeMobileKeyboard(fn: (snap: MobileKeyboardSnapshot) => void): () => void {
  if (typeof window !== 'undefined' && !initialized) {
    initMobileKeyboardGuard();
  }
  subscribers.add(fn);
  fn(currentSnapshot);
  return () => {
    subscribers.delete(fn);
  };
}

export function getMobileKeyboardSnapshot(): MobileKeyboardSnapshot {
  return currentSnapshot;
}

export function requestMobileKeyboardSync(): void {
  if (typeof window === 'undefined') return;
  if (!initialized) {
    initMobileKeyboardGuard();
    return;
  }
  syncKeyboardState();
}

export function setMobileStagePinned(owner: string, pinned: boolean): void {
  if (typeof document === 'undefined') return;
  if (pinned) {
    pinnedOwners.add(owner);
  } else {
    pinnedOwners.delete(owner);
  }
  if (pinnedOwners.size > 0) {
    document.documentElement.setAttribute('data-kb-stage-pinned', '1');
  } else {
    document.documentElement.removeAttribute('data-kb-stage-pinned');
  }
}
