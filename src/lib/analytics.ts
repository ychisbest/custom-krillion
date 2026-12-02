import type { AnalyticsPrimitive } from './analyticsCore.ts';

export type AnalyticsProps =
  | string
  | Record<string, AnalyticsPrimitive | null | undefined>;

export function trackEvent(event: string, props?: AnalyticsProps): void {
  if (typeof window === 'undefined') return;
  try {
    window.__ckSendEv?.(event, props);
  } catch {
    // Telemetry must never interrupt player or creator workflows
  }
}
