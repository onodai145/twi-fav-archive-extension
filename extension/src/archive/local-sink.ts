import type { ArchiveSink, SaveStatus } from './sink';
import type { Post, ResultSnapshot } from './types';

export interface DownloadItemLike {
  id: number;
  state: string;
  error?: string;
  filename: string;
  fileSize: number;
}
export interface DownloadsApi {
  download(options: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }): Promise<number>;
  search(query: { id: number }): Promise<DownloadItemLike[]>;
}
export interface BlobUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

/** Saves into Firefox's download folder through the downloads API. Never prompts, never overwrites (uniquify). */
export class LocalSink implements ArchiveSink {
  private blobUrls = new Map<number, string>();

  constructor(private downloads: DownloadsApi, private urls: BlobUrls) {}

  savePost(relativePath: string, post: Post): Promise<number> {
    return this.saveJson(relativePath, post);
  }

  saveResult(relativePath: string, snapshot: ResultSnapshot): Promise<number> {
    return this.saveJson(relativePath, snapshot);
  }

  saveMedia(relativePath: string, url: string): Promise<number> {
    return this.start(url, relativePath);
  }

  async status(handle: number): Promise<SaveStatus> {
    const [item] = await this.downloads.search({ id: handle });
    if (!item) return { state: 'missing' };
    const { filename, fileSize } = item;
    // fileSize is -1 when unknown.
    if (item.state === 'complete') return { state: 'complete', filename, size: fileSize >= 0 ? fileSize : null };
    if (item.state === 'interrupted') return { state: 'interrupted', error: item.error ?? null, filename };
    return { state: 'in_progress', filename };
  }

  release(handle: number): void {
    const url = this.blobUrls.get(handle);
    if (url === undefined) return;
    this.urls.revoke(url);
    this.blobUrls.delete(handle);
  }

  private async saveJson(relativePath: string, data: unknown): Promise<number> {
    const url = this.urls.create(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    try {
      const handle = await this.start(url, relativePath);
      this.blobUrls.set(handle, url);
      return handle;
    } catch (e) {
      this.urls.revoke(url);
      throw e;
    }
  }

  private start(url: string, filename: string): Promise<number> {
    return this.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
  }
}
