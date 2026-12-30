import { extractTweetNodes, type RawNode } from '../extension/src/adapters/x/extractor';
import { parseXDate } from '../extension/src/adapters/x/normalizer';

export interface AnonymizeResult {
  output: { data: { fixture_nodes: RawNode[] } };
  originals: string[]; // real values seen in the input (for the leak check only; never written)
  syntheticIds: string[];
}

const POST_BASE = 2000000000000000000n;
const USER_BASE = 900000000000000000n;
const MEDIA_BASE = 3000000000000000000n;
const DATE_BASE = Date.UTC(2000, 0, 1); // predates X, so it cannot equal a real post date

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

// Enum-like fields are copied only when they hold a known value. findLeaks accepts exactly these values.
const MEDIA_TYPES = ['photo', 'video', 'animated_gif'];
const CONTENT_TYPES = ['video/mp4', 'application/x-mpegURL'];
const MEDIA_TYPE_FALLBACK = 'unknown';
const CONTENT_TYPE_FALLBACK = 'application/octet-stream';
const oneOf = (v: unknown, allowed: string[], fallback: string): string =>
  typeof v === 'string' && allowed.includes(v) ? v : fallback;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Synthetic date n in X's format. Real dates are never offset, so their intervals do not survive. */
function syntheticDate(n: number): string {
  const d = new Date(DATE_BASE + n * 1000);
  const two = (v: number): string => String(v).padStart(2, '0');
  const time = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${two(d.getUTCDate())} ${time} +0000 ${d.getUTCFullYear()}`;
}

/** Hands out stable synthetic values: the same real value always maps to the same synthetic one. */
class Alias {
  private m = new Map<string, number>();
  constructor(private originals: Set<string>) {}
  n(real: string): number {
    this.originals.add(real);
    if (!this.m.has(real)) this.m.set(real, this.m.size + 1);
    return this.m.get(real)!;
  }
}

export function anonymizeResponse(json: unknown): AnonymizeResult {
  const originals = new Set<string>();
  const synthetic = new Set<string>();
  const posts = new Alias(originals);
  const users = new Alias(originals);
  const medias = new Alias(originals);
  const names = new Alias(originals);
  const texts = new Alias(originals);
  const links = new Alias(originals);
  const files = new Alias(originals);
  const tags = new Alias(originals);
  const dates = new Alias(originals);

  const postId = (r: string): string => {
    const v = String(POST_BASE + BigInt(posts.n(r)));
    synthetic.add(v);
    return v;
  };
  const userId = (r: string): string => {
    const v = String(USER_BASE + BigInt(users.n(r)));
    synthetic.add(v);
    return v;
  };
  const mediaId = (r: string): string => {
    const v = String(MEDIA_BASE + BigInt(medias.n(r)));
    synthetic.add(v);
    return v;
  };

  function project(node: RawNode, depth = 0): RawNode {
    const out: RawNode = {};
    const id = str(node.rest_id);
    if (id) out.rest_id = postId(id);

    const u: RawNode | undefined = node.core?.user_results?.result;
    if (u) {
      const sn = str(u.legacy?.screen_name) ?? str(u.core?.screen_name);
      const nm = str(u.legacy?.name) ?? str(u.core?.name);
      out.core = {
        user_results: {
          result: {
            ...(str(u.rest_id) ? { rest_id: userId(u.rest_id) } : {}),
            legacy: {
              ...(sn ? { screen_name: `user_${names.n(sn)}` } : {}),
              ...(nm ? { name: `User ${names.n(nm)}` } : {}),
            },
          },
        },
      };
    }

    const l: RawNode = node.legacy ?? {};
    const legacy: RawNode = {};
    const ft = str(l.full_text);
    if (ft) legacy.full_text = `sample text ${texts.n(ft)}`;
    // A real timestamp would give away most of the replaced snowflake id. Unparseable values are dropped.
    if (parseXDate(l.created_at)) legacy.created_at = syntheticDate(dates.n(l.created_at));
    if (typeof l.favorited === 'boolean') legacy.favorited = l.favorited;
    const qid = str(l.quoted_status_id_str);
    if (qid) legacy.quoted_status_id_str = postId(qid);

    const entities: RawNode = {};
    if (Array.isArray(l.entities?.hashtags)) {
      entities.hashtags = l.entities.hashtags
        .map((h: RawNode) => str(h?.text))
        .filter((t: string | null): t is string => t !== null)
        .map((t: string) => ({ text: `topic${tags.n(t)}` }));
    }
    if (Array.isArray(l.entities?.urls)) {
      entities.urls = l.entities.urls
        .map((x: RawNode) => str(x?.expanded_url))
        .filter((x: string | null): x is string => x !== null)
        .map((x: string) => ({ expanded_url: `https://example.com/${links.n(x)}` }));
    }
    if (Object.keys(entities).length > 0) legacy.entities = entities;

    const rawMedia: RawNode[] | undefined = Array.isArray(l.extended_entities?.media)
      ? l.extended_entities.media
      : Array.isArray(l.entities?.media)
        ? l.entities.media
        : undefined;
    if (rawMedia) {
      legacy.extended_entities = {
        media: rawMedia
          .filter((m) => m && typeof m === 'object')
          .map((m) => {
            const mid = str(m.id_str);
            const synId = mid ? mediaId(mid) : undefined;
            const n = mid ? medias.n(mid) : 0;
            const o: RawNode = { ...(synId ? { id_str: synId } : {}), type: oneOf(m.type, MEDIA_TYPES, MEDIA_TYPE_FALLBACK) };
            const thumb = str(m.media_url_https);
            if (thumb) o.media_url_https = `https://pbs.twimg.com/media/MEDIA${files.n(thumb)}.jpg`;
            if (Array.isArray(m.video_info?.variants)) {
              o.video_info = {
                variants: m.video_info.variants.map((v: RawNode) => {
                  const url = str(v?.url);
                  const ct = oneOf(v?.content_type, CONTENT_TYPES, CONTENT_TYPE_FALLBACK);
                  const synUrl =
                    ct === 'video/mp4'
                      ? `https://video.twimg.com/ext_tw_video/${n}/vid/avc1/1280x720/V${files.n(url ?? '')}.mp4`
                      : `https://video.twimg.com/ext_tw_video/${n}/pl/P${files.n(url ?? '')}.m3u8`;
                  return { content_type: ct, url: synUrl, ...(typeof v.bitrate === 'number' ? { bitrate: v.bitrate } : {}) };
                }),
              };
            }
            return o;
          }),
      };
    }
    if (Object.keys(legacy).length > 0) out.legacy = legacy;

    const note = node.note_tweet?.note_tweet_results?.result;
    if (str(note?.text)) out.note_tweet = { note_tweet_results: { result: { text: `sample long text ${texts.n(note.text)}` } } };

    const q: RawNode | undefined = node.quoted_status_result?.result;
    const qNode: RawNode | undefined = q?.tweet ?? q;
    if (qNode && depth < 1) out.quoted_status_result = { result: project(qNode, depth + 1) };

    return out;
  }

  const nodes = extractTweetNodes(json).map((n) => project(n));
  return {
    output: { data: { fixture_nodes: nodes } },
    originals: [...originals],
    syntheticIds: [...synthetic],
  };
}

// What anonymizeResponse may write, per key. The digits are bounded so that a real id cannot pass as a counter.
const CONTAINER_KEYS = new Set([
  'data', 'fixture_nodes', 'core', 'user_results', 'result', 'legacy', 'entities', 'hashtags', 'urls', 'extended_entities',
  'media', 'video_info', 'variants', 'note_tweet', 'note_tweet_results', 'quoted_status_result',
]);
const ID_KEYS = new Set(['rest_id', 'id_str', 'quoted_status_id_str']);
const ENUMS = new Map([
  ['type', new Set([...MEDIA_TYPES, MEDIA_TYPE_FALLBACK])],
  ['content_type', new Set([...CONTENT_TYPES, CONTENT_TYPE_FALLBACK])],
]);
const PATTERNS = new Map([
  ['screen_name', /^user_\d{1,6}$/],
  ['name', /^User \d{1,6}$/],
  ['full_text', /^sample text \d{1,6}$/],
  ['text', /^(?:topic|sample long text )\d{1,6}$/], // hashtags and note_tweet
  ['created_at', /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) Jan \d{2} \d{2}:\d{2}:\d{2} \+0000 2000$/],
  ['expanded_url', /^https:\/\/example\.com\/\d{1,6}$/],
  ['media_url_https', /^https:\/\/pbs\.twimg\.com\/media\/MEDIA\d{1,6}\.jpg$/],
  ['url', /^https:\/\/video\.twimg\.com\/ext_tw_video\/\d{1,6}\/(?:vid\/avc1\/1280x720\/V\d{1,6}\.mp4|pl\/P\d{1,6}\.m3u8)$/],
]);
const MAX_BITRATE = 1_000_000_000; // far below any real id

/**
 * Checks every key and value of the parsed output: only synthetic values and known enum values may remain, and no
 * value may equal an original one. Returns "<kind> at <JSON path>", never the leaked value (or an unknown key).
 */
export function findLeaks(output: unknown, originals: string[], syntheticIds: string[]): string[] {
  const found: string[] = [];
  const real = new Set(originals);
  const ids = new Set(syntheticIds);

  function checkString(value: string, key: string, path: string): void {
    const allowed = ENUMS.get(key);
    if (allowed) {
      if (!allowed.has(value)) found.push(`unexpected_string at ${path}`);
      return; // a known enum value says nothing about the input, even if a hashtag happens to equal it
    }
    if (real.has(value)) found.push(`original_value at ${path}`);
    if (ID_KEYS.has(key)) {
      if (!ids.has(value)) found.push(`unknown_id at ${path}`);
    } else if (!PATTERNS.get(key)?.test(value)) {
      found.push(`unexpected_string at ${path}`);
    }
  }

  /** `key` is the closest object key; array elements are checked as values of the array's key. */
  function walk(value: unknown, key: string, path: string): void {
    if (typeof value === 'string') {
      checkString(value, key, path);
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, key, `${path}[${i}]`));
    } else if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        const known = CONTAINER_KEYS.has(k) || ID_KEYS.has(k) || ENUMS.has(k) || PATTERNS.has(k) || k === 'favorited' || k === 'bitrate';
        if (known) walk(v, k, `${path}.${k}`);
        else found.push(`unexpected_key at ${path}.<unknown>`); // the key itself may be real content
      }
    } else {
      const ok =
        (key === 'favorited' && typeof value === 'boolean') ||
        (key === 'bitrate' && typeof value === 'number' && value >= 0 && value < MAX_BITRATE);
      if (!ok) found.push(`unexpected_value at ${path}`);
    }
  }

  walk(output, '', '$');
  return found;
}
