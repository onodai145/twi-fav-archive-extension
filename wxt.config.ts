import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'extension',
  manifestVersion: 3,
  manifest: {
    name: 'X Like Archive',
    description: 'Archive posts you like on X (local, personal use).',
    browser_specific_settings: {
      gecko: {
        id: 'x-like-archive@onodai145.example',
        strict_min_version: '128.0',
        // Nothing is sent to the developer or a third party: media is fetched from X's CDN and saved locally.
        data_collection_permissions: { required: ['none'] },
      },
    },
    permissions: [
      'webRequest',
      'webRequestBlocking',
      'webRequestFilterResponse',
      'downloads',
      'storage',
      'alarms',
    ],
    host_permissions: [
      '*://x.com/*',
      '*://twitter.com/*',
      '*://pbs.twimg.com/*',
      '*://video.twimg.com/*',
    ],
    incognito: 'not_allowed',
  },
});
