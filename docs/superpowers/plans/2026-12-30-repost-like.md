# Repost Like Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A like on a reposted post archives the original post, not the truncated "RT @…" wrapper.

**Architecture:** The normalizer maps a repost node to the original post's content and records the repost id on `SeenPost.repostId`. The session cache indexes such an entry under both ids. Intake records everything under the original's id and clears any unresolved capture left under the repost id.

**Tech Stack:** TypeScript (strict), Vitest, idb, fake-indexeddb. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-30-repost-like-design.md`

## Global Constraints

- `captures`, `posts`, `media`, `jobs` use the original post's id.
- The `Post` schema (`schema_version: 1`) and `post.json` do not change; the reposter is not recorded.
- A repost whose original cannot be read is never stored or cached.
- No post text, URL or id in diagnostics.
- Commit messages are the subject line only (plus the `Co-Authored-By` trailer); never `--no-verify` / `--no-gpg-sign`.

---

### Task 1: Normalizer maps a repost to its original

**Files:**
- Modify: `extension/src/archive/types.ts` (`SeenPost`)
- Modify: `extension/src/adapters/x/normalizer.ts` (`normalizeTweet`)
- Test: `extension/tests/unit/normalizer.test.ts`

**Interfaces:**
- Produces: `SeenPost.repostId?: string` — the repost's id; `SeenPost.post` is then the original.

- [ ] **Step 1: Write the failing tests** (append to `normalizer.test.ts`)

```ts
const ORIGINAL = '1999999999999999999';
const REPOST = '2000000000000000001';

const original = (over: Record<string, any> = {}) =>
  rawTweet({
    rest_id: ORIGINAL,
    core: { user_results: { result: { rest_id: '900000000000000002', legacy: { screen_name: 'original_user', name: 'Original User' } } } },
    legacy: { full_text: 'full original text', favorited: false, extended_entities: { media: [photoEntity('11', 'A.jpg')] } },
    ...over,
  });
const repost = (result: unknown, legacy: Record<string, unknown> = {}) =>
  rawTweet({ rest_id: REPOST, legacy: { full_text: 'RT @original_user: full…', favorited: false, retweeted_status_result: { result }, ...legacy } });

describe('normalizeTweet: reposts', () => {
  it('returns the original post and remembers the repost id', () => {
    const s = normalizeTweet(repost(original()), AT)!;
    expect(s.repostId).toBe(REPOST);
    expect(s.post).toMatchObject({
      post_id: ORIGINAL,
      post_url: `https://x.com/original_user/status/${ORIGINAL}`,
      author: { username: 'original_user' },
      text: 'full original text',
    });
    expect(s.post.media).toHaveLength(1);
  });

  it('unwraps a visibility wrapper around the original', () => {
    const s = normalizeTweet(repost({ __typename: 'TweetWithVisibilityResults', tweet: original() }), AT)!;
    expect(s.post.post_id).toBe(ORIGINAL);
  });

  it.each([
    ['on the repost', true, false],
    ['on the original', false, true],
  ])('counts as liked when favorited is set %s', (_n, onRepost, onOriginal) => {
    const node = repost(original({ legacy: { full_text: 'x', favorited: onOriginal } }), { favorited: onRepost });
    expect(normalizeTweet(node, AT)!.favorited).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['a tombstone', { __typename: 'TweetTombstone' }],
    ['without text', { rest_id: ORIGINAL }],
  ])('never stores the repost itself when the original is %s', (_n, result) => {
    expect(normalizeTweet(repost(result), AT)).toBeNull();
  });

  it('treats a repost that only names the original as unreadable', () => {
    const node = rawTweet({ rest_id: REPOST, legacy: { full_text: 'RT @x: y', retweeted_status_id_str: ORIGINAL } });
    expect(normalizeTweet(node, AT)).toBeNull();
  });

  it('keeps a post that merely starts with "RT @"', () => {
    const s = normalizeTweet(rawTweet({ legacy: { full_text: 'RT @someone: typed by hand' } }), AT)!;
    expect(s.post.post_id).toBe(REPOST);
    expect(s.repostId).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run extension/tests/unit/normalizer.test.ts`
Expected: FAIL (`repostId` undefined, `post_id` is the repost's).

- [ ] **Step 3: Implement**

In `types.ts`, add to `SeenPost`:

```ts
  /** Set when seen as a repost: `post` is the original, and a like may name the repost's id. */
  repostId?: string;
```

In `normalizer.ts`, add above `normalizeTweet`:

```ts
/**
 * A like on a repost is a like on the original, so a repost maps to the original's content and id.
 * Without a readable original nothing is returned: the repost's own text is only a truncated "RT @…" copy.
 */
function normalizeRepost(node: RawNode, repostId: string, capturedAt: string): SeenPost | null {
  const result: RawNode | undefined = node.legacy?.retweeted_status_result?.result;
  const original: RawNode | undefined = result?.tweet ?? result;
  if (original?.legacy?.full_text === undefined) return null;
  const seen = normalizeTweet(original, capturedAt);
  if (!seen) return null;
  return { ...seen, repostId, favorited: node.legacy?.favorited === true ? true : seen.favorited };
}
```

In `normalizeTweet`, right after `const l: RawNode = node.legacy ?? {};`:

```ts
  if (l.retweeted_status_result !== undefined || nonEmpty(l.retweeted_status_id_str)) {
    return normalizeRepost(node, id, capturedAt);
  }
```

- [ ] **Step 4: Run and see them pass**

Run: `npx vitest run extension/tests/unit/normalizer.test.ts && npm run typecheck`
Expected: PASS, no type errors.

- [ ] **Step 5: Commit**

```bash
git add extension/src/archive/types.ts extension/src/adapters/x/normalizer.ts extension/tests/unit/normalizer.test.ts
git commit -m "Map a repost to its original post"
```

### Task 2: Cache both ids and record under the original

**Files:**
- Modify: `extension/src/cache/post-cache.ts` (`putMany`)
- Modify: `extension/src/intake/intake.ts` (`handleLikeObserved`, `resolveSeen`)
- Test: `extension/tests/unit/post-cache.test.ts`, `intake.test.ts`, `runtime.test.ts`

**Interfaces:**
- Consumes: `SeenPost.repostId?: string` from Task 1.
- Produces: no signature changes. `PostCache.get(tabId, repostId)` returns the original.

- [ ] **Step 1: Write the failing tests**

Append to `post-cache.test.ts` (inside `describe('PostCache')`):

```ts
  it('finds a reposted post by the original id and by the repost id', async () => {
    const { cache } = make();
    await cache.putMany(1, [{ ...seenPost(id(1)), repostId: id(2) }]);
    expect((await cache.get(1, id(1)))?.post.post_id).toBe(id(1));
    expect((await cache.get(1, id(2)))?.post.post_id).toBe(id(1));
  });
```

Append to `intake.test.ts`:

```ts
describe('reposts', () => {
  const REPOST = '2000000000000000009';
  const reposted = (favorited: boolean | null = null): SeenPost => ({ ...seenPost(ID, { media: [media('m1')] }, favorited), repostId: REPOST });
  const cap = (id: string) => captureKey('firefox-default', id);
  const show = (deps: IntakeDeps, seen: SeenPost[]) =>
    handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen });

  it('saves a like on a repost under the original id, once', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [reposted()]);
    expect(await like(REPOST)).toBe('created');
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    expect(await db.get('captures', cap(ID))).toMatchObject({ unresolved: false, post_id: ID });
    expect(await db.get('captures', cap(REPOST))).toBeUndefined();
    expect(await db.get('posts', postKey(REPOST))).toBeUndefined();
    expect(await like(ID)).toBe('already_captured');
    expect(await like(REPOST)).toBe('already_captured');
  });

  it('resolves a repost liked before it was cached', async () => {
    const { db, deps, like } = await setup();
    expect(await like(REPOST)).toBe('unresolved');
    expect(await show(deps, [reposted(true), seenPost(ID, { media: [media('m1')] }, true)])).toBe(1);
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    expect(await db.get('captures', cap(ID))).toMatchObject({ unresolved: false, first_detected_at: '2026-12-29T09:00:30Z' });
    expect(await db.get('captures', cap(REPOST))).toBeUndefined();
    expect(await db.get('posts', postKey(REPOST))).toBeUndefined();
  });

  it('clears the unresolved repost when the like is repeated with the post cached', async () => {
    const { db, cache, like } = await setup();
    await like(REPOST);
    await cache.putMany(1, [reposted()]);
    expect(await like(REPOST)).toBe('resolved');
    expect(await db.get('captures', cap(REPOST))).toBeUndefined();
    expect(await db.get('posts', postKey(REPOST))).toBeUndefined();
  });

  it('only drops the leftover when the original was already saved', async () => {
    const { db, cache, deps, like } = await setup();
    await like(REPOST);
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like(ID);
    const before = await db.getAll('jobs');
    await show(deps, [reposted(true)]);
    expect(await db.getAll('jobs')).toEqual(before);
    expect(await db.get('captures', cap(REPOST))).toBeUndefined();
    expect(await db.get('posts', postKey(REPOST))).toBeUndefined();
  });

  it('drops a repost of a text-only post when those are not saved', async () => {
    const { db, deps, like } = await setup({ saveTextOnly: false });
    await like(REPOST);
    await show(deps, [{ ...seenPost(ID, {}, true), repostId: REPOST }]);
    expect(await db.getAll('captures')).toEqual([]);
    expect(await db.getAll('posts')).toEqual([]);
  });
});
```

Append to `runtime.test.ts` (end to end):

```ts
describe('createApp: reposts', () => {
  it('saves the original when the like names the repost', async () => {
    const { app, deps, sink } = await setup();
    const ORIGINAL = '1999999999999999999';
    const originalNode = rawTweet({ rest_id: ORIGINAL, legacy: { full_text: 'original', favorited: false, extended_entities: { media: [photoEntity('11', 'A.jpg')] } } });
    const repostNode = rawTweet({ legacy: { full_text: 'RT @x: orig…', favorited: false, retweeted_status_result: { result: originalNode } } });
    // The extractor yields the repost and then the nested original.
    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [repostNode, originalNode], seenAt: '2026-12-29T09:00:00Z' });
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls.find((c) => c.kind === 'post')!.path).toBe(`XArchive/posts/${ORIGINAL}/post.json`);
    expect(sink.calls.map((c) => c.kind).sort()).toEqual(['media', 'post']);
  });
});
```

- [ ] **Step 2: Run and see them fail**

Run: `npx vitest run extension/tests/unit/post-cache.test.ts extension/tests/unit/intake.test.ts extension/tests/unit/runtime.test.ts`
Expected: FAIL (cache miss on the repost id).

- [ ] **Step 3: Implement the cache**

In `PostCache.putMany`, replace the loop with:

```ts
      for (const sp of posts) {
        // A like on a repost names the repost's id, so the original is indexed under both.
        for (const id of sp.repostId ? [sp.post.post_id, sp.repostId] : [sp.post.post_id]) {
          const key = this.keyOf(tabId, id);
          index = index.filter((e) => e.key !== key);
          index.push({ key, tabId, ts: now });
          items[key] = sp;
        }
      }
```

- [ ] **Step 4: Implement intake**

In `handleLikeObserved`, replace everything from `const capKey = ...` down to the `posts` lookup (`const alreadySaved = ...`) with:

```ts
  // A like on a repost is a like on the original, so everything is recorded under the original's id.
  const postId = seen?.post.post_id ?? ev.postId;
  const capKey = captureKey(cookie, postId);

  const tx = intakeTx(deps.db);
  // The repost's id may hold an unresolved capture from a like that arrived before the post was cached.
  const leftover = postId === ev.postId ? undefined : await tx.objectStore('captures').get(captureKey(cookie, ev.postId));
  const stale = leftover?.unresolved ? leftover : undefined;
  if (stale) await dropUnresolved(tx, stale);
  const existing = await tx.objectStore('captures').get(capKey);
  if (existing && !existing.unresolved) {
    await tx.done;
    return 'already_captured';
  }
  const postRec = await tx.objectStore('posts').get(postKey(postId));
  const alreadySaved = !!postRec?.post; // saved earlier from another container
```

In the rest of the function, replace `ev.postId` with `postId`, and use:

```ts
    first_detected_at: existing?.first_detected_at ?? stale?.first_detected_at ?? ev.observedAt, unresolved: false,
  });
  await tx.done;
  if (!captured) return 'already_captured';
  reportGaps(deps, seen);
  return existing || stale ? 'resolved' : 'created';
```

In `resolveSeen`, replace the body of the `try` block with:

```ts
    const captures = tx.objectStore('captures');
    const postId = s.post.post_id;
    const found = await captures.get(captureKey(cookie, postId));
    const viaRepost = s.repostId ? await captures.get(captureKey(cookie, s.repostId)) : undefined;
    const own = found?.unresolved ? found : undefined;
    const reposted = viaRepost?.unresolved ? viaRepost : undefined;
    const pending = own ?? reposted;
    if (!pending) {
      await tx.done;
      return false;
    }
    if (reposted) await dropUnresolved(tx, reposted);
    if (found && !own) {
      // The original was already handled: only the leftover repost had to go.
      await tx.done;
      return true;
    }
    if (skippedBySetting(s.post, settings)) {
      if (own) await dropUnresolved(tx, own);
      await tx.done;
      return false;
    }
    const postRec = await tx.objectStore('posts').get(postKey(postId));
    captured = !postRec?.post;
    if (captured) {
      await writePostGraph(tx, { ...s.post, like_observed_at: pending.first_detected_at }, settings, now.toISOString(), now.getTime());
    }
    await captures.put({
      key: captureKey(cookie, postId), cookie_store_id: cookie, post_id: postId, source: 'like_event',
      first_detected_at: pending.first_detected_at, unresolved: false,
    });
    await tx.done;
```

- [ ] **Step 5: Run and see them pass**

Run: `npm test && npm run typecheck && npm run build && npm run verify:manifest`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add extension/src/cache/post-cache.ts extension/src/intake/intake.ts extension/tests/unit
git commit -m "Save a liked repost under the original post"
```

### Task 3: Documents

**Files:**
- Modify: `docs/superpowers/specs/2026-12-30-phase1-like-capture-design.md` (§5 table)
- Modify: `docs/acceptance-phase1.md` (section A)

- [ ] **Step 1:** Add this row to the §5 normalization table, after the 「引用」 row:

```markdown
| リポスト | 元の投稿として扱う（`2026-12-30-repost-like-design.md`） |
```

- [ ] **Step 2:** Add this row after A15 (result cell blank):

```markdown
| A16 | 別の人がリポストした投稿（画像付き、長文ならなおよい）で、リポストとして表示されているものにいいねする | フォルダーが**元の投稿**のIDになる。`post.json` の `post_url`、`author`、`text`（全文）、`media` が元の投稿のもので、`text` が `RT @` で始まらない。保存は1回だけ。元の投稿の場所（`retweeted_status_result`）は未確認なので、`RT @…` が保存された場合は不合格として記録する | |
```

- [ ] **Step 3: Commit**

```bash
git add docs
git commit -m "Document how liked reposts are saved"
```
