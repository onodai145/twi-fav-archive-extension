import { PLATFORM, SCHEMA_VERSION, type Post, type SeenPost } from '../../src/archive/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function photoEntity(id: string, file: string): Record<string, any> {
  return { id_str: id, type: 'photo', media_url_https: `https://pbs.twimg.com/media/${file}` };
}

export function videoEntity(
  id: string,
  variants: { content_type: string; url: string; bitrate?: number }[],
  type: 'video' | 'animated_gif' = 'video',
): Record<string, any> {
  return {
    id_str: id,
    type,
    media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/1/img/T.jpg',
    video_info: { variants },
  };
}

/** Synthetic tweet node (hand-written guess at X's shape; not a real response). */
export function rawTweet(over: Record<string, any> = {}): Record<string, any> {
  return {
    __typename: 'Tweet',
    rest_id: '2000000000000000001',
    core: {
      user_results: {
        result: { rest_id: '900000000000000001', legacy: { screen_name: 'example_user', name: 'Example User' } },
      },
    },
    legacy: {
      full_text: 'sample text',
      created_at: 'Tue Dec 29 09:00:00 +0000 2026',
      favorited: true,
      entities: { hashtags: [{ text: 'sample' }], urls: [{ expanded_url: 'https://example.com/a' }] },
      ...(over.legacy ?? {}),
    },
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'legacy')),
  };
}

export function seenPost(id: string, over: Partial<Post> = {}, favorited: boolean | null = null): SeenPost {
  return {
    favorited,
    post: {
      schema_version: SCHEMA_VERSION,
      platform: PLATFORM,
      post_id: id,
      post_url: `https://x.com/example_user/status/${id}`,
      author: { id: '900000000000000001', username: 'example_user', display_name: 'Example User' },
      text: 'sample text',
      created_at: '2026-12-29T09:00:00Z',
      captured_at: '2026-12-29T09:01:00Z',
      capture_source: 'like_event',
      account_id: null,
      like_observed_at: null,
      hashtags: [],
      links: [],
      quoted_post_id: null,
      quoted_post_url: null,
      tags: [],
      media: [],
      ...over,
    },
  };
}
