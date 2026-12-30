import { describe, it, expect } from 'vitest';
import { ALARM_NAME, createApp, type AlarmsLike } from '../../src/app/runtime';
import { isUiRequest } from '../../src/app/messages';
import { DEFAULT_SETTINGS } from '../../src/storage/settings';
import { photoEntity, rawTweet } from '../helpers/builders';
import { FakeFilter } from '../helpers/fake-filter';
import { FakeSink } from '../helpers/fake-sink';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';

async function setup() {
  const db = await testDb();
  const sink = new FakeSink();
  const session = new MemoryStore();
  const local = new MemoryStore();
  const clock = { t: Date.parse('2026-12-29T09:00:00Z') };
  const app = createApp({ db, session, local, sink, now: () => new Date(clock.t) });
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
    deps.onDiagnostic({ kind: 'sw_retry', op: 'FavoriteTweet' });
    await new Promise((r) => setTimeout(r, 20));
    const res = await app.handleUiRequest({ type: 'getEvents' });
    expect(res).toMatchObject({ ok: true });
    expect((res as { ok: true; data: { kind: string }[] }).data[0]!.kind).toBe('sw_retry');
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
  const fakeAlarms = () => {
    const calls: string[] = [];
    const alarms: AlarmsLike = {
      create: (name, info) => { calls.push(`create:${name}:${info.periodInMinutes}`); },
      clear: async (name) => { calls.push(`clear:${name}`); return true; },
    };
    return { alarms, calls };
  };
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
