import { describe, it, expect } from 'vitest';
import { classifyApiUrl, roleOf, looksLikeUnknownLikeOp } from '../../src/adapters/x/ops';
import { evaluateMutationBody } from '../../src/adapters/x/like-eval';
import { parseTweetId } from '../../src/adapters/x/request-body';
import { RequestRegistry } from '../../src/adapters/x/request-registry';

describe('classifyApiUrl', () => {
  it('reads the operation name from graphql URLs and ignores the queryId', () => {
    expect(classifyApiUrl('https://x.com/i/api/graphql/QID123/FavoriteTweet')).toEqual({
      kind: 'graphql', op: 'FavoriteTweet', queryId: 'QID123',
    });
  });
  it('classifies other /i/api paths as rest', () => {
    expect(classifyApiUrl('https://x.com/i/api/1.1/jot/client_event.json?x=1')).toEqual({
      kind: 'rest', op: 'jot/client_event.json', queryId: null,
    });
  });
  it('rejects other hosts and non-api paths', () => {
    expect(classifyApiUrl('https://evil.example/i/api/graphql/Q/FavoriteTweet')).toBeNull();
    expect(classifyApiUrl('https://x.com/home')).toBeNull();
    expect(classifyApiUrl('nope')).toBeNull();
  });
});

describe('roleOf / looksLikeUnknownLikeOp', () => {
  const g = (op: string) => ({ kind: 'graphql' as const, op, queryId: 'q' });
  it('maps the known operations, POST only', () => {
    expect(roleOf(g('FavoriteTweet'), 'POST')).toBe('like');
    expect(roleOf(g('UnfavoriteTweet'), 'POST')).toBe('unlike');
    expect(roleOf(g('FavoriteTweet'), 'GET')).toBeNull();
    expect(roleOf(g('CreateTweet'), 'POST')).toBeNull();
  });
  it('flags like-ish POST operations that are not in the table (API rename detection)', () => {
    expect(looksLikeUnknownLikeOp(g('CreateLikeV2'), 'POST')).toBe(true);
    expect(looksLikeUnknownLikeOp(g('FavoriteTweet'), 'POST')).toBe(false);
    expect(looksLikeUnknownLikeOp(g('HomeTimeline'), 'POST')).toBe(false);
    expect(looksLikeUnknownLikeOp(g('Likes'), 'GET')).toBe(false);
  });
});

describe('evaluateMutationBody', () => {
  const done = { data: { favorite_tweet: 'Done' } };
  it('succeeds on Done without errors', () => {
    expect(evaluateMutationBody('like', done, 200)).toEqual({ ok: true, reasons: [], statusUnknown: false });
  });
  it('treats an unknown status as neutral, not as a failure', () => {
    expect(evaluateMutationBody('like', done, null)).toEqual({ ok: true, reasons: [], statusUnknown: true });
  });
  it('fails on a known non-2xx status, graphql errors, or a missing marker', () => {
    expect(evaluateMutationBody('like', done, 500).reasons).toEqual(['http_not_2xx']);
    expect(evaluateMutationBody('like', { errors: [{}], data: {} }, 200).reasons).toEqual(['graphql_errors', 'no_done_marker']);
    expect(evaluateMutationBody('like', {}, 200).ok).toBe(false);
    expect(evaluateMutationBody('like', null, 200).ok).toBe(false);
  });
  it('uses the unfavorite marker for unlike', () => {
    expect(evaluateMutationBody('unlike', { data: { unfavorite_tweet: 'Done' } }, 200).ok).toBe(true);
    expect(evaluateMutationBody('unlike', done, 200).ok).toBe(false);
  });
});

describe('parseTweetId', () => {
  const raw = (o: unknown) => ({ raw: [{ bytes: new TextEncoder().encode(JSON.stringify(o)).buffer as ArrayBuffer }] });
  it('reads tweet_id as a string', () => {
    expect(parseTweetId(raw({ variables: { tweet_id: '2000000000000000001' } }))).toEqual({
      tweetId: '2000000000000000001', wasNumber: false,
    });
  });
  it('does not trust a numeric id (precision already lost)', () => {
    const rb = { raw: [{ bytes: new TextEncoder().encode('{"variables":{"tweet_id":2000000000000000001}}').buffer as ArrayBuffer }] };
    expect(parseTweetId(rb)).toEqual({ tweetId: null, wasNumber: true });
  });
  it('returns null for missing, empty or non-JSON bodies', () => {
    expect(parseTweetId(null)).toEqual({ tweetId: null, wasNumber: false });
    expect(parseTweetId({ raw: [] })).toEqual({ tweetId: null, wasNumber: false });
    expect(parseTweetId({ raw: [{ bytes: new TextEncoder().encode('zzz').buffer as ArrayBuffer }] }).tweetId).toBeNull();
  });
});

describe('RequestRegistry', () => {
  it('counts attempts per requestId (Service Worker re-dispatch)', () => {
    const r = new RequestRegistry();
    expect(r.begin('1')).toBe(1);
    expect(r.begin('1')).toBe(2);
    expect(r.begin('2')).toBe(1);
  });
  it('remembers the last status and emits at most once per requestId', () => {
    const r = new RequestRegistry();
    r.begin('1');
    expect(r.status('1')).toBeNull();
    r.setStatus('1', 200);
    expect(r.status('1')).toBe(200);
    expect(r.claimEmit('1')).toBe(true);
    expect(r.claimEmit('1')).toBe(false);
  });
  it('evicts the oldest entries beyond its cap', () => {
    const r = new RequestRegistry(3);
    for (const id of ['a', 'b', 'c', 'd']) r.begin(id);
    expect(r.begin('a')).toBe(1); // 'a' was evicted, so it starts over
    expect(r.begin('d')).toBe(2);
  });
});
