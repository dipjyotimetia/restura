import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SseRequest } from '@/types';

// The DAG sseSubscribe path opens its stream through the shared proxy transport
// (never a raw fetch — CSP-blocked on desktop, SSRF/auth-bypassing on web).
// Mock that boundary and assert the request's auth is applied to the wire.
const mockExecute = vi.hoisted(() => vi.fn());
const mockRequest = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/transport', () => ({
  executeProxiedStreamingRequest: mockExecute,
  executeProxiedRequest: mockRequest,
}));

import { expiringLogin, nextClient, rotatingIdp } from '@/features/auth/lib/__tests__/rotatingIdp';
import { useCollectionStore } from '@/store/useCollectionStore';
import { sseProtocol } from '../../protocol';

function emptyStreamResponse() {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    body: new ReadableStream<Uint8Array>({
      start(c) {
        c.close();
      },
    }),
  };
}

function baseRequest(overrides: Partial<SseRequest>): SseRequest {
  return {
    id: 'r1',
    name: 'sse',
    type: 'sse',
    url: 'https://example.com/stream',
    headers: [],
    params: [],
    auth: { type: 'none' },
    reconnectOnResume: true,
    ...overrides,
  } as SseRequest;
}

describe('sseProtocol.startStream auth', () => {
  afterEach(() => {
    mockExecute.mockReset();
  });

  it('applies bearer auth as an Authorization header', async () => {
    mockExecute.mockResolvedValue(emptyStreamResponse());
    const req = baseRequest({ auth: { type: 'bearer', bearer: { token: 'tok' } } });

    const handle = await sseProtocol.startStream!(req, {
      signal: new AbortController().signal,
      variables: {},
    });
    await handle.close();

    const spec = mockExecute.mock.calls[0]![0] as { headers: Record<string, string> };
    expect(spec.headers['Authorization']).toBe('Bearer tok');
  });

  it('saves a renewed login over the variable that held it, in a run and in a stream', async () => {
    nextClient();
    mockRequest.mockImplementation(rotatingIdp({ expiresIn: 30 }).execute);
    const ctx = { signal: new AbortController().signal, variables: { rt: 'rt-1' } };
    const refreshTokenAfter = async (rt: string, send: (req: SseRequest) => Promise<unknown>) => {
      mockExecute.mockResolvedValue(emptyStreamResponse());
      const request = baseRequest({ auth: expiringLogin(rt) });
      const item = { id: 'i', name: 'sse', type: 'request' as const, request };
      useCollectionStore.setState({ collections: [{ id: 'c', name: 'C', items: [item] }] });
      await send(request);
      const saved = useCollectionStore.getState().collections[0]?.items[0]?.request;
      return (saved as SseRequest).auth.oauth2?.refreshToken;
    };
    const value = (text: string) => ({ kind: 'inline', value: text });
    expect(await refreshTokenAfter('{{rt}}', (r) => sseProtocol.runRequest(r, ctx))).toEqual(
      value('rt-2')
    );
    expect(await refreshTokenAfter('rt-2', (r) => sseProtocol.startStream!(r, ctx))).toEqual(
      value('rt-3')
    );
    useCollectionStore.setState({ collections: [] });
  });

  it('refuses a credential only the desktop app could apply, and opens no stream', async () => {
    const req = baseRequest({
      auth: { type: 'bearer', bearer: { token: { kind: 'handle', id: 'h-1' } } },
    } as never);
    await expect(
      sseProtocol.startStream!(req, { signal: new AbortController().signal, variables: {} })
    ).rejects.toThrow(/keychain-stored or external secret/);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('names an API key header for redirects', async () => {
    mockExecute.mockResolvedValue(emptyStreamResponse());
    const req = baseRequest({
      auth: { type: 'api-key', apiKey: { key: 'X-Unusual', value: 'k', in: 'header' } },
    });
    const handle = await sseProtocol.startStream!(req, {
      signal: new AbortController().signal,
      variables: {},
    });
    await handle.close();
    expect(mockExecute.mock.calls[0]![0].redirectPolicy).toEqual({
      stripOnOriginChange: ['X-Unusual'],
    });
  });

  it('applies api-key-in-query auth as a URL search param', async () => {
    mockExecute.mockResolvedValue(emptyStreamResponse());
    const req = baseRequest({
      auth: { type: 'api-key', apiKey: { key: 'token', value: 'k123', in: 'query' } },
    });

    const handle = await sseProtocol.startStream!(req, {
      signal: new AbortController().signal,
      variables: {},
    });
    await handle.close();

    const spec = mockExecute.mock.calls[0]![0] as { url: string };
    expect(new URL(spec.url).searchParams.get('token')).toBe('k123');
  });

  it('refuses sign-at-wire auth instead of opening an unauthenticated stream', async () => {
    const req = baseRequest({
      auth: { type: 'aws-signature', awsSignature: { accessKey: 'a' } } as never,
    });
    await expect(
      sseProtocol.startStream!(req, { signal: new AbortController().signal, variables: {} })
    ).rejects.toThrow(/AWS Signature auth can't be applied to SSE/);
    expect(mockExecute).not.toHaveBeenCalled();
  });
});

describe('sseProtocol.injectVariables', () => {
  it('resolves {{vars}} in url, headers, and params (workflow parity)', () => {
    const req = baseRequest({
      url: 'https://{{host}}/stream',
      headers: [{ id: 'h1', key: 'X-{{hk}}', value: '{{hv}}', enabled: true }],
      params: [{ id: 'p1', key: 'q', value: '{{pv}}', enabled: true }],
    });
    const out = sseProtocol.injectVariables!(req, {
      host: 'api.example.com',
      hk: 'Trace',
      hv: 'abc',
      pv: '42',
    }) as SseRequest;

    expect(out.url).toBe('https://api.example.com/stream');
    expect(out.headers[0]).toMatchObject({ key: 'X-Trace', value: 'abc' });
    expect(out.params[0]).toMatchObject({ key: 'q', value: '42' });
  });

  it('returns non-SSE requests untouched', () => {
    const notSse = { type: 'http', url: '{{host}}' } as unknown as Parameters<
      NonNullable<typeof sseProtocol.injectVariables>
    >[0];
    expect(sseProtocol.injectVariables!(notSse, { host: 'x' })).toBe(notSse);
  });
});
