import type { Summary } from './summary';

export interface SummaryRow {
  label: string;
  value: string;
  tone: 'normal' | 'warn';
}

export function statusRow(autoSave: boolean): SummaryRow {
  return { label: '状態', value: autoSave ? '稼働中' : '停止', tone: 'normal' };
}

export function summaryRows(s: Summary): SummaryRow[] {
  const row = (label: string, n: number, warnIfPositive = false): SummaryRow => ({
    label, value: String(n), tone: warnIfPositive && n > 0 ? 'warn' : 'normal',
  });
  return [
    row('保存済み', s.posts.completed),
    row('保存中', s.posts.in_progress),
    row('一部のみ保存', s.posts.partial, true),
    row('保留（本文を取得できなかった）', s.posts.unresolved, true),
    row('待機', s.jobs.queued + s.jobs.retry_wait),
    row('処理中', s.jobs.downloading),
    row('失敗したジョブ', s.jobs.failed, true),
    row('未対応（HLSのみ・設定で除外など）', s.unsupportedMedia),
  ];
}

/** Diagnostic counters as "kind: count", sorted by name. */
export function counterLines(counters: Record<string, number>): string[] {
  return Object.entries(counters)
    .map(([key, value]) => `${key.replace(/^diag:/, '')}: ${value}`)
    .sort();
}

export function eventLine(e: { at: string; kind: string; op: string | null; detail: string | null }): string {
  return [e.at, e.kind, e.op, e.detail].filter((x): x is string => !!x).join(' ');
}
