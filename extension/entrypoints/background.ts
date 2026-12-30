import { startDetector } from '../src/adapters/x/detector';
import type { StreamFilter } from '../src/adapters/x/response-tap';
import { createApp, lazy, type App } from '../src/app/runtime';
import { isUiRequest } from '../src/app/messages';
import { LocalSink } from '../src/archive/local-sink';
import { openArchiveDb } from '../src/storage/db';

export default defineBackground(() => {
  // Event-page rule: every listener is registered synchronously, at the top level, on every start.
  const getApp = lazy(async (): Promise<App> => {
    const db = await openArchiveDb();
    const app: App = createApp({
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
      onWorkQueued: () => app.syncAlarm(browser.alarms),
    });
    return app;
  });

  /** For events nobody waits for. A failure is left to the alarm, or to the next start. */
  const runInBackground = (work: (a: App) => Promise<void>): void => {
    void getApp().then((a) => a.runWork(browser.alarms, () => work(a))).catch(() => undefined);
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
      onLikeObserved: async (e) => (await getApp()).consumers().onLikeObserved(e),
      onDiagnostic: (d) => {
        void getApp().then((a) => a.consumers().onDiagnostic(d)).catch(() => undefined);
      },
    },
    wr,
  );

  browser.runtime.onStartup.addListener(() => runInBackground((a) => a.onStartup()));
  browser.runtime.onInstalled.addListener(() => runInBackground((a) => a.onStartup()));
  browser.tabs.onRemoved.addListener((tabId) => {
    void getApp().then((a) => a.onTabRemoved(tabId));
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== 'drain') return;
    runInBackground((a) => a.onAlarm());
  });
  browser.downloads.onChanged.addListener((delta) => {
    if (!delta.state && !delta.error) return;
    runInBackground((a) => a.onDownloadChanged());
  });
  browser.runtime.onMessage.addListener((msg: unknown) => {
    if (!isUiRequest(msg)) return undefined;
    return getApp().then((a) => a.runWork(browser.alarms, () => a.handleUiRequest(msg)));
  });

  // Re-enabling the add-on fires neither onStartup nor onInstalled, so pending work is also resumed on every start.
  runInBackground((a) => a.onStartup());
});
