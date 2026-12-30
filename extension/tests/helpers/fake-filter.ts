import type { StreamFilter } from '../../src/adapters/x/response-tap';

export class FakeFilter implements StreamFilter {
  ondata: StreamFilter['ondata'] = null;
  onstop: StreamFilter['onstop'] = null;
  onerror: StreamFilter['onerror'] = null;
  error = '';
  writes: string[] = [];
  closed = false;
  disconnected = false;
  throwOnWrite = false;

  write(d: ArrayBuffer): void {
    if (this.throwOnWrite) throw new Error('boom');
    this.writes.push(new TextDecoder().decode(d));
  }
  close(): void { this.closed = true; }
  disconnect(): void { this.disconnected = true; }
  feed(text: string): void { this.ondata!({ data: new TextEncoder().encode(text).buffer as ArrayBuffer }); }
  stop(): void { this.onstop!(); }
  fail(msg: string): void { this.error = msg; this.onerror!(); }
}
