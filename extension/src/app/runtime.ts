import type { ArchiveSink } from '../archive/sink';
import { normalizeTweet } from '../adapters/x/normalizer';
import type { DetectorDeps } from '../adapters/x/detector';
import type { StreamFilter } from '../adapters/x/response-tap';
import type { SeenPost } from '../archive/types';
import { PostCache } from '../cache/post-cache';
import { Diagnostics } from '../diagnostics/diagnostics';
import { handleLikeObserved, handlePostsSeen, type IntakeDeps } from '../intake/intake';
import { createWorker, type Worker } from '../jobs/worker';
import type { ArchiveDb } from '../storage/db';
import type { KeyValueStore } from '../storage/kv';
import { loadSettings, saveSettings } from '../storage/settings';
import type { UiRequest, UiResponse } from './messages';
import { buildSummary } from './summary';

export const ALARM_NAME = 'drain';

export interface AlarmsLike {
  create(name: string, info: { periodInMinutes: number; delayInMinutes?: number }): void | Promise<void>;
  clear(name: string): Promise<boolean>;
  get(name: string): Promise<unknown>;
}

/** Runs `factory` once and shares the result. A failure is not cached: the next call tries again. */
export function lazy<T>(factory: () => Promise<T>): () => Promise<T> {
  let cached: Promise<T> | null = null;
  return () => {
    cached ??= factory().catch((e: unknown) => {
      cached = null;
      throw e;
    });
    return cached;
  };
}

export interface AppDeps {
  db: ArchiveDb;
  session: KeyValueStore; // browser.storage.session
  local: KeyValueStore; // browser.storage.local
  sink: ArchiveSink;
  now(): Date;
  onWorkQueued(): void | Promise<void>; // new jobs were committed; arm the retry alarm
}

export type Consumers = Pick<DetectorDeps, 'onPostsSeen' | 'onLikeObserved' | 'onDiagnostic'>;

export interface App {
  worker: Worker;
  consumers(): Consumers;
  detectorDeps(createFilter: (requestId: string) => StreamFilter): DetectorDeps;
  handleUiRequest(req: UiRequest): Promise<UiResponse>;
  onTabRemoved(tabId: number): Promise<void>;
  onStartup(): Promise<void>;
  onAlarm(): Promise<void>;
  onDownloadChanged(): Promise<void>;
  syncAlarm(alarms: AlarmsLike): Promise<void>;
  /** Runs `work`, then syncs the alarm even if it failed: the alarm is what retries it. */
  runWork<T>(alarms: AlarmsLike, work: () => Promise<T>): Promise<T>;
}

export function createApp(deps: AppDeps): App {
  const { db } = deps;
  const getSettings = () => loadSettings(deps.local);
  const cache = new PostCache(deps.session);
  const diagnostics = new Diagnostics(db, deps.now);
  const intake: IntakeDeps = { db, cache, getSettings, now: deps.now, onDiagnostic: (d) => diagnostics.record(d) };
  const worker = createWorker({ db, sink: deps.sink, getSettings, now: () => deps.now().getTime() });

  const safe = (p: Promise<unknown>): void => {
    p.catch(() => undefined);
  };

  // A download that fails to start raises no downloads.onChanged event, so the alarm is armed here, while the jobs
  // are still queued.
  const workQueued = async (): Promise<void> => {
    try {
      await deps.onWorkQueued();
    } finally {
      safe(worker.drain());
    }
  };

  const consumers: Consumers = {
    onDiagnostic: (d) => safe(diagnostics.record(d)),
    async onPostsSeen(e) {
      const seen: SeenPost[] = [];
      for (const n of e.nodes) {
        const sp = normalizeTweet(n, e.seenAt);
        if (sp) seen.push(sp);
      }
      if (seen.length === 0) return;
      const resolved = await handlePostsSeen(intake, { tabId: e.tabId, cookieStoreId: e.cookieStoreId, seen });
      if (resolved > 0) await workQueued();
    },
    async onLikeObserved(e) {
      const outcome = await handleLikeObserved(intake, e);
      if (outcome === 'created' || outcome === 'resolved') await workQueued();
    },
  };

  // Serialized: a call that saw no work must not clear the alarm after a newer call decided to keep it.
  let alarmChain: Promise<unknown> = Promise.resolve();
  const syncAlarm = (alarms: AlarmsLike): Promise<void> => {
    const run = alarmChain.then(async () => {
      if (!(await worker.hasPendingWork())) await alarms.clear(ALARM_NAME);
      // Creating an existing alarm again would restart its countdown and postpone the retry.
      else if (!(await alarms.get(ALARM_NAME))) await alarms.create(ALARM_NAME, { periodInMinutes: 1, delayInMinutes: 1 });
    });
    alarmChain = run.catch(() => undefined);
    return run;
  };

  return {
    worker,
    consumers: () => consumers,
    detectorDeps: (createFilter) => ({ createFilter, now: deps.now, ...consumers }),

    async handleUiRequest(req): Promise<UiResponse> {
      try {
        switch (req.type) {
          case 'getSummary':
            return { ok: true, data: await buildSummary(db, diagnostics) };
          case 'getSettings':
            return { ok: true, data: await getSettings() };
          case 'saveSettings':
            return { ok: true, data: await saveSettings(deps.local, req.patch) };
          case 'retryFailed': {
            const requeued = await worker.retryFailed();
            safe(worker.drain());
            return { ok: true, data: { requeued } };
          }
          case 'drainNow':
            await worker.drain();
            return { ok: true, data: null };
          case 'getEvents':
            return { ok: true, data: await diagnostics.recent(req.limit ?? 50) };
        }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : 'error' };
      }
    },

    onTabRemoved: (tabId) => cache.removeTab(tabId),
    onStartup: () => worker.drain(),
    onAlarm: () => worker.drain(),
    onDownloadChanged: () => worker.drain(),

    syncAlarm,
    async runWork(alarms, work) {
      try {
        return await work();
      } finally {
        await syncAlarm(alarms);
      }
    },
  };
}
