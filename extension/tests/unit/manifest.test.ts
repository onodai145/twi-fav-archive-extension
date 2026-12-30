import { describe, it, expect } from 'vitest';
import { checkManifest } from '../../../scripts/manifest-check';

const good = () => ({
  manifest_version: 3,
  permissions: ['webRequest', 'webRequestBlocking', 'webRequestFilterResponse', 'downloads', 'storage', 'alarms'],
  host_permissions: ['*://x.com/*', '*://twitter.com/*', '*://pbs.twimg.com/*', '*://video.twimg.com/*'],
  incognito: 'not_allowed',
  browser_specific_settings: { gecko: { id: 'x-like-archive@onodai145.example', strict_min_version: '128.0' } },
});

describe('checkManifest', () => {
  it('accepts the expected manifest', () => {
    expect(checkManifest(good())).toEqual([]);
  });
  it('rejects extra or missing permissions', () => {
    expect(checkManifest({ ...good(), permissions: [...good().permissions, 'tabs'] })).toEqual([expect.stringContaining('permissions')]);
    expect(checkManifest({ ...good(), permissions: ['storage'] })).toEqual([expect.stringContaining('permissions')]);
  });
  it('rejects broad or extra host permissions', () => {
    expect(checkManifest({ ...good(), host_permissions: ['<all_urls>'] })).toEqual([expect.stringContaining('host_permissions')]);
    expect(checkManifest({ ...good(), host_permissions: [...good().host_permissions, '*://api.x.com/*'] })).toEqual([expect.stringContaining('host_permissions')]);
  });
  it('requires incognito to be not_allowed and forbids content scripts', () => {
    expect(checkManifest({ ...good(), incognito: undefined })).toEqual([expect.stringContaining('incognito')]);
    expect(checkManifest({ ...good(), content_scripts: [{}] })).toEqual([expect.stringContaining('content_scripts')]);
  });
  it('requires manifest v3 and a gecko id', () => {
    expect(checkManifest({ ...good(), manifest_version: 2 })).toEqual([expect.stringContaining('manifest_version')]);
    expect(checkManifest({ ...good(), browser_specific_settings: {} })).toEqual([expect.stringContaining('gecko')]);
  });
});
