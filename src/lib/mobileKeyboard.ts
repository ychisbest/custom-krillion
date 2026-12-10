export interface MobileKeyboardInput {
  innerWidth: number;
  layoutHeight: number;
  vvHeight: number;
  vvTop: number;
  vvLeft: number;
  vvWidth: number;
  vvScale?: number;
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

  const isPinchZoomed =
    typeof input.vvScale === 'number' && Number.isFinite(input.vvScale) && input.vvScale > 1.05;
  const refH = input.baselineHeight > 0 ? input.baselineHeight : safeLayoutH;
  const kbThreshold = Math.min(95, Math.max(75, Math.round(refH * 0.22)));
  const overlayDiff = isPinchZoomed
    ? 0
    : Math.max(0, Math.round(input.layoutHeight - input.vvHeight));
  const overlayKb = Boolean(input.focusedEditable) && overlayDiff >= kbThreshold;
  const baselineDrop =
    input.baselineHeight > 0 ? Math.max(0, Math.round(input.baselineHeight - input.vvHeight)) : 0;
  const resizedKb =
    Boolean(input.focusedEditable) &&
    !isPinchZoomed &&
    (baselineDrop >= kbThreshold || (input.baselineHeight <= 0 && input.vvHeight <= 460));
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
let prevVvHeight = 0;
let restingScrollY = 0;
let savedPinScrollY: number | null = null;
let wasPinnedDuringSession = false;
let focusedEditable = false;
let blurTimer: number | null = null;
let scrollTimers: number[] = [];
let restoreTimers: number[] = [];
let settleTimers: number[] = [];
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

function clearTimers(list: number[]): number[] {
  if (typeof window !== 'undefined') {
    for (const id of list) {
      window.clearTimeout(id);
    }
  }
  return [];
}

function clearScrollTimers(): void {
  scrollTimers = clearTimers(scrollTimers);
}

function schedulePostHideScrollRestore(targetY: number): void {
  if (typeof window === 'undefined') return;
  restoreTimers = clearTimers(restoreTimers);
  const safeY = Math.max(0, Math.round(targetY));
  const apply = () => {
    if (pinnedOwners.size > 0 || currentSnapshot.open) return;
    if (Math.abs(window.scrollY - safeY) > 2) {
      window.scrollTo({ top: safeY, left: 0, behavior: 'instant' });
    }
  };
  apply();
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => apply());
  }
  restoreTimers.push(window.setTimeout(apply, 140));
  restoreTimers.push(window.setTimeout(apply, 320));
}

function clampPostHideScroll(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const clamp = () => {
    if (pinnedOwners.size > 0 || currentSnapshot.open) return;
    const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (window.scrollY > maxY + 2) {
      window.scrollTo({ top: maxY, left: 0, behavior: 'instant' });
    }
  };
  clamp();
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => clamp());
  }
  restoreTimers.push(window.setTimeout(clamp, 200));
}

function scheduleDismissSettle(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  settleTimers = clearTimers(settleTimers);
  const resync = () => {
    if (blurTimer === null) {
      focusedEditable = isTextEditableElement(document.activeElement);
    }
    syncKeyboardState();
  };
  settleTimers.push(window.setTimeout(resync, 220));
  settleTimers.push(window.setTimeout(resync, 450));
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
  if (!currentSnapshot.open) return;
  if (document.activeElement !== el) return;
  if (
    pinnedOwners.size > 0 ||
    el.closest('[data-kb-pin-host="1"]') ||
    el.closest('[data-kb-stage-pinned="1"]') ||
    el.getAttribute('data-kb-no-scroll') === '1'
  ) {
    return;
  }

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
  const vvScale = vv && typeof vv.scale === 'number' ? vv.scale : 1;
  const isPinchZoomed = Number.isFinite(vvScale) && vvScale > 1.05;

  const domEditable = isTextEditableElement(document.activeElement);
  if (blurTimer === null && !domEditable) {
    focusedEditable = false;
  }
  const activeEditable = focusedEditable || domEditable;

  if (!isPinchZoomed && (!activeEditable || vvH > baselineHeight)) {
    baselineHeight = Math.max(baselineHeight, layoutH, vvH);
  }

  const growingViewport = prevVvHeight > 0 && vvH > prevVvHeight + 10;
  prevVvHeight = vvH;

  const prevOpen = currentSnapshot.open;
  const nextSnap = computeMobileKeyboardSnapshot({
    innerWidth: w,
    layoutHeight: layoutH,
    vvHeight: vvH,
    vvTop,
    vvLeft,
    vvWidth,
    vvScale,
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

  if (growingViewport && (prevOpen || nextSnap.open)) {
    scheduleDismissSettle();
  }

  if (!prevOpen && nextSnap.open && domEditable) {
    const activeEl = document.activeElement as Element;
    if (!activeEl.closest('[data-kb-pin-host="1"]')) {
      scheduleScrollIntoView(activeEl);
    }
  } else if (prevOpen && !nextSnap.open) {
    clearScrollTimers();
    if (wasPinnedDuringSession && savedPinScrollY !== null && pinnedOwners.size === 0) {
      const targetY = savedPinScrollY;
      savedPinScrollY = null;
      wasPinnedDuringSession = false;
      schedulePostHideScrollRestore(targetY);
    } else if (pinnedOwners.size === 0) {
      clampPostHideScroll();
    }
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
  prevVvHeight = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  restingScrollY = window.scrollY;

  const updateRestingScroll = () => {
    if (
      !currentSnapshot.open &&
      !focusedEditable &&
      pinnedOwners.size === 0 &&
      !isTextEditableElement(document.activeElement)
    ) {
      restingScrollY = window.scrollY;
    }
  };

  const cancelAutoRestore = () => {
    restoreTimers = clearTimers(restoreTimers);
    if (!currentSnapshot.open && pinnedOwners.size === 0) {
      savedPinScrollY = null;
      wasPinnedDuringSession = false;
    }
  };

  const onFocusIn = (ev: FocusEvent) => {
    if (blurTimer !== null) {
      window.clearTimeout(blurTimer);
      blurTimer = null;
    }
    settleTimers = clearTimers(settleTimers);
    restoreTimers = clearTimers(restoreTimers);
    const target = ev.target as Element | null;
    if (isTextEditableElement(target)) {
      focusedEditable = true;
      const insidePinHost = Boolean(target?.closest('[data-kb-pin-host="1"]'));
      if (insidePinHost) {
        if (savedPinScrollY === null) {
          savedPinScrollY = restingScrollY <= 60 ? 0 : restingScrollY;
        }
      } else {
        savedPinScrollY = null;
        wasPinnedDuringSession = false;
      }
      syncKeyboardState();
      if (target && currentSnapshot.open && !insidePinHost) {
        scheduleScrollIntoView(target);
      }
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
      if (!focusedEditable && savedPinScrollY !== null && pinnedOwners.size === 0 && !currentSnapshot.open) {
        const targetY = savedPinScrollY;
        savedPinScrollY = null;
        wasPinnedDuringSession = false;
        schedulePostHideScrollRestore(targetY);
      }
    }, 60);
    scheduleDismissSettle();
  };

  const vv = window.visualViewport;
  vv?.addEventListener('resize', syncKeyboardState);
  vv?.addEventListener('scroll', syncKeyboardState);
  window.addEventListener('resize', syncKeyboardState);
  window.addEventListener('orientationchange', syncKeyboardState);
  window.addEventListener('scroll', updateRestingScroll, { passive: true });
  document.addEventListener('pointerdown', updateRestingScroll, { capture: true, passive: true });
  document.addEventListener('touchmove', cancelAutoRestore, { capture: true, passive: true });
  window.addEventListener('wheel', cancelAutoRestore, { passive: true });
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
  const hadPinned = pinnedOwners.size > 0;
  if (pinned) {
    pinnedOwners.add(owner);
  } else {
    pinnedOwners.delete(owner);
  }
  const hasPinned = pinnedOwners.size > 0;
  if (hasPinned) {
    document.documentElement.setAttribute('data-kb-stage-pinned', '1');
    if (!hadPinned) {
      wasPinnedDuringSession = true;
      if (savedPinScrollY === null) {
        savedPinScrollY = restingScrollY <= 60 ? 0 : restingScrollY;
      }
    }
  } else {
    document.documentElement.removeAttribute('data-kb-stage-pinned');
    if (hadPinned && typeof window !== 'undefined') {
      const targetY = savedPinScrollY ?? (restingScrollY <= 60 ? 0 : restingScrollY);
      savedPinScrollY = null;
      wasPinnedDuringSession = false;
      schedulePostHideScrollRestore(targetY);
    }
  }
}
