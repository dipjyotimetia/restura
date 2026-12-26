import type { SseLogEntry } from '@/features/sse/store/useSseStore';

/** What the log keeps about a whole stream, evicted events included. */
export interface SseStreamSummary {
  /** Text put together from the pieces a token-by-token stream sends. */
  combinedText: string;
  /** Distinct event names, sorted: the choices of the log's filter. */
  eventNames: string[];
}

export function createSseStreamSummary(): SseStreamSummary {
  return { combinedText: '', eventNames: [] };
}

/**
 * Cap on the combined text kept in memory (characters). The summary is folded
 * over the whole stream, so a long-lived token stream would otherwise grow
 * without bound; past the cap only the tail is kept.
 */
export const MAX_COMBINED_TEXT_CHARS = 1_000_000;

/** The piece of text an event carries: a `token` event, or `token`/`text`/`delta` in JSON. */
function textPiece(entry: Extract<SseLogEntry, { kind: 'event' }>): string {
  const eventName = entry.event.toLowerCase();
  if (eventName === 'token') return entry.data;
  if (eventName !== 'message') return '';
  try {
    const parsed = JSON.parse(entry.data) as Record<string, unknown>;
    const piece = [parsed['token'], parsed['text'], parsed['delta']].find(
      (value) => typeof value === 'string'
    );
    return typeof piece === 'string' ? piece : '';
  } catch {
    return ''; // Not JSON: it only shows in the log.
  }
}

export function appendSseEventToSummary(
  summary: SseStreamSummary,
  entry: Extract<SseLogEntry, { kind: 'event' }>
): SseStreamSummary {
  const piece = textPiece(entry);
  const known = summary.eventNames.includes(entry.event);
  if (!piece && known) return summary;
  return {
    combinedText: `${summary.combinedText}${piece}`.slice(-MAX_COMBINED_TEXT_CHARS),
    eventNames: known ? summary.eventNames : [...summary.eventNames, entry.event].toSorted(),
  };
}
