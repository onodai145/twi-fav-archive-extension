export const MAX_RETRIES = 3;
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const;

/** `failures` counts failures so far including the one that just happened. 1st failure -> first retry. */
export function nextAfterFailure(failures: number): { state: 'retry_wait'; delayMs: number } | { state: 'failed' } {
  if (failures >= 1 && failures <= MAX_RETRIES) {
    return { state: 'retry_wait', delayMs: RETRY_DELAYS_MS[failures - 1]! };
  }
  return { state: 'failed' };
}
