// downloads.InterruptReason values, checked against MDN on 2026-12-30:
// https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/downloads/InterruptReason
// MDN lists names only. Firefox may report a paused download as USER_CANCELED (see docs/acceptance-phase1.md).
const PERMANENT = new Set([
  'SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT', 'SERVER_CERT_PROBLEM',
  'NETWORK_INVALID_REQUEST',
  'FILE_FAILED', 'FILE_ACCESS_DENIED', 'FILE_BLOCKED', 'FILE_NAME_TOO_LONG', 'FILE_NO_SPACE', 'FILE_SECURITY_CHECK_FAILED',
  'FILE_TOO_LARGE', 'FILE_VIRUS_INFECTED',
  'USER_CANCELED',
]);

/** Unknown or missing codes are transient: they are bounded by the retry cap, so they cannot loop forever. */
export function classifyDownloadError(code: string | null): 'transient' | 'permanent' {
  return code !== null && PERMANENT.has(code) ? 'permanent' : 'transient';
}
