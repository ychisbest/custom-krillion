/// <reference path="../.astro/types.d.ts" />

interface Window {
  __INITIAL_DIVE__?: Record<string, unknown> | null;
  __INITIAL_DIVE_CODE__?: string | null;
  __ckSendEv?: (name: string, props?: string | Record<string, unknown>) => void;
}
