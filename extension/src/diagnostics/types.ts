export type DiagnosticKind =
  | 'sw_retry'
  | 'parse_fail'
  | 'oversize'
  | 'unknown_like_op'
  | 'filter_error'
  | 'filter_create_failed'
  | 'like_without_id'
  | 'like_unconfirmed'
  | 'missing_links'
  | 'missing_author'
  | 'listener_error';

export interface DiagnosticEvent {
  kind: DiagnosticKind;
  op?: string;
  detail?: string;
}
