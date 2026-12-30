import type { SeenPost } from '../archive/types';
import type { KeyValueStore } from '../storage/kv';

interface IndexEntry {
  key: string;
  tabId: number;
  ts: number;
}
export interface PostCacheOptions {
  ttlMs?: number;
  max?: number;
  now?: () => number;
}

const INDEX_KEY = 'postcache:index';

/**
 * Short-lived, per-tab cache of normalized posts (text included) in a KeyValueStore
 * (browser.storage.session in production). All operations are serialized so that
 * concurrent responses cannot corrupt the index.
 */
export class PostCache {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(private store: KeyValueStore, opts: PostCacheOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.max = opts.max ?? 500;
    this.now = opts.now ?? Date.now;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private keyOf(tabId: number, postId: string): string {
    return `postcache:${tabId}:${postId}`;
  }

  private async loadIndex(): Promise<IndexEntry[]> {
    const v = (await this.store.get(INDEX_KEY))[INDEX_KEY];
    return Array.isArray(v) ? (v as IndexEntry[]) : [];
  }

  putMany(tabId: number, posts: SeenPost[]): Promise<void> {
    return this.serial(async () => {
      if (posts.length === 0) return;
      const now = this.now();
      let index = await this.loadIndex();
      const items: Record<string, unknown> = {};
      for (const sp of posts) {
        // A like on a repost names the repost's id, so the original is indexed under both.
        for (const id of sp.repostId ? [sp.post.post_id, sp.repostId] : [sp.post.post_id]) {
          const key = this.keyOf(tabId, id);
          index = index.filter((e) => e.key !== key);
          index.push({ key, tabId, ts: now });
          items[key] = sp;
        }
      }
      const evicted: string[] = [];
      index = index.filter((e) => {
        if (now - e.ts > this.ttlMs) {
          evicted.push(e.key);
          return false;
        }
        return true;
      });
      while (index.length > this.max) evicted.push(index.shift()!.key);
      for (const k of evicted) delete items[k];
      items[INDEX_KEY] = index;
      await this.store.set(items);
      if (evicted.length > 0) await this.store.remove(evicted);
    });
  }

  get(tabId: number, postId: string): Promise<SeenPost | null> {
    return this.serial(async () => {
      const key = this.keyOf(tabId, postId);
      const entry = (await this.loadIndex()).find((e) => e.key === key);
      if (!entry || this.now() - entry.ts > this.ttlMs) return null;
      return ((await this.store.get(key))[key] as SeenPost | undefined) ?? null;
    });
  }

  removeTab(tabId: number): Promise<void> {
    return this.serial(async () => {
      const index = await this.loadIndex();
      const gone = index.filter((e) => e.tabId === tabId).map((e) => e.key);
      if (gone.length === 0) return;
      await this.store.set({ [INDEX_KEY]: index.filter((e) => e.tabId !== tabId) });
      await this.store.remove(gone);
    });
  }
}
