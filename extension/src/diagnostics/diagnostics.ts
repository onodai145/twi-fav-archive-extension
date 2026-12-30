import type { ArchiveDb, EventRecord } from '../storage/db';
import type { DiagnosticEvent, DiagnosticKind } from './types';

const DETAIL_MAX = 120;
// Expected on nearly every request: as events they would push everything else out of the ring buffer.
const COUNTER_ONLY: ReadonlySet<DiagnosticKind> = new Set(['sw_retry']);

/** Counters plus a bounded ring buffer of events. Holds no post text, URLs or tokens. */
export class Diagnostics {
  constructor(private db: ArchiveDb, private now: () => Date, private maxEvents = 500) {}

  async record(d: DiagnosticEvent): Promise<void> {
    const tx = this.db.transaction(['counters', 'events'], 'readwrite');
    const key = `diag:${d.kind}`;
    const counters = tx.objectStore('counters');
    const cur = await counters.get(key);
    await counters.put({ key, value: (cur?.value ?? 0) + 1 });

    if (COUNTER_ONLY.has(d.kind)) {
      await tx.done;
      return;
    }

    const events = tx.objectStore('events');
    await events.add({
      at: this.now().toISOString(),
      kind: d.kind,
      op: d.op ?? null,
      detail: d.detail ? d.detail.slice(0, DETAIL_MAX) : null,
    });
    let excess = (await events.count()) - this.maxEvents;
    let cursor = excess > 0 ? await events.openCursor() : null;
    while (cursor && excess > 0) {
      await cursor.delete();
      excess -= 1;
      cursor = await cursor.continue();
    }
    await tx.done;
  }

  async counters(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const c of await this.db.getAll('counters')) out[c.key] = c.value;
    return out;
  }

  /** Newest first. */
  async recent(limit = 50): Promise<EventRecord[]> {
    const out: EventRecord[] = [];
    let cursor = await this.db.transaction('events').store.openCursor(null, 'prev');
    while (cursor && out.length < limit) {
      out.push(cursor.value);
      cursor = await cursor.continue();
    }
    return out;
  }
}
