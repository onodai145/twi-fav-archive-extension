/* eslint-disable @typescript-eslint/no-explicit-any */
// X's response shape is untyped and unstable; `any` is confined to adapters/x.
export type RawNode = Record<string, any>;

const MAX_DEPTH = 60;
const MAX_NODES = 300_000;

/** A tweet-like node: string rest_id + legacy.full_text. Deduped by rest_id, outer before nested. */
export function extractTweetNodes(json: unknown): RawNode[] {
  const out = new Map<string, RawNode>();
  walk(json, 0, { n: 0 }, out);
  return [...out.values()];
}

function walk(node: unknown, depth: number, budget: { n: number }, out: Map<string, RawNode>): void {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH || ++budget.n > MAX_NODES) return;
  if (Array.isArray(node)) {
    for (const v of node) walk(v, depth + 1, budget, out);
    return;
  }
  const o = node as RawNode;
  if (
    typeof o.rest_id === 'string' &&
    o.legacy && typeof o.legacy === 'object' &&
    o.legacy.full_text !== undefined &&
    !out.has(o.rest_id)
  ) {
    out.set(o.rest_id, o);
  }
  for (const k of Object.keys(o)) walk(o[k], depth + 1, budget, out);
}

export function mayContainTweets(text: string): boolean {
  return text.includes('"full_text"');
}
