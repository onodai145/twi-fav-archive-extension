import { describe, it, expect } from 'vitest';
import { LocalSink, type BlobUrls, type DownloadsApi } from '../../src/archive/local-sink';
import { seenPost } from '../helpers/builders';

class FakeDownloads implements DownloadsApi {
  calls: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }[] = [];
  items = new Map<number, { id: number; state: string; error?: string; filename: string; fileSize: number }>();
  failWith: Error | null = null;
  private next = 10;
  async download(o: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }): Promise<number> {
    if (this.failWith) throw this.failWith;
    this.calls.push(o);
    return this.next++;
  }
  async search(q: { id: number }) {
    const it = this.items.get(q.id);
    return it ? [it] : [];
  }
}
class FakeUrls implements BlobUrls {
  created: Blob[] = [];
  revoked: string[] = [];
  create(b: Blob): string { this.created.push(b); return `blob:fake/${this.created.length}`; }
  revoke(u: string): void { this.revoked.push(u); }
}

const make = () => {
  const dl = new FakeDownloads();
  const urls = new FakeUrls();
  return { dl, urls, sink: new LocalSink(dl, urls) };
};

describe('LocalSink', () => {
  it('saves a post as pretty JSON through a blob URL, never prompting and never overwriting', async () => {
    const { dl, urls, sink } = make();
    const post = seenPost('2000000000000000001').post;
    const handle = await sink.savePost('XArchive/posts/2000000000000000001/post.json', post);
    expect(handle).toBe(10);
    expect(dl.calls).toEqual([{
      url: 'blob:fake/1', filename: 'XArchive/posts/2000000000000000001/post.json', saveAs: false, conflictAction: 'uniquify',
    }]);
    expect(JSON.parse(await urls.created[0]!.text())).toEqual(post);
  });
  it('saves a result snapshot the same way', async () => {
    const { dl, urls, sink } = make();
    const snap = { schema_version: 1 as const, platform: 'x' as const, post_id: '1', post_status: 'completed' as const, media: [] };
    await sink.saveResult('XArchive/posts/1/result-0001.json', snap);
    expect(dl.calls[0]!.filename).toBe('XArchive/posts/1/result-0001.json');
    expect(JSON.parse(await urls.created[0]!.text())).toEqual(snap);
  });
  it('passes a media URL straight to the downloads API', async () => {
    const { dl, urls, sink } = make();
    await sink.saveMedia('XArchive/posts/1/01-photo.jpg', 'https://pbs.twimg.com/media/A?format=jpg&name=orig');
    expect(dl.calls[0]).toMatchObject({ url: 'https://pbs.twimg.com/media/A?format=jpg&name=orig', filename: 'XArchive/posts/1/01-photo.jpg' });
    expect(urls.created).toEqual([]);
  });
  it('revokes the blob URL when the download cannot start, and rethrows', async () => {
    const { dl, urls, sink } = make();
    dl.failWith = new Error('denied');
    await expect(sink.savePost('XArchive/posts/1/post.json', seenPost('2000000000000000001').post)).rejects.toThrow('denied');
    expect(urls.revoked).toEqual(['blob:fake/1']);
  });
  it('releases (revokes) the blob URL of a finished JSON save, and ignores media handles', async () => {
    const { urls, sink } = make();
    const h = await sink.savePost('XArchive/posts/1/post.json', seenPost('2000000000000000001').post);
    const m = await sink.saveMedia('XArchive/posts/1/01-photo.jpg', 'https://pbs.twimg.com/media/A?format=jpg&name=orig');
    sink.release(m);
    expect(urls.revoked).toEqual([]);
    sink.release(h);
    expect(urls.revoked).toEqual(['blob:fake/1']);
    sink.release(h);
    expect(urls.revoked).toEqual(['blob:fake/1']);
  });
  it('maps download items to statuses', async () => {
    const { dl, sink } = make();
    expect(await sink.status(99)).toEqual({ state: 'missing' });
    dl.items.set(1, { id: 1, state: 'in_progress', filename: '/d/a', fileSize: 0 });
    dl.items.set(2, { id: 2, state: 'complete', filename: '/d/a(1).jpg', fileSize: 123 });
    dl.items.set(3, { id: 3, state: 'interrupted', error: 'NETWORK_FAILED', filename: '/d/a', fileSize: 0 });
    dl.items.set(4, { id: 4, state: 'interrupted', filename: '/d/a', fileSize: 0 });
    expect(await sink.status(1)).toEqual({ state: 'in_progress', filename: '/d/a' });
    expect(await sink.status(2)).toEqual({ state: 'complete', filename: '/d/a(1).jpg', size: 123 });
    expect(await sink.status(3)).toEqual({ state: 'interrupted', error: 'NETWORK_FAILED', filename: '/d/a' });
    expect(await sink.status(4)).toEqual({ state: 'interrupted', error: null, filename: '/d/a' });
  });
  it('reports an unknown file size (-1) as null', async () => {
    const { dl, sink } = make();
    dl.items.set(1, { id: 1, state: 'complete', filename: '/d/a.jpg', fileSize: -1 });
    expect(await sink.status(1)).toEqual({ state: 'complete', filename: '/d/a.jpg', size: null });
  });
});
