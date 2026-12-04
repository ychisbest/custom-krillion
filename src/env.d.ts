/// <reference path="../.astro/types.d.ts" />

interface DiveLineage {
  diveId: string;
  parentId: string | null;
  rootId: string;
  gen: number;
  ch: string;
}

interface Window {
  __INITIAL_DIVE__?: Record<string, unknown> | null;
  __INITIAL_DIVE_CODE__?: string | null;
  __LINEAGE__?: DiveLineage | null;
  __ckSendEv?: (name: string, props?: string | Record<string, unknown>) => void;
}
