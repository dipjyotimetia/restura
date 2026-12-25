import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
const mockEmitTo = vi.hoisted(() => vi.fn());
const mockResolveSafe = vi.hoisted(() =>
  vi.fn(async () => ({ host: 'example.com', ip: '203.0.113.1', port: 443, family: 4 as const }))
);
const mockStreaming = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({ ipcMain: { handle: mockHandle } }));
vi.mock('../ipc/ipc-utils', () => ({ emitTo: mockEmitTo }));
vi.mock('../ipc/ipc-rate-limiter', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createKeyedRateLimiter: () => ({ check: () => true }),
}));
vi.mock('../security/safe-connect', () => ({
  resolveSafeAddress: mockResolveSafe,
  createPinnedFetch: () => vi.fn(),
  createClosablePinnedFetch: () => ({ fetch: vi.fn(), close: async () => {} }),
}));
// Validators reduced to passthrough so the test drives the handler logic directly.
vi.mock('../ipc/ipc-validators', () => ({
  SseConnectSchema: {},
  SseDisconnectSchema: {},
  validateIpcInput: (_s: unknown, raw: unknown) => raw,
  createValidatedHandler:
    (_c: unknown, _s: unknown, fn: (cfg: unknown) => unknown) => (_e: unknown, raw: unknown) =>
      fn(raw),
  createValidatedEventHandler:
    (_c: unknown, _s: unknown, fn: (cfg: unknown, event: unknown) => unknown) =>
    (event: unknown, raw: unknown) =>
      fn(raw, event),
  assertTrustedSender: () => {},
}));
vi.mock('@shared/protocol/http-proxy', () => ({ executeHttpProxyStreaming: mockStreaming }));

import { registerSseHandlerIPC, stopSseCleanup } from '../handlers/sse-handler';
import { setExecutionPolicy } from '../security/execution-policy';

function handlerFor(channel: string) {
  const call = mockHandle.mock.calls.find((c) => c[0] === channel);
  return call?.[1] as (e: unknown, p: unknown) => Promise<{ success: boolean; error?: string }>;
}

/** Build a fake renderer event whose sender records its 'destroyed' listener. */
function makeEvent(id: number) {
  const listeners: Array<() => void> = [];
  return {
    event: {
      sender: {
        id,
        isDestroyed: () => false,
        once: (_e: string, cb: () => void) => listeners.push(cb),
      },
    },
    destroy: () => listeners.splice(0).forEach((cb) => cb()),
  };
}

/** A one-shot SSE body that emits a single `data:` frame then closes. */
function singleEventBody(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: hello\n\n'));
      controller.close();
    },
  });
}

const flush = () => new Promise((r) => setTimeout(r, 5));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('sse-handler (StreamRegistry-backed)', () => {
  beforeEach(() => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    mockHandle.mockClear();
    mockEmitTo.mockClear();
    mockResolveSafe.mockClear();
    mockStreaming.mockReset();
    registerSseHandlerIPC();
  });
  afterEach(() => stopSseCleanup());

  it('emits open → event → close over the connection lifecycle', async () => {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 200, statusText: 'OK', body: singleEventBody() },
    });
    const { event } = makeEvent(7);
    const res = await handlerFor('sse:connect')(event, {
      connectionId: 'c1',
      url: 'https://example.com/stream',
    });
    expect(res.success).toBe(true);
    expect(mockResolveSafe).toHaveBeenCalledWith('https://example.com/stream', {
      allowLocalhost: true,
      allowPrivateIPs: false,
    });
    await flush();
    const channels = mockEmitTo.mock.calls.map((c) => c[1]);
    expect(channels).toContain('sse:open:c1');
    expect(channels).toContain('sse:event:c1');
    expect(channels).toContain('sse:close:c1');
  });

  it('opens a plain GET with no body by default', async () => {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 200, statusText: 'OK', body: singleEventBody() },
    });
    const { event } = makeEvent(7);
    await handlerFor('sse:connect')(event, { connectionId: 'g1', url: 'https://example.com/s' });
    const spec = mockStreaming.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(spec.method).toBe('GET');
    expect(spec).not.toHaveProperty('data');
    expect(spec).not.toHaveProperty('bodyType');
  });

  it('POSTs a JSON body when jsonBody is set (graphql-sse, #889)', async () => {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 200, statusText: 'OK', body: singleEventBody() },
    });
    const { event } = makeEvent(7);
    const body = JSON.stringify({ query: 'subscription { tick }' });
    const res = await handlerFor('sse:connect')(event, {
      connectionId: 'g2',
      url: 'https://example.com/graphql/stream',
      headers: { Authorization: 'Bearer t' },
      jsonBody: body,
    });
    expect(res.success).toBe(true);
    const spec = mockStreaming.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(spec).toMatchObject({
      method: 'POST',
      bodyType: 'json',
      data: body,
      headers: { Accept: 'text/event-stream', Authorization: 'Bearer t' },
    });
  });

  it('forwards user Cookie and Origin headers upstream (web parity)', async () => {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 200, statusText: 'OK', body: singleEventBody() },
    });
    const { event } = makeEvent(7);
    const res = await handlerFor('sse:connect')(event, {
      connectionId: 'ck1',
      url: 'https://example.com/s',
      headers: { Cookie: 'session=abc', Origin: 'https://app.example.com' },
    });
    expect(res.success).toBe(true);
    const spec = mockStreaming.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(spec.headers).toMatchObject({
      Cookie: 'session=abc',
      Origin: 'https://app.example.com',
    });
  });

  it('still runs the SSRF pre-flight for a jsonBody POST', async () => {
    mockResolveSafe.mockRejectedValueOnce(new Error('URL rejected by SSRF policy'));
    const { event } = makeEvent(7);
    const res = await handlerFor('sse:connect')(event, {
      connectionId: 'g3',
      url: 'http://169.254.169.254/graphql',
      jsonBody: '{"query":"subscription { a }"}',
    });
    expect(res).toEqual({ success: false, error: 'URL rejected by SSRF policy' });
    expect(mockStreaming).not.toHaveBeenCalled();
  });

  it('propagates an upstream error as error + close', async () => {
    mockStreaming.mockResolvedValue({ ok: false, status: 502, payload: { error: 'bad upstream' } });
    const { event } = makeEvent(7);
    const res = await handlerFor('sse:connect')(event, { connectionId: 'c2', url: 'https://x' });
    expect(res.success).toBe(false);
    const errCall = mockEmitTo.mock.calls.find((c) => c[1] === 'sse:error:c2');
    expect(errCall?.[2]).toEqual({ message: 'bad upstream' });
    expect(mockEmitTo.mock.calls.some((c) => c[1] === 'sse:close:c2')).toBe(true);
  });

  it('returns a non-2xx answer with its status and bounded body, then error + fatal close', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"error":"denied"}'));
        controller.close();
      },
    });
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 401, statusText: 'Unauthorized', body },
    });
    const { event } = makeEvent(7);
    const res = await handlerFor('sse:connect')(event, { connectionId: 'c401', url: 'https://x' });
    expect(res).toEqual({
      success: false,
      error: 'HTTP 401 Unauthorized',
      status: 401,
      statusText: 'Unauthorized',
      body: '{"error":"denied"}',
    });
    const errorCall = mockEmitTo.mock.calls.find((c) => c[1] === 'sse:error:c401');
    expect(errorCall?.[2]).toEqual({ message: 'HTTP 401 Unauthorized\n{"error":"denied"}' });
    const closeCall = mockEmitTo.mock.calls.find((c) => c[1] === 'sse:close:c401');
    expect(closeCall?.[2]).toMatchObject({ fatal: true });
  });

  it('a non-2xx body that never ends does not hold the connect result forever', async () => {
    vi.useFakeTimers();
    try {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: busy\n\n'));
        },
      });
      mockStreaming.mockResolvedValue({
        ok: true,
        response: { status: 503, statusText: 'Busy', body },
      });
      const { event } = makeEvent(7);
      const pending = handlerFor('sse:connect')(event, { connectionId: 'c503', url: 'https://x' });
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toMatchObject({
        success: false,
        status: 503,
        body: 'data: busy\n\n',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves name resolution to the Settings proxy', async () => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: {
        enabled: true,
        type: 'socks5',
        host: 'proxy.example.test',
        port: 1080,
        bypassList: [],
      },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 200, statusText: 'OK', body: singleEventBody() },
    });
    const { event } = makeEvent(7);

    await expect(
      handlerFor('sse:connect')(event, { connectionId: 'proxy', url: 'https://example.com/stream' })
    ).resolves.toMatchObject({ success: true });
    expect(mockResolveSafe).not.toHaveBeenCalled();
    expect(mockStreaming).toHaveBeenCalledOnce();
  });

  it('disconnect suppresses the trailing close event (explicitlyClosed)', async () => {
    // A body that never closes, so the only close would come from disconnect.
    mockStreaming.mockImplementation(async () => ({
      ok: true,
      response: { status: 200, statusText: 'OK', body: new ReadableStream({ start() {} }) },
    }));
    const { event } = makeEvent(7);
    await handlerFor('sse:connect')(event, { connectionId: 'c3', url: 'https://x' });
    await flush();
    mockEmitTo.mockClear();
    await handlerFor('sse:disconnect')(event, { connectionId: 'c3' });
    await flush();
    // explicitlyClosed ⇒ no close event emitted for an explicit disconnect.
    expect(mockEmitTo.mock.calls.some((c) => c[1] === 'sse:close:c3')).toBe(false);
  });

  it('lets two renderers independently use the same id and clean up their own connection', async () => {
    const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
    mockStreaming.mockImplementation(async () => ({
      ok: true,
      response: {
        status: 200,
        statusText: 'OK',
        body: new ReadableStream({
          start(controller) {
            controllers.push(controller);
          },
        }),
      },
    }));
    const first = makeEvent(7);
    const second = makeEvent(8);

    await expect(
      handlerFor('sse:connect')(first.event, {
        connectionId: 'shared',
        url: 'https://first.example/stream',
      })
    ).resolves.toEqual({ success: true, status: 200, statusText: 'OK' });
    await expect(
      handlerFor('sse:disconnect')(second.event, { connectionId: 'shared' })
    ).resolves.toEqual({ success: true });
    controllers[0]!.enqueue(new TextEncoder().encode('data: first-still-live\n\n'));
    await flush();
    expect(mockEmitTo).toHaveBeenCalledWith(
      7,
      'sse:event:shared',
      expect.objectContaining({ data: 'first-still-live' })
    );

    await expect(
      handlerFor('sse:connect')(second.event, {
        connectionId: 'shared',
        url: 'https://second.example/stream',
      })
    ).resolves.toEqual({ success: true, status: 200, statusText: 'OK' });
    expect(mockResolveSafe).toHaveBeenCalledTimes(2);
    expect(mockStreaming).toHaveBeenCalledTimes(2);
    expect(mockEmitTo).toHaveBeenCalledWith(7, 'sse:open:shared', undefined);
    expect(mockEmitTo).toHaveBeenCalledWith(8, 'sse:open:shared', undefined);

    first.destroy();
    mockEmitTo.mockClear();
    controllers[1]!.enqueue(new TextEncoder().encode('data: second-still-live\n\n'));
    await flush();
    expect(mockEmitTo).toHaveBeenCalledWith(
      8,
      'sse:event:shared',
      expect.objectContaining({ data: 'second-still-live' })
    );
    await expect(
      handlerFor('sse:disconnect')(second.event, { connectionId: 'shared' })
    ).resolves.toEqual({ success: true });
  });

  it('reserves concurrent same-id connects independently per renderer before DNS', async () => {
    const first = makeEvent(10);
    const second = makeEvent(11);
    const firstDns = deferred<{
      host: string;
      ip: string;
      port: number;
      family: 4;
    }>();
    mockResolveSafe.mockImplementationOnce(() => firstDns.promise);
    mockStreaming.mockImplementation(async () => ({
      ok: true,
      response: { status: 200, statusText: 'OK', body: new ReadableStream({ start() {} }) },
    }));

    const firstConnect = handlerFor('sse:connect')(first.event, {
      connectionId: 'raced',
      url: 'https://first.example/stream',
    });
    const secondConnect = handlerFor('sse:connect')(second.event, {
      connectionId: 'raced',
      url: 'https://second.example/stream',
    });

    expect(mockResolveSafe).toHaveBeenCalledTimes(2);
    await expect(secondConnect).resolves.toEqual({ success: true, status: 200, statusText: 'OK' });
    expect(mockStreaming).toHaveBeenCalledTimes(1);

    firstDns.resolve({
      host: 'first.example',
      ip: '203.0.113.1',
      port: 443,
      family: 4,
    });
    await expect(firstConnect).resolves.toEqual({ success: true, status: 200, statusText: 'OK' });
    expect(mockStreaming).toHaveBeenCalledTimes(2);
    expect(mockEmitTo).toHaveBeenCalledWith(10, 'sse:open:raced', undefined);
    expect(mockEmitTo).toHaveBeenCalledWith(11, 'sse:open:raced', undefined);
  });

  it('disconnect during DNS cancels a plain connect so it never opens a stream', async () => {
    const dns = deferred<{ host: string; ip: string; port: number; family: 4 }>();
    mockResolveSafe.mockImplementationOnce(() => dns.promise);
    mockStreaming.mockImplementation(async () => ({
      ok: true,
      response: { status: 200, statusText: 'OK', body: new ReadableStream({ start() {} }) },
    }));
    const { event } = makeEvent(12);
    const connect = handlerFor('sse:connect')(event, {
      connectionId: 'pending',
      url: 'https://example.com/stream',
    });
    await handlerFor('sse:disconnect')(event, { connectionId: 'pending' });
    dns.resolve({ host: 'example.com', ip: '203.0.113.1', port: 443, family: 4 });
    await expect(connect).resolves.toEqual({ success: false, error: 'Not connected' });
    expect(mockStreaming).not.toHaveBeenCalled();
    expect(mockEmitTo).not.toHaveBeenCalledWith(12, 'sse:open:pending', undefined);
    // The pending slot is released: a fresh connect for the same id succeeds.
    await expect(
      handlerFor('sse:connect')(event, { connectionId: 'pending', url: 'https://example.com/s' })
    ).resolves.toEqual({ success: true, status: 200, statusText: 'OK' });
  });

  it('tears down a connection when its renderer is destroyed', async () => {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 200, statusText: 'OK', body: new ReadableStream({ start() {} }) },
    });
    const { event, destroy } = makeEvent(9);
    await handlerFor('sse:connect')(event, { connectionId: 'c4', url: 'https://x' });
    await flush();
    expect(() => destroy()).not.toThrow();
    // After destroy the connection is gone; a subsequent disconnect is a no-op success.
    const res = await handlerFor('sse:disconnect')(event, { connectionId: 'c4' });
    expect(res.success).toBe(true);
  });
});

describe('sse-handler close payload (#848 reconnect)', () => {
  beforeEach(() => {
    setExecutionPolicy({
      security: { allowLocalhost: true, allowPrivateIPs: false },
      proxy: { enabled: false, type: 'http', host: '', port: 8080, bypassList: [] },
      timeout: 30_000,
      tls: { verifySsl: true, serverCipherOrder: false },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    mockHandle.mockClear();
    mockEmitTo.mockClear();
    mockStreaming.mockReset();
    registerSseHandlerIPC();
  });
  afterEach(() => stopSseCleanup());

  function bodyOf(text: string): ReadableStream<Uint8Array> {
    return new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
  }

  async function closePayloadFor(
    id: string,
    response: { status: number; headers: Record<string, string>; body: string }
  ) {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { ...response, statusText: 'OK', body: bodyOf(response.body) },
    });
    const { event } = makeEvent(7);
    await handlerFor('sse:connect')(event, { connectionId: id, url: 'https://example.com/s' });
    await flush();
    return mockEmitTo.mock.calls.find((c) => c[1] === `sse:close:${id}`)?.[2];
  }

  it('carries stream state moved by data-less blocks and stays reconnectable', async () => {
    const payload = await closePayloadFor('r1', {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      body: 'id: 1\ndata: a\n\nretry: 1500\nid: 2\n\n',
    });
    expect(payload).toEqual({ reason: 'stream ended', lastEventId: '2', retry: 1500 });
  });

  it('names the content type of a reply that is no event stream', async () => {
    const payload = await closePayloadFor('json', {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: '{"a":1}',
    });
    expect(payload).toMatchObject({
      reason: expect.stringMatching(/^the server answered with application\/json, not with/),
      fatal: true,
    });
  });

  it.each([
    ['204', 204, 'text/event-stream', 'stream ended'],
    ['a wrong content type', 200, 'application/json', 'stream ended'],
  ])('marks the close fatal after %s', async (_label, status, contentType, reason) => {
    const payload = await closePayloadFor(`f${status}`, {
      status,
      headers: { 'Content-Type': contentType },
      body: 'data: a\n\n',
    });
    expect(payload).toMatchObject({ reason, fatal: true });
  });

  it('says that a connection was cut off, not "terminated"', async () => {
    const cut = (reason: unknown) => {
      let sent = false;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent) controller.error(reason);
          else controller.enqueue(new TextEncoder().encode('data: a\n\n'));
          sent = true;
        },
      });
    };
    for (const [id, reason, text] of [
      [
        'c1',
        new TypeError('terminated'),
        'The connection broke off before the server ended the stream',
      ],
      ['c2', new Error('other'), 'other'],
      ['c3', 'odd', 'Stream read error'],
    ] as const) {
      mockStreaming.mockResolvedValue({
        ok: true,
        response: {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/event-stream' },
          body: cut(reason),
        },
      });
      const { event } = makeEvent(7);
      await handlerFor('sse:connect')(event, { connectionId: id, url: 'https://example.com/s' });
      await flush();
      const error = mockEmitTo.mock.calls.find((c) => c[1] === `sse:error:${id}`)?.[2];
      expect(error).toEqual({ message: text });
    }
  });

  it('says what an answer without events was, and puts a broken-off stream in words', async () => {
    const errorOf = (id: string) =>
      mockEmitTo.mock.calls.find((c) => c[1] === `sse:error:${id}`)?.[2].message;
    await closePayloadFor('page', {
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: '<h1>Sign in</h1>',
    });
    expect(errorOf('page')).toBe(
      'The server answered 200 with text/html, not with an event stream\n<h1>Sign in</h1>'
    );

    const body = new ReadableStream({
      pull: (controller) => controller.error(new TypeError('terminated')),
    });
    const headers = { 'content-type': 'text/event-stream' };
    mockStreaming.mockResolvedValue({ ok: true, response: { status: 200, headers, body } });
    await handlerFor('sse:connect')(makeEvent(7).event, {
      connectionId: 'cut',
      url: 'https://example.com/s',
    });
    await flush();
    expect(errorOf('cut')).toMatch(/broke off/);
  });

  it('marks a non-2xx close fatal', async () => {
    mockStreaming.mockResolvedValue({
      ok: true,
      response: { status: 503, statusText: 'Unavailable', headers: {}, body: bodyOf('') },
    });
    const { event } = makeEvent(7);
    await handlerFor('sse:connect')(event, { connectionId: 'n1', url: 'https://example.com/s' });
    const close = mockEmitTo.mock.calls.find((c) => c[1] === 'sse:close:n1')?.[2];
    expect(close).toEqual({ reason: 'HTTP 503', fatal: true });
  });
});
