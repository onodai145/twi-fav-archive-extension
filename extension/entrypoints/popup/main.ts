import { request } from '../../src/app/client';
import type { Summary } from '../../src/app/summary';
import { statusRow, summaryRows } from '../../src/app/ui-model';
import type { Settings } from '../../src/storage/settings';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const msg = (t: string): void => {
  $('msg').textContent = t;
};

async function refresh(): Promise<void> {
  const [summary, settings] = await Promise.all([
    request<Summary>({ type: 'getSummary' }),
    request<Settings>({ type: 'getSettings' }),
  ]);
  $<HTMLInputElement>('autoSave').checked = settings.autoSave;
  const dl = $('summary');
  dl.replaceChildren();
  for (const r of [statusRow(settings.autoSave), ...summaryRows(summary)]) {
    const dt = document.createElement('dt');
    dt.textContent = r.label;
    const dd = document.createElement('dd');
    dd.textContent = r.value;
    if (r.tone === 'warn') dd.className = 'warn';
    dl.append(dt, dd);
  }
}

const guard = (fn: () => Promise<void>) => () => {
  fn().catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
};

$('autoSave').addEventListener('change', guard(async () => {
  await request({ type: 'saveSettings', patch: { autoSave: $<HTMLInputElement>('autoSave').checked } });
  msg('設定を保存しました');
  await refresh();
}));
$('retry').addEventListener('click', guard(async () => {
  const r = await request<{ requeued: number }>({ type: 'retryFailed' });
  msg(`${r.requeued} 件を再試行に回しました`);
  await refresh();
}));
$('drain').addEventListener('click', guard(async () => {
  await request({ type: 'drainNow' });
  msg('実行しました');
  await refresh();
}));
$('options').addEventListener('click', () => {
  void browser.runtime.openOptionsPage();
});

guard(refresh)();
