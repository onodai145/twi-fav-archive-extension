import { PLATFORM, SCHEMA_VERSION, type PostStatus, type ResultSnapshot } from '../archive/types';
import type { JobRecord, MediaRecord, PostRecord } from '../storage/db';

const ACTIVE = new Set(['queued', 'downloading', 'retry_wait']);

/** Result jobs are bookkeeping and do not affect the post's status. */
export function computePostStatus(post: PostRecord, media: MediaRecord[], jobs: JobRecord[]): PostStatus {
  if (post.post === null) return 'unresolved';
  const work = jobs.filter((j) => j.kind !== 'result');
  if (work.some((j) => ACTIVE.has(j.state))) return 'in_progress';
  const postJobsOk = work.filter((j) => j.kind === 'post').every((j) => j.state === 'completed');
  const mediaOk = media.every((m) => m.status === 'completed');
  return postJobsOk && mediaOk ? 'completed' : 'partial';
}

export function buildResultSnapshot(post: PostRecord, media: MediaRecord[]): ResultSnapshot {
  return {
    schema_version: SCHEMA_VERSION,
    platform: PLATFORM,
    post_id: post.post_id,
    post_status: post.status,
    media: [...media]
      .sort((a, b) => a.position - b.position)
      .map((m) => ({ media_id: m.media_id, local_path: m.local_name, status: m.status, error_code: m.error_code })),
  };
}
