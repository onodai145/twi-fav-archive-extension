export interface RequestBodyLike {
  raw?: { bytes?: ArrayBuffer }[];
  formData?: Record<string, string[]>;
}

const ID_RE = /^\d{5,25}$/;
const MAX_BODY = 1024 * 1024;

/** variables.tweet_id as a string. A JSON number has already lost precision, so it is never used. */
export function parseTweetId(rb: RequestBodyLike | null | undefined): { tweetId: string | null; wasNumber: boolean } {
  const none = { tweetId: null, wasNumber: false };
  if (!rb || !Array.isArray(rb.raw)) return none;
  const parts = rb.raw.filter((p) => p && p.bytes).map((p) => new Uint8Array(p.bytes!));
  const total = parts.reduce((a, p) => a + p.length, 0);
  if (!total || total > MAX_BODY) return none;
  const all = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  let j: unknown;
  try {
    j = JSON.parse(new TextDecoder('utf-8').decode(all));
  } catch {
    return none;
  }
  const vars = (j as { variables?: Record<string, unknown> } | null)?.variables;
  const cand = vars?.tweet_id ?? vars?.tweetId;
  if (typeof cand === 'string' && ID_RE.test(cand)) return { tweetId: cand, wasNumber: false };
  if (typeof cand === 'number') return { tweetId: null, wasNumber: true };
  return none;
}
