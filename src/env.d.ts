/// <reference path="../.astro/types.d.ts" />

interface DiveLineage {
  diveId: string;
  parentId: string | null;
  rootId: string;
  gen: number;
  ch: string;
}

interface PufferInitialMeta {
  ok?: boolean;
  exists?: boolean;
  code: string;
  title?: string;
  hostName?: string;
  phase?: string;
  humanCount?: number;
  botCount?: number;
  maxPlayers?: number;
  gameStyle?: 'classic' | 'blitz';
  isPublicMatch?: boolean;
  isMatchmade?: boolean;
  promptCount?: number;
  customDiveCode?: string | null;
}

interface Window {
  __INITIAL_DIVE__?: Record<string, unknown> | null;
  __INITIAL_DIVE_CODE__?: string | null;
  __LINEAGE__?: DiveLineage | null;
  __INITIAL_PUFFER_CODE__?: string | null;
  __INITIAL_PUFFER_META__?: PufferInitialMeta | null;
  __ckSendEv?: (name: string, props?: string | Record<string, unknown>) => void;
}
