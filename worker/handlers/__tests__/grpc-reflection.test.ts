// @vitest-environment node

import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGrpcReflectionHandler, grpcReflection } from '../grpc-reflection';
import { endlessChunkedBody, MAX_PULLS_FOR_10MB_CAP } from './chunked-body';
import { connectStreamResponse } from './connect-stream';

const app = new Hono<{ Bindings: { ENVIRONMENT?: string } }>();
app.post('/grpc/reflection', grpcReflection);

function makeRequest(body: unknown, env: Record<string, string> = {}) {
  return app.request(
    '/grpc/reflection',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    env
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('grpcReflection handler', () => {
  it('successful v1 reflection returns reflectionVersion v1', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(connectStreamResponse({ services: ['helloworld.Greeter'] }))
    );

    const res = await makeRequest({
      url: 'https://api.example.com',
      request: { listServices: '' },
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.reflectionVersion).toBe('v1');
    expect(json.services).toEqual(['helloworld.Greeter']);
  });

  it('v1 missing (404) and v1alpha succeeds returns reflectionVersion v1alpha', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 404, statusText: 'Not Found' }))
      .mockResolvedValueOnce(connectStreamResponse({ services: ['helloworld.Greeter'] }));
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({
      url: 'https://api.example.com',
      request: { listServices: '' },
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.reflectionVersion).toBe('v1alpha');
  });

  it('v1 missing and v1alpha failing returns 500 with both error messages', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockRejectedValueOnce(new Error('v1 error: unimplemented'))
        .mockRejectedValueOnce(new Error('v1alpha error'))
    );

    const res = await makeRequest({
      url: 'https://api.example.com',
      request: { listServices: '' },
    });

    expect(res.status).toBe(500);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toMatch(/v1 error/);
    expect(json.error).toMatch(/v1alpha error/);
  });

  it('malformed JSON body returns 400 with Malformed JSON error', async () => {
    const res = await app.request(
      '/grpc/reflection',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{not json',
      },
      {}
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toMatch(/Malformed JSON/);
  });

  it('schema violation (missing request) returns 400 with Invalid request body error', async () => {
    const res = await makeRequest({ url: 'https://api.example.com' }); // missing `request`
    expect(res.status).toBe(400);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toMatch(/Invalid request body/);
    expect(json.error).toMatch(/request/i);
  });

  it('invalid URL returns 400', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({
      url: 'not-a-url',
      request: { listServices: '' },
    });

    expect(res.status).toBe(400);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('routes the upstream call through the injected Node pinned fetch', async () => {
    const mockFetch = vi.fn();
    vi.stubGlobal('fetch', mockFetch);
    const guard = vi.fn().mockRejectedValue(new Error('DNS blocked'));
    const guardedApp = new Hono<{
      Bindings: { ENVIRONMENT?: string; ALLOW_PRIVATE_IPS?: string };
    }>();
    guardedApp.post('/grpc/reflection', createGrpcReflectionHandler(guard));

    const res = await guardedApp.request(
      '/grpc/reflection',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://attacker-controlled.example',
          request: { listServices: '' },
        }),
      },
      {}
    );

    expect(res.status).toBe(500);
    expect(guard).toHaveBeenCalledWith(
      expect.stringContaining('//attacker-controlled.example'),
      expect.anything(),
      {
        allowLocalhost: false,
        allowPrivateIPs: false,
        // Reflection is bidi-streaming: Connect servers need HTTP/2.
        http2: true,
      }
    );
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('a v1 failure other than "v1 missing" is reported without retrying v1alpha', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 401, statusText: 'Unauthorized' }))
      .mockResolvedValueOnce(connectStreamResponse({ services: ['helloworld.Greeter'] }));
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({
      url: 'https://api.example.com',
      request: { listServices: '' },
    });

    expect(res.status).toBe(500);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.error).toBe('Reflection failed on v1 (HTTP 401 Unauthorized)');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a v1 AbortError (deadline) is a timeout (504) and is not retried on v1alpha', async () => {
    const abortError = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const mockFetch = vi
      .fn()
      .mockRejectedValueOnce(abortError)
      .mockResolvedValueOnce(connectStreamResponse({ services: ['helloworld.Greeter'] }));
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({
      url: 'https://api.example.com',
      request: { listServices: '' },
    });

    expect(res.status).toBe(504);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.grpcStatusText).toBe('DEADLINE_EXCEEDED');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('grpcReflection bounded upstream read (#933)', () => {
  it('aborts a chunked oversize body with 413 and does not retry v1alpha', async () => {
    const { stream, state } = endlessChunkedBody();
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/connect+json' },
      })
    );
    vi.stubGlobal('fetch', mockFetch);

    const res = await makeRequest({
      url: 'https://api.example.com',
      request: { listServices: '' },
    });

    expect(res.status).toBe(413);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.grpcStatusText).toBe('RESOURCE_EXHAUSTED');
    expect(json.error).toMatch(/exceeds maximum/);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThan(MAX_PULLS_FOR_10MB_CAP);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('grpcReflection client cancellation', () => {
  it('aborts the upstream call when the client request is aborted', async () => {
    let upstreamSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn(
      (_input: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          upstreamSignal = init.signal ?? undefined;
          if (init.signal?.aborted) reject(new DOMException('aborted', 'AbortError'));
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
    );
    const cancelApp = new Hono<{ Bindings: { ENVIRONMENT?: string } }>();
    cancelApp.post('/r', createGrpcReflectionHandler(undefined, fetchImpl));
    const client = new AbortController();
    const pending = cancelApp.request(
      new Request('http://localhost/r', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: 'https://api.example.com',
          request: { listServices: '' },
          timeout: 60_000,
        }),
        signal: client.signal,
      }),
      undefined,
      {}
    );
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    client.abort();
    await vi.waitFor(() => expect(upstreamSignal?.aborted).toBe(true));
    const res = await Promise.resolve(pending);
    // A cancel, not a timeout, and v1alpha is not tried.
    expect(res.status).toBe(499);
    expect(await res.json()).toEqual({
      error: 'Reflection cancelled',
      grpcStatusText: 'CANCELLED',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
