/**
 * A bounded SSE run: what the app's registry runner (`sseProtocol.runRequest`)
 * and `restura run` (`cli/src/runner/executors/sse.ts`) agree on, so one test
 * script sees the same stream on every host.
 *
 * - The stream is captured for a fixed window (default 5 s), or until a
 *   number of kept events is reached, then closed.
 * - An event with no `event:` field is a "message" event (the SSE spec); the
 *   request's `eventFilter`, when set, keeps only the listed names.
 * - A test script gets `pm.response.messages` (each kept event's data, parsed
 *   when it is JSON) and a body of the raw payloads joined by `\n`.
 */

/** How long a run captures events when no duration is given. */
export const SSE_RUN_DEFAULT_DURATION_MS = 5000;

/** The event name the SSE spec dispatches for a block with no `event:` field. */
export function sseEventName(event: string | undefined): string {
  return event || 'message';
}

/** A filter over event names, or null to keep every event. */
export function sseEventFilter(
  eventFilter: readonly string[] | undefined
): ((name: string) => boolean) | null {
  if (!eventFilter || eventFilter.length === 0) return null;
  const names = new Set(eventFilter);
  return (name) => names.has(name);
}

/** A payload as a script reads it: parsed JSON when it is JSON, else the text. */
export function parseStreamPayload(data: string): unknown {
  if (data.trim() === '') return data;
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return data;
  }
}

/** `pm.response.messages` and the body a test script sees for captured payloads. */
export function streamScriptFields(payloads: readonly string[]): {
  messages: unknown[];
  body: string;
} {
  return { messages: payloads.map(parseStreamPayload), body: payloads.join('\n') };
}
