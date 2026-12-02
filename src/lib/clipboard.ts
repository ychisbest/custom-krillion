import type { OwnedDiveRecord } from './types.ts';

let lastLiveMessage = '';

export function formatVoiceOverSafeStatus(msg: string): string {
  let next = msg;
  if (next === lastLiveMessage) {
    next += '\u00A0';
  }
  lastLiveMessage = next;
  return next;
}

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = Object.assign(document.createElement('textarea'), { value: text });
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export async function copyTextSafe(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return legacyCopy(text);
  }
}

const OWNED_DIVES_KEY = 'ck_owned_dives_v1';

export function getOwnedDives(): OwnedDiveRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OWNED_DIVES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveOwnedDive(record: OwnedDiveRecord): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getOwnedDives().filter((d) => d.id !== record.id);
    const next = [record, ...existing].slice(0, 30);
    localStorage.setItem(OWNED_DIVES_KEY, JSON.stringify(next));
  } catch {}
}

export function findEditTokenForDive(diveId: string): string | null {
  const found = getOwnedDives().find((d) => d.id === diveId);
  return found?.editToken || null;
}

export function attachDialogLightDismissFallback(dialog: HTMLDialogElement | null): void {
  if (!dialog || typeof window === 'undefined') return;
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    let pressedOutside = false;
    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = outside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }
}
