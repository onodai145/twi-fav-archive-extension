import type { ArchiveSink, SaveStatus } from '../../src/archive/sink';

export interface SinkCall {
  kind: 'post' | 'media' | 'result';
  path: string;
  handle: number;
  url?: string;
  payload?: unknown;
}

export class FakeSink implements ArchiveSink {
  calls: SinkCall[] = [];
  statuses = new Map<number, SaveStatus>();
  released: number[] = [];
  failNext: Error | null = null;
  private next = 1;

  private start(kind: SinkCall['kind'], path: string, extra: Partial<SinkCall>): number {
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    const handle = this.next++;
    this.calls.push({ kind, path, handle, ...extra });
    return handle;
  }
  async savePost(path: string, post: unknown): Promise<number> { return this.start('post', path, { payload: post }); }
  async saveResult(path: string, snapshot: unknown): Promise<number> { return this.start('result', path, { payload: snapshot }); }
  async saveMedia(path: string, url: string): Promise<number> { return this.start('media', path, { url }); }
  async status(handle: number): Promise<SaveStatus> { return this.statuses.get(handle) ?? { state: 'in_progress' }; }
  release(handle: number): void { this.released.push(handle); }

  complete(handle: number, filename: string): void { this.statuses.set(handle, { state: 'complete', filename, size: 1 }); }
  interrupt(handle: number, error: string | null, filename?: string): void {
    this.statuses.set(handle, { state: 'interrupted', error, ...(filename === undefined ? {} : { filename }) });
  }
  /** Handle of the nth call of a kind (default: the last one). */
  handleOf(kind: SinkCall['kind'], nth = -1): number {
    const list = this.calls.filter((c) => c.kind === kind);
    return list.at(nth)!.handle;
  }
}
