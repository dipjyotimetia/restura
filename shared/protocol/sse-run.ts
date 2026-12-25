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

import { MAX_RESPONSE_SIZE } from './proxy-limits';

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

/** Largest non-2xx SSE answer body a backend reads (the proxy's buffered-body cap). */
export const SSE_ERROR_BODY_MAX_BYTES = MAX_RESPONSE_SIZE;

/** A non-2xx SSE answer's body, as read by {@link readSseErrorBody}. */
export interface SseErrorBody {
  text: string;
  /** Bytes read (at most the cap). */
  bytes: number;
  /** True when the cap or the time limit cut the body short. */
  truncated: boolean;
}

/**
 * Read the body of a non-2xx SSE answer without buffering more than
 * `maxBytes` (cancelling the upstream at the cap) and, when `timeoutMs` is
 * given, without waiting longer than that for a body that never ends: an
 * error answer can be an event-stream that stays open. What arrived before
 * either limit is kept. A read error (an abort) is thrown.
 */
export async function readSseErrorBody(
  body: ReadableStream<Uint8Array> | null | undefined,
  options: { maxBytes?: number; timeoutMs?: number } = {}
): Promise<SseErrorBody> {
  if (!body) return { text: '', bytes: 0, truncated: false };
  const maxBytes = options.maxBytes ?? SSE_ERROR_BODY_MAX_BYTES;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  let truncated = false;
  let timedOut = false;
  const timer =
    options.timeoutMs !== undefined
      ? setTimeout(() => {
          timedOut = true;
          reader.cancel().catch(() => undefined);
        }, options.timeoutMs)
      : undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const room = maxBytes - bytes;
      const chunk = value.byteLength > room ? value.subarray(0, room) : value;
      bytes += chunk.byteLength;
      text += decoder.decode(chunk, { stream: true });
      if (value.byteLength > room) {
        truncated = true;
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    reader.releaseLock();
  }
  return { text: text + decoder.decode(), bytes, truncated: truncated || timedOut };
}

/** How much of an answer that is not a stream goes into the log. */
const SHOWN_BODY_CHARS = 500;

function withBodyStart(message: string, body: string): string {
  const text = body.trim();
  if (text === '') return message;
  const start = text.slice(0, SHOWN_BODY_CHARS);
  return `${message}\n${start}${text.length > start.length ? '…' : ''}`;
}

/** What to say of an answer that refused the stream, with the start of its body. */
export function sseRefusalMessage(status: number, statusText: string, body = ''): string {
  return withBodyStart(`HTTP ${status} ${statusText}`.trim(), body);
}

/** What to say of a 2xx answer that held no events because it is something else, such as a login page. */
function notAnEventStreamMessage(
  status: number,
  contentType: string | null | undefined,
  body: string
): string {
  const type = contentType?.split(';')[0]?.trim() || 'no Content-Type';
  return withBodyStart(
    `The server answered ${status} with ${type}, not with an event stream`,
    body
  );
}

/**
 * Keeps the start of an answer that may turn out not to be an event stream.
 * There is nothing to say of a proper one, whose text is in its events.
 */
export function watchForPlainAnswer(
  status: number,
  contentType: string | null | undefined,
  reconnectable: boolean
): { feed: (text: string) => void; message: (events: number) => string | undefined } {
  let start = '';
  return {
    feed(text) {
      if (!reconnectable && start.length <= SHOWN_BODY_CHARS) start += text;
    },
    message: (events) =>
      reconnectable || events > 0 || status === 204
        ? undefined
        : notAnEventStreamMessage(status, contentType, start),
  };
}
