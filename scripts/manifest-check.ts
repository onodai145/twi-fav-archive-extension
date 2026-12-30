export const EXPECTED_PERMISSIONS = ['alarms', 'downloads', 'storage', 'webRequest', 'webRequestBlocking', 'webRequestFilterResponse'];
export const EXPECTED_HOSTS = ['*://pbs.twimg.com/*', '*://twitter.com/*', '*://video.twimg.com/*', '*://x.com/*'];

const sameSet = (a: unknown, b: string[]): boolean =>
  Array.isArray(a) && JSON.stringify([...a].map(String).sort()) === JSON.stringify([...b].sort());

export function checkManifest(m: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (m.manifest_version !== 3) problems.push('manifest_version must be 3');
  if (!sameSet(m.permissions, EXPECTED_PERMISSIONS)) {
    problems.push(`permissions must be exactly: ${EXPECTED_PERMISSIONS.join(', ')}`);
  }
  if (!sameSet(m.host_permissions, EXPECTED_HOSTS)) {
    problems.push(`host_permissions must be exactly: ${EXPECTED_HOSTS.join(', ')}`);
  }
  if (m.incognito !== 'not_allowed') problems.push('incognito must be "not_allowed"');
  if (m.content_scripts !== undefined) problems.push('content_scripts must not be declared');
  const gecko = (m.browser_specific_settings as { gecko?: { id?: unknown } } | undefined)?.gecko;
  if (typeof gecko?.id !== 'string') problems.push('browser_specific_settings.gecko.id is required');
  return problems;
}
