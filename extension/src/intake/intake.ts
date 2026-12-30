import { validateMediaUrl } from '../archive/paths';
import type { Post, PostMedia, SeenPost } from '../archive/types';
import type { PostCache } from '../cache/post-cache';
import type { DiagnosticEvent } from '../diagnostics/types';
import { captureKey, intakeTx, jobIds, mediaKey, newJob, postKey, type ArchiveDb, type CaptureRecord, type IntakeTx } from '../storage/db';
import type { Settings } from '../storage/settings';

export interface IntakeDeps {
  db: ArchiveDb;
  cache: PostCache;
  getSettings(): Promise<Settings>;
  now(): Date;
  onDiagnostic(d: DiagnosticEvent): void | Promise<void>;
}
export type IntakeOutcome = 'disabled' | 'created' | 'unresolved' | 'already_captured' | 'resolved' | 'skipped_by_setting';

export interface LikeEvent {
  postId: string;
  tabId: number;
  cookieStoreId: string | null;
  requestId: string;
  observedAt: string;
}

const isExcluded = (m: PostMedia, s: Settings): boolean => {
  if (m.status !== 'queued') return false;
  if (m.type === 'photo') return !s.saveImages;
  if (m.type === 'video' || m.type === 'animated_gif') return !s.saveVideos;
  return false;
};

const skippedBySetting = (post: Post, s: Settings): boolean => post.media.length === 0 && !s.saveTextOnly;

/** Never throws: a failing diagnostic sink must not break intake. */
function report(deps: IntakeDeps, d: DiagnosticEvent): void {
  try {
    Promise.resolve(deps.onDiagnostic(d)).catch(() => undefined);
  } catch {
    // nothing left to report to
  }
}

/** Call after the capture is committed. Carries the code only: no text, URL, name or id. */
function reportGaps(deps: IntakeDeps, seen: SeenPost): void {
  for (const kind of seen.gaps ?? []) report(deps, { kind });
}

/** Writes the post, its media and its jobs. Job ids are deterministic, so re-running is idempotent. */
async function writePostGraph(tx: IntakeTx, post: Post, settings: Settings, nowIso: string, nowMs: number): Promise<void> {
  const media = post.media.map((m) =>
    isExcluded(m, settings) ? { ...m, status: 'unsupported' as const, error_code: 'excluded_by_setting' } : m,
  );
  const id = post.post_id;
  await tx.objectStore('posts').put({
    key: postKey(id), post_id: id, post: { ...post, media }, status: 'in_progress',
    result_seq: 0, last_result: null, created_at: nowIso, updated_at: nowIso,
  });
  for (const m of media) {
    const v = validateMediaUrl(m.source_url);
    await tx.objectStore('media').put({
      key: mediaKey(id, m.media_id), post_id: id, media_id: m.media_id, position: m.position, type: m.type,
      source_url: m.source_url, ext: v.ok ? v.ext : null, status: m.status, attempts: 0, download_id: null,
      local_name: null, error_code: m.error_code, updated_at: nowIso,
    });
  }
  const jobs = tx.objectStore('jobs');
  await jobs.put(newJob(jobIds.post(id), 'post', id, null, nowMs));
  for (const m of media) {
    if (m.status === 'queued') await jobs.put(newJob(jobIds.media(id, m.media_id), 'media', id, m.media_id, nowMs));
  }
}

/** Same end state as a like that was skipped from the start: nothing is stored. A saved post is kept. */
async function dropUnresolved(tx: IntakeTx, cap: CaptureRecord): Promise<void> {
  await tx.objectStore('captures').delete(cap.key);
  const postRec = await tx.objectStore('posts').get(postKey(cap.post_id));
  if (postRec && postRec.post === null) await tx.objectStore('posts').delete(postRec.key);
}

export async function handleLikeObserved(deps: IntakeDeps, ev: LikeEvent): Promise<IntakeOutcome> {
  const settings = await deps.getSettings();
  if (!settings.autoSave) return 'disabled';
  const seen = await deps.cache.get(ev.tabId, ev.postId); // non-IndexedDB await: do it before opening the transaction
  const now = deps.now();
  const cookie = ev.cookieStoreId ?? 'default';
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
  if (!seen && !alreadySaved) {
    if (!existing) {
      await tx.objectStore('captures').put({
        key: capKey, cookie_store_id: cookie, post_id: postId, source: 'like_event',
        first_detected_at: ev.observedAt, unresolved: true,
      });
    }
    if (!postRec) {
      await tx.objectStore('posts').put({
        key: postKey(postId), post_id: postId, post: null, status: 'unresolved',
        result_seq: 0, last_result: null, created_at: now.toISOString(), updated_at: now.toISOString(),
      });
    }
    await tx.done;
    return 'unresolved';
  }
  if (seen && skippedBySetting(seen.post, settings)) {
    if (existing) await dropUnresolved(tx, existing);
    await tx.done;
    return 'skipped_by_setting';
  }
  const captured = seen && !alreadySaved;
  if (captured) {
    await writePostGraph(tx, { ...seen.post, like_observed_at: ev.observedAt }, settings, now.toISOString(), now.getTime());
  }
  await tx.objectStore('captures').put({
    key: capKey, cookie_store_id: cookie, post_id: postId, source: 'like_event',
    first_detected_at: existing?.first_detected_at ?? stale?.first_detected_at ?? ev.observedAt, unresolved: false,
  });
  await tx.done;
  if (!captured) return 'already_captured';
  reportGaps(deps, seen);
  return existing || stale ? 'resolved' : 'created';
}

/**
 * Caches the seen posts, then rescues captures that were unresolved: if the viewer had already liked the post
 * (legacy.favorited), the earlier observed like is completed. A post is never saved merely because it was displayed.
 */
export async function handlePostsSeen(
  deps: IntakeDeps,
  ev: { tabId: number; cookieStoreId: string | null; seen: SeenPost[] },
): Promise<number> {
  await deps.cache.putMany(ev.tabId, ev.seen);
  const settings = await deps.getSettings();
  if (!settings.autoSave) return 0;
  const now = deps.now();
  const cookie = ev.cookieStoreId ?? 'default';
  let resolved = 0;
  for (const s of ev.seen) {
    if (s.favorited !== true) continue;
    try {
      if (await resolveSeen(deps, s, cookie, settings, now)) resolved += 1;
    } catch {
      // One bad post must not hide the others, nor the work already queued for them.
      report(deps, { kind: 'listener_error' });
    }
  }
  return resolved;
}

/** Resolves the unresolved capture of one post, if there is one. All or nothing. */
async function resolveSeen(deps: IntakeDeps, s: SeenPost, cookie: string, settings: Settings, now: Date): Promise<boolean> {
  const tx = intakeTx(deps.db);
  let captured = false;
  try {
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
  } catch (e) {
    // Without this, the records written before the error would be committed.
    tx.done.catch(() => undefined);
    try {
      tx.abort();
    } catch {
      // already finished
    }
    throw e;
  }
  if (captured) reportGaps(deps, s);
  return true;
}
