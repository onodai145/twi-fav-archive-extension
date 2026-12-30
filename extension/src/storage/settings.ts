import { validateBaseFolder } from '../archive/paths';
import type { KeyValueStore } from './kv';

export interface Settings {
  autoSave: boolean;
  saveImages: boolean;
  saveVideos: boolean;
  saveTextOnly: boolean;
  baseFolder: string;
  concurrency: number;
}

export const DEFAULT_SETTINGS: Settings = {
  autoSave: true,
  saveImages: true,
  saveVideos: true,
  saveTextOnly: true,
  baseFolder: 'XArchive',
  concurrency: 2,
};
export const SETTINGS_KEY = 'settings';

export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bool = (k: keyof Settings, d: boolean): boolean => (typeof r[k] === 'boolean' ? (r[k] as boolean) : d);
  const folder = typeof r.baseFolder === 'string' ? validateBaseFolder(r.baseFolder) : null;
  const c = typeof r.concurrency === 'number' && Number.isFinite(r.concurrency) ? r.concurrency : DEFAULT_SETTINGS.concurrency;
  return {
    autoSave: bool('autoSave', DEFAULT_SETTINGS.autoSave),
    saveImages: bool('saveImages', DEFAULT_SETTINGS.saveImages),
    saveVideos: bool('saveVideos', DEFAULT_SETTINGS.saveVideos),
    saveTextOnly: bool('saveTextOnly', DEFAULT_SETTINGS.saveTextOnly),
    baseFolder: folder && folder.ok ? folder.value : DEFAULT_SETTINGS.baseFolder,
    concurrency: Math.min(4, Math.max(1, Math.round(c))),
  };
}

export async function loadSettings(store: KeyValueStore): Promise<Settings> {
  return normalizeSettings((await store.get(SETTINGS_KEY))[SETTINGS_KEY]);
}

export async function saveSettings(store: KeyValueStore, patch: Partial<Settings>): Promise<Settings> {
  const next = normalizeSettings({ ...(await loadSettings(store)), ...patch });
  await store.set({ [SETTINGS_KEY]: next });
  return next;
}
