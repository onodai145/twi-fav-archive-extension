import type { Settings } from '../storage/settings';

export type UiRequest =
  | { type: 'getSummary' }
  | { type: 'getSettings' }
  | { type: 'saveSettings'; patch: Partial<Settings> }
  | { type: 'retryFailed' }
  | { type: 'drainNow' }
  | { type: 'getEvents'; limit?: number };

export type UiResponse = { ok: true; data: unknown } | { ok: false; error: string };

const SIMPLE = new Set(['getSummary', 'getSettings', 'retryFailed', 'drainNow']);

/** Runtime check for messages arriving over runtime.onMessage. Anything else is ignored. */
export function isUiRequest(x: unknown): x is UiRequest {
  if (!x || typeof x !== 'object') return false;
  const r = x as { type?: unknown; patch?: unknown; limit?: unknown };
  if (typeof r.type !== 'string') return false;
  if (SIMPLE.has(r.type)) return true;
  if (r.type === 'saveSettings') return !!r.patch && typeof r.patch === 'object';
  if (r.type === 'getEvents') return r.limit === undefined || typeof r.limit === 'number';
  return false;
}
