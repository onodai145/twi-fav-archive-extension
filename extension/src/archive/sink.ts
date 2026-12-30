import type { Post, ResultSnapshot } from './types';

// Handles are not stable across browser restarts: callers should check `filename` to confirm the save is theirs.
export type SaveStatus =
  | { state: 'in_progress'; filename?: string }
  | { state: 'complete'; filename: string; size: number | null }
  | { state: 'interrupted'; error: string | null; filename?: string }
  | { state: 'missing' };

/**
 * Where archived data goes. Phase 1 has one implementation (LocalSink); a remote sink can implement the
 * same interface later. `relativePath` is relative to the sink's root; `handle` identifies a started save.
 */
export interface ArchiveSink {
  savePost(relativePath: string, post: Post): Promise<number>;
  saveResult(relativePath: string, snapshot: ResultSnapshot): Promise<number>;
  saveMedia(relativePath: string, url: string): Promise<number>;
  status(handle: number): Promise<SaveStatus>;
  release(handle: number): void;
}
