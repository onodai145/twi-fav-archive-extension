import { describe, it, expect } from 'vitest';
import { buildSummary } from '../../src/app/summary';
import { Diagnostics } from '../../src/diagnostics/diagnostics';
import { mediaKey, newJob, postKey } from '../../src/storage/db';
import { testDb } from '../helpers/test-db';

describe('buildSummary', () => {
  it('counts posts by status and jobs by state, and lists recent posts newest first', async () => {
    const db = await testDb();
    const base = { post: null, result_seq: 0, last_result: null, created_at: 'a' };
    await db.put('posts', { ...base, key: postKey('1'), post_id: '1', status: 'completed', updated_at: '2026-12-29T09:00:00Z' });
    await db.put('posts', { ...base, key: postKey('2'), post_id: '2', status: 'unresolved', updated_at: '2026-12-29T10:00:00Z' });
    await db.put('posts', { ...base, key: postKey('3'), post_id: '3', status: 'partial', updated_at: '2026-12-29T11:00:00Z' });
    await db.put('jobs', { ...newJob('post:1', 'post', '1', null, 0), state: 'completed' });
    await db.put('jobs', { ...newJob('media:3:a', 'media', '3', 'a', 0), state: 'failed' });
    await db.put('jobs', newJob('media:3:b', 'media', '3', 'b', 0));
    await db.put('jobs', { ...newJob('media:3:c', 'media', '3', 'c', 0), state: 'retry_wait' });

    const diag = new Diagnostics(db, () => new Date());
    await diag.record({ kind: 'sw_retry' });
    const s = await buildSummary(db, diag);

    expect(s.posts).toEqual({ unresolved: 1, in_progress: 0, completed: 1, partial: 1 });
    expect(s.jobs).toMatchObject({ completed: 1, failed: 1, queued: 1, retry_wait: 1, downloading: 0, unsupported: 0 });
    expect(s.unresolved).toBe(1);
    expect(s.unresolvedIds).toEqual(['2']);
    expect(s.failedJobs).toBe(1);
    expect(s.pendingJobs).toBe(2);
    expect(s.recent.map((r) => r.post_id)).toEqual(['3', '2', '1']);
    expect(s.counters).toEqual({ 'diag:sw_retry': 1 });
  });
  it('counts unsupported media even though they never get a job', async () => {
    const db = await testDb();
    const media = {
      post_id: '1', position: 0, type: 'video' as const, source_url: null, ext: null, attempts: 0,
      download_id: null, local_name: null, updated_at: 'a',
    };
    await db.put('media', { ...media, key: mediaKey('1', 'a'), media_id: 'a', status: 'unsupported', error_code: 'excluded_by_setting' });
    await db.put('media', { ...media, key: mediaKey('1', 'b'), media_id: 'b', status: 'completed', error_code: null });

    const s = await buildSummary(db, new Diagnostics(db, () => new Date()));

    expect(s.unsupportedMedia).toBe(1);
    expect(s.jobs.unsupported).toBe(0);
  });
  it('is all zeros for an empty database', async () => {
    const db = await testDb();
    const s = await buildSummary(db, new Diagnostics(db, () => new Date()));
    expect(s.posts).toEqual({ unresolved: 0, in_progress: 0, completed: 0, partial: 0 });
    expect(s.recent).toEqual([]);
  });
});
