import { describe, it, expect } from 'vitest';
import { PostCache } from '../../src/cache/post-cache';
import { handleLikeObserved, handlePostsSeen, type IntakeDeps } from '../../src/intake/intake';
import type { DiagnosticEvent } from '../../src/diagnostics/types';
import { captureKey, postKey } from '../../src/storage/db';
import { DEFAULT_SETTINGS, type Settings } from '../../src/storage/settings';
import type { PostMedia, SeenPost } from '../../src/archive/types';
import { seenPost } from '../helpers/builders';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';
const media = (id: string, over: Partial<PostMedia> = {}): PostMedia => ({
  media_id: id, position: 1, type: 'photo', source_url: `https://pbs.twimg.com/media/${id}?format=jpg&name=orig`,
  local_path: null, mime_type: 'image/jpeg', status: 'queued', error_code: null, ...over,
});

async function setup(settings: Partial<Settings> = {}) {
  const db = await testDb();
  const cache = new PostCache(new MemoryStore());
  const diags: DiagnosticEvent[] = [];
  const deps: IntakeDeps = {
    onDiagnostic: (d) => { diags.push(d); },
    db, cache, getSettings: async () => ({ ...DEFAULT_SETTINGS, ...settings }), now: () => new Date('2026-12-29T09:01:00Z'),
  };
  const like = (postId = ID, cookieStoreId: string | null = 'firefox-default') =>
    handleLikeObserved(deps, { postId, tabId: 1, cookieStoreId, requestId: 'r', observedAt: '2026-12-29T09:00:30Z' });
  return { db, cache, deps, like, diags };
}
const jobIds = async (db: Awaited<ReturnType<typeof testDb>>) => (await db.getAll('jobs')).map((j) => j.id).sort();

describe('handleLikeObserved', () => {
  it('does nothing when auto-save is off', async () => {
    const { db, cache, like } = await setup({ autoSave: false });
    await cache.putMany(1, [seenPost(ID)]);
    expect(await like()).toBe('disabled');
    expect(await db.getAll('captures')).toEqual([]);
  });

  it('creates the post, media and jobs when the post is cached', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1'), media('m2', { position: 2, status: 'unsupported', error_code: 'no_mp4_variant', source_url: null })] })]);
    expect(await like()).toBe('created');

    const post = await db.get('posts', postKey(ID));
    expect(post).toMatchObject({ status: 'in_progress', result_seq: 0, last_result: null });
    expect(post!.post!.like_observed_at).toBe('2026-12-29T09:00:30Z');
    expect((await db.getAll('media')).map((m) => [m.media_id, m.status]).sort()).toEqual([['m1', 'queued'], ['m2', 'unsupported']]);
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    expect(await db.get('captures', captureKey('firefox-default', ID))).toMatchObject({
      unresolved: false, first_detected_at: '2026-12-29T09:00:30Z', source: 'like_event',
    });
  });

  it('records an unresolved post (id only, no jobs) on a cache miss', async () => {
    const { db, like } = await setup();
    expect(await like()).toBe('unresolved');
    expect(await db.get('posts', postKey(ID))).toMatchObject({ post: null, status: 'unresolved' });
    expect(await db.getAll('jobs')).toEqual([]);
    expect((await db.get('captures', captureKey('firefox-default', ID)))!.unresolved).toBe(true);
  });

  it('does not duplicate anything on a re-like', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like();
    const before = await db.getAll('jobs');
    expect(await like()).toBe('already_captured');
    expect(await db.getAll('jobs')).toEqual(before);
  });

  it('resolves an unresolved post when it is liked again and now cached', async () => {
    const { db, cache, like } = await setup();
    await like();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    expect(await like()).toBe('resolved');
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    expect(await db.get('captures', captureKey('firefox-default', ID))).toMatchObject({ unresolved: false });
  });

  it('keeps a still-unresolved post unresolved when the cache still misses', async () => {
    const { db, like } = await setup();
    await like();
    expect(await like()).toBe('unresolved');
    expect(await db.getAll('captures')).toHaveLength(1);
  });

  it('adds only a capture row when another container likes an already saved post', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like(ID, 'firefox-default');
    const job = (await db.getAll('jobs')).find((j) => j.kind === 'post')!;
    await db.put('jobs', { ...job, state: 'completed' });
    expect(await like(ID, 'firefox-container-1')).toBe('already_captured');
    expect(await db.getAll('captures')).toHaveLength(2);
    expect((await db.get('jobs', job.id))!.state).toBe('completed');
  });

  it('marks media excluded by settings as unsupported and creates no job for them', async () => {
    const { db, cache, like } = await setup({ saveImages: false });
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like();
    expect((await db.getAll('media'))[0]).toMatchObject({ status: 'unsupported', error_code: 'excluded_by_setting' });
    expect(await jobIds(db)).toEqual([`post:${ID}`]);
  });

  it('skips text-only posts when that setting is off', async () => {
    const { db, cache, like } = await setup({ saveTextOnly: false });
    await cache.putMany(1, [seenPost(ID)]);
    expect(await like()).toBe('skipped_by_setting');
    expect(await db.getAll('captures')).toEqual([]);
    expect(await db.getAll('jobs')).toEqual([]);
  });

  it('treats a missing cookieStoreId as "default"', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID)]);
    await like(ID, null);
    expect(await db.get('captures', captureKey('default', ID))).toBeTruthy();
  });
});

describe('handlePostsSeen', () => {
  it('caches the seen posts', async () => {
    const { cache, deps } = await setup();
    await handlePostsSeen(deps, { tabId: 7, cookieStoreId: null, seen: [seenPost(ID)] });
    expect(await cache.get(7, ID)).not.toBeNull();
  });

  it('auto-resolves an unresolved post that is now seen as already liked', async () => {
    const { db, deps, like } = await setup();
    await like();
    const n = await handlePostsSeen(deps, {
      tabId: 1, cookieStoreId: 'firefox-default', seen: [seenPost(ID, { media: [media('m1')] }, true)],
    });
    expect(n).toBe(1);
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    const post = await db.get('posts', postKey(ID));
    expect(post!.post!.like_observed_at).toBe('2026-12-29T09:00:30Z'); // the original observation time
    expect((await db.get('captures', captureKey('firefox-default', ID)))!.unresolved).toBe(false);
  });

  it('never saves a post just because it was displayed', async () => {
    const { db, deps } = await setup();
    await handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen: [seenPost(ID, {}, true), seenPost('2000000000000000002', {}, false)] });
    expect(await db.getAll('captures')).toEqual([]);
    expect(await db.getAll('jobs')).toEqual([]);
  });

  it('does not resolve when the viewer had not liked the post', async () => {
    const { db, deps, like } = await setup();
    await like();
    expect(await handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen: [seenPost(ID, {}, false)] })).toBe(0);
    expect(await db.getAll('jobs')).toEqual([]);
  });

  it('does nothing extra when auto-save is off', async () => {
    const { deps } = await setup({ autoSave: false });
    expect(await handlePostsSeen(deps, { tabId: 1, cookieStoreId: null, seen: [seenPost(ID, {}, true)] })).toBe(0);
  });
});

describe('handlePostsSeen: one bad post', () => {
  const OTHER = '2000000000000000002';
  // Fails in the middle of the transaction, after the post record was written: the media id cannot become a key.
  const bad = () => seenPost(ID, { media: [media('m1', { media_id: Object.create(null) as string })] }, true);
  const good = () => seenPost(OTHER, {}, true);

  it.each([
    ['first', () => [bad(), good()]],
    ['last', () => [good(), bad()]],
  ])('keeps and counts the others when the bad one comes %s', async (_n, seen) => {
    const { db, deps, like, diags } = await setup();
    await like(ID);
    await like(OTHER);
    deps.cache.putMany = async () => undefined; // storage would normalize the bad value
    expect(await handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen: seen() })).toBe(1);
    expect(await jobIds(db)).toEqual([`post:${OTHER}`]);
    expect((await db.get('captures', captureKey('firefox-default', OTHER)))!.unresolved).toBe(false);
    // The bad post is rolled back as a whole, and the failure is not silent.
    expect((await db.get('captures', captureKey('firefox-default', ID)))!.unresolved).toBe(true);
    expect(await db.get('posts', postKey(ID))).toMatchObject({ post: null, status: 'unresolved' });
    expect(diags).toEqual([{ kind: 'listener_error' }]);
  });
});

describe('missing data diagnostics', () => {
  const gappy = (favorited: boolean | null = null): SeenPost => ({ ...seenPost(ID, {}, favorited), gaps: ['missing_links', 'missing_author'] });
  const BOTH = [{ kind: 'missing_links' }, { kind: 'missing_author' }];
  const show = (deps: IntakeDeps, favorited: boolean) =>
    handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen: [gappy(favorited)] });

  it('reports the gaps of a liked post once, with codes only, and keeps them out of the record', async () => {
    const { db, cache, like, diags } = await setup();
    await cache.putMany(1, [gappy()]);
    await like();
    expect(diags).toEqual(BOTH);
    await like();
    await like(ID, 'firefox-container-1');
    expect(diags).toEqual(BOTH);
    expect(JSON.stringify(await db.getAll('posts'))).not.toMatch(/gaps|missing_/);
  });
  it('reports them when an unresolved post is resolved by being seen again', async () => {
    const { deps, like, diags } = await setup();
    await like();
    expect(diags).toEqual([]);
    expect(await show(deps, true)).toBe(1);
    expect(diags).toEqual(BOTH);
  });
  it('reports nothing for posts that are only displayed or skipped', async () => {
    const { deps, like, diags } = await setup({ saveTextOnly: false });
    await show(deps, true);
    await show(deps, false);
    expect(await like()).toBe('skipped_by_setting');
    expect(diags).toEqual([]);
  });
  it.each([
    ['throws', () => { throw new Error('boom'); }],
    ['rejects', () => Promise.reject(new Error('boom'))],
  ])('captures the post even when the sink %s', async (_n, onDiagnostic) => {
    const { db, cache, deps, like } = await setup();
    deps.onDiagnostic = onDiagnostic;
    await cache.putMany(1, [gappy()]);
    expect(await like()).toBe('created');
    expect(await jobIds(db)).toEqual([`post:${ID}`]);
  });
});
