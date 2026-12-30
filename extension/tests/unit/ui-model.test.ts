import { describe, it, expect } from 'vitest';
import type { Summary } from '../../src/app/summary';
import { counterLines, eventLine, statusRow, summaryRows } from '../../src/app/ui-model';

const base = (): Summary => ({
  posts: { unresolved: 0, in_progress: 0, completed: 0, partial: 0 },
  jobs: { queued: 0, downloading: 0, retry_wait: 0, completed: 0, failed: 0, unsupported: 0, cancelled: 0 },
  unresolved: 0, unresolvedIds: [], failedJobs: 0, pendingJobs: 0, unsupportedMedia: 0, recent: [], counters: {},
});

describe('summaryRows', () => {
  it('shows waiting, running, succeeded, failed, unresolved and unsupported counts', () => {
    const s = base();
    s.posts = { unresolved: 2, in_progress: 1, completed: 5, partial: 3 };
    s.jobs = { ...s.jobs, queued: 3, retry_wait: 1, downloading: 2, failed: 1, unsupported: 1 };
    s.unsupportedMedia = 4;
    const rows = summaryRows(s);
    const get = (label: string) => rows.find((r) => r.label === label)!;
    expect(get('保存済み')).toEqual({ label: '保存済み', value: '5', tone: 'normal' });
    expect(get('待機')).toEqual({ label: '待機', value: '4', tone: 'normal' });
    expect(get('処理中')).toEqual({ label: '処理中', value: '2', tone: 'normal' });
    expect(get('失敗したジョブ')).toEqual({ label: '失敗したジョブ', value: '1', tone: 'warn' });
    expect(get('一部のみ保存').tone).toBe('warn');
    expect(get('保留（本文を取得できなかった）')).toEqual({ label: '保留（本文を取得できなかった）', value: '2', tone: 'warn' });
    expect(get('未対応（HLSのみ・設定で除外など）')).toEqual({ label: '未対応（HLSのみ・設定で除外など）', value: '4', tone: 'normal' });
  });
  it('does not warn when everything is zero', () => {
    expect(summaryRows(base()).every((r) => r.tone === 'normal')).toBe(true);
  });
});

describe('statusRow', () => {
  it('shows running while auto save is on and stopped while it is off', () => {
    expect(statusRow(true)).toEqual({ label: '状態', value: '稼働中', tone: 'normal' });
    expect(statusRow(false)).toEqual({ label: '状態', value: '停止', tone: 'normal' });
  });
});

describe('counterLines', () => {
  it('lists the diagnostic counters by name', () => {
    expect(counterLines({ 'diag:sw_retry': 12, 'diag:like_unconfirmed': 1 })).toEqual(['like_unconfirmed: 1', 'sw_retry: 12']);
    expect(counterLines({})).toEqual([]);
  });
});

describe('eventLine', () => {
  it('formats an event without post text', () => {
    expect(eventLine({ at: '2026-12-29T09:00:00.000Z', kind: 'sw_retry', op: 'FavoriteTweet', detail: 'ServiceWorker fallback redirection' }))
      .toBe('2026-12-29T09:00:00.000Z sw_retry FavoriteTweet ServiceWorker fallback redirection');
    expect(eventLine({ at: 'T', kind: 'oversize', op: null, detail: null })).toBe('T oversize');
  });
});
