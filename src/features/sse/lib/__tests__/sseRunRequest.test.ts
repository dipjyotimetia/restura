import type { ParsedSseEvent } from '@shared/protocol/sse-stream-reader';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProtocolStreamHandle } from '@/features/registry/types';
import { createStreamSequence } from '@/lib/shared/streaming/streamSession';
import type { SseRequest } from '@/types';
import { runSseRequest, type SseStartStream } from '../sseRunRequest';

const req = (extra: Partial<SseRequest> = {}): SseRequest => ({
  id: 's',
  name: 'Stream',
  type: 'sse',
  url: 'https://{{host}}/events',
  headers: [{ id: 'h', key: 'X-Trace', value: '{{trace}}', enabled: true }],
  params: [],
  auth: { type: 'bearer', bearer: { token: '{{token}}' } },
  ...extra,
});

const ctx = (extra: Record<string, unknown> = {}) => ({
  signal: new AbortController().signal,
  variables: { host: 'example.com', trace: 't-1', token: 'tok' },
  ...extra,
});

/** A fake stream: events pushed by the test, closed by the run. */
function fakeStream() {
  const sequence = createStreamSequence<ParsedSseEvent>();
  const close = vi.fn(async () => sequence.end());
  let seen: SseRequest | undefined;
  let signal: AbortSignal | undefined;
  const start = vi.fn<SseStartStream>(async (request, c) => {
    seen = request;
    signal = c.signal;
    return { events: sequence.iterate(), close } satisfies ProtocolStreamHandle;
  });
  return {
    start,
    close,
    sequence,
    seen: () => seen,
    signal: () => signal,
    send: (data: string, event?: string) =>
      sequence.push({ data, ...(event ? { event } : {}) } as ParsedSseEvent),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('runSseRequest', () => {
  it('refuses another request type', async () => {
    const s = fakeStream();
    await expect(runSseRequest({ type: 'http' } as never, ctx(), s.start)).rejects.toThrow(
      'SSE protocol cannot run http request'
    );
  });

  it('stops after the max event count and gives the test script the messages', async () => {
    const s = fakeStream();
    s.send('{"n":1}');
    s.send('skip', 'ping');
    s.send('plain text');
    s.send('{"n":3}');
    const onScriptResult = vi.fn();
    const response = await runSseRequest(
      req({
        eventFilter: ['message'],
        testScript: [
          "rs.test('count', () => rs.expect(rs.response.messages.count()).to.equal(2));",
          "rs.test('first', () => rs.expect(rs.response.messages.idx(0).n).to.equal(1));",
          "rs.test('body', () => rs.expect(rs.response.text()).to.equal('{\"n\":1}\\nplain text'));",
          "rs.test('status', () => rs.response.to.have.status(200));",
        ].join('\n'),
      }),
      ctx({ onScriptResult, protocolOptions: { sseMaxEvents: 2, sseDurationMs: 10_000 } }),
      s.start
    );
    expect(response).toMatchObject({ status: 200, body: '{"n":1}\nplain text' });
    expect(s.close).toHaveBeenCalled();
    const tests = onScriptResult.mock.calls[0]![0].test.tests;
    expect(tests).toEqual([
      expect.objectContaining({ name: 'count', passed: true }),
      expect.objectContaining({ name: 'first', passed: true }),
      expect.objectContaining({ name: 'body', passed: true }),
      expect.objectContaining({ name: 'status', passed: true }),
    ]);
  });

  it('stops when the capture window ends', async () => {
    vi.useFakeTimers();
    const s = fakeStream();
    s.send('a');
    const run = runSseRequest(req(), ctx({ protocolOptions: { sseDurationMs: 50 } }), s.start);
    await vi.advanceTimersByTimeAsync(60);
    const response = await run;
    expect(response.body).toBe('a');
    expect(s.signal()?.aborted).toBe(true);
    expect(s.close).toHaveBeenCalled();
  });

  it('defaults to the CLI window of 5 s', async () => {
    vi.useFakeTimers();
    const s = fakeStream();
    const run = runSseRequest(req(), ctx(), s.start);
    await vi.advanceTimersByTimeAsync(4_900);
    expect(s.signal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await expect(run).resolves.toMatchObject({ status: 200, body: '' });
  });

  it('runs the pre-request script before connecting, with its variables applied', async () => {
    const s = fakeStream();
    s.sequence.end();
    const onScriptResult = vi.fn();
    await runSseRequest(
      req({ preRequestScript: "rs.variables.set('host', 'other.test');" }),
      ctx({ onScriptResult }),
      s.start
    );
    expect(s.seen()?.url).toBe('https://other.test/events');
    expect(s.seen()?.headers[0]).toMatchObject({ key: 'X-Trace', value: 't-1' });
    expect(s.seen()?.auth).toMatchObject({ type: 'bearer', bearer: { token: 'tok' } });
    expect(onScriptResult.mock.calls[0]![0].preRequest).toBeDefined();
  });

  it('honours skipRequest in a collection run without connecting', async () => {
    const s = fakeStream();
    const response = await runSseRequest(
      req({
        preRequestScript: 'pm.execution.skipRequest();',
        testScript: "rs.test('x', () => {})",
      }),
      ctx({ protocolOptions: { honorSkipRequest: true } }),
      s.start
    );
    expect(s.start).not.toHaveBeenCalled();
    expect(response.statusText).toBe('Skipped');
  });

  it('rejects with an AbortError when cancelled mid-stream', async () => {
    const s = fakeStream();
    const controller = new AbortController();
    const run = runSseRequest(req(), ctx({ signal: controller.signal }), s.start);
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.close).toHaveBeenCalled();
  });

  it('reports a connect failure as a transport error and still runs the test script', async () => {
    const start = vi.fn<SseStartStream>().mockRejectedValue(new Error('SSE HTTP 404 Not Found'));
    const onTransportError = vi.fn();
    const onScriptResult = vi.fn();
    const response = await runSseRequest(
      req({ testScript: "rs.test('no status', () => rs.expect(rs.response.code).to.equal(0));" }),
      ctx({ onTransportError, onScriptResult }),
      start
    );
    expect(onTransportError).toHaveBeenCalledWith('SSE HTTP 404 Not Found');
    expect(response).toMatchObject({ status: 0, body: '' });
    expect(onScriptResult.mock.calls[0]![0].test.tests[0]).toMatchObject({ passed: true });
  });

  it('names the window when the upstream never answers', async () => {
    vi.useFakeTimers();
    const start = vi.fn<SseStartStream>(
      (_r, c) =>
        new Promise((_, reject) =>
          c.signal.addEventListener('abort', () => reject(new Error('aborted')))
        )
    );
    const onTransportError = vi.fn();
    const run = runSseRequest(
      req(),
      ctx({ onTransportError, protocolOptions: { sseDurationMs: 100 } }),
      start
    );
    await vi.advanceTimersByTimeAsync(150);
    await expect(run).resolves.toMatchObject({ status: 0 });
    expect(onTransportError).toHaveBeenCalledWith('SSE upstream sent no response within 100ms');
  });

  it('gives the script a non-2xx answer with its real status, not a transport error', async () => {
    const start = vi.fn<SseStartStream>(async () => ({
      status: 401,
      statusText: 'Unauthorized',
      body: '{"error":"denied"}',
      events: (async function* () {})(),
      close: async () => undefined,
    }));
    const onTransportError = vi.fn();
    const onScriptResult = vi.fn();
    const response = await runSseRequest(
      req({
        testScript: [
          "rs.test('status', () => rs.response.to.have.status(401));",
          "rs.test('body', () => rs.expect(rs.response.json().error).to.equal('denied'));",
          "rs.test('no messages', () => rs.expect(rs.response.messages.count()).to.equal(0));",
        ].join('\n'),
      }),
      ctx({ onTransportError, onScriptResult }),
      start
    );
    expect(onTransportError).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      status: 401,
      statusText: 'Unauthorized',
      body: '{"error":"denied"}',
    });
    expect(onScriptResult.mock.calls[0]![0].test.tests).toEqual([
      expect.objectContaining({ name: 'status', passed: true }),
      expect.objectContaining({ name: 'body', passed: true }),
      expect.objectContaining({ name: 'no messages', passed: true }),
    ]);
  });

  it('keeps the real 2xx status of an opened stream', async () => {
    const s = fakeStream();
    const start = vi.fn<SseStartStream>(async (r, c) => ({
      ...(await s.start(r, c)),
      status: 201,
      statusText: 'Created',
    }));
    s.send('x');
    s.sequence.end();
    const response = await runSseRequest(req(), ctx(), start);
    expect(response).toMatchObject({ status: 201, statusText: 'Created', body: 'x' });
  });

  it('reports a stream that fails after opening as a transport error', async () => {
    const sequence = createStreamSequence<ParsedSseEvent>();
    sequence.push({ data: 'a' } as ParsedSseEvent);
    sequence.fail(new Error('connection reset'));
    sequence.end();
    const start = vi.fn<SseStartStream>(async () => ({
      status: 200,
      statusText: 'OK',
      events: sequence.iterate(),
      close: async () => undefined,
    }));
    const onTransportError = vi.fn();
    const response = await runSseRequest(req(), ctx({ onTransportError }), start);
    expect(onTransportError).toHaveBeenCalledWith('connection reset');
    expect(response).toMatchObject({ status: 200, body: 'a' });
  });

  it('rejects an already-cancelled run without connecting', async () => {
    const s = fakeStream();
    const controller = new AbortController();
    controller.abort();
    await expect(
      runSseRequest(req(), ctx({ signal: controller.signal }), s.start)
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.start).not.toHaveBeenCalled();
  });

  it('never connects when cancelled during the pre-request script', async () => {
    const s = fakeStream();
    const controller = new AbortController();
    const run = runSseRequest(
      req({ preRequestScript: "rs.variables.set('x', '1');" }),
      ctx({ signal: controller.signal }),
      s.start
    );
    controller.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.start).not.toHaveBeenCalled();
  });

  it('closes a stream that opens after the run was cancelled', async () => {
    const s = fakeStream();
    const controller = new AbortController();
    const start: SseStartStream = (...args) => {
      controller.abort();
      return s.start(...args);
    };
    const run = runSseRequest(req(), ctx({ signal: controller.signal }), start);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.close).toHaveBeenCalled();
  });

  it('runs a request without auth, keeping events that carry an id', async () => {
    const s = fakeStream();
    s.sequence.push({ data: 'one', lastEventId: '7' } as ParsedSseEvent);
    s.sequence.end();
    const response = await runSseRequest(
      req({ url: 'https://example.com/events', headers: [], auth: undefined }),
      { signal: new AbortController().signal, variables: {} },
      s.start
    );
    expect(s.seen()).toMatchObject({ url: 'https://example.com/events' });
    expect(s.seen()?.auth).toBeUndefined();
    expect(response).toMatchObject({ status: 200, statusText: 'OK', body: 'one' });
  });

  it('leaves the status text empty when the upstream gives a status without one', async () => {
    const start = vi.fn<SseStartStream>(async () => ({
      status: 204,
      events: (async function* () {})(),
      close: async () => undefined,
    }));
    const response = await runSseRequest(req(), ctx(), start);
    expect(response).toMatchObject({ status: 204, statusText: '' });
  });

  it('reports a non-Error connect failure as text', async () => {
    const start = vi.fn<SseStartStream>().mockRejectedValue('socket hang up');
    const onTransportError = vi.fn();
    const response = await runSseRequest(req(), ctx({ onTransportError }), start);
    expect(onTransportError).toHaveBeenCalledWith('socket hang up');
    expect(response).toMatchObject({ status: 0, statusText: 'socket hang up' });
  });
});
