/**
 * #890 / #894 — a desktop request with no schema falls back to server
 * reflection, and that reflection call carries the request's auth with its
 * `{{vars}}` resolved, exactly like the call itself (not the raw template).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrpcRequest } from '@/types';

const discover = vi.hoisted(() => vi.fn());

vi.mock('@/lib/shared/platform', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/shared/platform')>()),
  isElectron: () => true,
}));

vi.mock('@/features/grpc/lib/grpcSchemaSnapshot', async (importActual) => ({
  ...(await importActual<typeof import('@/features/grpc/lib/grpcSchemaSnapshot')>()),
  discoverDescriptorsForRequest: (...args: unknown[]) => discover(...args),
}));

import { grpcProtocol } from '../protocol';

function request(auth: GrpcRequest['auth']): GrpcRequest {
  return {
    id: 'g1',
    name: 'SayHello',
    type: 'grpc',
    methodType: 'unary',
    url: 'http://localhost:50051',
    service: 'greet.v1.Greeter',
    method: 'SayHello',
    metadata: [],
    message: '{}',
    auth,
  };
}

const run = (req: GrpcRequest) =>
  grpcProtocol.runRequest(req, {
    signal: new AbortController().signal,
    variables: { token: 'abc123', user: 'alice', pass: 'pw' },
  });

beforeEach(() => {
  // Stop right after discovery: the credentials it was given are the point.
  discover.mockReset().mockRejectedValue(new Error('stop'));
});

describe('grpcProtocol schemaless reflection credentials (desktop)', () => {
  it('sends the resolved bearer token, not the {{token}} template', async () => {
    await run(request({ type: 'bearer', bearer: { token: '{{token}}' } })).catch(() => {});
    const creds = discover.mock.calls[0]?.[2] as { metadata: Record<string, string> };
    expect(creds.metadata.authorization).toBe('Bearer abc123');
  });

  it('builds WSSE from the resolved username and password', async () => {
    await run(
      request({ type: 'wsse', wsse: { username: '{{user}}', password: '{{pass}}' } })
    ).catch(() => {});
    const creds = discover.mock.calls[0]?.[2] as { wsse?: { username: string; password: string } };
    expect(creds.wsse).toMatchObject({ username: 'alice', password: 'pw' });
  });
});
