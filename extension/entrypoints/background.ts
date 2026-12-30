import { startDetector } from '../src/adapters/x/detector';
import type { StreamFilter } from '../src/adapters/x/response-tap';
import { createApp, type App } from '../src/app/runtime';
import { isUiRequest } from '../src/app/messages';
import { LocalSink } from '../src/archive/local-sink';
import { openArchiveDb } from '../src/storage/db';

export default defineBackground(() => {
  // Event-page rule: every listener is registered synchronously, at the top level, on every start.
  let appPromise: Promise<App> | null = null;
  const getApp = (): Promise<App> => {
    appPromise ??= openArchiveDb().then((db) =>
      createApp({
        db,
        session: browser.storage.session,
        local: browser.storage.local,
        sink: new LocalSink(
          {
            download: (o) => browser.downloads.download(o),
            search: (q) => browser.downloads.search(q),
          },
          { create: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) },
        ),
        now: () => new Date(),
      }),
    );
    return appPromise;
  };

  const afterWork = async (a: App): Promise<void> => {
    await a.syncAlarm(browser.alarms);
  };

  // The filter must be created synchronously inside onBeforeRequest, so it cannot wait for IndexedDB.
  // Only the consumers (onPostsSeen / onLikeObserved / onDiagnostic) await the app.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wr = browser.webRequest as any;
  startDetector(
    {
      createFilter: (requestId) => wr.filterResponseData(requestId) as StreamFilter,
      now: () => new Date(),
      onPostsSeen: async (e) => (await getApp()).consumers().onPostsSeen(e),
      // Arm the alarm here too: if a download fails to start, no downloads.onChanged follows to schedule the retry.
      onLikeObserved: async (e) => {
        const a = await getApp();
        await a.consumers().onLikeObserved(e);
        await afterWork(a);
      },
      onDiagnostic: (d) => {
        void getApp().then((a) => a.consumers().onDiagnostic(d)).catch(() => undefined);
      },
    },
    wr,
  );

  browser.runtime.onStartup.addListener(() => {
    void getApp().then(async (a) => { await a.onStartup(); await afterWork(a); });
  });
  browser.runtime.onInstalled.addListener(() => {
    void getApp().then(async (a) => { await a.onStartup(); await afterWork(a); });
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    void getApp().then((a) => a.onTabRemoved(tabId));
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== 'drain') return;
    void getApp().then(async (a) => { await a.onAlarm(); await afterWork(a); });
  });
  browser.downloads.onChanged.addListener((delta) => {
    if (!delta.state && !delta.error) return;
    void getApp().then(async (a) => { await a.onDownloadChanged(); await afterWork(a); });
  });
  browser.runtime.onMessage.addListener((msg: unknown) => {
    if (!isUiRequest(msg)) return undefined;
    return getApp().then(async (a) => {
      const res = await a.handleUiRequest(msg);
      await afterWork(a);
      return res;
    });
  });
});
