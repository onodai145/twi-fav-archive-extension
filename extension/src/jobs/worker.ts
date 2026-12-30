import { POST_FILE, basename, mediaFileName, postDirectory, resultFileName, validateMediaUrl } from '../archive/paths';
import type { ArchiveSink, SaveStatus } from '../archive/sink';
import type { JobState, MediaStatus } from '../archive/types';
import { jobIds, mediaKey, newJob, postKey, workTx, type ArchiveDb, type JobRecord, type WorkTx } from '../storage/db';
import type { Settings } from '../storage/settings';
import { classifyDownloadError } from './errors';
import { nextAfterFailure } from './retry';
import { buildResultSnapshot, computePostStatus } from './status';

export interface WorkerDeps {
  db: ArchiveDb;
  sink: ArchiveSink;
  getSettings(): Promise<Settings>;
  now(): number; // epoch ms
  leaseMs?: number;
}
export interface Worker {
  drain(): Promise<void>;
  retryFailed(): Promise<number>;
  hasPendingWork(): Promise<boolean>;
}

const MIRROR: Partial<Record<JobState, MediaStatus>> = {
  queued: 'queued', downloading: 'downloading', retry_wait: 'retry_wait',
  completed: 'completed', failed: 'failed', unsupported: 'unsupported',
};
const PENDING: JobState[] = ['queued', 'downloading', 'retry_wait'];

/**
 * IndexedDB is the source of truth. drain() is idempotent and single-flight: it first reconciles jobs that are
 * 'downloading' with the download history (so a restart never re-issues a finished download), then starts due jobs
 * up to the concurrency limit.
 */
export function createWorker(deps: WorkerDeps): Worker {
  const { db, sink } = deps;
  const leaseMs = deps.leaseMs ?? 120_000;
  const iso = (): string => new Date(deps.now()).toISOString();

  async function refreshPost(tx: WorkTx, postId: string): Promise<void> {
    const rec = await tx.objectStore('posts').get(postKey(postId));
    if (!rec) return;
    const media = await tx.objectStore('media').index('by-post').getAll(postId);
    const jobs = await tx.objectStore('jobs').index('by-post').getAll(postId);
    const status = computePostStatus(rec, media, jobs);
    if (status !== rec.status) await tx.objectStore('posts').put({ ...rec, status, updated_at: iso() });
  }

  /** Writes the job and mirrors its state onto the media record. */
  async function putJob(tx: WorkTx, job: JobRecord): Promise<void> {
    await tx.objectStore('jobs').put(job);
    const mirrored = MIRROR[job.state];
    if (job.kind === 'media' && job.media_id && mirrored) {
      const m = await tx.objectStore('media').get(mediaKey(job.post_id, job.media_id));
      if (m) {
        const clean = job.state === 'completed' || job.state === 'queued';
        await tx.objectStore('media').put({
          ...m, status: mirrored, attempts: job.attempts, download_id: job.download_id,
          error_code: clean ? null : job.last_error ?? m.error_code, updated_at: iso(),
        });
      }
    }
  }

  /** (Re)queue the post's result job. If one is mid-write it will re-check itself when it finishes. */
  async function enqueueResult(tx: WorkTx, postId: string): Promise<void> {
    const cur = await tx.objectStore('jobs').get(jobIds.result(postId));
    if (cur && (cur.state === 'queued' || cur.state === 'downloading')) return;
    await tx.objectStore('jobs').put(newJob(jobIds.result(postId), 'result', postId, null, deps.now()));
  }

  async function mutate(id: string, fn: (j: JobRecord) => JobRecord): Promise<JobRecord | null> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(id);
    if (!cur) {
      await tx.done;
      return null;
    }
    const next = fn(cur);
    await putJob(tx, next);
    await refreshPost(tx, next.post_id);
    await tx.done;
    return next;
  }

  async function finalizeComplete(job: JobRecord, filename: string): Promise<void> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(job.id);
    if (!cur || cur.state !== 'downloading') {
      await tx.done;
      return;
    }
    await putJob(tx, { ...cur, state: 'completed', lease_until: null, last_error: null });
    if (cur.kind === 'media' && cur.media_id) {
      const m = await tx.objectStore('media').get(mediaKey(cur.post_id, cur.media_id));
      if (m) await tx.objectStore('media').put({ ...m, local_name: basename(filename) });
    }
    if (cur.kind === 'result') {
      const rec = await tx.objectStore('posts').get(postKey(cur.post_id));
      if (rec && cur.payload) {
        await tx.objectStore('posts').put({ ...rec, result_seq: cur.payload.seq, last_result: cur.payload.json, updated_at: iso() });
        await refreshPost(tx, cur.post_id);
        const fresh = (await tx.objectStore('posts').get(postKey(cur.post_id)))!;
        const media = await tx.objectStore('media').index('by-post').getAll(cur.post_id);
        // state may have moved on while this snapshot was being written
        if (JSON.stringify(buildResultSnapshot(fresh, media)) !== cur.payload.json) await enqueueResult(tx, cur.post_id);
      }
    } else {
      await enqueueResult(tx, cur.post_id);
      await refreshPost(tx, cur.post_id);
    }
    await tx.done;
    if (cur.download_id !== null) sink.release(cur.download_id);
  }

  async function failJob(job: JobRecord, code: string | null): Promise<void> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(job.id);
    if (!cur) {
      await tx.done;
      return;
    }
    const attempts = cur.attempts + 1;
    const next = classifyDownloadError(code) === 'permanent' ? ({ state: 'failed' } as const) : nextAfterFailure(attempts);
    await putJob(tx, {
      ...cur, attempts, last_error: code ?? 'unknown', download_id: null, lease_until: null, payload: null,
      state: next.state, next_run_at: next.state === 'retry_wait' ? deps.now() + next.delayMs : cur.next_run_at,
    });
    if (next.state === 'failed' && cur.kind !== 'result') await enqueueResult(tx, cur.post_id);
    await refreshPost(tx, cur.post_id);
    await tx.done;
    if (cur.download_id !== null) sink.release(cur.download_id);
  }

  async function markUnsupported(job: JobRecord, reason: string): Promise<void> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(job.id);
    if (!cur) {
      await tx.done;
      return;
    }
    await putJob(tx, { ...cur, state: 'unsupported', last_error: reason, lease_until: null, download_id: null });
    await enqueueResult(tx, cur.post_id);
    await refreshPost(tx, cur.post_id);
    await tx.done;
  }

  async function startJob(job: JobRecord): Promise<void> {
    const settings = await deps.getSettings();
    const marked = await mutate(job.id, (j) => ({ ...j, state: 'downloading', lease_until: deps.now() + leaseMs, download_id: null }));
    if (!marked) return;
    try {
      const dir = postDirectory(settings.baseFolder, job.post_id);
      let handle: number;
      let payload: JobRecord['payload'] = null;
      if (job.kind === 'post') {
        const rec = await db.get('posts', postKey(job.post_id));
        if (!rec?.post) return await failJob(marked, 'missing_post');
        handle = await sink.savePost(`${dir}/${POST_FILE}`, rec.post);
      } else if (job.kind === 'media') {
        const m = await db.get('media', mediaKey(job.post_id, job.media_id!));
        if (!m) return await failJob(marked, 'missing_media');
        const v = validateMediaUrl(m.source_url);
        if (!v.ok) return await markUnsupported(marked, v.reason);
        handle = await sink.saveMedia(`${dir}/${mediaFileName(m.position, m.type, v.ext)}`, v.url);
      } else {
        const rec = await db.get('posts', postKey(job.post_id));
        if (!rec) return await failJob(marked, 'missing_post');
        const media = await db.getAllFromIndex('media', 'by-post', job.post_id);
        const snapshot = buildResultSnapshot(rec, media);
        const json = JSON.stringify(snapshot);
        if (json === rec.last_result) {
          await mutate(job.id, (j) => ({ ...j, state: 'completed', lease_until: null }));
          return;
        }
        const seq = rec.result_seq + 1;
        handle = await sink.saveResult(`${dir}/${resultFileName(seq)}`, snapshot);
        payload = { seq, json };
      }
      await mutate(job.id, (j) => ({ ...j, download_id: handle, payload }));
    } catch {
      await failJob(marked, 'start_failed');
    }
  }

  async function requeue(job: JobRecord, changes: Partial<JobRecord> = {}): Promise<void> {
    await mutate(job.id, (j) => ({ ...j, ...changes, state: 'queued', download_id: null, lease_until: null }));
    if (job.download_id !== null) sink.release(job.download_id);
  }

  /**
   * A started download that is gone, or is not ours, counts as a failure so that re-downloads stay bounded. The first
   * loss is re-issued at once; later ones back off and eventually fail.
   */
  async function loseDownload(job: JobRecord): Promise<void> {
    if (job.attempts === 0) await requeue(job, { attempts: 1, last_error: 'download_lost' });
    else await failJob(job, 'download_lost');
  }

  /** The file name this job asked the sink to write, or null if it cannot be derived. */
  async function expectedName(job: JobRecord): Promise<string | null> {
    if (job.kind === 'post') return POST_FILE;
    if (job.kind === 'result') return job.payload ? resultFileName(job.payload.seq) : null;
    const m = await db.get('media', mediaKey(job.post_id, job.media_id!));
    // mediaFileName throws for an unknown type; one bad record must not abort the whole drain.
    if (!m || m.type === 'unknown') return null;
    const v = validateMediaUrl(m.source_url);
    return v.ok ? mediaFileName(m.position, m.type, v.ext) : null;
  }

  /**
   * Download ids are not stable across browser restarts, so a persisted id may point to an unrelated download.
   * The base folder is not compared: the user may have changed it since the download started.
   */
  async function isOwnFile(job: JobRecord, filename: string): Promise<boolean> {
    const expected = await expectedName(job);
    if (expected === null) return false;
    const [folder, postId, name = ''] = filename.replace(/\\/g, '/').split('/').slice(-3);
    // Firefox's uniquify inserts "(n)" before the extension.
    return folder === 'posts' && postId === job.post_id
      && (name === expected || name.replace(/\(\d+\)(?=\.[^.]+$)/, '') === expected);
  }

  /** Reconcile 'downloading' jobs with the download history. */
  async function syncDownloading(): Promise<void> {
    for (const job of await db.getAllFromIndex('jobs', 'by-state', 'downloading')) {
      if (job.download_id === null) {
        if ((job.lease_until ?? 0) <= deps.now()) await requeue(job);
        continue;
      }
      let st: SaveStatus;
      try {
        st = await sink.status(job.download_id);
      } catch {
        continue; // Unknown is not 'missing': treating it so would download the file again. Checked on the next drain.
      }
      if (st.state === 'missing' || (st.filename && !(await isOwnFile(job, st.filename)))) await loseDownload(job);
      else if (st.state === 'complete') await finalizeComplete(job, st.filename);
      else if (st.state === 'interrupted') await failJob(job, st.error);
    }
  }

  /** A result snapshot waits until its post has no post/media download left to run. */
  async function hasPendingDownloads(postId: string): Promise<boolean> {
    const jobs = await db.getAllFromIndex('jobs', 'by-post', postId);
    return jobs.some((j) => j.kind !== 'result' && PENDING.includes(j.state));
  }

  async function startEligible(): Promise<number> {
    const settings = await deps.getSettings();
    const active = await db.countFromIndex('jobs', 'by-state', 'downloading');
    const slots = settings.concurrency - active;
    if (slots <= 0) return 0;
    const now = deps.now();
    const due = [
      ...(await db.getAllFromIndex('jobs', 'by-state', 'queued')),
      ...(await db.getAllFromIndex('jobs', 'by-state', 'retry_wait')),
    ]
      .filter((j) => j.next_run_at <= now)
      .sort((a, b) => a.next_run_at - b.next_run_at);
    let started = 0;
    for (const j of due) {
      if (started >= slots) break;
      if (j.kind === 'result' && (await hasPendingDownloads(j.post_id))) continue;
      await startJob(j);
      started++;
    }
    return started;
  }

  let running: Promise<void> | null = null;
  let again = false;

  async function run(): Promise<void> {
    let guard = 0;
    try {
      do {
        again = false;
        await syncDownloading();
        const started = await startEligible();
        if (started > 0) again = true;
      } while (again && ++guard < 20);
    } finally {
      // Cleared in the same tick as the last `again` check, so a later drain() cannot be swallowed.
      running = null;
    }
  }

  return {
    drain(): Promise<void> {
      if (running) {
        again = true;
        return running;
      }
      // run() always awaits before it can finish, so this assignment happens before its `finally`.
      running = run();
      return running;
    },

    async retryFailed(): Promise<number> {
      const tx = workTx(db);
      const failed = await tx.objectStore('jobs').index('by-state').getAll('failed');
      for (const j of failed) {
        await putJob(tx, {
          ...j, state: 'queued', attempts: 0, next_run_at: deps.now(), last_error: null,
          lease_until: null, download_id: null, payload: null,
        });
      }
      for (const postId of new Set(failed.map((j) => j.post_id))) await refreshPost(tx, postId);
      await tx.done;
      return failed.length;
    },

    async hasPendingWork(): Promise<boolean> {
      for (const s of PENDING) if ((await db.countFromIndex('jobs', 'by-state', s)) > 0) return true;
      return false;
    },
  };
}
