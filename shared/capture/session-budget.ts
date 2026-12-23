/**
 * Keep a capture session within a byte budget. `chrome.storage.session` holds
 * 10 MB for the whole extension and rejects a write above that, so without a
 * budget one busy page would stop every later save.
 *
 * What is given up, in order: the rest of a single oversized body (all of a
 * request's, since sending part of one is wrong), then the oldest response
 * bodies and frames, then the oldest exchanges. The requests are what an export
 * is made of, so they are kept longest.
 */
import type { CapturedBody, CapturedExchange, CapturedFrame } from './types';

/** Leaves room under Chrome's 10 MB for the storage overhead and the pairing data. */
export const SESSION_BUDGET_BYTES = 8 * 1024 * 1024;

/** Longest single body or frame kept, in characters. */
export const MAX_BODY_CHARS = 1024 * 1024;

const encoder = new TextEncoder();
const byteLength = (value: unknown): number => encoder.encode(JSON.stringify(value)).length;

function trimBody(body: CapturedBody | undefined): CapturedBody | undefined {
  if (!body) return body;
  const length = (body.text?.length ?? 0) + (body.base64?.length ?? 0);
  if (length <= MAX_BODY_CHARS) return body;
  const { text, base64: _dropped, ...rest } = body;
  // Part of a text body is still readable; part of a base64 one is not.
  return {
    ...rest,
    ...(text !== undefined ? { text: text.slice(0, MAX_BODY_CHARS) } : {}),
    truncated: true,
  };
}

function withoutContent({ text: _text, base64: _base64, ...rest }: CapturedBody): CapturedBody {
  return { ...rest, truncated: true };
}

/** An exchange stripped to what can't fail to be redacted: no bodies, no frames. */
export function withoutContents(exchange: CapturedExchange): CapturedExchange {
  const { frames, request, response, ...rest } = exchange;
  return {
    ...rest,
    request: { ...request, ...(request.body ? { body: withoutContent(request.body) } : {}) },
    ...(response
      ? {
          response: {
            ...response,
            ...(response.body ? { body: withoutContent(response.body) } : {}),
          },
        }
      : {}),
    ...(frames?.length ? { frames: [], framesTruncated: true } : {}),
  };
}

export interface MeasuredExchange {
  exchange: CapturedExchange;
  /** Bytes of the request side, and of what may be dropped (response body and frames). */
  requestBytes: number;
  payloadBytes: number;
}

/** Cut oversized bodies and measure. Call it on a redacted exchange, so no secret is cut in half. */
export function measureExchange(redacted: CapturedExchange): MeasuredExchange {
  const { request, response, frames } = redacted;
  const cutRequestBody = trimBody(request.body);
  // Part of a request body would be exported, and sent again, as if it were whole.
  const requestBody =
    cutRequestBody?.truncated && cutRequestBody.text !== undefined
      ? withoutContent(cutRequestBody)
      : cutRequestBody;
  const responseBody = trimBody(response?.body);
  const exchange: CapturedExchange = {
    ...redacted,
    request: { ...request, ...(requestBody ? { body: requestBody } : {}) },
    ...(response
      ? { response: { ...response, ...(responseBody ? { body: responseBody } : {}) } }
      : {}),
    ...(frames
      ? { frames: frames.map((f) => ({ ...f, payload: trimBody(f.payload) ?? f.payload })) }
      : {}),
  };
  const payloadBytes =
    (responseBody ? byteLength(responseBody) : 0) + (frames ? byteLength(exchange.frames) : 0);
  return { exchange, requestBytes: byteLength(exchange) - payloadBytes, payloadBytes };
}

/** The exchange without its response body and with only the newest frames that fit `room`. */
export function withoutPayload(exchange: CapturedExchange, room = 0): CapturedExchange {
  const { frames, response, ...rest } = exchange;
  return {
    ...rest,
    ...(frames ? newestFrames(frames, room) : {}),
    ...(response
      ? { response: { ...response, ...(response.body ? { body: { truncated: true } } : {}) } }
      : {}),
  };
}

function newestFrames(
  frames: CapturedFrame[],
  room: number
): Pick<CapturedExchange, 'frames' | 'framesTruncated'> {
  let left = room;
  let first = frames.length;
  while (first > 0) {
    // One more for the comma between array entries.
    left -= byteLength(frames[first - 1]) + 1;
    if (left < 0) break;
    first--;
  }
  return { frames: frames.slice(first), ...(first > 0 ? { framesTruncated: true } : {}) };
}

export interface FittedSession {
  exchanges: CapturedExchange[];
  /** Something was left out to fit. */
  trimmed: boolean;
}

function wasCut({ request, response, frames, framesTruncated }: CapturedExchange): boolean {
  return Boolean(
    request.body?.truncated ||
      response?.body?.truncated ||
      framesTruncated ||
      frames?.some((frame) => frame.payload.truncated)
  );
}

/** Newest first: every request that fits, then every payload that fits. */
export function fitToBudget(
  measured: readonly MeasuredExchange[],
  budget: number = SESSION_BUDGET_BYTES
): FittedSession {
  let left = budget;
  const kept: MeasuredExchange[] = [];
  for (const entry of [...measured].reverse()) {
    if (entry.requestBytes > left) break;
    left -= entry.requestBytes;
    kept.push(entry);
  }
  let trimmed = kept.length < measured.length || kept.some(({ exchange }) => wasCut(exchange));
  const exchanges = kept.map(({ exchange, payloadBytes }) => {
    if (payloadBytes <= left) {
      left -= payloadBytes;
      return exchange;
    }
    trimmed = true;
    const cut = withoutPayload(exchange, left);
    if (cut.frames) left -= byteLength(cut.frames);
    return cut;
  });
  return { exchanges: exchanges.reverse(), trimmed };
}
