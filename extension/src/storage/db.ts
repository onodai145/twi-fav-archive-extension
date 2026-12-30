import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { JobKind, JobState, MediaStatus, MediaType, Post, PostStatus } from '../archive/types';
import { runMigrations } from './migrations';

export interface PostRecord {
  key: string; // postKey(post_id)
  post_id: string;
  post: Post | null; // null while unresolved
  status: PostStatus;
  result_seq: number;
  last_result: string | null; // JSON of the last written result snapshot
  created_at: string;
  updated_at: string;
}
export interface MediaRecord {
  key: string; // mediaKey(post_id, media_id)
  post_id: string;
  media_id: string;
  position: number;
  type: MediaType;
  source_url: string | null;
  ext: string | null;
  status: MediaStatus;
  attempts: number;
  download_id: number | null;
  local_name: string | null; // actual file name as saved
  error_code: string | null;
  updated_at: string;
}
export interface CaptureRecord {
  key: string; // captureKey(cookie_store_id, post_id)
  cookie_store_id: string;
  post_id: string;
  source: 'like_event';
  first_detected_at: string;
  unresolved: boolean;
}
export interface JobRecord {
  id: string; // jobIds.*
  kind: JobKind;
  post_id: string;
  media_id: string | null;
  state: JobState;
  attempts: number; // failures so far
  next_run_at: number; // epoch ms
  lease_until: number | null; // epoch ms; set while downloading
  download_id: number | null;
  last_error: string | null;
  payload: { seq: number; json: string } | null; // result jobs: the snapshot being written
}
export interface CounterRecord {
  key: string;
  value: number;
}
export interface EventRecord {
  id?: number;
  at: string;
  kind: string;
  op: string | null;
  detail: string | null;
}

export interface ArchiveSchema extends DBSchema {
  posts: { key: string; value: PostRecord };
  media: { key: string; value: MediaRecord; indexes: { 'by-post': string } };
  captures: { key: string; value: CaptureRecord };
  jobs: { key: string; value: JobRecord; indexes: { 'by-state': JobState; 'by-post': string } };
  counters: { key: string; value: CounterRecord };
  events: { key: number; value: EventRecord };
}
export type ArchiveDb = IDBPDatabase<ArchiveSchema>;

export const DB_NAME = 'x-like-archive';
export const DB_VERSION = 1;

export function openArchiveDb(name: string = DB_NAME): Promise<ArchiveDb> {
  return openDB<ArchiveSchema>(name, DB_VERSION, {
    upgrade(db, oldVersion) {
      runMigrations(db, oldVersion);
    },
  });
}

export const postKey = (postId: string): string => `x:${postId}`;
export const mediaKey = (postId: string, mediaId: string): string => `x:${postId}:${mediaId}`;
export const captureKey = (cookieStoreId: string, postId: string): string => `${cookieStoreId}:x:${postId}`;
export const jobIds = {
  post: (postId: string): string => `post:${postId}`,
  media: (postId: string, mediaId: string): string => `media:${postId}:${mediaId}`,
  result: (postId: string): string => `result:${postId}`,
};

export function newJob(id: string, kind: JobKind, postId: string, mediaId: string | null, nextRunAt: number): JobRecord {
  return {
    id, kind, post_id: postId, media_id: mediaId, state: 'queued', attempts: 0,
    next_run_at: nextRunAt, lease_until: null, download_id: null, last_error: null, payload: null,
  };
}

export const intakeTx = (db: ArchiveDb) => db.transaction(['posts', 'media', 'captures', 'jobs'], 'readwrite');
export type IntakeTx = ReturnType<typeof intakeTx>;
export const workTx = (db: ArchiveDb) => db.transaction(['posts', 'media', 'jobs'], 'readwrite');
export type WorkTx = ReturnType<typeof workTx>;
