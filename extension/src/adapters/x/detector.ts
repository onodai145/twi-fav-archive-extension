import type { DiagnosticEvent } from '../../diagnostics/types';
import { extractTweetNodes, mayContainTweets, type RawNode } from './extractor';
import { evaluateMutationBody } from './like-eval';
import { classifyApiUrl, looksLikeUnknownLikeOp, roleOf } from './ops';
import { parseTweetId, type RequestBodyLike } from './request-body';
import { RequestRegistry } from './request-registry';
import { attachResponseTap, type StreamFilter } from './response-tap';

// Filter error of the first attempt when X's Service Worker takes over a request (docs/poc-findings.md 4.1).
const SW_FALLBACK = /ServiceWorker fallback redirection/i;

export const MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface BeforeRequestDetails {
  requestId: string;
  tabId: number;
  method: string;
  url: string;
  cookieStoreId?: string;
  requestBody?: RequestBodyLike | null;
}
export interface PostsSeenEvent {
  tabId: number;
  cookieStoreId: string | null;
  nodes: RawNode[];
  seenAt: string;
}
export interface LikeObservedEvent {
  postId: string;
  tabId: number;
  cookieStoreId: string | null;
  requestId: string;
  observedAt: string;
}
export interface DetectorDeps {
  createFilter(requestId: string): StreamFilter;
  now(): Date;
  onPostsSeen(e: PostsSeenEvent): void | Promise<void>;
  onLikeObserved(e: LikeObservedEvent): void | Promise<void>;
  onDiagnostic(d: DiagnosticEvent): void;
}

function emit(deps: DetectorDeps, fn: () => void | Promise<void>): void {
  try {
    const r = fn();
    if (r && typeof (r as Promise<void>).catch === 'function') {
      (r as Promise<void>).catch(() => deps.onDiagnostic({ kind: 'listener_error' }));
    }
  } catch {
    deps.onDiagnostic({ kind: 'listener_error' });
  }
}

function parseJson(text: string): { ok: true; json: unknown } | { ok: false } {
  try {
    return { ok: true, json: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Synchronous; must never throw into the browser's request pipeline and never alter the response. */
export function handleBeforeRequest(d: BeforeRequestDetails, deps: DetectorDeps, registry: RequestRegistry): void {
  try {
    if (d.tabId < 0) return;
    const info = classifyApiUrl(d.url);
    if (!info) return;
    registry.begin(d.requestId);
    if (looksLikeUnknownLikeOp(info, d.method)) deps.onDiagnostic({ kind: 'unknown_like_op', op: info.op });
    if (info.kind !== 'graphql') return;

    const role = roleOf(info, d.method);
    const tweetId = role === 'like' ? parseTweetId(d.requestBody).tweetId : null;
    const cookieStoreId = d.cookieStoreId ?? null;

    let filter: StreamFilter;
    try {
      filter = deps.createFilter(d.requestId);
    } catch {
      deps.onDiagnostic({ kind: 'filter_create_failed', op: info.op });
      return;
    }

    attachResponseTap(filter, {
      maxBytes: MAX_BODY_BYTES,
      onFilterError: (stage, message) =>
        deps.onDiagnostic({
          kind: stage === 'onerror' && SW_FALLBACK.test(message) ? 'sw_retry' : 'filter_error', op: info.op, detail: message,
        }),
      onComplete: (text) => {
        try {
          if (text === null) {
            deps.onDiagnostic({ kind: 'oversize', op: info.op });
            return;
          }
          if (role === 'unlike') return; // never delete, never save
          if (role === 'like') {
            const parsed = parseJson(text);
            if (!parsed.ok) {
              deps.onDiagnostic({ kind: 'parse_fail', op: info.op });
              return;
            }
            const ev = evaluateMutationBody('like', parsed.json, registry.status(d.requestId));
            if (!ev.ok) {
              // Fixed reason codes only, never response text.
              deps.onDiagnostic({ kind: 'like_unconfirmed', op: info.op, detail: ev.reasons.join(',') });
              return;
            }
            if (!tweetId) {
              deps.onDiagnostic({ kind: 'like_without_id', op: info.op });
              return;
            }
            if (!registry.claimEmit(d.requestId)) return;
            emit(deps, () =>
              deps.onLikeObserved({
                postId: tweetId, tabId: d.tabId, cookieStoreId, requestId: d.requestId,
                observedAt: deps.now().toISOString(),
              }),
            );
            return;
          }
          if (!mayContainTweets(text)) return;
          const parsed = parseJson(text);
          if (!parsed.ok) {
            deps.onDiagnostic({ kind: 'parse_fail', op: info.op });
            return;
          }
          const nodes = extractTweetNodes(parsed.json);
          if (nodes.length === 0) return;
          emit(deps, () =>
            deps.onPostsSeen({ tabId: d.tabId, cookieStoreId, nodes, seenAt: deps.now().toISOString() }),
          );
        } catch {
          deps.onDiagnostic({ kind: 'listener_error', op: info.op });
        }
      },
    });
  } catch {
    deps.onDiagnostic({ kind: 'listener_error' });
  }
}

/**
 * Registers the webRequest listeners. `webRequest` is Firefox's `browser.webRequest`;
 * it is typed loosely here because Firefox-only members (filterResponseData, cookieStoreId) are not in the shared types.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function startDetector(deps: DetectorDeps, webRequest: any, registry = new RequestRegistry()): void {
  const filter = { urls: ['*://x.com/i/api/*', '*://twitter.com/i/api/*'], types: ['xmlhttprequest'] };
  webRequest.onBeforeRequest.addListener(
    (d: BeforeRequestDetails) => {
      handleBeforeRequest(d, deps, registry);
      return {};
    },
    filter,
    ['blocking', 'requestBody'],
  );
  const remember = (d: { requestId: string; statusCode: number }) => registry.setStatus(d.requestId, d.statusCode);
  webRequest.onHeadersReceived.addListener(remember, filter);
  webRequest.onCompleted.addListener(remember, filter);
}
