import type { JobState, PostStatus } from '../archive/types';
import type { Diagnostics } from '../diagnostics/diagnostics';
import type { ArchiveDb } from '../storage/db';

export interface Summary {
  posts: Record<PostStatus, number>;
  jobs: Record<JobState, number>;
  unresolved: number;
  unresolvedIds: string[]; // up to 50, for the settings page's list of pending-resolution posts
  failedJobs: number;
  pendingJobs: number;
  unsupportedMedia: number; // counted on media: unsupported or excluded media never get a job
  recent: { post_id: string; status: PostStatus; updated_at: string }[];
  counters: Record<string, number>;
}

const POST_STATUSES: PostStatus[] = ['unresolved', 'in_progress', 'completed', 'partial'];
const JOB_STATES: JobState[] = ['queued', 'downloading', 'retry_wait', 'completed', 'failed', 'unsupported', 'cancelled'];

export async function buildSummary(db: ArchiveDb, diagnostics: Diagnostics): Promise<Summary> {
  const posts = Object.fromEntries(POST_STATUSES.map((s) => [s, 0])) as Record<PostStatus, number>;
  const jobs = Object.fromEntries(JOB_STATES.map((s) => [s, 0])) as Record<JobState, number>;
  const allPosts = await db.getAll('posts');
  for (const p of allPosts) posts[p.status] += 1;
  for (const j of await db.getAll('jobs')) jobs[j.state] += 1;
  const recent = [...allPosts]
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 10)
    .map((p) => ({ post_id: p.post_id, status: p.status, updated_at: p.updated_at }));
  return {
    posts,
    jobs,
    unresolved: posts.unresolved,
    unresolvedIds: allPosts.filter((p) => p.status === 'unresolved').map((p) => p.post_id).slice(0, 50),
    failedJobs: jobs.failed,
    pendingJobs: jobs.queued + jobs.downloading + jobs.retry_wait,
    unsupportedMedia: (await db.getAll('media')).filter((m) => m.status === 'unsupported').length,
    recent,
    counters: await diagnostics.counters(),
  };
}
