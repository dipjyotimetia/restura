import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockExecute = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ electron: false, api: undefined as unknown }));
vi.mock('@/lib/shared/transport', () => ({ executeProxiedStreamingRequest: mockExecute }));
vi.mock('@/lib/shared/platform', () => ({
  isElectron: () => platform.electron,
  getElectronAPI: () => platform.api,
}));

import { useSseStore } from '@/features/sse/store/useSseStore';
import { sseManager } from '../sseManager';

const URL_ = 'https://example.com/stream';

/** A proxied reply whose body yields `chunks` then ends (server dropped the stream). */
function streamResponse(
  chunks: string[],
  init: { status?: number; contentType?: string; proxyGenerated?: boolean } = {}
): Response {
  const enc = new TextEncoder();
  let i = 0;
  const body = {
    getReader: () => ({
      read: async () =>
        i < chunks.length ? { done: false, value: enc.encode(chunks[i++]) } : { done: true },
      cancel: async () => undefined,
    }),
    cancel: async () => undefined,
  } as unknown as ReadableStream<Uint8Array>;
  const status = init.status ?? 200;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'OK',
    // The Worker marks replies that came from the upstream; its own errors lack it.
    headers: new Headers({
      'content-type': init.contentType ?? 'text/event-stream',
      ...(init.proxyGenerated ? {} : { 'x-restura-proxy-stream': '1' }),
    }),
    body,
  } as unknown as Response;
}

function sentHeaders(call: number): Record<string, string> {
  return mockExecute.mock.calls[call]?.[0].headers as Record<string, string>;
}

const conn = (id: string) => useSseStore.getState().connections[id]!;
const messages = (id: string) =>
  conn(id)
    .log.filter((e) => e.kind === 'system')
    .map((e) => (e as { message: string }).message);

describe('sseManager auto-reconnect (web)', () => {
  let id: string;
  beforeEach(() => {
    vi.useFakeTimers();
    mockExecute.mockReset();
    platform.electron = false;
    id = useSseStore.getState().createConnection();
  });
  afterEach(() => {
    sseManager.cleanup();
    vi.useRealTimers();
  });

  it('reconnects after the server retry, sending the last id from an id-only heartbeat', async () => {
    mockExecute
      .mockResolvedValueOnce(streamResponse(['retry: 2500\nid: 1\ndata: a\n\n', 'id: 2\n\n']))
      .mockResolvedValue(streamResponse([]));
    sseManager.connect(id, URL_, { 'X-A': '1' });
    await vi.advanceTimersByTimeAsync(0);

    expect(conn(id).status).toBe('reconnecting');
    expect(conn(id).lastEventId).toBe('2');
    expect(conn(id).reconnectAttempts).toBe(1);
    expect(mockExecute).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2499);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mockExecute).toHaveBeenCalledTimes(2);
    expect(sentHeaders(1)).toMatchObject({ 'X-A': '1', 'Last-Event-ID': '2' });
  });

  it('sends no Last-Event-ID on a fresh user connect, even with a stored cursor', async () => {
    // A cursor left by an earlier session (or restored from persistence).
    useSseStore.getState().setLastEventId(id, '41');
    mockExecute.mockResolvedValue(streamResponse(['id: 42\ndata: a\n\n']));
    sseManager.connect(id, 'https://other.example.com/stream', {}, { autoReconnect: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(sentHeaders(0)).not.toHaveProperty('Last-Event-ID');

    // A second user-initiated connect starts over too.
    sseManager.connect(id, URL_, {}, { autoReconnect: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(sentHeaders(1)).not.toHaveProperty('Last-Event-ID');
  });

  it('sends no Last-Event-ID after an empty id reset', async () => {
    mockExecute
      .mockResolvedValueOnce(streamResponse(['id: 1\ndata: a\n\nid:\n\n']))
      .mockResolvedValue(streamResponse([]));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(0);
    expect(conn(id).lastEventId).toBe('');
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockExecute).toHaveBeenCalledTimes(2);
    expect(sentHeaders(1)).not.toHaveProperty('Last-Event-ID');
  });

  it.each([
    ['204', { status: 204 }],
    ['a wrong content type', { contentType: 'application/json' }],
  ])('does not reconnect after %s', async (_label, init) => {
    mockExecute.mockResolvedValue(streamResponse(['data: a\n\n'], init));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(conn(id).status).toBe('disconnected');
  });

  it('does not reconnect after a non-2xx reply', async () => {
    mockExecute
      .mockResolvedValueOnce(streamResponse(['data: a\n\n']))
      .mockResolvedValue(streamResponse([], { status: 503 }));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockExecute).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockExecute).toHaveBeenCalledTimes(2);
    expect(conn(id).status).toBe('disconnected');
    expect(messages(id)).toContain('HTTP 503 OK');
  });

  it('retries a 502 the proxy generated itself (upstream unreachable)', async () => {
    mockExecute
      .mockResolvedValueOnce(streamResponse(['data: a\n\n']))
      .mockResolvedValueOnce(streamResponse([], { status: 502, proxyGenerated: true }))
      .mockResolvedValue(streamResponse(['data: b\n\n']));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(2000);
    expect(mockExecute).toHaveBeenCalledTimes(3);
    expect(messages(id)).toContain('HTTP 502 OK');
  });

  it('gives up on an upstream that opens and closes without delivering events', async () => {
    mockExecute
      .mockResolvedValueOnce(streamResponse(['data: a\n\n']))
      .mockResolvedValue(streamResponse([': heartbeat\n\n']));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(20_000);
    // Opening alone doesn't reset the cap: 1 initial + 5 reconnects.
    expect(mockExecute).toHaveBeenCalledTimes(6);
    expect(conn(id).status).toBe('disconnected');
    expect(messages(id)).toContain('Gave up after 5 reconnect attempts');
  });

  it('keeps retrying connect-phase network errors once armed, then gives up at the cap', async () => {
    mockExecute
      .mockResolvedValueOnce(streamResponse(['data: a\n\n']))
      .mockRejectedValue(new TypeError('Failed to fetch'));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(20_000);
    // 1 initial + 5 (default maxReconnectAttempts) reconnects
    expect(mockExecute).toHaveBeenCalledTimes(6);
    expect(conn(id).status).toBe('disconnected');
    expect(messages(id)).toContain('Gave up after 5 reconnect attempts');
  });

  it('releases the open response when the parser throws, before reconnecting', async () => {
    const cancel = vi.fn(async () => undefined);
    let aborted: AbortSignal | undefined;
    const response = streamResponse(['data: a\n\n']);
    // A handler / parser error surfaces from inside the read loop.
    (response.body as unknown as { getReader: () => unknown }).getReader = () => ({
      read: async () => {
        throw new Error('SSE event exceeds 8388608 chars without a frame delimiter');
      },
      cancel,
    });
    mockExecute.mockImplementationOnce(async (_spec: unknown, opts: { signal: AbortSignal }) => {
      aborted = opts.signal;
      return response;
    });
    mockExecute.mockResolvedValue(streamResponse([]));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(0);
    expect(cancel).toHaveBeenCalled();
    expect(aborted?.aborted).toBe(true);
    expect(messages(id).some((m) => m.startsWith('Stream error: SSE event exceeds'))).toBe(true);
  });

  it('does not reconnect when the first connect never opened', async () => {
    mockExecute.mockRejectedValue(new TypeError('Failed to fetch'));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(conn(id).status).toBe('disconnected');
  });

  it('user disconnect cancels a pending reconnect', async () => {
    mockExecute.mockResolvedValue(streamResponse(['data: a\n\n']));
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(0);
    expect(conn(id).status).toBe('reconnecting');
    sseManager.disconnect(id);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(conn(id).status).toBe('disconnected');
  });

  it('honours the auto-reconnect toggle', async () => {
    mockExecute.mockResolvedValue(streamResponse(['data: a\n\n']));
    sseManager.connect(id, URL_, {}, { autoReconnect: false });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(conn(id).status).toBe('disconnected');
  });
});

describe('sseManager answers that are no stream (web)', () => {
  it.each([
    [200, 'text/html', 'The server answered 200 with text/html, not with an event stream\n<h1>'],
    [401, 'application/json', 'HTTP 401 OK\n<h1>'],
  ])('shows the start of a %i', async (status, contentType, expected) => {
    mockExecute.mockReset();
    platform.electron = false;
    const id = useSseStore.getState().createConnection();
    const chunks = ['<h1>'];
    const answer = streamResponse(chunks, { status, contentType });
    Object.assign(answer.body ?? {}, {
      getReader: () => new Response(chunks[0]).body?.getReader(),
    });
    mockExecute.mockResolvedValue(answer);
    sseManager.connect(id, URL_);
    await vi.waitFor(() => expect(messages(id)).toContain(expected));
    expect(conn(id).status).toBe('disconnected');
  });
});

describe('sseManager auto-reconnect (Electron)', () => {
  type Listener = (payload?: unknown) => void;
  let id: string;
  let listeners: Map<string, Listener>;
  let connect: ReturnType<typeof vi.fn>;
  let disconnect: ReturnType<typeof vi.fn>;
  const emit = (ch: string, payload?: unknown) => listeners.get(`${ch}:${id}`)?.(payload);

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = new Map();
    connect = vi.fn(async () => ({ success: true }));
    disconnect = vi.fn(async () => ({ success: true }));
    platform.electron = true;
    platform.api = {
      sse: {
        connect,
        disconnect,
        on: (ch: string, cb: Listener) => listeners.set(ch, cb),
        removeListener: vi.fn(),
        removeAllListeners: (ch: string) => listeners.delete(ch),
      },
    };
    id = useSseStore.getState().createConnection();
  });
  afterEach(() => {
    sseManager.cleanup();
    vi.useRealTimers();
  });

  it('reconnects from the close payload stream state', async () => {
    sseManager.connect(id, URL_);
    emit('sse:open');
    emit('sse:event', { event: 'message', data: 'a', lastEventId: '1' });
    emit('sse:close', { reason: 'stream ended', lastEventId: '7', retry: 300 });
    expect(conn(id).status).toBe('reconnecting');
    expect(conn(id).lastEventId).toBe('7');
    await vi.advanceTimersByTimeAsync(300);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect.mock.calls[1]?.[0]).toMatchObject({ headers: { 'Last-Event-ID': '7' } });
  });

  it('does not reconnect after a fatal close', async () => {
    sseManager.connect(id, URL_);
    emit('sse:open');
    emit('sse:close', { reason: 'HTTP 404', fatal: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(conn(id).status).toBe('disconnected');
  });

  it('a disconnect while still connecting reaches main', () => {
    sseManager.connect(id, URL_);
    sseManager.disconnect(id);
    expect(disconnect).toHaveBeenCalledWith({ connectionId: id });
  });

  it('names auth headers for redirects on sse:connect', async () => {
    sseManager.connect(id, URL_, {}, { stripOnOriginChange: ['X-Unusual'] });
    await vi.advanceTimersByTimeAsync(0);
    expect(connect.mock.calls[0]?.[0]).toMatchObject({ stripOnOriginChange: ['X-Unusual'] });
  });

  it('a failed connect reply without a close event ends the attempt', async () => {
    connect.mockResolvedValueOnce({ success: false, error: 'Rate limit exceeded' });
    sseManager.connect(id, URL_);
    await vi.advanceTimersByTimeAsync(0);
    expect(conn(id).status).toBe('disconnected');
    expect(messages(id)).toContain('Failed to connect: Rate limit exceeded');
  });

  it('waits out the limit on connects without using up its attempts', async () => {
    sseManager.connect(id, URL_);
    emit('sse:open');
    connect.mockResolvedValue({ success: false, error: 'Rate limit exceeded. Please wait.' });
    emit('sse:close', { reason: 'stream ended', retry: 10 });
    // Six refusals: more than the five attempts of a stream that fails.
    await vi.advanceTimersByTimeAsync(55_000);
    expect(conn(id).status).toBe('reconnecting');
    expect(connect.mock.calls.length).toBeGreaterThan(6);
    connect.mockResolvedValue({ success: true });
    await vi.advanceTimersByTimeAsync(10_000);
    emit('sse:open');
    expect(conn(id).status).toBe('connected');
  });

  it('renews the login before a reconnect, and stops when it was closed meanwhile', async () => {
    let finish = (_renewed: { url: string; headers: Record<string, string> } | undefined) => {};
    const renew = vi.fn(() => new Promise<Parameters<typeof finish>[0]>((r) => (finish = r)));
    sseManager.connect(id, URL_, { Authorization: 'Bearer old' }, { renew });
    emit('sse:open');
    emit('sse:event', { event: 'message', data: 'a', lastEventId: '1' });
    emit('sse:close', { reason: 'stream ended', lastEventId: '1' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(1);
    finish({ url: `${URL_}?v=2`, headers: { Authorization: 'Bearer new' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(connect.mock.calls[1]?.[0]).toMatchObject({
      url: `${URL_}?v=2`,
      headers: { Authorization: 'Bearer new', 'Last-Event-ID': '1' },
    });

    emit('sse:open');
    emit('sse:close', { reason: 'stream ended' });
    await vi.advanceTimersByTimeAsync(1000);
    sseManager.disconnect(id);
    finish(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('says a refusal once', async () => {
    connect.mockResolvedValue({
      success: false,
      error: 'HTTP 401 Unauthorized',
      status: 401,
      statusText: 'Unauthorized',
      body: '{"error":"no"}',
    });
    sseManager.connect(id, URL_);
    emit('sse:error', { message: 'HTTP 401 Unauthorized\n{"error":"no"}' });
    emit('sse:close', { reason: 'HTTP 401', fatal: true });
    await vi.advanceTimersByTimeAsync(0);
    const said = messages(id).filter((message) => message.includes('401'));
    expect(said).toEqual(['HTTP 401 Unauthorized\n{"error":"no"}']);
    expect(messages(id)).toContain('Not connected');
  });

  it('keeps retrying when a reconnect is refused by main (e.g. DNS failure on wake)', async () => {
    sseManager.connect(id, URL_);
    emit('sse:open');
    emit('sse:event', { event: 'message', data: 'a' });
    connect.mockResolvedValueOnce({ success: false, error: 'getaddrinfo ENOTFOUND example.com' });
    emit('sse:close', { reason: 'stream ended' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(messages(id)).toContain('Failed to connect: getaddrinfo ENOTFOUND example.com');
    expect(conn(id).status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(3);
  });
});
