export const OPS = { like: 'FavoriteTweet', unlike: 'UnfavoriteTweet' } as const;

export interface ApiInfo {
  kind: 'graphql' | 'rest';
  op: string;
  queryId: string | null;
}
export type Role = 'like' | 'unlike' | null;

const HOSTS = new Set(['x.com', 'twitter.com']);

export function classifyApiUrl(raw: string): ApiInfo | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!HOSTS.has(u.hostname)) return null;
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] !== 'i' || segs[1] !== 'api') return null;
  const gi = segs.indexOf('graphql');
  if (gi >= 0 && segs.length >= gi + 3) {
    return { kind: 'graphql', queryId: segs[gi + 1]!, op: segs[gi + 2]! };
  }
  return { kind: 'rest', queryId: null, op: segs.slice(-2).join('/') };
}

export function roleOf(info: ApiInfo, method: string): Role {
  if (method !== 'POST' || info.kind !== 'graphql') return null;
  if (info.op === OPS.like) return 'like';
  if (info.op === OPS.unlike) return 'unlike';
  return null;
}

/** Diagnostics only: a like-ish POST operation we do not know. Signals that X renamed something. */
export function looksLikeUnknownLikeOp(info: ApiInfo, method: string): boolean {
  return method === 'POST' && info.kind === 'graphql' && /favorit|like/i.test(info.op) && roleOf(info, method) === null;
}
