import { describe, it, expect } from 'vitest';
import { normalizeTweet, parseXDate } from '../../src/adapters/x/normalizer';
import { rawTweet, photoEntity, videoEntity } from '../helpers/builders';

const AT = '2026-12-29T09:01:00Z';

describe('parseXDate', () => {
  it('converts X dates to UTC RFC 3339', () => {
    expect(parseXDate('Tue Dec 29 09:00:00 +0000 2026')).toBe('2026-12-29T09:00:00Z');
    expect(parseXDate('Tue Dec 29 18:00:00 +0900 2026')).toBe('2026-12-29T09:00:00Z');
  });
  it('returns null for anything else', () => {
    expect(parseXDate('2026-12-29')).toBeNull();
    expect(parseXDate(undefined)).toBeNull();
  });
});

describe('normalizeTweet', () => {
  it('maps the basic fields', () => {
    const s = normalizeTweet(rawTweet(), AT)!;
    expect(s.favorited).toBe(true);
    expect(s.post).toMatchObject({
      schema_version: 1, platform: 'x', post_id: '2000000000000000001',
      post_url: 'https://x.com/example_user/status/2000000000000000001',
      author: { id: '900000000000000001', username: 'example_user', display_name: 'Example User' },
      text: 'sample text', created_at: '2026-12-29T09:00:00Z', captured_at: AT,
      capture_source: 'like_event', account_id: null, like_observed_at: null,
      hashtags: ['sample'], links: ['https://example.com/a'], media: [],
    });
  });
  it('prefers the note_tweet full text for long posts', () => {
    const n = rawTweet({ note_tweet: { note_tweet_results: { result: { text: 'long full text' } } } });
    expect(normalizeTweet(n, AT)!.post.text).toBe('long full text');
  });
  it('uses null (not a made-up value) when the author or dates are missing', () => {
    const n = rawTweet({ core: undefined, legacy: { created_at: 'garbage' } });
    const p = normalizeTweet(n, AT)!.post;
    expect(p.author).toEqual({ id: null, username: null, display_name: null });
    expect(p.post_url).toBeNull();
    expect(p.created_at).toBeNull();
  });
  it('returns null when there is no usable post id', () => {
    expect(normalizeTweet(rawTweet({ rest_id: 'abc' }), AT)).toBeNull();
  });
  it('reads the author from core.screen_name too (newer shape)', () => {
    const n = rawTweet({ core: { user_results: { result: { rest_id: '9', core: { screen_name: 'new_shape', name: 'N' } } } } });
    expect(normalizeTweet(n, AT)!.post.author.username).toBe('new_shape');
  });
  it('records the quoted post id and url', () => {
    const q = rawTweet({ rest_id: '2000000000000000002' });
    const n = rawTweet({ quoted_status_result: { result: q } });
    const p = normalizeTweet(n, AT)!.post;
    expect(p.quoted_post_id).toBe('2000000000000000002');
    expect(p.quoted_post_url).toBe('https://x.com/example_user/status/2000000000000000002');
  });
  it('maps photos to ?format=<ext>&name=orig and keeps order and ids', () => {
    const n = rawTweet({ legacy: { extended_entities: { media: [photoEntity('11', 'AAA.jpg'), photoEntity('12', 'BBB.png')] } } });
    const media = normalizeTweet(n, AT)!.post.media;
    expect(media.map((m) => [m.position, m.media_id, m.status])).toEqual([[1, '11', 'queued'], [2, '12', 'queued']]);
    expect(media[0]!.source_url).toBe('https://pbs.twimg.com/media/AAA?format=jpg&name=orig');
    expect(media[0]!.mime_type).toBe('image/jpeg');
    expect(media[1]!.source_url).toBe('https://pbs.twimg.com/media/BBB?format=png&name=orig');
  });
  it('does not cap the number of media (9 photos)', () => {
    const many = Array.from({ length: 9 }, (_, i) => photoEntity(String(100 + i), `P${i}.jpg`));
    const n = rawTweet({ legacy: { extended_entities: { media: many } } });
    expect(normalizeTweet(n, AT)!.post.media).toHaveLength(9);
  });
  it('picks the highest-bitrate mp4 for videos and ignores HLS', () => {
    const v = videoEntity('21', [
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a/pl.m3u8' },
      { content_type: 'video/mp4', bitrate: 632000, url: 'https://video.twimg.com/a/480.mp4' },
      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/a/720.mp4' },
    ]);
    const m = normalizeTweet(rawTweet({ legacy: { extended_entities: { media: [v] } } }), AT)!.post.media[0]!;
    expect(m).toMatchObject({ type: 'video', source_url: 'https://video.twimg.com/a/720.mp4', mime_type: 'video/mp4', status: 'queued' });
  });
  it('keeps a GIF as mp4 (bitrate 0)', () => {
    const g = videoEntity('31', [{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/g/a.mp4' }], 'animated_gif');
    const m = normalizeTweet(rawTweet({ legacy: { extended_entities: { media: [g] } } }), AT)!.post.media[0]!;
    expect(m).toMatchObject({ type: 'animated_gif', status: 'queued' });
  });
  it('marks HLS-only videos as unsupported', () => {
    const v = videoEntity('22', [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a/pl.m3u8' }]);
    const m = normalizeTweet(rawTweet({ legacy: { extended_entities: { media: [v] } } }), AT)!.post.media[0]!;
    expect(m).toMatchObject({ status: 'unsupported', error_code: 'no_mp4_variant', source_url: null });
  });
  it('marks media from other hosts and unknown types as unsupported', () => {
    const evil = { id_str: '41', type: 'photo', media_url_https: 'https://evil.example/media/A.jpg' };
    const weird = { id_str: '42', type: 'hologram' };
    const n = rawTweet({ legacy: { extended_entities: { media: [evil, weird] } } });
    const [a, b] = normalizeTweet(n, AT)!.post.media;
    expect(a).toMatchObject({ status: 'unsupported', error_code: 'host_not_allowed' });
    expect(b).toMatchObject({ type: 'unknown', status: 'unsupported', error_code: 'unknown_media_type' });
  });
  it('handles a mixed photo + video post', () => {
    const v = videoEntity('51', [{ content_type: 'video/mp4', bitrate: 1, url: 'https://video.twimg.com/a/v.mp4' }]);
    const n = rawTweet({ legacy: { extended_entities: { media: [photoEntity('50', 'M.jpg'), v] } } });
    expect(normalizeTweet(n, AT)!.post.media.map((m) => m.type)).toEqual(['photo', 'video']);
  });
  describe('gaps', () => {
    const TCO = 'https://t.co/AbC123';
    const gapsOf = (over: Record<string, unknown>) => normalizeTweet(rawTweet(over), AT)!.gaps;
    const note = (text: string, urls?: unknown) => ({
      note_tweet: { note_tweet_results: { result: { text, ...(urls ? { entity_set: { urls } } : {}) } } },
    });
    const url = { url: TCO, expanded_url: 'https://example.com/a' };

    it('is empty for a complete post', () => {
      expect(gapsOf({})).toEqual([]);
      expect(gapsOf({ legacy: { full_text: `see ${TCO}`, entities: { urls: [url] } } })).toEqual([]);
    });
    it.each([
      ['no urls key', { hashtags: [] }],
      ['another url only', { urls: [{ ...url, url: 'https://t.co/Other1' }] }],
      ['an entry without an expanded URL', { urls: [{ url: TCO }] }],
      ['malformed entries', { urls: [null, 'x', { url: 5 }] }],
      ['a malformed list', { urls: {} }],
    ])('reports a t.co link in the text with %s', (_n, entities) => {
      expect(gapsOf({ legacy: { full_text: `see ${TCO}`, entities } })).toEqual(['missing_links']);
    });
    it('does not flag the link that an ordinary media post carries in its text', () => {
      const photo = { ...photoEntity('11', 'A.jpg'), url: TCO };
      expect(gapsOf({ legacy: { full_text: `hi ${TCO}`, entities: { media: [photo] }, extended_entities: { media: [photo] } } })).toEqual([]);
      expect(gapsOf({ legacy: { full_text: `hi ${TCO}`, entities: { media: [photo] } } })).toEqual([]);
      expect(gapsOf({ legacy: { full_text: `hi ${TCO}`, entities: {}, extended_entities: { media: [null, photo] } } })).toEqual([]);
    });
    it('checks a long post against its own entities', () => {
      const legacy = { full_text: `cut ${TCO}`, entities: { urls: [url] } };
      expect(gapsOf({ legacy, ...note(`long ${TCO}`, [url]) })).toEqual([]);
      expect(gapsOf({ legacy, ...note(`long ${TCO}`) })).toEqual(['missing_links']);
      // Only the text that is used counts.
      expect(gapsOf({ legacy: { full_text: `cut ${TCO}`, entities: {} }, ...note('long, no link') })).toEqual([]);
    });
    it('reports an unreadable screen name or display name', () => {
      const user = (legacy: unknown) => ({ core: { user_results: { result: { rest_id: '9', legacy } } } });
      expect(gapsOf({ core: undefined })).toEqual(['missing_author']);
      expect(gapsOf(user({ name: 'N' }))).toEqual(['missing_author']);
      expect(gapsOf(user({ screen_name: 'n' }))).toEqual(['missing_author']);
    });
  });
  it('does not throw on malformed media containers', () => {
    for (const media of [{}, 'x']) {
      const n = rawTweet({ legacy: { extended_entities: { media } } });
      expect(normalizeTweet(n, AT)!.post.media).toEqual([]);
    }
  });
  it('skips non-object media elements', () => {
    const n = rawTweet({ legacy: { extended_entities: { media: [null, 'x', photoEntity('60', 'Z.jpg')] } } });
    const media = normalizeTweet(n, AT)!.post.media;
    expect(media.map((m) => m.media_id)).toEqual(['60']);
  });
});

const ORIGINAL = '1999999999999999999';
const REPOST = '2000000000000000001';

const original = (over: Record<string, any> = {}) =>
  rawTweet({
    rest_id: ORIGINAL,
    core: { user_results: { result: { rest_id: '900000000000000002', legacy: { screen_name: 'original_user', name: 'Original User' } } } },
    legacy: { full_text: 'full original text', favorited: false, extended_entities: { media: [photoEntity('11', 'A.jpg')] } },
    ...over,
  });
const repost = (result: unknown, legacy: Record<string, unknown> = {}) =>
  rawTweet({ rest_id: REPOST, legacy: { full_text: 'RT @original_user: full…', favorited: false, retweeted_status_result: { result }, ...legacy } });

describe('normalizeTweet: reposts', () => {
  it('returns the original post and remembers the repost id', () => {
    const s = normalizeTweet(repost(original()), AT)!;
    expect(s.repostId).toBe(REPOST);
    expect(s.post).toMatchObject({
      post_id: ORIGINAL,
      post_url: `https://x.com/original_user/status/${ORIGINAL}`,
      author: { username: 'original_user' },
      text: 'full original text',
    });
    expect(s.post.media).toHaveLength(1);
  });

  it('unwraps a visibility wrapper around the original', () => {
    const s = normalizeTweet(repost({ __typename: 'TweetWithVisibilityResults', tweet: original() }), AT)!;
    expect(s.post.post_id).toBe(ORIGINAL);
  });

  it.each([
    ['on the repost', true, false],
    ['on the original', false, true],
  ])('counts as liked when favorited is set %s', (_n, onRepost, onOriginal) => {
    const node = repost(original({ legacy: { full_text: 'x', favorited: onOriginal } }), { favorited: onRepost });
    expect(normalizeTweet(node, AT)!.favorited).toBe(true);
  });

  it.each([
    ['missing', undefined],
    ['a tombstone', { __typename: 'TweetTombstone' }],
    ['without text', { rest_id: ORIGINAL }],
  ])('never stores the repost itself when the original is %s', (_n, result) => {
    expect(normalizeTweet(repost(result), AT)).toBeNull();
  });

  it('treats a repost that only names the original as unreadable', () => {
    const node = rawTweet({ rest_id: REPOST, legacy: { full_text: 'RT @x: y', retweeted_status_id_str: ORIGINAL } });
    expect(normalizeTweet(node, AT)).toBeNull();
  });

  it('keeps a post that merely starts with "RT @"', () => {
    const s = normalizeTweet(rawTweet({ legacy: { full_text: 'RT @someone: typed by hand' } }), AT)!;
    expect(s.post.post_id).toBe(REPOST);
    expect(s.repostId).toBeUndefined();
  });
});

describe('normalizeTweet: HTML escapes in the text', () => {
  const textOf = (node: Record<string, any>) => normalizeTweet(node, AT)!.post.text;

  it('turns the escapes X sends back into the characters shown on screen', () => {
    expect(textOf(rawTweet({ legacy: { full_text: 'a &lt;b&gt; &amp; c' } }))).toBe('a <b> & c');
  });

  it('does the same for long posts', () => {
    const note_tweet = { note_tweet_results: { result: { text: 'long &lt;b&gt; &amp; c' } } };
    expect(textOf(rawTweet({ note_tweet }))).toBe('long <b> & c');
  });

  it('decodes only once, so an escape typed by the author stays as typed', () => {
    expect(textOf(rawTweet({ legacy: { full_text: '&amp;lt; &amp;amp;' } }))).toBe('&lt; &amp;');
  });

  it('leaves everything else alone', () => {
    expect(textOf(rawTweet({ legacy: { full_text: '&quot; &#39; &nbsp; & <' } }))).toBe('&quot; &#39; &nbsp; & <');
  });
});
