import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALARM_NAME } from '../../src/app/runtime';
import { DB_NAME, newJob, openArchiveDb, postKey } from '../../src/storage/db';
import { seenPost } from '../helpers/builders';
import { MemoryStore } from '../helpers/memory-store';

const ID = '2000000000000000001';

/** Runs the background entrypoint against a stub `browser`. Returns the registered listeners by event name. */
async function start(search: () => Promise<unknown[]> = async () => [{ id: 1, state: 'in_progress', filename: '', fileSize: -1 }]) {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const event = (name: string) => ({ addListener: (fn: (...args: unknown[]) => unknown) => { listeners.set(name, fn); } });
  const alarms = new Set<string>();
  const download = vi.fn(async (_o: { filename: string }) => 1);
  vi.stubGlobal('defineBackground', (main: () => void) => main);
  vi.stubGlobal('browser', {
    storage: { session: new MemoryStore(), local: new MemoryStore() },
    downloads: { download, search, onChanged: event('downloads.onChanged') },
    alarms: {
      create: (name: string) => { alarms.add(name); },
      clear: async (name: string) => alarms.delete(name),
      get: async (name: string) => (alarms.has(name) ? { name } : undefined),
      onAlarm: event('alarms.onAlarm'),
    },
    webRequest: {
      onBeforeRequest: event('webRequest.onBeforeRequest'),
      onHeadersReceived: event('webRequest.onHeadersReceived'),
      onCompleted: event('webRequest.onCompleted'),
    },
    runtime: { onStartup: event('runtime.onStartup'), onInstalled: event('runtime.onInstalled'), onMessage: event('runtime.onMessage') },
    tabs: { onRemoved: event('tabs.onRemoved') },
  });
  const main = (await import('../../entrypoints/background')).default as unknown as () => void;
  main();
  const registeredSynchronously = [...listeners.keys()].sort();
  return { listeners, registeredSynchronously, alarms, download };
}

async function seedQueuedPost(): Promise<void> {
  const db = await openArchiveDb();
  await db.put('posts', {
    key: postKey(ID), post_id: ID, post: seenPost(ID).post, status: 'in_progress',
    result_seq: 0, last_result: null, created_at: 'a', updated_at: 'a',
  });
  await db.put('jobs', newJob(`post:${ID}`, 'post', ID, null, 0));
  db.close();
}

describe('background entrypoint', () => {
  beforeEach(async () => {
    vi.resetModules();
    await new Promise<void>((resolve, reject) => {
      const r = indexedDB.deleteDatabase(DB_NAME);
      r.onsuccess = () => resolve();
      r.onblocked = () => resolve();
      r.onerror = () => reject(r.error);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('resumes pending work on every start, without waiting for onStartup or onInstalled', async () => {
    await seedQueuedPost();
    const { registeredSynchronously, alarms, download } = await start();
    expect(registeredSynchronously).toEqual([
      'alarms.onAlarm', 'downloads.onChanged', 'runtime.onInstalled', 'runtime.onMessage', 'runtime.onStartup',
      'tabs.onRemoved', 'webRequest.onBeforeRequest', 'webRequest.onCompleted', 'webRequest.onHeadersReceived',
    ]);
    await vi.waitFor(() => {
      expect(download).toHaveBeenCalledTimes(1);
      expect(alarms.has(ALARM_NAME)).toBe(true);
    });
    expect(download.mock.calls[0]![0].filename).toBe(`XArchive/posts/${ID}/post.json`);
  });
});
