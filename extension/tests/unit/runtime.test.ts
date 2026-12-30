import { describe, it, expect } from 'vitest';
import { ALARM_NAME, createApp, lazy, type AlarmsLike, type AppDeps } from '../../src/app/runtime';
import { isUiRequest } from '../../src/app/messages';
import { newJob } from '../../src/storage/db';
import { DEFAULT_SETTINGS } from '../../src/storage/settings';
import { photoEntity, rawTweet } from '../helpers/builders';
import { FakeFilter } from '../helpers/fake-filter';
import { FakeSink } from '../helpers/fake-sink';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';

function fakeAlarms() {
  const calls: string[] = [];
  const existing = new Set<string>();
  const alarms: AlarmsLike = {
    create: (name, info) => { calls.push(`create:${name}:${info.periodInMinutes}`); existing.add(name); },
    clear: async (name) => { calls.push(`clear:${name}`); return existing.delete(name); },
    get: async (name) => (existing.has(name) ? { name } : undefined),
  };
  return { alarms, calls, existing };
}

async function setup(onWorkQueued: AppDeps['onWorkQueued'] = () => undefined) {
  const db = await testDb();
  const sink = new FakeSink();
  const session = new MemoryStore();
  const local = new MemoryStore();
  const clock = { t: Date.parse('2026-12-29T09:00:00Z') };
  const app = createApp({ db, session, local, sink, now: () => new Date(clock.t), onWorkQueued });
  const filters: FakeFilter[] = [];
  const deps = app.detectorDeps(() => { const f = new FakeFilter(); filters.push(f); return f; });
  return { db, sink, app, deps, filters, clock };
}

describe('createApp: end to end through the detector callbacks', () => {
  it('turns a timeline response followed by a like into saved files', async () => {
    const { app, deps, sink } = await setup();
    const node = rawTweet({ legacy: { full_text: 'hello', favorited: false, extended_entities: { media: [photoEntity('11', 'A.jpg')] } } });
    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [node], seenAt: '2026-12-29T09:00:00Z' });
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls.map((c) => c.kind).sort()).toEqual(['media', 'post']);
    expect(sink.calls.find((c) => c.kind === 'post')!.path).toBe(`XArchive/posts/${ID}/post.json`);
  });

  it('records an unresolved post when the like arrives without a cached post', async () => {
    const { app, deps, sink } = await setup();
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls).toEqual([]);
    const res = await app.handleUiRequest({ type: 'getSummary' });
    expect(res).toMatchObject({ ok: true, data: { unresolved: 1 } });
  });

  it('forgets a tab\'s cached posts when the tab closes', async () => {
    const { app, deps, sink } = await setup();
    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [rawTweet({ legacy: { favorited: false } })], seenAt: '2026-12-29T09:00:00Z' });
    await app.onTabRemoved(3);
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls).toEqual([]);
  });

  it('records diagnostics sent by the detector', async () => {
    const { app, deps } = await setup();
    deps.onDiagnostic({ kind: 'parse_fail', op: 'FavoriteTweet' });
    await new Promise((r) => setTimeout(r, 20));
    const res = await app.handleUiRequest({ type: 'getEvents' });
    expect(res).toMatchObject({ ok: true });
    expect((res as { ok: true; data: { kind: string }[] }).data[0]!.kind).toBe('parse_fail');
  });
});

describe('createApp: missing data diagnostics', () => {
  it('counts what could not be read from a captured post, without writing it to post.json', async () => {
    const { app, deps, sink } = await setup();
    const node = rawTweet({ core: undefined, legacy: { full_text: 'see https://t.co/AbC123', favorited: false, entities: {} } });
    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [node], seenAt: '2026-12-29T09:00:00Z' });
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    await new Promise((r) => setTimeout(r, 20));
    expect(await app.handleUiRequest({ type: 'getSummary' })).toMatchObject({
      ok: true, data: { counters: { 'diag:missing_links': 1, 'diag:missing_author': 1 } },
    });
    const events = (await app.handleUiRequest({ type: 'getEvents' })) as { data: { op: unknown; detail: unknown }[] };
    expect(events.data.map((e) => [e.op, e.detail])).toEqual([[null, null], [null, null]]);
    const postJson = JSON.stringify(sink.calls.find((c) => c.kind === 'post')!.payload);
    expect(postJson).toContain('https://t.co/AbC123');
    expect(postJson).not.toMatch(/gaps|missing_/);
  });
});

describe('createApp: UI requests', () => {
  it('reads and saves settings, validating through normalizeSettings', async () => {
    const { app } = await setup();
    expect(await app.handleUiRequest({ type: 'getSettings' })).toEqual({ ok: true, data: DEFAULT_SETTINGS });
    const res = await app.handleUiRequest({ type: 'saveSettings', patch: { autoSave: false, baseFolder: '../evil' } });
    expect(res).toEqual({ ok: true, data: { ...DEFAULT_SETTINGS, autoSave: false } });
  });
  it('retries failed jobs and reports how many', async () => {
    const { app } = await setup();
    expect(await app.handleUiRequest({ type: 'retryFailed' })).toEqual({ ok: true, data: { requeued: 0 } });
  });
  it('exposes the detector consumers without needing a filter factory', async () => {
    const { app, sink } = await setup();
    const c = app.consumers();
    await c.onLikeObserved({ postId: ID, tabId: 1, cookieStoreId: null, requestId: 'r', observedAt: '2026-12-29T09:00:05Z' });
    expect(sink.calls).toEqual([]);
    expect(typeof c.onDiagnostic).toBe('function');
    expect(typeof c.onPostsSeen).toBe('function');
  });
  it('rejects malformed requests', () => {
    expect(isUiRequest({ type: 'getSummary' })).toBe(true);
    expect(isUiRequest({ type: 'saveSettings', patch: { autoSave: false } })).toBe(true);
    expect(isUiRequest({ type: 'nope' })).toBe(false);
    expect(isUiRequest({ type: 'saveSettings' })).toBe(false);
    expect(isUiRequest(null)).toBe(false);
    expect(isUiRequest('getSummary')).toBe(false);
  });
});

describe('createApp: alarm', () => {
  it('runs the alarm only while there is pending work', async () => {
    const { app, deps, clock } = await setup();
    const { alarms, calls } = fakeAlarms();
    await app.syncAlarm(alarms);
    expect(calls).toEqual([`clear:${ALARM_NAME}`]);

    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r', observedAt: new Date(clock.t).toISOString() });
    // unresolved posts create no jobs, so there is still nothing to run
    await app.syncAlarm(alarms);
    expect(calls.at(-1)).toBe(`clear:${ALARM_NAME}`);

    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [rawTweet({ legacy: { favorited: true } })], seenAt: new Date(clock.t).toISOString() });
    await app.syncAlarm(alarms);
    expect(calls.at(-1)).toBe(`create:${ALARM_NAME}:1`);
  });
});

describe('createApp: alarm ordering', () => {
  const queueWork = (db: Awaited<ReturnType<typeof testDb>>) => db.put('jobs', newJob(`post:${ID}`, 'post', ID, null, 0));

  it('does not let a stale sync clear the alarm that newer work needs', async () => {
    const { app, db } = await setup();
    const { alarms, existing } = fakeAlarms();
    existing.add(ALARM_NAME);
    let releaseClear!: () => void;
    const clearing = new Promise<void>((r) => { releaseClear = r; });
    let clearStarted!: () => void;
    const started = new Promise<void>((r) => { clearStarted = r; });
    alarms.clear = async (name) => { clearStarted(); await clearing; return existing.delete(name); };

    const stale = app.syncAlarm(alarms); // sees no work, starts clearing
    await started;
    await queueWork(db);
    const fresh = app.syncAlarm(alarms);
    await new Promise((r) => setTimeout(r, 20));
    releaseClear();
    await Promise.all([stale, fresh]);
    expect(existing.has(ALARM_NAME)).toBe(true);
  });

  it('keeps working after one sync failed', async () => {
    const { app, db } = await setup();
    const { alarms, existing } = fakeAlarms();
    await expect(app.syncAlarm({ ...alarms, clear: () => Promise.reject(new Error('boom')) })).rejects.toThrow('boom');
    await queueWork(db);
    await app.syncAlarm(alarms);
    expect(existing.has(ALARM_NAME)).toBe(true);
  });

  it.each(['onStartup', 'onAlarm', 'onDownloadChanged'] as const)('%s syncs the alarm even when the drain fails', async (trigger) => {
    const { app, db } = await setup();
    const { alarms, existing } = fakeAlarms();
    await queueWork(db);
    app.worker.drain = () => Promise.reject(new Error('drain failed'));
    await expect(app.runWork(alarms, () => app[trigger]())).rejects.toThrow('drain failed');
    expect(existing.has(ALARM_NAME)).toBe(true);
  });
});

describe('createApp: retry alarm when a download fails to start', () => {
  const setupWired = async () => {
    const fake = fakeAlarms();
    const ctx: Awaited<ReturnType<typeof setup>> = await setup(() => ctx.app.syncAlarm(fake.alarms));
    return { ...ctx, ...fake };
  };
  const like = { postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r', observedAt: '2026-12-29T09:00:05Z' };
  const seen = (favorited: boolean) => ({
    tabId: 3, cookieStoreId: 'c1', nodes: [rawTweet({ legacy: { favorited } })], seenAt: '2026-12-29T09:00:00Z',
  });

  it('arms the alarm after a timeline response resolves an earlier like', async () => {
    const { app, deps, db, sink, existing } = await setupWired();
    await deps.onLikeObserved(like);
    expect(existing.has(ALARM_NAME)).toBe(false);
    sink.failNext = new Error('download rejected');
    await deps.onPostsSeen(seen(true));
    await app.worker.drain();
    expect(await db.countFromIndex('jobs', 'by-state', 'retry_wait')).toBe(1);
    expect(existing.has(ALARM_NAME)).toBe(true);
  });

  it('arms the alarm after a like on a cached post', async () => {
    const { app, deps, db, sink, existing } = await setupWired();
    await deps.onPostsSeen(seen(false));
    sink.failNext = new Error('download rejected');
    await deps.onLikeObserved(like);
    await app.worker.drain();
    expect(await db.countFromIndex('jobs', 'by-state', 'retry_wait')).toBe(1);
    expect(existing.has(ALARM_NAME)).toBe(true);
  });

  it('does not recreate an existing alarm, which would restart its countdown', async () => {
    const { app, deps } = await setup();
    const { alarms, calls } = fakeAlarms();
    await deps.onPostsSeen(seen(false));
    await deps.onLikeObserved(like);
    await app.syncAlarm(alarms);
    await app.syncAlarm(alarms);
    expect(calls).toEqual([`create:${ALARM_NAME}:1`]);
  });
});

describe('lazy', () => {
  it('does not cache a failure, and caches the first success', async () => {
    let runs = 0;
    const get = lazy(async () => {
      runs += 1;
      if (runs === 1) throw new Error('open failed');
      return runs;
    });
    await expect(get()).rejects.toThrow('open failed');
    expect(await get()).toBe(2);
    expect(await get()).toBe(2);
  });

  it('shares one in-flight call between concurrent callers', async () => {
    let runs = 0;
    const get = lazy(async () => ++runs);
    expect(await Promise.all([get(), get()])).toEqual([1, 1]);
  });
});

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
