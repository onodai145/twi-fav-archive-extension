export const SCHEMA_VERSION = 1 as const;
export const PLATFORM = 'x' as const;

export type MediaType = 'photo' | 'video' | 'animated_gif' | 'unknown';
export type MediaStatus =
  | 'queued' | 'downloading' | 'retry_wait' | 'completed' | 'failed' | 'unsupported';
export type PostStatus = 'unresolved' | 'in_progress' | 'completed' | 'partial';
export type JobKind = 'post' | 'media' | 'result';
export type JobState = MediaStatus | 'cancelled';

export interface Author {
  id: string | null;
  username: string | null;
  display_name: string | null;
}

export interface PostMedia {
  media_id: string;
  position: number;
  type: MediaType;
  source_url: string | null;
  local_path: string | null;
  mime_type: string | null;
  status: MediaStatus;
  error_code: string | null;
}

export interface Post {
  schema_version: typeof SCHEMA_VERSION;
  platform: typeof PLATFORM;
  post_id: string;
  post_url: string | null;
  author: Author;
  text: string | null;
  created_at: string | null;
  captured_at: string;
  capture_source: 'like_event';
  account_id: null;
  like_observed_at: string | null;
  hashtags: string[];
  links: string[];
  quoted_post_id: string | null;
  quoted_post_url: string | null;
  tags: string[];
  media: PostMedia[];
}

/** Data the response should have held but that could not be read. Reported in diagnostics, never archived. */
export type PostGap = 'missing_links' | 'missing_author';

/** A normalized post plus whether the viewer had already liked it (legacy.favorited). */
export interface SeenPost {
  post: Post;
  favorited: boolean | null;
  gaps?: PostGap[];
  /** Set when seen as a repost: `post` is the original, and a like may name the repost's id. */
  repostId?: string;
}

export interface ResultSnapshot {
  schema_version: typeof SCHEMA_VERSION;
  platform: typeof PLATFORM;
  post_id: string;
  post_status: PostStatus;
  media: { media_id: string; local_path: string | null; status: MediaStatus; error_code: string | null }[];
}
