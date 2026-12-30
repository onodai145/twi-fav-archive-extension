/** The parts of Firefox's webRequest.StreamFilter that we use. */
export interface StreamFilter {
  ondata: ((e: { data: ArrayBuffer }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  write(data: ArrayBuffer): void;
  close(): void;
  disconnect(): void;
  error: string;
}

export interface TapOptions {
  maxBytes: number;
  onComplete(text: string | null, meta: { bytes: number; overflow: boolean }): void;
  onFilterError(stage: 'write' | 'onerror', message: string): void;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 120);

/**
 * Passes every chunk to the page first, then keeps a copy for analysis.
 * Never alters the response. A failing filter (e.g. Service Worker fallback) is reported, not thrown.
 */
export function attachResponseTap(filter: StreamFilter, opts: TapOptions): void {
  const decoder = new TextDecoder('utf-8');
  let text = '';
  let bytes = 0;
  let overflow = false;
  let broken = false;

  filter.ondata = (ev) => {
    if (broken) return;
    try {
      filter.write(ev.data);
    } catch (e) {
      broken = true;
      try { filter.disconnect(); } catch { /* already gone */ }
      opts.onFilterError('write', messageOf(e));
      return;
    }
    bytes += ev.data.byteLength;
    if (overflow) return;
    if (bytes > opts.maxBytes) {
      overflow = true;
      text = '';
      return;
    }
    try {
      text += decoder.decode(ev.data, { stream: true });
    } catch {
      overflow = true;
      text = '';
    }
  };

  filter.onstop = () => {
    if (broken) return;
    try { filter.close(); } catch { /* already closed */ }
    if (overflow) {
      opts.onComplete(null, { bytes, overflow: true });
      return;
    }
    try { text += decoder.decode(); } catch { /* ignore trailing partial sequence */ }
    opts.onComplete(text, { bytes, overflow: false });
  };

  filter.onerror = () => {
    broken = true;
    try { filter.disconnect(); } catch { /* already gone */ }
    opts.onFilterError('onerror', filter.error);
  };
}
