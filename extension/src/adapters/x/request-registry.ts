interface Entry {
  attempt: number;
  status: number | null;
  emitted: boolean;
}

/** Tracks per-requestId state across Service Worker re-dispatches. Bounded; oldest entries are dropped. */
export class RequestRegistry {
  private entries = new Map<string, Entry>();

  constructor(private max = 2000) {}

  begin(id: string): number {
    const e = this.entries.get(id) ?? { attempt: 0, status: null, emitted: false };
    e.attempt += 1;
    this.entries.delete(id);
    this.entries.set(id, e);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
    return e.attempt;
  }

  setStatus(id: string, status: number): void {
    const e = this.entries.get(id);
    if (e) e.status = status;
  }

  status(id: string): number | null {
    return this.entries.get(id)?.status ?? null;
  }

  /** True only the first time for a requestId; guards against a double LikeObserved. */
  claimEmit(id: string): boolean {
    const e = this.entries.get(id);
    if (!e || e.emitted) return false;
    e.emitted = true;
    return true;
  }
}
