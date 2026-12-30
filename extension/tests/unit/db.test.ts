import { describe, it, expect } from 'vitest';
import { captureKey, jobIds, mediaKey, newJob, postKey } from '../../src/storage/db';
import { testDb } from '../helpers/test-db';

describe('archive db', () => {
  it('creates the stores and indexes', async () => {
    const db = await testDb();
    expect([...db.objectStoreNames].sort()).toEqual(['captures', 'counters', 'events', 'jobs', 'media', 'posts']);
    expect([...db.transaction('media').store.indexNames]).toEqual(['by-post']);
    expect([...db.transaction('jobs').store.indexNames].sort()).toEqual(['by-post', 'by-state']);
  });
  it('builds deterministic keys and job ids', () => {
    expect(postKey('1')).toBe('x:1');
    expect(mediaKey('1', '2')).toBe('x:1:2');
    expect(captureKey('firefox-default', '1')).toBe('firefox-default:x:1');
    expect(jobIds.post('1')).toBe('post:1');
    expect(jobIds.media('1', '2')).toBe('media:1:2');
    expect(jobIds.result('1')).toBe('result:1');
  });
  it('queries jobs by state and by post', async () => {
    const db = await testDb();
    await db.put('jobs', newJob('post:1', 'post', '1', null, 10));
    await db.put('jobs', { ...newJob('media:1:a', 'media', '1', 'a', 10), state: 'failed' });
    await db.put('jobs', newJob('post:2', 'post', '2', null, 10));
    expect((await db.getAllFromIndex('jobs', 'by-state', 'queued')).map((j) => j.id).sort()).toEqual(['post:1', 'post:2']);
    expect((await db.getAllFromIndex('jobs', 'by-post', '1')).map((j) => j.id).sort()).toEqual(['media:1:a', 'post:1']);
  });
  it('builds a fresh queued job', () => {
    expect(newJob('post:1', 'post', '1', null, 5)).toEqual({
      id: 'post:1', kind: 'post', post_id: '1', media_id: null, state: 'queued', attempts: 0,
      next_run_at: 5, lease_until: null, download_id: null, last_error: null, payload: null,
    });
  });
});
