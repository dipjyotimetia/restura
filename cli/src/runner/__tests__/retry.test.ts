import { createServer } from 'node:net';
import { GrpcStatusCode, GrpcStatusCodeName } from '@shared/protocol/grpc-status';
import { describe, expect, it, vi } from 'vitest';
import type { LoadedRequest } from '../collectionLoader';
import { executeHttp } from '../executors/http';
import type { ExecuteOutcome } from '../executors/types';
import {
  isIdempotentRequest,
  MAX_RETRY_AFTER_MS,
  parseRetryOn,
  type RetryOptions,
  retryDelayMs,
  withRetry,
} from '../retry';

function outcome(status: number, errorMessage?: string, passed = false): ExecuteOutcome {
  return {
    status,
    passed,
    durationMs: 5,
    bodyBytes: 0,
    ...(errorMessage ? { errorMessage } : {}),
  };
}

/** A localhost port nothing listens on (bound, then released). */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('retry safety (#9, #11)', () => {
  const grpcOutcome = (code: GrpcStatusCode): ExecuteOutcome => ({
    ...outcome(500, `gRPC ${GrpcStatusCodeName[code]}`),
    grpcStatus: { code, message: GrpcStatusCodeName[code] ?? '' },
  });

  async function count(make: () => ExecuteOutcome, opts: RetryOptions, idempotent?: boolean) {
    let calls = 0;
    await withRetry(
      async () => {
        calls++;
        return make();
      },
      opts,
      undefined,
      idempotent === undefined ? undefined : { idempotent }
    );
    return calls;
  }

  it('a numeric rule does not match the synthetic HTTP status of a gRPC answer', async () => {
    const opts: RetryOptions = { retries: 2, retryOn: [500], baseDelayMs: 1 };
    expect(await count(() => grpcOutcome(GrpcStatusCode.INVALID_ARGUMENT), opts)).toBe(1);
    expect(await count(() => grpcOutcome(GrpcStatusCode.NOT_FOUND), opts)).toBe(1);
    const opts4xx: RetryOptions = { retries: 2, retryOn: ['4xx'], baseDelayMs: 1 };
    expect(
      await count(() => ({ ...grpcOutcome(GrpcStatusCode.NOT_FOUND), status: 404 }), opts4xx)
    ).toBe(1);
  });

  it('transient gRPC codes still retry under 5xx', async () => {
    const opts: RetryOptions = { retries: 2, retryOn: ['5xx'], baseDelayMs: 1 };
    expect(await count(() => grpcOutcome(GrpcStatusCode.UNAVAILABLE), opts)).toBe(3);
  });

  it('a non-idempotent request is not resent after an HTTP status or a timeout', async () => {
    const opts: RetryOptions = { retries: 2, retryOn: ['network', '5xx', 503], baseDelayMs: 1 };
    expect(await count(() => outcome(503), opts, false)).toBe(1);
    const timedOut = (): ExecuteOutcome => ({
      ...outcome(504, 'Request timed out after 2000ms'),
      transportError: true,
    });
    expect(await count(timedOut, opts, false)).toBe(1);
    // Idempotent requests keep the old behaviour.
    expect(await count(() => outcome(503), opts, true)).toBe(3);
    expect(await count(timedOut, opts, true)).toBe(3);
  });

  it('a non-idempotent request IS retried when the connection was refused before sending', async () => {
    const port = await closedPort();
    const item: LoadedRequest = {
      relativePath: 'r',
      folderPath: [],
      type: 'http',
      request: {
        id: 'r',
        name: 'r',
        type: 'http',
        method: 'POST',
        url: `http://127.0.0.1:${port}/x`,
        headers: [],
        params: [],
        body: { type: 'none' },
        auth: { type: 'none' },
      },
    };
    let calls = 0;
    await withRetry(
      () => {
        calls++;
        return executeHttp(item, { vars: {}, timeoutMs: 2000, allowLocalhost: true });
      },
      { retries: 2, retryOn: ['network'], baseDelayMs: 1 },
      undefined,
      { idempotent: false }
    );
    expect(calls).toBe(3);
  });
});

describe('isIdempotentRequest', () => {
  const base = { relativePath: 'r', folderPath: [] };

  it('goes by method for HTTP', () => {
    const http = (method: string) =>
      ({
        ...base,
        type: 'http',
        request: { type: 'http', method, url: 'http://x/', headers: [], params: [] },
      }) as unknown as LoadedRequest;
    expect(isIdempotentRequest(http('GET'))).toBe(true);
    expect(isIdempotentRequest(http('POST'))).toBe(false);
  });

  it('never treats a gRPC call as idempotent (unary or streaming)', () => {
    for (const methodType of ['unary', 'server-streaming', 'client-streaming', 'bidi']) {
      const grpc = {
        ...base,
        type: 'grpc',
        request: { type: 'grpc', methodType, url: 'http://x/', service: 's', method: 'Create' },
      } as unknown as LoadedRequest;
      expect(isIdempotentRequest(grpc)).toBe(false);
    }
  });

  it('treats MCP tools/call and unknown methods as non-idempotent, reads as idempotent', () => {
    const mcp = (defaultMethod: string | undefined) =>
      ({
        ...base,
        type: 'mcp',
        request: { type: 'mcp', url: 'http://x/mcp', defaultMethod },
      }) as unknown as LoadedRequest;
    expect(isIdempotentRequest(mcp('tools/call'))).toBe(false);
    expect(isIdempotentRequest(mcp('custom/write'))).toBe(false);
    expect(isIdempotentRequest(mcp(undefined))).toBe(false);
    expect(isIdempotentRequest(mcp('tools/list'))).toBe(true);
    expect(isIdempotentRequest(mcp('resources/read'))).toBe(true);
    // The method name resolves {{vars}} before it is classified.
    expect(isIdempotentRequest(mcp('{{m}}'), (t) => t.replace('{{m}}', 'tools/call'))).toBe(false);
  });

  it('treats SSE and WebSocket as idempotent', () => {
    const sse = { ...base, type: 'sse', request: { type: 'sse' } } as unknown as LoadedRequest;
    const ws = {
      ...base,
      type: 'websocket',
      request: { type: 'websocket' },
    } as unknown as LoadedRequest;
    expect(isIdempotentRequest(sse)).toBe(true);
    expect(isIdempotentRequest(ws)).toBe(true);
  });
});

describe('withRetry', () => {
  it('does not retry when retries=0', async () => {
    let calls = 0;
    const result = await withRetry(
      () => {
        calls++;
        return Promise.resolve(outcome(500));
      },
      { retries: 0, retryOn: ['5xx'], baseDelayMs: 1 }
    );
    expect(calls).toBe(1);
    expect(result.status).toBe(500);
  });

  it('retries on 5xx up to N additional attempts then returns last', async () => {
    let calls = 0;
    const result = await withRetry(
      () => {
        calls++;
        return Promise.resolve(outcome(503));
      },
      { retries: 2, retryOn: ['5xx'], baseDelayMs: 1 }
    );
    expect(calls).toBe(3);
    expect(result.status).toBe(503);
  });

  it('stops retrying once an outcome no longer matches the rules', async () => {
    let calls = 0;
    const result = await withRetry(
      () => {
        calls++;
        if (calls === 1) return Promise.resolve(outcome(503));
        return Promise.resolve(outcome(200, undefined, true));
      },
      { retries: 5, retryOn: ['5xx'], baseDelayMs: 1 }
    );
    expect(calls).toBe(2);
    expect(result.status).toBe(200);
  });

  it('retries a real transport failure (closed port) under network: 3 attempts', async () => {
    const port = await closedPort();
    const item: LoadedRequest = {
      relativePath: 'r',
      folderPath: [],
      type: 'http',
      request: {
        id: 'r',
        name: 'r',
        type: 'http',
        method: 'GET',
        url: `http://127.0.0.1:${port}/x`,
        headers: [],
        params: [],
        body: { type: 'none' },
        auth: { type: 'none' },
      },
    };
    let calls = 0;
    const result = await withRetry(
      () => {
        calls++;
        return executeHttp(item, { vars: {}, timeoutMs: 2000, allowLocalhost: true });
      },
      { retries: 2, retryOn: ['network'], baseDelayMs: 1 }
    );
    expect(calls).toBe(3);
    expect(result.transportError).toBe(true);
    expect(result.errorMessage).toMatch(/ECONNREFUSED|fetch failed|connect/i);
  });

  it('network keys on the transport marker only, not on status 0', async () => {
    let calls = 0;
    await withRetry(
      () => {
        calls++;
        return Promise.resolve(outcome(0, 'script threw'));
      },
      { retries: 2, retryOn: ['network'], baseDelayMs: 1 }
    );
    expect(calls).toBe(1);
  });

  it('a cancelled run cuts the backoff short and sends no further attempt', async () => {
    const controller = new AbortController();
    const attempt = vi.fn(() => Promise.resolve(outcome(500)));
    const pending = withRetry(
      attempt,
      { retries: 3, retryOn: ['5xx'], baseDelayMs: 60_000 },
      controller.signal
    );
    await vi.waitFor(() => expect(attempt).toHaveBeenCalledTimes(1));
    controller.abort();
    const result = await pending;
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(500);
  });

  it('accumulates durations across attempts', async () => {
    const result = await withRetry(() => Promise.resolve(outcome(500)), {
      retries: 2,
      retryOn: ['5xx'],
      baseDelayMs: 1,
    });
    expect(result.durationMs).toBe(15); // 3 * 5
  });
});

describe('retry semantics', () => {
  async function attempts(
    o: ExecuteOutcome,
    retryOn: RetryOptions['retryOn'] = ['network', '5xx']
  ): Promise<number> {
    let calls = 0;
    await withRetry(
      () => {
        calls++;
        return Promise.resolve(o);
      },
      { retries: 2, retryOn, baseDelayMs: 1 }
    );
    return calls;
  }

  it.each([
    ['an SSE 404', outcome(404, 'SSE upstream returned 404')],
    ['an SSRF/validation refusal with an HTTP status', outcome(403, 'Blocked private address')],
    [
      'a gRPC application error',
      { ...outcome(0, 'gRPC NOT_FOUND'), grpcStatus: { code: 5, message: 'x' } },
    ],
  ])('network does not retry %s', async (_label, o) => {
    expect(await attempts(o, ['network'])).toBe(1);
  });

  it('never retries a pre-I/O refusal, whatever the rules', async () => {
    const refused: ExecuteOutcome = { ...outcome(0, 'NTLM is desktop-only'), refused: true };
    expect(await attempts(refused, ['network', '5xx', '4xx', 0])).toBe(1);
  });

  it('honours Retry-After (seconds or HTTP-date, capped) on 429 and 503', () => {
    const now = Date.parse('2026-01-01T00:00:00Z');
    const withHeader = (status: number, value: string): ExecuteOutcome => ({
      ...outcome(status),
      responseHeaders: { 'retry-after': value },
    });
    expect(retryDelayMs(withHeader(429, '2'), 0, 250, now)).toBe(2000);
    expect(retryDelayMs(withHeader(503, 'Thu, 01 Jan 2026 00:00:03 GMT'), 0, 250, now)).toBe(3000);
    expect(retryDelayMs(withHeader(503, '99999'), 0, 250, now)).toBe(MAX_RETRY_AFTER_MS);
    // A past date retries now; garbage, or a status that does not carry it: backoff.
    expect(retryDelayMs(withHeader(429, 'Wed, 31 Dec 2025 00:00:00 GMT'), 1, 250, now)).toBe(0);
    expect(retryDelayMs(withHeader(429, 'soon'), 1, 250, now)).toBe(500);
    expect(retryDelayMs(withHeader(500, '5'), 2, 250, now)).toBe(1000);
  });
});

describe('gRPC retry semantics', () => {
  const grpc = (code: GrpcStatusCode): ExecuteOutcome => ({
    // The executor maps gRPC failures to an HTTP-ish status (here 500).
    ...outcome(500, `gRPC ${GrpcStatusCodeName[code]}`),
    grpcStatus: { code, message: GrpcStatusCodeName[code] ?? '' },
  });
  async function attempts(o: ExecuteOutcome): Promise<number> {
    let calls = 0;
    await withRetry(
      () => {
        calls++;
        return Promise.resolve(o);
      },
      { retries: 2, retryOn: ['network', '5xx'], baseDelayMs: 1 }
    );
    return calls;
  }

  it.each([
    GrpcStatusCode.INVALID_ARGUMENT,
    GrpcStatusCode.NOT_FOUND,
    GrpcStatusCode.PERMISSION_DENIED,
    GrpcStatusCode.INTERNAL,
    GrpcStatusCode.UNIMPLEMENTED,
  ])('5xx makes exactly one attempt for gRPC application error %i', async (code) => {
    expect(await attempts(grpc(code))).toBe(1);
  });

  it.each([
    GrpcStatusCode.UNAVAILABLE,
    GrpcStatusCode.DEADLINE_EXCEEDED,
    GrpcStatusCode.RESOURCE_EXHAUSTED,
  ])('5xx retries transient gRPC status %i', async (code) => {
    expect(await attempts(grpc(code))).toBe(3);
  });

  it('a transient gRPC status the executor reports with status 0 is retried under 5xx too', async () => {
    expect(await attempts({ ...grpc(GrpcStatusCode.UNAVAILABLE), status: 0 })).toBe(3);
    expect(await attempts({ ...grpc(GrpcStatusCode.NOT_FOUND), status: 0 })).toBe(1);
  });

  it('a transient gRPC status is not retried when 5xx is not a trigger', async () => {
    let calls = 0;
    await withRetry(
      () => {
        calls++;
        return Promise.resolve(grpc(GrpcStatusCode.UNAVAILABLE));
      },
      { retries: 2, retryOn: ['network'], baseDelayMs: 1 }
    );
    expect(calls).toBe(1);
  });
});

describe('parseRetryOn', () => {
  it('parses a mix of keywords and numeric codes', () => {
    expect(parseRetryOn('network,5xx,418')).toEqual(['network', '5xx', 418]);
  });

  it('rejects unknown tokens', () => {
    expect(() => parseRetryOn('not-a-thing')).toThrow();
  });
});
