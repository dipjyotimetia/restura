/**
 * Export a capture session to HAR 1.2. WebSocket / SSE frames have no native
 * HAR slot, so they are attached under the non-standard `_webSocketMessages`
 * field (the same convention Chrome DevTools uses: seconds since the epoch, and
 * base64 data for a binary opcode).
 */
import { headerValue } from './protocol-classifier';
import { redactExchange } from './secret-extractor';
import type { CapturedBody, CapturedExchange, CapturedHeader, CaptureSession } from './types';

interface HarNameValue {
  name: string;
  value: string;
}

interface HarEntry {
  startedDateTime: string;
  time: number;
  request: {
    method: string;
    url: string;
    httpVersion: string;
    headers: HarNameValue[];
    queryString: HarNameValue[];
    cookies: HarNameValue[];
    headersSize: number;
    bodySize: number;
    postData?: { mimeType: string; text: string; encoding?: 'base64'; comment?: string };
  };
  response: {
    status: number;
    statusText: string;
    httpVersion: string;
    headers: HarNameValue[];
    cookies: HarNameValue[];
    content: { size: number; mimeType: string; text?: string; encoding?: 'base64' };
    redirectURL: string;
    headersSize: number;
    bodySize: number;
  };
  cache: Record<string, never>;
  timings: { send: number; wait: number; receive: number };
  _webSocketMessages?: { type: 'send' | 'receive'; time: number; opcode: number; data: string }[];
  _resourceType?: string;
  _error?: string;
}

export interface HarLog {
  log: {
    version: '1.2';
    creator: { name: string; version: string };
    entries: HarEntry[];
  };
}

function headers(list: CapturedHeader[]): HarNameValue[] {
  return list.map((h) => ({ name: h.name, value: h.value }));
}

function contentType(body: CapturedBody | undefined, list: CapturedHeader[] = []): string {
  return body?.mimeType ?? headerValue(list, 'content-type') ?? '';
}

function queryString(url: string): HarNameValue[] {
  try {
    const parsed = new URL(url);
    return [...parsed.searchParams.entries()].map(([name, value]) => ({ name, value }));
  } catch {
    return [];
  }
}

/** Bytes on the wire, as HAR sizes are; characters differ for any non-ASCII text. */
function bodySize(body: CapturedBody | undefined): number {
  if (body?.text !== undefined) return new TextEncoder().encode(body.text).length;
  if (body?.base64 === undefined) return 0;
  const padding = body.base64.endsWith('==') ? 2 : body.base64.endsWith('=') ? 1 : 0;
  return Math.floor((body.base64.length * 3) / 4) - padding;
}

/** HAR has an encoding slot for a response body but none for a request's. */
function bodyContent(body: CapturedBody | undefined): { text?: string; encoding?: 'base64' } {
  if (body?.text !== undefined) return { text: body.text };
  if (body?.base64 !== undefined) return { text: body.base64, encoding: 'base64' };
  return {};
}

function toEntry(ex: CapturedExchange): HarEntry {
  const reqBody = ex.request.body;
  const resBody = ex.response?.body;
  const entry: HarEntry = {
    startedDateTime: new Date(ex.startedAt || 0).toISOString(),
    time: 0,
    request: {
      method: ex.method,
      url: ex.url,
      httpVersion: 'HTTP/1.1',
      headers: headers(ex.request.headers),
      queryString: queryString(ex.url),
      cookies: [],
      headersSize: -1,
      bodySize: bodySize(reqBody),
      ...(reqBody
        ? {
            postData: {
              mimeType: contentType(reqBody, ex.request.headers),
              text: '',
              ...bodyContent(reqBody),
              ...(reqBody.truncated
                ? { comment: 'Body too large to keep, not included.' }
                : reqBody.base64 !== undefined
                  ? { comment: 'Binary body, as base64.' }
                  : {}),
            },
          }
        : {}),
    },
    response: {
      status: ex.response?.status ?? 0,
      statusText: ex.response?.statusText ?? '',
      httpVersion: 'HTTP/1.1',
      headers: headers(ex.response?.headers ?? []),
      cookies: [],
      content: {
        size: bodySize(resBody),
        mimeType: contentType(resBody, ex.response?.headers),
        ...bodyContent(resBody),
        ...(resBody?.truncated ? { comment: 'The body was cut or left out to save space.' } : {}),
      },
      redirectURL: headerValue(ex.response?.headers ?? [], 'location') ?? '',
      headersSize: -1,
      bodySize: resBody ? bodySize(resBody) : -1,
    },
    cache: {},
    timings: { send: 0, wait: 0, receive: 0 },
    ...(ex.resourceType ? { _resourceType: ex.resourceType } : {}),
    ...(ex.error ? { _error: ex.error } : {}),
  };
  if (ex.frames?.length) {
    entry._webSocketMessages = ex.frames.map((f) => ({
      type: f.direction === 'sent' ? 'send' : 'receive',
      time: f.at / 1000,
      opcode: f.opcode ?? 1,
      data: f.payload.text ?? f.payload.base64 ?? '',
    }));
  }
  return entry;
}

/**
 * Convert a session to HAR. Each exchange is re-redacted (defence-in-depth,
 * mirroring `sessionToOpenCollection`) so a caller that passes raw exchanges
 * still cannot leak secrets through the HAR.
 */
export function sessionToHar(session: CaptureSession): HarLog {
  return {
    log: {
      version: '1.2',
      creator: { name: 'Restura Capture', version: '1.0.0' },
      entries: session.exchanges.map((ex) => toEntry(redactExchange(ex).exchange)),
    },
  };
}
