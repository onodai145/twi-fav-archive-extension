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
};

const realTweet = () =>
  rawTweet({
    rest_id: REAL.id,
    core: { user_results: { result: { rest_id: REAL.user, legacy: { screen_name: REAL.screen, name: REAL.name, location: 'Tokyo' } } } },
    legacy: {
      full_text: REAL.text,
      created_at: 'Tue Dec 29 09:00:00 +0000 2026',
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
    for (const v of [REAL.id, REAL.user, REAL.screen, REAL.name, REAL.text, 'private.example.org', REAL.mediaFile, 'realvideo', 'Tokyo', 'SECRET_TOKEN_VALUE', 'Twitter Web App', 'user_id_str']) {
      expect(text).not.toContain(v);
    }
    expect(findLeaks(text, originals, syntheticIds)).toEqual([]);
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
  it('flags an original value that survived, without echoing it', () => {
    const leaks = findLeaks('{"x":"real_person_x"}', ['real_person_x'], []);
    expect(leaks).toEqual(['original_value']);
  });
  it('flags a long digit run that is not a synthetic id', () => {
    expect(findLeaks('{"id":"1876543210987654321"}', [], ['2000000000000000001'])).toEqual(['unknown_long_number']);
    expect(findLeaks('{"id":"2000000000000000001"}', [], ['2000000000000000001'])).toEqual([]);
  });
  it('flags credential-looking strings', () => {
    expect(findLeaks('{"h":"Bearer abc"}', [], [])).toEqual(['credential_marker']);
    expect(findLeaks('{"h":"ct0=abc"}', [], [])).toEqual(['credential_marker']);
    expect(findLeaks('{"h":"auth_token"}', [], [])).toEqual(['credential_marker']);
  });
  it('flags a surviving original that JSON escaping rewrites', () => {
    const original = 'first line\nsaid "secret" C:\\path';
    expect(findLeaks(JSON.stringify({ x: original }), [original], [])).toEqual(['original_value']);
  });
  it('ignores very short originals that would match by chance', () => {
    expect(findLeaks('{"a":"ab"}', ['ab'], [])).toEqual([]);
  });
});
