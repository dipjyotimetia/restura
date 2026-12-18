import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/store/useRequestStore', () => ({ useRequestStore: { getState: vi.fn() } }));
vi.mock('@/store/useEnvironmentStore', () => ({ useEnvironmentStore: { getState: vi.fn() } }));

import { captureActive } from '@/features/ai/lib/contextSnapshot';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useRequestStore } from '@/store/useRequestStore';

function withTab(request: Record<string, unknown>, response: unknown = null): void {
  vi.mocked(useRequestStore.getState).mockReturnValue({
    activeTabId: 't1',
    tabs: [{ id: 't1', request, response }],
  } as never);
}

beforeEach(() => {
  vi.mocked(useEnvironmentStore.getState).mockReturnValue({
    activeEnvironmentId: null,
    environments: [],
  } as never);
});

describe('captureActive edge cases', () => {
  it('returns kind: none when the active tab id is stale', () => {
    vi.mocked(useRequestStore.getState).mockReturnValue({ activeTabId: 'gone', tabs: [] } as never);
    expect(captureActive().contextRef.kind).toBe('none');
  });

  it('captures an explicitly named tab rather than the active one', () => {
    vi.mocked(useRequestStore.getState).mockReturnValue({
      activeTabId: 't1',
      tabs: [
        { id: 't1', request: { method: 'GET', url: 'https://one' }, response: null },
        { id: 't2', request: { method: 'PUT', url: 'https://two' }, response: null },
      ],
    } as never);
    const snap = captureActive('t2');
    expect(snap.contextRef).toMatchObject({ kind: 'request', tabId: 't2' });
    expect(snap.request?.url).toBe('https://two');
  });

  it('tolerates a non-HTTP request shape (no method/url/headers/body)', () => {
    withTab({ type: 'websocket' });
    const snap = captureActive();
    expect(snap.request).toEqual({
      method: '',
      url: '',
      headers: {},
      body: '',
      protocol: 'websocket',
    });
  });

  it('describes a gRPC call by service, method, metadata and message', () => {
    withTab({
      type: 'grpc',
      url: 'grpc://localhost:50051',
      service: 'greeter.Greeter',
      method: 'SayHello',
      methodType: 'unary',
      metadata: [{ key: 'x-team', value: 'core', enabled: true }],
      message: '{"name":"Ada"}',
      auth: { type: 'bearer' },
    });
    expect(captureActive().request).toMatchObject({
      method: 'GRPC',
      protocol: 'grpc',
      authType: 'bearer',
      headers: { 'x-team': 'core' },
      body: '{"name":"Ada"}',
      details: { service: 'greeter.Greeter', method: 'SayHello', methodType: 'unary' },
    });
  });

  it('describes an MCP request by transport and JSON-RPC method', () => {
    withTab({
      type: 'mcp',
      url: 'https://mcp.example.com',
      transport: 'streamable-http',
      headers: [],
      defaultMethod: 'tools/list',
      defaultParams: '{}',
    });
    expect(captureActive().request).toMatchObject({
      method: 'MCP',
      protocol: 'mcp',
      body: '{}',
      details: { transport: 'streamable-http', jsonRpcMethod: 'tools/list' },
    });
  });

  it('handles sparse gRPC, MCP, SSE and GraphQL shapes', () => {
    withTab({ type: 'grpc' });
    expect(captureActive().request).toMatchObject({
      method: 'GRPC',
      headers: {},
      body: '',
      details: {},
    });
    withTab({ type: 'mcp' });
    expect(captureActive().request).toMatchObject({ method: 'MCP', body: '', details: {} });
    withTab({ type: 'sse', url: 'https://s' });
    expect(captureActive().request?.method).toBe('SSE');
    withTab({
      type: 'graphql',
      method: 'POST',
      body: { type: 'graphql', raw: 'query { a }', graphqlVariables: '{"id":1}' },
    });
    expect(captureActive().request?.details).toEqual({ graphqlVariables: '{"id":1}' });
  });

  it('renders form fields with missing keys/values as empty strings', () => {
    withTab({ body: { type: 'form-data', formData: [{ value: 'v' }, { key: 'k' }] } });
    expect(captureActive().request?.body).toBe('=v\nk=');
  });

  it('renders multipart parts with their content type, defaulting to octet-stream', () => {
    withTab({
      body: {
        type: 'multipart',
        multipartParts: [{ contentType: 'application/json', content: '{"a":1}' }, {}],
      },
    });
    expect(captureActive().request?.body).toBe(
      '[part application/json]\n{"a":1}\n[part application/octet-stream]\n'
    );
  });

  it('summarizes a binary body and leaves other empty bodies blank', () => {
    withTab({ body: { type: 'binary' } });
    expect(captureActive().request?.body).toBe('(binary body)');
    withTab({ body: { type: 'json', raw: '', formData: [], multipartParts: [] } });
    expect(captureActive().request?.body).toBe('');
  });

  it('joins multi-value response headers and tolerates a missing body', () => {
    withTab(
      { method: 'GET', url: 'https://x' },
      { status: 200, headers: { 'set-cookie': ['a=1', 'b=2'], etag: 'x' } }
    );
    const snap = captureActive();
    expect(snap.contextRef.kind).toBe('response');
    expect(snap.response).toEqual({
      status: 200,
      headers: { 'set-cookie': 'a=1, b=2', etag: 'x' },
      body: '',
    });
  });

  it('omits the environment when the active one no longer exists', () => {
    vi.mocked(useEnvironmentStore.getState).mockReturnValue({
      activeEnvironmentId: 'deleted',
      environments: [{ id: 'other', name: 'o', variables: [] }],
    } as never);
    withTab({ method: 'GET', url: 'https://x' });
    expect(captureActive()).not.toHaveProperty('environment');
  });
});
