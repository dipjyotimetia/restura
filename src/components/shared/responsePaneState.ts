/**
 * Closed UI state for the response pane — loading / empty / cancelled / ready
 * are mutually exclusive. Keeps the ResponseViewer branch from encoding the
 * same phase in parallel `isLoading` + missing-response checks.
 */
export interface CancelledSendInfo {
  /** How long the send ran before the user cancelled it. */
  elapsedMs: number;
}

export type ResponsePaneState<T> =
  | { status: 'loading' }
  | { status: 'empty' }
  /** The send was cancelled and there is no earlier response to fall back on. */
  | { status: 'cancelled'; elapsedMs: number }
  /** `cancelled` is set when a newer send was cancelled and this is the previous response. */
  | { status: 'ready'; response: T; cancelled?: CancelledSendInfo };

export function resolveResponsePaneState<T extends { partial?: boolean } | object>(
  isLoading: boolean,
  response: T | null | undefined,
  cancelled?: CancelledSendInfo | null
): ResponsePaneState<T> {
  const partial =
    response !== null &&
    response !== undefined &&
    'partial' in response &&
    Boolean((response as { partial?: boolean }).partial);
  if (isLoading && !partial) return { status: 'loading' };
  if (!response) {
    return cancelled
      ? { status: 'cancelled', elapsedMs: cancelled.elapsedMs }
      : { status: 'empty' };
  }
  if (cancelled && !isLoading) {
    return { status: 'ready', response, cancelled: { elapsedMs: cancelled.elapsedMs } };
  }
  return { status: 'ready', response };
}

/** "1.2s" — one decimal, the precision a cancel notice needs. */
export function formatCancelElapsed(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}
