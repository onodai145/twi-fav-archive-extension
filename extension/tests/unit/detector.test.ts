import { describe, it, expect } from 'vitest';
import { handleBeforeRequest, type BeforeRequestDetails, type DetectorDeps } from '../../src/adapters/x/detector';
import { RequestRegistry } from '../../src/adapters/x/request-registry';
import type { DiagnosticEvent } from '../../src/diagnostics/types';
import { FakeFilter } from '../helpers/fake-filter';
import { rawTweet } from '../helpers/builders';

const LIKE_URL = 'https://x.com/i/api/graphql/Q1/FavoriteTweet';
const body = (id: string) => ({
  raw: [{ bytes: new TextEncoder().encode(JSON.stringify({ variables: { tweet_id: id }, queryId: 'Q1' })).buffer as ArrayBuffer }],
});
const req = (over: Partial<BeforeRequestDetails> = {}): BeforeRequestDetails => ({
  requestId: 'r1', tabId: 5, method: 'POST', url: LIKE_URL, cookieStoreId: 'firefox-default',
  requestBody: body('2000000000000000001'), ...over,
});

function setup() {
  const filters: FakeFilter[] = [];
  const out = { posts: [] as unknown[], likes: [] as unknown[], diags: [] as DiagnosticEvent[] };
  const deps: DetectorDeps = {
    createFilter: () => { const f = new FakeFilter(); filters.push(f); return f; },
    now: () => new Date('2026-12-29T09:01:00Z'),
    onPostsSeen: (e) => { out.posts.push(e); },
    onLikeObserved: (e) => { out.likes.push(e); },
    onDiagnostic: (d) => { out.diags.push(d); },
  };
  return { deps, filters, out, registry: new RequestRegistry() };
}
const respond = (f: FakeFilter, text: string) => { f.feed(text); f.stop(); };
const DONE = '{"data":{"favorite_tweet":"Done"}}';

describe('handleBeforeRequest: likes', () => {
  it('emits LikeObserved once for a successful like', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    registry.setStatus('r1', 200);
    respond(filters[0]!, DONE);
    expect(out.likes).toEqual([{
      postId: '2000000000000000001', tabId: 5, cookieStoreId: 'firefox-default',
      requestId: 'r1', observedAt: '2026-12-29T09:01:00.000Z',
    }]);
  });
  it('tolerates the Service Worker fallback: first filter fails, the second succeeds, one event', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    filters[0]!.fail('ServiceWorker fallback redirection');
    handleBeforeRequest(req(), deps, registry);
    respond(filters[1]!, DONE);
    expect(out.likes).toHaveLength(1);
    expect(out.diags).toEqual([{ kind: 'sw_retry', op: 'FavoriteTweet', detail: 'ServiceWorker fallback redirection' }]);
  });
  it('matches the Service Worker fallback message case-insensitively', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    filters[0]!.fail('serviceworker FALLBACK redirection');
    expect(out.diags.map((d) => d.kind)).toEqual(['sw_retry']);
  });
  it.each(['Invalid request ID', ''])('reports any other filter failure (%j) as filter_error', (message) => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    filters[0]!.fail(message);
    expect(out.diags).toEqual([{ kind: 'filter_error', op: 'FavoriteTweet', detail: message }]);
  });
  it('emits only once even if both attempts complete', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    handleBeforeRequest(req(), deps, registry);
    respond(filters[0]!, DONE);
    respond(filters[1]!, DONE);
    expect(out.likes).toHaveLength(1);
  });
  it('treats an unknown status as success when the body says Done', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    respond(filters[0]!, DONE);
    expect(out.likes).toHaveLength(1);
  });
  it.each([
    ['graphql errors', '{"errors":[{"message":"private words"}],"data":{}}', 200, 'graphql_errors,no_done_marker'],
    ['missing marker', '{"data":{}}', 200, 'no_done_marker'],
    ['non-2xx', DONE, 500, 'http_not_2xx'],
  ])('does not emit for %s, and reports the like as unconfirmed', (_n, text, status, detail) => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    registry.setStatus('r1', status as number);
    respond(filters[0]!, text as string);
    expect(out.likes).toEqual([]);
    expect(out.diags).toEqual([{ kind: 'like_unconfirmed', op: 'FavoriteTweet', detail }]);
  });
  it('ignores unlike (never deletes, never saves)', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req({ url: 'https://x.com/i/api/graphql/Q2/UnfavoriteTweet' }), deps, registry);
    respond(filters[0]!, '{"data":{"unfavorite_tweet":"Done"}}');
    expect(out.likes).toEqual([]);
  });
  it('reports a successful like whose request carried no usable post id', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req({ requestBody: null }), deps, registry);
    respond(filters[0]!, DONE);
    expect(out.likes).toEqual([]);
    expect(out.diags).toContainEqual({ kind: 'like_without_id', op: 'FavoriteTweet' });
  });
  it('flags a like-ish operation it does not know', () => {
    const { deps, out, registry } = setup();
    handleBeforeRequest(req({ url: 'https://x.com/i/api/graphql/Q3/CreateLikeV2' }), deps, registry);
    expect(out.diags).toContainEqual({ kind: 'unknown_like_op', op: 'CreateLikeV2' });
  });
});

describe('handleBeforeRequest: timelines', () => {
  const GET = (over: Partial<BeforeRequestDetails> = {}) =>
    req({ method: 'GET', url: 'https://x.com/i/api/graphql/Q9/HomeTimeline', requestBody: null, ...over });
  it('emits PostsSeen with the extracted nodes', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(GET(), deps, registry);
    respond(filters[0]!, JSON.stringify({ data: { items: [rawTweet()] } }));
    expect(out.posts).toHaveLength(1);
    const ev = out.posts[0] as { tabId: number; nodes: { rest_id: string }[]; seenAt: string };
    expect(ev.tabId).toBe(5);
    expect(ev.nodes.map((n) => n.rest_id)).toEqual(['2000000000000000001']);
    expect(ev.seenAt).toBe('2026-12-29T09:01:00.000Z');
  });
  it('skips parsing responses that cannot contain tweets', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(GET({ url: 'https://x.com/i/api/graphql/Q9/ViewerBadgeCounts' }), deps, registry);
    respond(filters[0]!, '{"data":{"viewer":{}}}');
    expect(out.posts).toEqual([]);
    expect(out.diags).toEqual([]);
  });
  it('records a parse failure without throwing', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(GET(), deps, registry);
    expect(() => respond(filters[0]!, '{"full_text": ')).not.toThrow();
    expect(out.diags).toContainEqual({ kind: 'parse_fail', op: 'HomeTimeline' });
  });
});

describe('handleBeforeRequest: guards', () => {
  it('ignores requests without a tab and requests to other hosts', () => {
    const { deps, filters, registry } = setup();
    handleBeforeRequest(req({ tabId: -1 }), deps, registry);
    handleBeforeRequest(req({ url: 'https://evil.example/i/api/graphql/Q/FavoriteTweet' }), deps, registry);
    expect(filters).toHaveLength(0);
  });
  it('does not attach a filter to non-graphql API calls', () => {
    const { deps, filters, registry } = setup();
    handleBeforeRequest(req({ method: 'GET', url: 'https://x.com/i/api/1.1/jot/client_event.json', requestBody: null }), deps, registry);
    expect(filters).toHaveLength(0);
  });
  it('reports a filter that cannot be created and never throws', () => {
    const { deps, out, registry } = setup();
    deps.createFilter = () => { throw new Error('no filter'); };
    expect(() => handleBeforeRequest(req(), deps, registry)).not.toThrow();
    expect(out.diags).toContainEqual({ kind: 'filter_create_failed', op: 'FavoriteTweet' });
  });
  it('reports a throwing consumer as listener_error and keeps going', async () => {
    const { deps, filters, out, registry } = setup();
    deps.onLikeObserved = () => Promise.reject(new Error('db down'));
    handleBeforeRequest(req(), deps, registry);
    respond(filters[0]!, DONE);
    await Promise.resolve();
    await Promise.resolve();
    expect(out.diags).toContainEqual({ kind: 'listener_error' });
  });
});
