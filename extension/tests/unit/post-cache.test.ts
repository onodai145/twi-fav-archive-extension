import { describe, it, expect } from 'vitest';
import { PostCache } from '../../src/cache/post-cache';
import { MemoryStore } from '../helpers/memory-store';
import { seenPost } from '../helpers/builders';

const id = (n: number) => String(2000000000000000000n + BigInt(n));

function make(opts: { ttlMs?: number; max?: number } = {}) {
  const clock = { t: 1_000_000 };
  const store = new MemoryStore();
  const cache = new PostCache(store, { ...opts, now: () => clock.t });
  return { cache, store, clock };
}

describe('PostCache', () => {
  it('finds a reposted post by the original id and by the repost id', async () => {
    const { cache } = make();
    await cache.putMany(1, [{ ...seenPost(id(1)), repostId: id(2) }]);
    expect((await cache.get(1, id(1)))?.post.post_id).toBe(id(1));
    expect((await cache.get(1, id(2)))?.post.post_id).toBe(id(1));
  });
  it('returns a cached post, text included, for the same tab only', async () => {
    const { cache } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    expect((await cache.get(1, id(1)))?.post.text).toBe('sample text');
    expect(await cache.get(2, id(1))).toBeNull();
    expect(await cache.get(1, id(2))).toBeNull();
  });
  it('expires entries after the TTL (5 minutes by default)', async () => {
    const { cache, clock } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    clock.t += 5 * 60_000;
    expect(await cache.get(1, id(1))).not.toBeNull();
    clock.t += 1;
    expect(await cache.get(1, id(1))).toBeNull();
  });
  it('refreshes the time when a post is seen again', async () => {
    const { cache, clock } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    clock.t += 4 * 60_000;
    await cache.putMany(1, [seenPost(id(1))]);
    clock.t += 4 * 60_000;
    expect(await cache.get(1, id(1))).not.toBeNull();
  });
  it('evicts the oldest entries beyond the cap and removes their data', async () => {
    const { cache, store, clock } = make({ max: 3 });
    for (let i = 1; i <= 4; i++) {
      await cache.putMany(1, [seenPost(id(i))]);
      clock.t += 10;
    }
    expect(await cache.get(1, id(1))).toBeNull();
    expect(await cache.get(1, id(4))).not.toBeNull();
    expect(store.keys().filter((k) => k.startsWith('postcache:1:'))).toHaveLength(3);
  });
  it('removes every entry of a closed tab and leaves other tabs alone', async () => {
    const { cache } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    await cache.putMany(2, [seenPost(id(1))]);
    await cache.removeTab(1);
    expect(await cache.get(1, id(1))).toBeNull();
    expect(await cache.get(2, id(1))).not.toBeNull();
  });
  it('keeps every post when several responses arrive at once (serialized writes)', async () => {
    const { cache } = make();
    await Promise.all(Array.from({ length: 20 }, (_, i) => cache.putMany(1, [seenPost(id(i))])));
    for (let i = 0; i < 20; i++) expect(await cache.get(1, id(i))).not.toBeNull();
  });
});
