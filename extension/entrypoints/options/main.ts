import { request } from '../../src/app/client';
import type { Summary } from '../../src/app/summary';
import { counterLines, eventLine } from '../../src/app/ui-model';
import type { EventRecord } from '../../src/storage/db';
import type { Settings } from '../../src/storage/settings';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const msg = (t: string): void => {
  $('msg').textContent = t;
};
const BOOLS = ['autoSave', 'saveImages', 'saveVideos', 'saveTextOnly'] as const;

function fill(s: Settings): void {
  for (const k of BOOLS) $<HTMLInputElement>(k).checked = s[k];
  $<HTMLInputElement>('baseFolder').value = s.baseFolder;
  $<HTMLInputElement>('concurrency').value = String(s.concurrency);
  $<HTMLButtonElement>('save').disabled = false; // saving before this would overwrite the stored settings
}

async function loadSummary(): Promise<void> {
  const s = await request<Summary>({ type: 'getSummary' });
  $('unresolved').textContent = s.unresolvedIds.length > 0 ? s.unresolvedIds.join('\n') : '（なし）';
  $('counters').textContent = counterLines(s.counters).join('\n') || '（なし）';
}

async function loadEvents(): Promise<void> {
  const events = await request<EventRecord[]>({ type: 'getEvents', limit: 100 });
  $('events').textContent = events.map(eventLine).join('\n');
}

$('form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const patch: Partial<Settings> = {
    baseFolder: $<HTMLInputElement>('baseFolder').value,
    concurrency: Number($<HTMLInputElement>('concurrency').value),
  };
  for (const k of BOOLS) patch[k] = $<HTMLInputElement>(k).checked;
  request<Settings>({ type: 'saveSettings', patch })
    .then((saved) => {
      fill(saved); // shows what was actually accepted (invalid values fall back to defaults)
      msg('保存しました');
    })
    .catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
});
$('reload').addEventListener('click', () => {
  Promise.all([loadEvents(), loadSummary()]).catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
});
$('retry').addEventListener('click', () => {
  request<{ requeued: number }>({ type: 'retryFailed' })
    .then((r) => msg(`${r.requeued} 件を再試行に回しました`))
    .catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
});

request<Settings>({ type: 'getSettings' })
  .then(fill)
  .catch(() => msg('設定を読み込めませんでした。ページを再読み込みしてください。'));
loadEvents().catch(() => undefined);
loadSummary().catch(() => undefined);
