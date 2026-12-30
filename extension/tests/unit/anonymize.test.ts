import { describe, it, expect } from 'vitest';
import { anonymizeResponse, findLeaks } from '../../../scripts/anonymize-lib';
import { extractTweetNodes } from '../../src/adapters/x/extractor';
import { normalizeTweet } from '../../src/adapters/x/normalizer';
import { photoEntity, rawTweet, videoEntity } from '../helpers/builders';

const REAL = {
  id: '1876543210987654321',
  user: '1234509876543210',
  screen: 'real_person_x',
  name: 'Real Person',
  text: 'a very private sentence',
  url: 'https://private.example.org/secret/path',
  mediaFile: 'RealMediaFileAbC123.jpg',
  createdAt: 'Tue Dec 29 09:41:37 +0000 2026',
};

const realTweet = () =>
  rawTweet({
    rest_id: REAL.id,
    core: { user_results: { result: { rest_id: REAL.user, legacy: { screen_name: REAL.screen, name: REAL.name, location: 'Tokyo' } } } },
    legacy: {
      full_text: REAL.text,
      created_at: REAL.createdAt,
      favorited: true,
      user_id_str: REAL.user,
      entities: { hashtags: [{ text: 'tag1' }], urls: [{ expanded_url: REAL.url }] },
      extended_entities: {
        media: [
          photoEntity('5550001112223334445', REAL.mediaFile),
          videoEntity('5550001112223334446', [
            { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/9/pl/real.m3u8' },
            { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/9/vid/avc1/1280x720/realvideo.mp4', bitrate: 950000 },
          ]),
        ],
      },
    },
    auth_token: 'SECRET_TOKEN_VALUE',
    source: '<a href="https://x.com">Twitter Web App</a>',
  });
const wrap = () => ({ data: { home: { items: [{ content: { itemContent: { tweet_results: { result: realTweet() } } } }] } } });

describe('anonymizeResponse', () => {
  it('removes every identifying value and every non-allowlisted field', () => {
    const { output, originals, syntheticIds } = anonymizeResponse(wrap());
    const text = JSON.stringify(output);
    for (const v of [REAL.id, REAL.user, REAL.screen, REAL.name, REAL.text, 'private.example.org', REAL.mediaFile, 'realvideo', 'Tokyo', 'SECRET_TOKEN_VALUE', 'Twitter Web App', 'user_id_str', REAL.createdAt, '09:41:37', '2026']) {
      expect(text).not.toContain(v);
    }
    expect(findLeaks(JSON.parse(text), originals, syntheticIds)).toEqual([]);
  });
  it('keeps a shape that the normalizer still understands', () => {
    const { output } = anonymizeResponse(wrap());
    const nodes = extractTweetNodes(output);
    expect(nodes).toHaveLength(1);
    const sp = normalizeTweet(nodes[0]!, '2026-12-29T09:01:00Z')!;
    expect(sp.post.post_id).toBe('2000000000000000001');
    expect(sp.post.author.username).toBe('user_1');
    expect(sp.post.text).toBe('sample text 1');
    expect(sp.favorited).toBe(true);
    expect(sp.post.media.map((m) => m.type)).toEqual(['photo', 'video']);
    expect(sp.post.media[0]!.source_url).toBe('https://pbs.twimg.com/media/MEDIA1?format=jpg&name=orig');
    expect(sp.post.media[1]!.source_url).toMatch(/^https:\/\/video\.twimg\.com\/ext_tw_video\/\d+\/vid\/avc1\/1280x720\/V\d+\.mp4$/);
  });
  it('is deterministic and maps one real id to one synthetic id', () => {
    const a = anonymizeResponse(wrap());
    const b = anonymizeResponse(wrap());
    expect(JSON.stringify(a.output)).toBe(JSON.stringify(b.output));
  });
  it('replaces every post date with a synthetic one that the normalizer still parses', () => {
    const shared = 'Mon Dec 28 11:22:33 +0000 2026';
    const quoted = 'Sun Dec 27 04:05:06 +0000 2026';
    const account = 'Wed Mar 11 07:08:09 +0000 2015';
    const tweet = (rest_id: string, created_at: string, over: Record<string, unknown> = {}) =>
      rawTweet({
        rest_id,
        core: { user_results: { result: { rest_id: REAL.user, legacy: { screen_name: REAL.screen, created_at: account } } } },
        legacy: { created_at, full_text: 'private words', entities: {} },
        ...over,
      });
    const input = {
      data: [
        tweet('1876543210000000001', shared, {
          quoted_status_result: { result: tweet('1876543210000000002', quoted) },
          retweeted_status_result: { result: tweet('1876543210000000003', REAL.createdAt) },
        }),
        tweet('1876543210000000004', shared),
      ],
    };
    const { output, originals, syntheticIds } = anonymizeResponse(input);
    const text = JSON.stringify(output);
    for (const v of [shared, quoted, account, REAL.createdAt, '11:22:33', '04:05:06', '07:08:09', '09:41:37', '2026', '2015']) {
      expect(text).not.toContain(v);
    }
    expect(originals).toEqual(expect.arrayContaining([shared, quoted, REAL.createdAt]));
    expect(findLeaks(JSON.parse(text), originals, syntheticIds)).toEqual([]);

    const dates = new Map(
      extractTweetNodes(output).map((n) => [n.rest_id, normalizeTweet(n, '2026-12-29T09:01:00Z')!.post.created_at]),
    );
    expect(dates.size).toBe(4);
    for (const d of dates.values()) expect(d).toMatch(/^2000-01-01T00:00:\d{2}Z$/);
    // Same real date -> same synthetic date; different real dates stay different.
    expect(new Set(dates.values()).size).toBe(3);
    expect(output.data.fixture_nodes[0]!.legacy.created_at).toBe('Sat Jan 01 00:00:01 +0000 2000');
  });
  it('does not pass free-form strings through type, content_type or created_at', () => {
    const node = rawTweet({
      legacy: {
        created_at: 'posted by real_person_x',
        extended_entities: {
          media: [
            { id_str: '5550001112223334445', type: 'leaky_type_value' },
            videoEntity('5550001112223334446', [{ content_type: 'leaky_content_type', url: 'https://video.twimg.com/a.bin' }]),
          ],
        },
      },
    });
    const text = JSON.stringify(anonymizeResponse({ data: node }).output);
    for (const v of ['real_person_x', 'leaky_type_value', 'leaky_content_type']) expect(text).not.toContain(v);
    expect(text).toContain('"type":"unknown"');
    expect(text).not.toContain('created_at');
  });
  it('returns nothing but an empty list for a response without tweets', () => {
    expect(anonymizeResponse({ data: { viewer: {} } }).output.data.fixture_nodes).toEqual([]);
  });
});

describe('findLeaks', () => {
  const ID = '2000000000000000001';
  const wrapNode = (node: unknown) => ({ data: { fixture_nodes: [node] } });
  const at = (path: string) => `$.data.fixture_nodes[0].${path}`;
  const user = (legacy: unknown) => ({ core: { user_results: { result: { legacy } } } });

  it('does not block a clean output because a real value is a common word', () => {
    const input = rawTweet({
      rest_id: REAL.id,
      core: { user_results: { result: { rest_id: REAL.user, legacy: { screen_name: 'media', name: 'User' } } } },
      legacy: {
        full_text: 'text',
        created_at: REAL.createdAt,
        entities: { hashtags: [{ text: 'photo' }, { text: 'a' }], urls: [{ expanded_url: 'https://example.com/' }] },
        extended_entities: { media: [photoEntity('5550001112223334445', REAL.mediaFile)] },
      },
    });
    const { output, originals, syntheticIds } = anonymizeResponse({ data: input });
    expect(originals).toEqual(expect.arrayContaining(['photo', 'User', 'a', 'media', 'text']));
    expect(findLeaks(output, originals, syntheticIds)).toEqual([]);
  });
  it('detects a two-character real name that was copied through', () => {
    const node = rawTweet({ rest_id: REAL.id, core: { user_results: { result: { rest_id: REAL.user, legacy: { screen_name: REAL.screen, name: 'Li' } } } } });
    const { output, originals, syntheticIds } = anonymizeResponse({ data: node });
    output.data.fixture_nodes[0]!.core.user_results.result.legacy.name = 'Li';
    expect(findLeaks(output, originals, syntheticIds)).toEqual([
      `original_value at ${at('core.user_results.result.legacy.name')}`,
      `unexpected_string at ${at('core.user_results.result.legacy.name')}`,
    ]);
  });
  it('detects a real value that happens to look synthetic', () => {
    expect(findLeaks(wrapNode(user({ screen_name: 'user_7' })), ['user_7'], [])).toEqual([
      `original_value at ${at('core.user_results.result.legacy.screen_name')}`,
    ]);
  });
  it('compares by equality, and not against enum fields', () => {
    const node = { legacy: { full_text: 'sample text 1', extended_entities: { media: [{ type: 'photo' }] } } };
    expect(findLeaks(wrapNode(node), ['photo', 'sample', 'text'], [])).toEqual([]);
  });

  it.each([
    ['full_text', { legacy: { full_text: 'sample text 1 and more' } }, 'legacy.full_text'],
    ['text of a hashtag', { legacy: { entities: { hashtags: [{ text: 'cats' }] } } }, 'legacy.entities.hashtags[0].text'],
    ['type', { legacy: { extended_entities: { media: [{ type: 'Li' }] } } }, 'legacy.extended_entities.media[0].type'],
    ['content_type', { legacy: { video_info: { variants: [{ content_type: 'x' }] } } }, 'legacy.video_info.variants[0].content_type'],
    ['created_at', { legacy: { created_at: REAL.createdAt } }, 'legacy.created_at'],
    ['media_url_https', { legacy: { media: [{ media_url_https: 'https://pbs.twimg.com/media/Real.jpg' }] } }, 'legacy.media[0].media_url_https'],
    ['a container key', { legacy: { entities: { hashtags: ['x'] } } }, 'legacy.entities.hashtags[0]'],
    ['a number of digits no synthetic value has', user({ screen_name: 'user_1876543210987654321' }), 'core.user_results.result.legacy.screen_name'],
    ['a credential', { legacy: { full_text: 'Bearer abc' } }, 'legacy.full_text'],
  ])('detects an unknown string under %s', (_n, node, path) => {
    expect(findLeaks(wrapNode(node), [], [])).toEqual([`unexpected_string at ${at(path)}`]);
  });
  it('detects a key that is not part of the projected shape, without echoing it', () => {
    for (const key of ['real_person_x', 'auth_token', 'constructor']) {
      expect(findLeaks(wrapNode({ [key]: 'v' }), [], [])).toEqual([`unexpected_key at ${at('<unknown>')}`]);
    }
  });
  it('checks ids against the synthetic set, as strings and as numbers', () => {
    expect(findLeaks(wrapNode({ rest_id: ID }), [], [ID])).toEqual([]);
    expect(findLeaks(wrapNode({ rest_id: REAL.id }), [], [ID])).toEqual([`unknown_id at ${at('rest_id')}`]);
    expect(findLeaks(wrapNode({ legacy: { quoted_status_id_str: 'abc' } }), [], [ID])).toEqual([`unknown_id at ${at('legacy.quoted_status_id_str')}`]);
    expect(findLeaks(wrapNode({ rest_id: 12345 }), [], [ID])).toEqual([`unexpected_value at ${at('rest_id')}`]);
  });
  it('accepts numbers and booleans only where the projection writes them', () => {
    const variant = (bitrate: unknown) => wrapNode({ legacy: { video_info: { variants: [{ bitrate }] } } });
    expect(findLeaks(variant(950000), [], [])).toEqual([]);
    expect(findLeaks(variant(1234509876543210), [], [])).toEqual([`unexpected_value at ${at('legacy.video_info.variants[0].bitrate')}`]);
    expect(findLeaks(wrapNode({ legacy: { favorited: true } }), [], [])).toEqual([]);
    expect(findLeaks(wrapNode({ legacy: { full_text: true } }), [], [])).toEqual([`unexpected_value at ${at('legacy.full_text')}`]);
  });
  it('never echoes a leaked value', () => {
    const leaks = findLeaks(wrapNode(user({ screen_name: REAL.screen, name: REAL.name })), [REAL.screen, REAL.name], []);
    expect(leaks).toHaveLength(4);
    for (const v of [REAL.screen, REAL.name]) expect(leaks.join()).not.toContain(v);
  });
});
