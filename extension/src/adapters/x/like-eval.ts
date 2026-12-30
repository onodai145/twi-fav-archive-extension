export interface MutationEval {
  ok: boolean;
  reasons: string[];
  statusUnknown: boolean;
}

/** The body is the primary signal. A known non-2xx status is a failure; an unknown status is not. */
export function evaluateMutationBody(role: 'like' | 'unlike', json: unknown, status: number | null): MutationEval {
  const reasons: string[] = [];
  if (status !== null && !(status >= 200 && status < 300)) reasons.push('http_not_2xx');
  const j = (json && typeof json === 'object' ? json : {}) as { errors?: unknown; data?: Record<string, unknown> };
  if (Array.isArray(j.errors) && j.errors.length > 0) reasons.push('graphql_errors');
  const key = role === 'like' ? 'favorite_tweet' : 'unfavorite_tweet';
  if (j.data?.[key] !== 'Done') reasons.push('no_done_marker');
  return { ok: reasons.length === 0, reasons, statusUnknown: status === null };
}
