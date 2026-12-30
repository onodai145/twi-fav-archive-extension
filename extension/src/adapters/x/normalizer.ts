/* eslint-disable @typescript-eslint/no-explicit-any */
import { MIME_BY_EXT, validateMediaUrl } from '../../archive/paths';
import { PLATFORM, SCHEMA_VERSION, type MediaType, type Post, type PostGap, type PostMedia, type SeenPost } from '../../archive/types';
import type { RawNode } from './extractor';

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

/** "Tue Dec 29 09:00:00 +0000 2026" -> "2026-12-29T09:00:00Z" (own parser: Date.parse of this format is engine-dependent). */
export function parseXDate(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const m = /^[A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2}) (\d{4})$/.exec(s);
  if (!m) return null;
  const mon = MONTHS[m[1]!];
  if (mon === undefined) return null;
  const offsetMin = (m[6] === '-' ? -1 : 1) * (Number(m[7]) * 60 + Number(m[8]));
  const ms = Date.UTC(Number(m[9]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) - offsetMin * 60_000;
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

const ESCAPES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' };

/** X escapes these three in post text. One pass only, so an escape typed by the author survives as typed. */
const unescapeText = (s: string): string => s.replace(/&(?:amp|lt|gt);/g, (e) => ESCAPES[e]!);

function origImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const m = /^(.*)\.([A-Za-z0-9]+)$/.exec(u.pathname);
  if (!m) return null;
  return `${u.origin}${m[1]}?format=${m[2]!.toLowerCase()}&name=orig`;
}

function normalizeMedia(m: RawNode, position: number): PostMedia {
  const media_id = nonEmpty(m.id_str) ?? `pos-${position}`;
  const type: MediaType = m.type === 'photo' || m.type === 'video' || m.type === 'animated_gif' ? m.type : 'unknown';
  const base = { media_id, position, type, local_path: null, mime_type: null, error_code: null };
  const unsupported = (code: string, source_url: string | null = null): PostMedia => ({
    ...base, source_url, status: 'unsupported', error_code: code,
  });
  if (type === 'unknown') return unsupported('unknown_media_type');

  let candidate: string | null;
  if (type === 'photo') {
    candidate = origImageUrl(m.media_url_https);
  } else {
    const variants: RawNode[] = Array.isArray(m.video_info?.variants) ? m.video_info.variants : [];
    const mp4 = variants
      .filter((v) => v?.content_type === 'video/mp4' && typeof v.url === 'string')
      .sort((a, b) => (b.bitrate ?? -1) - (a.bitrate ?? -1))[0];
    if (!mp4) return unsupported('no_mp4_variant');
    candidate = mp4.url as string;
  }
  const v = validateMediaUrl(candidate);
  if (!v.ok) return unsupported(v.reason, candidate);
  return { ...base, source_url: v.url, mime_type: MIME_BY_EXT[v.ext], status: 'queued' };
}

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** True if the text holds a t.co link that neither the URL entities (with a target) nor the media entities explain. */
function hasUnexplainedLink(text: string | null, urlEntities: unknown, legacy: RawNode): boolean {
  const known = new Set<unknown>();
  for (const u of listOf(urlEntities) as (RawNode | null)[]) if (nonEmpty(u?.expanded_url)) known.add(u?.url);
  for (const m of [...listOf(legacy.entities?.media), ...listOf(legacy.extended_entities?.media)] as (RawNode | null)[]) {
    known.add(m?.url);
  }
  return (text?.match(/https:\/\/t\.co\/[A-Za-z0-9]+/g) ?? []).some((link) => !known.has(link));
}

/**
 * A like on a repost is a like on the original, so a repost maps to the original's content and id.
 * Without a readable original nothing is returned: the repost's own text is only a truncated "RT @…" copy.
 */
function normalizeRepost(node: RawNode, repostId: string, capturedAt: string): SeenPost | null {
  const result: RawNode | undefined = node.legacy?.retweeted_status_result?.result;
  const original: RawNode | undefined = result?.tweet ?? result;
  if (original?.legacy?.full_text === undefined) return null;
  const seen = normalizeTweet(original, capturedAt);
  if (!seen) return null;
  return { ...seen, repostId, favorited: node.legacy?.favorited === true ? true : seen.favorited };
}

/** Maps one raw tweet node to the shared Post model. Unknown values stay null; nothing is invented. */
export function normalizeTweet(node: RawNode, capturedAt: string): SeenPost | null {
  const id = node.rest_id;
  if (typeof id !== 'string' || !/^\d{5,25}$/.test(id)) return null;
  const l: RawNode = node.legacy ?? {};
  if (l.retweeted_status_result !== undefined || nonEmpty(l.retweeted_status_id_str)) {
    return normalizeRepost(node, id, capturedAt);
  }

  const user: RawNode | undefined = node.core?.user_results?.result;
  const username = nonEmpty(user?.legacy?.screen_name) ?? nonEmpty(user?.core?.screen_name);
  const display = nonEmpty(user?.legacy?.name) ?? nonEmpty(user?.core?.name);

  const note = node.note_tweet?.note_tweet_results?.result;
  const rawText = typeof note?.text === 'string' ? note.text : typeof l.full_text === 'string' ? l.full_text : null;
  const text = rawText === null ? null : unescapeText(rawText);

  const q: RawNode | undefined = node.quoted_status_result?.result;
  const qNode: RawNode | undefined = q?.tweet ?? q;
  const quotedId = nonEmpty(qNode?.rest_id) ?? nonEmpty(l.quoted_status_id_str);
  const qUser: RawNode | undefined = qNode?.core?.user_results?.result;
  const qName = nonEmpty(qUser?.legacy?.screen_name) ?? nonEmpty(qUser?.core?.screen_name);

  const urls = [
    ...(Array.isArray(l.entities?.urls) ? l.entities.urls : []),
    ...(Array.isArray(note?.entity_set?.urls) ? note.entity_set.urls : []),
  ]
    .map((u: RawNode) => nonEmpty(u?.expanded_url))
    .filter((u: string | null): u is string => u !== null);

  const mediaList: unknown = l.extended_entities?.media ?? l.entities?.media;
  const rawMedia: RawNode[] = (Array.isArray(mediaList) ? mediaList : []).filter(
    (m): m is RawNode => !!m && typeof m === 'object' && !Array.isArray(m),
  );

  const post: Post = {
    schema_version: SCHEMA_VERSION,
    platform: PLATFORM,
    post_id: id,
    post_url: username ? `https://x.com/${username}/status/${id}` : null,
    author: { id: nonEmpty(user?.rest_id), username, display_name: display },
    text,
    created_at: parseXDate(l.created_at),
    captured_at: capturedAt,
    capture_source: 'like_event',
    account_id: null,
    like_observed_at: null,
    hashtags: (Array.isArray(l.entities?.hashtags) ? l.entities.hashtags : [])
      .map((h: RawNode) => nonEmpty(h?.text))
      .filter((h: string | null): h is string => h !== null),
    links: [...new Set(urls)],
    quoted_post_id: quotedId,
    quoted_post_url: quotedId && qName ? `https://x.com/${qName}/status/${quotedId}` : null,
    tags: [],
    media: rawMedia.map((m, i) => normalizeMedia(m, i + 1)),
  };
  // The entities must come from the same object as the text.
  const urlEntities: unknown = typeof note?.text === 'string' ? note.entity_set?.urls : l.entities?.urls;
  const gaps: PostGap[] = [];
  if (hasUnexplainedLink(text, urlEntities, l)) gaps.push('missing_links');
  if (!username || !display) gaps.push('missing_author');
  return { post, favorited: typeof l.favorited === 'boolean' ? l.favorited : null, gaps };
}
