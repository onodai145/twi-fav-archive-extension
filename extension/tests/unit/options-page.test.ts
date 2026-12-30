import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import html from '../../entrypoints/options/index.html?raw';
import { DEFAULT_SETTINGS } from '../../src/storage/settings';

/** Loads the options page script against stub elements that start in the state index.html declares. */
async function loadPage(getSettings: () => Promise<unknown>) {
  const elements = new Map<string, Record<string, unknown>>();
  const element = (id: string) => {
    let el = elements.get(id);
    if (!el) {
      const tag = html.match(new RegExp(`<[^>]*\\sid="${id}"[^>]*>`))?.[0] ?? '';
      el = { disabled: /\sdisabled[\s>]/.test(tag), checked: false, value: '', textContent: '', addEventListener: () => undefined };
      elements.set(id, el);
    }
    return el;
  };
  vi.stubGlobal('document', { getElementById: element });
  vi.stubGlobal('browser', {
    runtime: {
      sendMessage: async (req: { type: string }) => {
        if (req.type === 'getSettings') return getSettings();
        return { ok: false, error: 'not stubbed' };
      },
    },
  });
  await import('../../entrypoints/options/main');
  return element;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('options page save button', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('is disabled in the markup, also across Firefox reloads', () => {
    const tag = html.match(/<button[^>]*type="submit"[^>]*>/)![0];
    expect(tag).toContain('id="save"');
    expect(tag).toMatch(/\sdisabled[\s>]/);
    expect(tag).toContain('autocomplete="off"');
  });
  it('stays disabled until the settings are loaded and filled in', async () => {
    let resolve!: (v: unknown) => void;
    const element = await loadPage(() => new Promise((r) => { resolve = r; }));
    expect(element('save').disabled).toBe(true);
    resolve({ ok: true, data: DEFAULT_SETTINGS });
    await flush();
    expect(element('save').disabled).toBe(false);
    expect(element('autoSave').checked).toBe(true);
  });
  it('stays disabled and asks for a reload when loading fails', async () => {
    const element = await loadPage(async () => ({ ok: false, error: 'boom' }));
    await flush();
    expect(element('save').disabled).toBe(true);
    expect(element('msg').textContent).toBe('設定を読み込めませんでした。ページを再読み込みしてください。');
  });
});
