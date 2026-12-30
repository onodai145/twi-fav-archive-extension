// Based on the downloads.InterruptReason values listed in MDN. VERIFY against MDN
// (https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/downloads/InterruptReason)
// when implementing Task 12; adjust the sets if the official list differs.
const PERMANENT = new Set([
  'SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT', 'SERVER_CERT_PROBLEM',
  'NETWORK_INVALID_REQUEST',
  'FILE_FAILED', 'FILE_ACCESS_DENIED', 'FILE_BLOCKED', 'FILE_NAME_TOO_LONG', 'FILE_NO_SPACE', 'FILE_SECURITY_CHECK_FAILED',
  'FILE_TOO_LARGE', 'FILE_VIRUS_INFECTED',
  'USER_CANCELED',
  'start_not_allowed',
]);

/** Unknown or missing codes are transient: they are bounded by the retry cap, so they cannot loop forever. */
export function classifyDownloadError(code: string | null): 'transient' | 'permanent' {
  return code !== null && PERMANENT.has(code) ? 'permanent' : 'transient';
}
