import { describe, it, expect } from 'vitest';
import {
  validateBaseFolder, validateMediaUrl, mediaFileName, postDirectory,
  resultFileName, basename, POST_FILE,
} from '../../src/archive/paths';

describe('validateBaseFolder', () => {
  it.each(['XArchive', 'Archive/x', 'アーカイブ', 'a.b_c-d'])('accepts %s', (v) => {
    expect(validateBaseFolder(v)).toEqual({ ok: true, value: v });
  });
  it.each(['', '  ', '/abs', '\\win', 'C:\\x', '..', '.', 'a/../b', 'a//b', 'a/b/c/d', 'bad name', '...', 'a/...', 'a.', 'a./b', 'x'.repeat(65)])(
    'rejects %j', (v) => {
      expect(validateBaseFolder(v).ok).toBe(false);
    });
});

describe('validateMediaUrl', () => {
  it('accepts an orig image URL (extension from the format query)', () => {
    const r = validateMediaUrl('https://pbs.twimg.com/media/ABC?format=jpg&name=orig');
    expect(r).toMatchObject({ ok: true, ext: 'jpg', host: 'pbs.twimg.com' });
  });
  it('accepts an mp4 URL (extension from the path)', () => {
    const r = validateMediaUrl('https://video.twimg.com/ext_tw_video/1/vid/720x1280/a.mp4?tag=12');
    expect(r).toMatchObject({ ok: true, ext: 'mp4', host: 'video.twimg.com' });
  });
  it.each([
    ['http://pbs.twimg.com/media/A.jpg', 'not_https'],
    ['https://evil.example/media/A.jpg', 'host_not_allowed'],
    ['https://pbs.twimg.com.evil.example/media/A.jpg', 'host_not_allowed'],
    ['https://pbs.twimg.com@evil.example/media/A.jpg', 'host_not_allowed'],
    ['https://pbs.twimg.com/media/A.gif', 'unsupported_extension'],
    ['https://video.twimg.com/a/pl.m3u8', 'unsupported_extension'],
    ['https://pbs.twimg.com:8443/media/A.jpg', 'port_not_allowed'],
    ['https://user@pbs.twimg.com/media/A.jpg', 'userinfo_not_allowed'],
    ['https://user:pw@video.twimg.com/a.mp4', 'userinfo_not_allowed'],
    ['https://:pw@pbs.twimg.com/media/A.jpg', 'userinfo_not_allowed'],
    ['not a url', 'invalid_url'],
    [null, 'invalid_url'],
  ])('rejects %s as %s', (url, reason) => {
    expect(validateMediaUrl(url as string | null)).toEqual({ ok: false, reason });
  });
});

describe('names', () => {
  it('builds fixed safe media file names', () => {
    expect(mediaFileName(1, 'photo', 'jpg')).toBe('01-photo.jpg');
    expect(mediaFileName(3, 'animated_gif', 'mp4')).toBe('03-gif.mp4');
    expect(mediaFileName(12, 'video', 'mp4')).toBe('12-video.mp4');
  });
  it('refuses unknown media type and bad positions', () => {
    expect(() => mediaFileName(1, 'unknown', 'jpg')).toThrow();
    expect(() => mediaFileName(0, 'photo', 'jpg')).toThrow();
  });
  it('builds the post directory and validates the post id', () => {
    expect(postDirectory('XArchive', '2000000000000000001')).toBe('XArchive/posts/2000000000000000001');
    expect(() => postDirectory('XArchive', '../etc')).toThrow();
  });
  it('builds result file names and basenames', () => {
    expect(POST_FILE).toBe('post.json');
    expect(resultFileName(1)).toBe('result-0001.json');
    expect(resultFileName(12345)).toBe('result-12345.json');
    expect(basename('/home/u/Downloads/XArchive/posts/1/01-photo.jpg')).toBe('01-photo.jpg');
    expect(basename('C:\\Downloads\\a\\b.mp4')).toBe('b.mp4');
  });
});
