import type { KeyValueStore } from '../../src/storage/kv';

/** In-memory KeyValueStore. structuredClone mimics the serialization of browser.storage. */
export class MemoryStore implements KeyValueStore {
  private m = new Map<string, unknown>();

  async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
    const list = keys === null ? [...this.m.keys()] : Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const k of list) if (this.m.has(k)) out[k] = structuredClone(this.m.get(k));
    return out;
  }
  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) this.m.set(k, structuredClone(v));
  }
  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.m.delete(k);
  }
  keys(): string[] {
    return [...this.m.keys()];
  }
}
