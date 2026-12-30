import { describe, it, expect } from 'vitest';
import type { PostMedia } from '../../src/archive/types';
import { PostCache } from '../../src/cache/post-cache';
import { handleLikeObserved, type IntakeDeps } from '../../src/intake/intake';
import { createWorker } from '../../src/jobs/worker';
import { mediaKey, newJob, postKey, jobIds } from '../../src/storage/db';
import { DEFAULT_SETTINGS, type Settings } from '../../src/storage/settings';
import { seenPost } from '../helpers/builders';
import { FakeSink } from '../helpers/fake-sink';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';
const DIR = `XArchive/posts/${ID}`;
const photo = (id: string, position = 1): PostMedia => ({
  media_id: id, position, type: 'photo', source_url: `https://pbs.twimg.com/media/${id}?format=jpg&name=orig`,
  local_path: null, mime_type: 'image/jpeg', status: 'queued', error_code: null,
});

async function setup(settings: Partial<Settings> = {}) {
  const db = await testDb();
  const cache = new PostCache(new MemoryStore());
  const sink = new FakeSink();
  const clock = { t: 1_000_000 };
  const full = { ...DEFAULT_SETTINGS, ...settings };
  const getSettings = async () => full;
  const intake: IntakeDeps = { db, cache, getSettings, now: () => new Date(clock.t), onDiagnostic: () => undefined };
  const worker = createWorker({ db, sink, getSettings, now: () => clock.t });
  const like = async (media: PostMedia[] = [photo('m1')], postId = ID) => {
    await cache.putMany(1, [seenPost(postId, { media })]);
    return handleLikeObserved(intake, { postId, tabId: 1, cookieStoreId: 'c', requestId: 'r', observedAt: '2026-12-29T09:00:30Z' });
  };
  const job = (id: string) => db.get('jobs', id);
  return { db, sink, clock, worker, like, job, getSettings };
}
const summary = (sink: FakeSink) => sink.calls.map((c) => `${c.kind}:${c.path}`).sort();

describe('drain: happy path', () => {
  it('saves the post and media, then writes one result snapshot, and is idempotent afterwards', async () => {
    const { db, sink, worker, like } = await setup();
    await like();
    await worker.drain();
    expect(summary(sink)).toEqual([`media:${DIR}/01-photo.jpg`, `post:${DIR}/post.json`]);

    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    sink.complete(sink.handleOf('media'), `/dl/${DIR}/01-photo(1).jpg`); // uniquify renamed it
    await worker.drain();
    expect(sink.calls.at(-1)).toMatchObject({ kind: 'result', path: `${DIR}/result-0001.json` });
    expect(sink.calls.at(-1)!.payload).toEqual({
      schema_version: 1, platform: 'x', post_id: ID, post_status: 'completed',
      media: [{ media_id: 'm1', local_path: '01-photo(1).jpg', status: 'completed', error_code: null }],
    });

    sink.complete(sink.handleOf('result'), `/dl/${DIR}/result-0001.json`);
    await worker.drain();
    const post = await db.get('posts', postKey(ID));
    expect(post).toMatchObject({ status: 'completed', result_seq: 1 });
    expect(post!.last_result).toBe(JSON.stringify(sink.calls.at(-1)!.payload));
    expect((await db.get('media', mediaKey(ID, 'm1')))).toMatchObject({ status: 'completed', local_name: '01-photo(1).jpg' });

    const callCount = sink.calls.length;
    await worker.drain();
    await worker.drain();
    expect(sink.calls).toHaveLength(callCount);
    expect(await worker.hasPendingWork()).toBe(false);
    expect(sink.released.length).toBe(3);
  });

  it('saves a text-only post as post.json alone', async () => {
    const { sink, worker, like } = await setup();
    await like([]);
    await worker.drain();
    expect(summary(sink)).toEqual([`post:${DIR}/post.json`]);
  });

  it('honours the concurrency setting', async () => {
    const { sink, worker, like } = await setup({ concurrency: 1 });
    await like([photo('m1'), photo('m2', 2)]);
    await worker.drain();
    expect(sink.calls).toHaveLength(1);
  });

  it('saves under the configured base folder', async () => {
    const { sink, worker, like } = await setup({ baseFolder: 'My/Archive' });
    await like([]);
    await worker.drain();
    expect(sink.calls[0]!.path).toBe(`My/Archive/posts/${ID}/post.json`);
  });
});

describe('drain: failures and retries', () => {
  it('retries a transient failure with 30s, 2min, 10min backoff and then fails the media', async () => {
    const { db, sink, clock, worker, like, job } = await setup();
    await like();
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);

    const delays = [30_000, 120_000, 600_000];
    for (const delay of delays) {
      sink.interrupt(sink.handleOf('media'), 'NETWORK_FAILED');
      await worker.drain();
      const j = (await job(jobIds.media(ID, 'm1')))!;
      expect(j.state).toBe('retry_wait');
      expect(j.next_run_at).toBe(clock.t + delay);
      expect((await db.get('media', mediaKey(ID, 'm1')))!.status).toBe('retry_wait');

      const before = sink.calls.length;
      await worker.drain(); // not due yet
      expect(sink.calls).toHaveLength(before);
      clock.t += delay;
      await worker.drain();
      expect(sink.calls).toHaveLength(before + 1);
    }
    sink.interrupt(sink.handleOf('media'), 'NETWORK_FAILED');
    await worker.drain();
    expect((await job(jobIds.media(ID, 'm1')))!.state).toBe('failed');
    expect(await db.get('media', mediaKey(ID, 'm1'))).toMatchObject({ status: 'failed', error_code: 'NETWORK_FAILED' });
    expect((await db.get('posts', postKey(ID)))!.status).toBe('partial');
  });

  it('does not retry a permanent failure', async () => {
    const { db, sink, worker, like, job } = await setup();
    await like();
    await worker.drain();
    sink.interrupt(sink.handleOf('media'), 'SERVER_FORBIDDEN');
    await worker.drain();
    expect((await job(jobIds.media(ID, 'm1')))!).toMatchObject({ state: 'failed', attempts: 1, last_error: 'SERVER_FORBIDDEN' });
    expect((await db.get('media', mediaKey(ID, 'm1')))!.error_code).toBe('SERVER_FORBIDDEN');
  });

  it('turns a failed start into a retry', async () => {
    const { sink, worker, like, job } = await setup();
    await like([]);
    sink.failNext = new Error('cannot start');
    await worker.drain();
    expect(await job(jobIds.post(ID))).toMatchObject({ state: 'retry_wait', last_error: 'start_failed', attempts: 1 });
  });

  it('marks media with a disallowed URL unsupported without calling the sink', async () => {
    const { db, sink, worker, like, job } = await setup();
    await like();
    const m = (await db.get('media', mediaKey(ID, 'm1')))!;
    await db.put('media', { ...m, source_url: 'https://evil.example/a.jpg' });
    await worker.drain();
    expect(sink.calls.filter((c) => c.kind === 'media')).toEqual([]);
    expect(await job(jobIds.media(ID, 'm1'))).toMatchObject({ state: 'unsupported', last_error: 'host_not_allowed' });
    expect(await db.get('media', mediaKey(ID, 'm1'))).toMatchObject({ status: 'unsupported', error_code: 'host_not_allowed' });
  });

  it('retryFailed requeues failed jobs with a fresh attempt count', async () => {
    const { sink, worker, like, job } = await setup();
    await like();
    await worker.drain();
    sink.interrupt(sink.handleOf('media'), 'SERVER_FORBIDDEN');
    await worker.drain();
    expect(await worker.retryFailed()).toBe(1);
    expect(await job(jobIds.media(ID, 'm1'))).toMatchObject({ state: 'queued', attempts: 0, last_error: null });
    const before = sink.calls.length;
    await worker.drain();
    expect(sink.calls).toHaveLength(before + 1);
  });
});

describe('drain: recovery after the background restarts', () => {
  it('finalizes a download that completed while the worker was gone, without re-issuing it', async () => {
    const { db, sink, clock, like, getSettings } = await setup();
    await like([]);
    const first = createWorker({ db, sink, getSettings, now: () => clock.t });
    await first.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);

    const second = createWorker({ db, sink, getSettings, now: () => clock.t }); // "restart"
    await second.drain();
    expect(sink.calls.filter((c) => c.kind === 'post')).toHaveLength(1);
    expect((await db.get('jobs', jobIds.post(ID)))!.state).toBe('completed');
  });

  it('requeues a job whose download is missing from the history', async () => {
    const { sink, worker, like, job } = await setup();
    await like([]);
    await worker.drain();
    sink.statuses.set(sink.handleOf('post'), { state: 'missing' });
    await worker.drain();
    expect(sink.calls.filter((c) => c.kind === 'post')).toHaveLength(2);
    expect((await job(jobIds.post(ID)))!.state).toBe('downloading');
  });

  it('requeues a job that was marked downloading but never got a download id once its lease expired', async () => {
    const { db, sink, clock, worker, like } = await setup();
    await like([]);
    const j = (await db.get('jobs', jobIds.post(ID)))!;
    await db.put('jobs', { ...j, state: 'downloading', lease_until: clock.t + 1000, download_id: null });
    await worker.drain();
    expect(sink.calls).toHaveLength(0); // lease still valid: leave it alone
    clock.t += 2000;
    await worker.drain();
    expect(sink.calls).toHaveLength(1);
  });

  it('leaves an in-progress download alone', async () => {
    const { sink, worker, like } = await setup();
    await like([]);
    await worker.drain();
    await worker.drain();
    expect(sink.calls).toHaveLength(1);
  });
});

describe('result snapshots', () => {
  it('does not write a snapshot when nothing changed', async () => {
    const { db, sink, clock, worker, like } = await setup();
    await like([]);
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    await worker.drain();
    sink.complete(sink.handleOf('result'), `/dl/${DIR}/result-0001.json`);
    await worker.drain();
    const writes = sink.calls.filter((c) => c.kind === 'result').length;
    await db.put('jobs', newJob(jobIds.result(ID), 'result', ID, null, clock.t));
    await worker.drain();
    expect(sink.calls.filter((c) => c.kind === 'result')).toHaveLength(writes);
    expect((await db.get('jobs', jobIds.result(ID)))!.state).toBe('completed');
  });

  it('writes a new numbered snapshot when the state changed after the last one', async () => {
    const { db, sink, clock, worker, like } = await setup();
    await like();
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    sink.interrupt(sink.handleOf('media'), 'SERVER_FORBIDDEN');
    await worker.drain();
    sink.complete(sink.handleOf('result'), `/dl/${DIR}/result-0001.json`);
    await worker.drain();
    expect((await db.get('posts', postKey(ID)))!.result_seq).toBe(1);

    await worker.retryFailed();
    await worker.drain();
    sink.complete(sink.handleOf('media'), `/dl/${DIR}/01-photo.jpg`);
    clock.t += 1;
    await worker.drain();
    expect(sink.calls.at(-1)).toMatchObject({ kind: 'result', path: `${DIR}/result-0002.json` });
  });
});

describe('hasPendingWork', () => {
  it('is true while jobs are queued and false when everything is finished', async () => {
    const { worker, like } = await setup();
    expect(await worker.hasPendingWork()).toBe(false);
    await like([]);
    expect(await worker.hasPendingWork()).toBe(true);
  });
});

// Download ids are not stable across browser restarts, so a persisted id may point to an unrelated download.
describe('drain: download ownership check', () => {
  const FOREIGN = '/home/u/Downloads/unrelated.iso';

  async function startedPost() {
    const ctx = await setup();
    await ctx.like([]);
    await ctx.worker.drain();
    return { ...ctx, handle: ctx.sink.handleOf('post') };
  }

  /** A requeued job restarts within the same drain(), so it shows up as a second save with a new handle. */
  async function expectRequeued(
    ctx: Awaited<ReturnType<typeof setup>>, kind: 'post' | 'media' | 'result', jobId: string, oldHandle: number,
  ) {
    expect(ctx.sink.calls.filter((c) => c.kind === kind)).toHaveLength(2);
    expect(await ctx.job(jobId)).toMatchObject({
      state: 'downloading', attempts: 1, last_error: 'download_lost', download_id: ctx.sink.handleOf(kind),
    });
    expect(ctx.sink.released).toContain(oldHandle);
  }

  it('requeues instead of completing when a complete download has a foreign filename', async () => {
    const ctx = await startedPost();
    ctx.sink.complete(ctx.handle, FOREIGN);
    await ctx.worker.drain();
    await expectRequeued(ctx, 'post', jobIds.post(ID), ctx.handle);
  });

  it('requeues instead of failing when an interrupted download has a foreign filename', async () => {
    const ctx = await startedPost();
    ctx.sink.interrupt(ctx.handle, 'SERVER_FORBIDDEN', FOREIGN);
    await ctx.worker.drain();
    await expectRequeued(ctx, 'post', jobIds.post(ID), ctx.handle);
  });

  it('requeues when an in-progress download has a foreign filename', async () => {
    const ctx = await startedPost();
    ctx.sink.statuses.set(ctx.handle, { state: 'in_progress', filename: FOREIGN });
    await ctx.worker.drain();
    await expectRequeued(ctx, 'post', jobIds.post(ID), ctx.handle);
  });

  it.each([
    ['another post', '/dl/XArchive/posts/1999999999999999999/post.json'],
    ['a look-alike directory', `/dl/XArchive/notposts/${ID}/post.json`],
    ['another file of the post', `/dl/${DIR}/result-0001.json`],
  ])('rejects the path of %s', async (_label, filename) => {
    const ctx = await startedPost();
    ctx.sink.complete(ctx.handle, filename);
    await ctx.worker.drain();
    await expectRequeued(ctx, 'post', jobIds.post(ID), ctx.handle);
  });

  it('accepts Windows separators, a uniquify suffix and a different base folder', async () => {
    const ctx = await startedPost();
    ctx.sink.complete(ctx.handle, `C:\\Users\\u\\Downloads\\Old\\Base\\posts\\${ID}\\post(1).json`);
    await ctx.worker.drain();
    expect((await ctx.job(jobIds.post(ID)))!.state).toBe('completed');
    expect(ctx.sink.calls.filter((c) => c.kind === 'post')).toHaveLength(1);
  });

  it('skips the check when no filename is reported', async () => {
    const ctx = await startedPost();
    ctx.sink.interrupt(ctx.handle, 'SERVER_FORBIDDEN', '');
    await ctx.worker.drain();
    expect(await ctx.job(jobIds.post(ID))).toMatchObject({ state: 'failed', last_error: 'SERVER_FORBIDDEN' });
  });

  it('checks a media download against its own file name', async () => {
    const ctx = await setup();
    await ctx.like();
    await ctx.worker.drain();
    const handle = ctx.sink.handleOf('media');
    ctx.sink.complete(handle, `/dl/${DIR}/02-photo.jpg`);
    await ctx.worker.drain();
    await expectRequeued(ctx, 'media', jobIds.media(ID, 'm1'), handle);
    expect((await ctx.db.get('media', mediaKey(ID, 'm1')))!.local_name).toBeNull();
  });

  it('checks a result download against the sequence number being written', async () => {
    const ctx = await startedPost();
    ctx.sink.complete(ctx.handle, `/dl/${DIR}/post.json`);
    await ctx.worker.drain();
    const handle = ctx.sink.handleOf('result');
    ctx.sink.complete(handle, `/dl/${DIR}/result-0002.json`);
    await ctx.worker.drain();
    await expectRequeued(ctx, 'result', jobIds.result(ID), handle);
    expect(ctx.sink.calls.at(-1)!.path).toBe(`${DIR}/result-0001.json`);
    expect((await ctx.db.get('posts', postKey(ID)))!.result_seq).toBe(0);
  });

  it('requeues when no file name can be derived, letting the restart classify the job', async () => {
    const ctx = await setup();
    await ctx.like();
    await ctx.worker.drain();
    const handle = ctx.sink.handleOf('media');
    const m = (await ctx.db.get('media', mediaKey(ID, 'm1')))!;
    await ctx.db.put('media', { ...m, type: 'unknown' });
    ctx.sink.complete(handle, `/dl/${DIR}/01-photo.jpg`);
    await ctx.worker.drain();
    expect(ctx.sink.released).toContain(handle);
    expect(await ctx.job(jobIds.media(ID, 'm1'))).toMatchObject({ state: 'retry_wait', last_error: 'start_failed' });
  });

  it('releases the old handle when a missing download is requeued', async () => {
    const ctx = await startedPost();
    ctx.sink.statuses.set(ctx.handle, { state: 'missing' });
    await ctx.worker.drain();
    await expectRequeued(ctx, 'post', jobIds.post(ID), ctx.handle);
  });

  it.each([
    ['missing', { state: 'missing' } as const],
    ['reported under a foreign filename', { state: 'complete', filename: FOREIGN, size: 1 } as const],
  ])('gives up after a bounded number of downloads when every one is %s', async (_label, status) => {
    const { sink, clock, worker, like, job } = await setup();
    sink.status = async () => status;
    await like([]);
    await worker.drain();
    // first loss re-issues at once; the second one backs off
    expect(sink.calls).toHaveLength(2);
    expect(await job(jobIds.post(ID))).toMatchObject({
      state: 'retry_wait', attempts: 2, last_error: 'download_lost', next_run_at: clock.t + 120_000,
    });

    for (let i = 0; i < 10; i++) {
      clock.t += 600_000;
      await worker.drain();
    }
    expect(await job(jobIds.post(ID))).toMatchObject({ state: 'failed', attempts: 4, last_error: 'download_lost' });
    const posts = sink.calls.filter((c) => c.kind === 'post');
    expect(posts).toHaveLength(4);
    expect(sink.released).toEqual(expect.arrayContaining(posts.map((c) => c.handle)));
  });

  it('does not count an expired lease without a download id as a failure', async () => {
    const { db, clock, worker, like, job } = await setup();
    await like([]);
    const j = (await job(jobIds.post(ID)))!;
    await db.put('jobs', { ...j, state: 'downloading', lease_until: clock.t - 1, download_id: null });
    await worker.drain();
    expect(await job(jobIds.post(ID))).toMatchObject({ state: 'downloading', attempts: 0, last_error: null });
  });
});

describe('drain: status lookup failures', () => {
  it('leaves the job downloading and still handles the others', async () => {
    const { sink, worker, like, job } = await setup();
    await like();
    await worker.drain();
    const [postHandle, mediaHandle] = [sink.handleOf('post'), sink.handleOf('media')];
    sink.complete(postHandle, `/dl/${DIR}/post.json`);
    const status = sink.status.bind(sink);
    sink.status = (h) => (h === mediaHandle ? Promise.reject(new Error('search failed')) : status(h));
    await worker.drain();
    expect(await job(jobIds.media(ID, 'm1'))).toMatchObject({ state: 'downloading', download_id: mediaHandle, attempts: 0 });
    expect((await job(jobIds.post(ID)))!.state).toBe('completed');

    sink.status = status;
    sink.complete(mediaHandle, `/dl/${DIR}/01-photo.jpg`);
    await worker.drain();
    expect((await job(jobIds.media(ID, 'm1')))!.state).toBe('completed');
    expect(sink.calls.filter((c) => c.kind === 'media')).toHaveLength(1); // never downloaded again
  });
});

describe('drain: scheduling', () => {
  it('does not start a job twice when drain() is called concurrently', async () => {
    const { sink, worker, like } = await setup();
    await like();
    await Promise.all([worker.drain(), worker.drain()]);
    expect(summary(sink)).toEqual([`media:${DIR}/01-photo.jpg`, `post:${DIR}/post.json`]);
  });

  it('never exceeds the concurrency limit when a completion enqueues a result while media are waiting', async () => {
    const OTHER = '2000000000000000002';
    const { db, sink, worker, like } = await setup({ concurrency: 2 });
    const downloading = () => db.countFromIndex('jobs', 'by-state', 'downloading');
    const completeInFlight = () => {
      for (const c of sink.calls) if (!sink.statuses.has(c.handle)) sink.complete(c.handle, `/dl/${c.path}`);
    };
    await like();
    await worker.drain();
    await like([photo('m2'), photo('m3', 2)], OTHER);
    completeInFlight(); // the first post is done: its result competes with the second post's downloads
    await worker.drain();
    expect(await downloading()).toBe(2);

    for (let i = 0; i < 10 && (await worker.hasPendingWork()); i++) {
      completeInFlight();
      await worker.drain();
      expect(await downloading()).toBeLessThanOrEqual(2);
    }
    expect(await worker.hasPendingWork()).toBe(false);
    expect(sink.calls.filter((c) => c.kind === 'result')).toHaveLength(2);
  });

  it('holds a result back while its post still has downloads to run', async () => {
    const { sink, worker, like } = await setup({ concurrency: 4 });
    await like([photo('m1'), photo('m2', 2)]);
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    sink.complete(sink.handleOf('media', 0), `/dl/${DIR}/01-photo.jpg`);
    await worker.drain(); // m2 is still downloading
    sink.interrupt(sink.handleOf('media'), 'NETWORK_FAILED');
    await worker.drain(); // m2 is waiting for its retry
    expect(sink.calls.filter((c) => c.kind === 'result')).toEqual([]);
  });
});
