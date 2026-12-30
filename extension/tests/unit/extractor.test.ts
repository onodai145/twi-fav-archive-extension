import { describe, it, expect } from 'vitest';
import { extractTweetNodes, mayContainTweets } from '../../src/adapters/x/extractor';
import { rawTweet } from '../helpers/builders';

describe('extractTweetNodes', () => {
  it('finds tweets nested anywhere and dedupes by rest_id (outer first)', () => {
    const quoted = rawTweet({ rest_id: '2000000000000000002' });
    const outer = rawTweet({ quoted_status_result: { result: quoted } });
    const json = { data: { home: { entries: [{ content: { tweet_results: { result: outer } } }] } } };
    const nodes = extractTweetNodes(json);
    expect(nodes.map((n) => n.rest_id)).toEqual(['2000000000000000001', '2000000000000000002']);
  });
  it('ignores objects that only look like users (rest_id without legacy.full_text)', () => {
    const json = { user: { rest_id: '1', legacy: { screen_name: 'a' } } };
    expect(extractTweetNodes(json)).toEqual([]);
  });
  it('survives non-object input and deep nesting', () => {
    expect(extractTweetNodes(null)).toEqual([]);
    expect(extractTweetNodes('x')).toEqual([]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let deep: any = rawTweet();
    for (let i = 0; i < 100; i++) deep = { a: deep };
    expect(() => extractTweetNodes(deep)).not.toThrow();
  });
});

describe('mayContainTweets', () => {
  it('is a cheap pre-check on the raw text', () => {
    expect(mayContainTweets('{"legacy":{"full_text":"x"}}')).toBe(true);
    expect(mayContainTweets('{"data":{"favorite_tweet":"Done"}}')).toBe(false);
  });
});
