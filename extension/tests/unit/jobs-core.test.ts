import { describe, it, expect } from 'vitest';
import { classifyDownloadError } from '../../src/jobs/errors';
import { MAX_RETRIES, RETRY_DELAYS_MS, nextAfterFailure } from '../../src/jobs/retry';
import { buildResultSnapshot, computePostStatus } from '../../src/jobs/status';
import { newJob, type JobRecord, type MediaRecord, type PostRecord } from '../../src/storage/db';
import { seenPost } from '../helpers/builders';

describe('nextAfterFailure', () => {
  it('retries three times after the first failure with 30s, 2min and 10min, then gives up', () => {
    expect(MAX_RETRIES).toBe(3);
    expect(RETRY_DELAYS_MS).toEqual([30_000, 120_000, 600_000]);
    expect(nextAfterFailure(1)).toEqual({ state: 'retry_wait', delayMs: 30_000 });
    expect(nextAfterFailure(2)).toEqual({ state: 'retry_wait', delayMs: 120_000 });
    expect(nextAfterFailure(3)).toEqual({ state: 'retry_wait', delayMs: 600_000 });
    expect(nextAfterFailure(4)).toEqual({ state: 'failed' });
    expect(nextAfterFailure(9)).toEqual({ state: 'failed' });
  });
});

describe('classifyDownloadError', () => {
  it.each(['NETWORK_FAILED', 'NETWORK_TIMEOUT', 'NETWORK_DISCONNECTED', 'NETWORK_SERVER_DOWN', 'SERVER_FAILED', 'SERVER_UNREACHABLE', 'SERVER_CONTENT_LENGTH_MISMATCH', 'USER_SHUTDOWN', 'CRASH'])(
    '%s is transient', (c) => expect(classifyDownloadError(c)).toBe('transient'));
  it.each(['SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT', 'FILE_FAILED', 'FILE_ACCESS_DENIED', 'FILE_NO_SPACE', 'FILE_NAME_TOO_LONG', 'FILE_TOO_LARGE', 'USER_CANCELED', 'start_not_allowed'])(
    '%s is permanent', (c) => expect(classifyDownloadError(c)).toBe('permanent'));
  it('treats unknown or missing codes as transient (bounded by the retry cap)', () => {
    expect(classifyDownloadError('SOMETHING_NEW')).toBe('transient');
    expect(classifyDownloadError(null)).toBe('transient');
  });
});

const postRec = (over: Partial<PostRecord> = {}): PostRecord => ({
  key: 'x:2000000000000000001', post_id: '2000000000000000001', post: seenPost('2000000000000000001').post,
  status: 'in_progress', result_seq: 0, last_result: null, created_at: 'a', updated_at: 'a', ...over,
});
const mediaRec = (id: string, position: number, status: MediaRecord['status'], over: Partial<MediaRecord> = {}): MediaRecord => ({
  key: `x:2000000000000000001:${id}`, post_id: '2000000000000000001', media_id: id, position, type: 'photo',
  source_url: 'u', ext: 'jpg', status, attempts: 0, download_id: null, local_name: null, error_code: null, updated_at: 'a', ...over,
});
const job = (id: string, kind: JobRecord['kind'], state: JobRecord['state']): JobRecord => ({
  ...newJob(id, kind, '2000000000000000001', null, 0), state,
});

describe('computePostStatus', () => {
  it('is unresolved while there is no post data', () => {
    expect(computePostStatus(postRec({ post: null }), [], [])).toBe('unresolved');
  });
  it('is in_progress while any post or media job is not finished (result jobs are ignored)', () => {
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'queued')], [job('post:1', 'post', 'completed'), job('media:1:a', 'media', 'retry_wait')])).toBe('in_progress');
    expect(computePostStatus(postRec(), [], [job('post:1', 'post', 'completed'), job('result:1', 'result', 'queued')])).toBe('completed');
  });
  it('is completed when the post job and every media are completed, including a text-only post', () => {
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'completed')], [job('post:1', 'post', 'completed'), job('media:1:a', 'media', 'completed')])).toBe('completed');
    expect(computePostStatus(postRec(), [], [job('post:1', 'post', 'completed')])).toBe('completed');
  });
  it('is partial when something failed, is unsupported, or the post job failed', () => {
    const done = [job('post:1', 'post', 'completed')];
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'completed'), mediaRec('b', 2, 'failed')], done)).toBe('partial');
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'unsupported')], done)).toBe('partial');
    expect(computePostStatus(postRec(), [], [job('post:1', 'post', 'failed')])).toBe('partial');
  });
});

describe('buildResultSnapshot', () => {
  it('lists media by position with the actual saved file name', () => {
    const snap = buildResultSnapshot(postRec({ status: 'completed' }), [
      mediaRec('b', 2, 'failed', { error_code: 'SERVER_FORBIDDEN' }),
      mediaRec('a', 1, 'completed', { local_name: '01-photo.jpg' }),
    ]);
    expect(snap).toEqual({
      schema_version: 1, platform: 'x', post_id: '2000000000000000001', post_status: 'completed',
      media: [
        { media_id: 'a', local_path: '01-photo.jpg', status: 'completed', error_code: null },
        { media_id: 'b', local_path: null, status: 'failed', error_code: 'SERVER_FORBIDDEN' },
      ],
    });
  });
});
