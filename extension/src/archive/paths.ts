import type { MediaType } from './types';

export const ALLOWED_MEDIA_HOSTS = ['pbs.twimg.com', 'video.twimg.com'] as const;
export const ALLOWED_EXTS = ['jpg', 'png', 'webp', 'mp4'] as const;
export type AllowedExt = (typeof ALLOWED_EXTS)[number];
export const MIME_BY_EXT: Record<AllowedExt, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
};

export type Validation<T> = ({ ok: true } & T) | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

export function validateBaseFolder(input: string): Validation<{ value: string }> {
  const v = input.trim();
  if (!v) return fail('empty');
  if (v.startsWith('/') || v.startsWith('\\') || /^[A-Za-z]:/.test(v)) return fail('absolute');
  if (v.length > 64) return fail('too_long');
  const segs = v.split('/');
  if (segs.length > 3) return fail('too_deep');
  for (const s of segs) {
    // A trailing dot covers '.', '..' and '...'; Windows also drops trailing dots from names.
    if (s === '' || s.endsWith('.')) return fail('bad_segment');
    if (!/^[\p{L}\p{N}._-]+$/u.test(s)) return fail('bad_chars');
  }
  return { ok: true, value: segs.join('/') };
}

export function validateMediaUrl(
  raw: string | null,
): Validation<{ ext: AllowedExt; host: string; url: string }> {
  if (!raw) return fail('invalid_url');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fail('invalid_url');
  }
  if (u.protocol !== 'https:') return fail('not_https');
  if (!(ALLOWED_MEDIA_HOSTS as readonly string[]).includes(u.hostname)) return fail('host_not_allowed');
  if (u.port) return fail('port_not_allowed'); // the default port is normalized to ''
  if (u.username || u.password) return fail('userinfo_not_allowed');
  const fmt = u.searchParams.get('format');
  const pathExt = /\.([A-Za-z0-9]{2,5})$/.exec(u.pathname)?.[1];
  const ext = (fmt ?? pathExt ?? '').toLowerCase();
  if (!(ALLOWED_EXTS as readonly string[]).includes(ext)) return fail('unsupported_extension');
  return { ok: true, ext: ext as AllowedExt, host: u.hostname, url: u.toString() };
}

const KIND_LABEL = { photo: 'photo', video: 'video', animated_gif: 'gif' } as const;

export function mediaFileName(position: number, type: MediaType, ext: AllowedExt): string {
  if (type === 'unknown') throw new Error('unknown media type has no file name');
  if (!Number.isInteger(position) || position < 1) throw new Error('bad position');
  return `${String(position).padStart(2, '0')}-${KIND_LABEL[type]}.${ext}`;
}

const POST_ID_RE = /^\d{5,25}$/;
export const POST_FILE = 'post.json';

export function postDirectory(base: string, postId: string): string {
  if (!POST_ID_RE.test(postId)) throw new Error('bad post id');
  return `${base}/posts/${postId}`;
}

export function resultFileName(seq: number): string {
  return `result-${String(seq).padStart(4, '0')}.json`;
}

export function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
