import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, saveSettings } from '../../src/storage/settings';
import { MemoryStore } from '../helpers/memory-store';

describe('settings', () => {
  it('defaults match the spec', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      autoSave: true, saveImages: true, saveVideos: true, saveTextOnly: true, baseFolder: 'XArchive', concurrency: 2,
    });
  });
  it('falls back to defaults for missing or invalid values', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ baseFolder: '../x', concurrency: 'many', autoSave: 'yes' })).toEqual(DEFAULT_SETTINGS);
  });
  it('clamps concurrency to 1..4', () => {
    expect(normalizeSettings({ concurrency: 0 }).concurrency).toBe(1);
    expect(normalizeSettings({ concurrency: 99 }).concurrency).toBe(4);
    expect(normalizeSettings({ concurrency: 3.4 }).concurrency).toBe(3);
  });
  it('persists a patch and reloads it', async () => {
    const store = new MemoryStore();
    const saved = await saveSettings(store, { autoSave: false, baseFolder: 'My/Archive' });
    expect(saved).toMatchObject({ autoSave: false, baseFolder: 'My/Archive', concurrency: 2 });
    expect(await loadSettings(store)).toEqual(saved);
  });
});
