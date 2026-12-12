// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { executeGrpcProxy } from '../grpc-proxy';
import { executeGrpcReflectionProxy } from '../grpc-reflection-proxy';
import { GrpcProxyRequestBodySchema, GrpcReflectionRequestBodySchema } from '../grpc-schema';
import { collectGrpcWebEvents, executeGrpcWebProxy } from '../grpc-web-proxy';
import { GrpcWebProxyRequestBodySchema } from '../grpc-web-schema';
import type { Fetcher } from '../types';
import { wsseMetadata } from '../wsse-header';

/**
 * WSSE over gRPC is signed at the wire (ADR-0016, #1098): the renderer sends
 * inline credentials and each relay builds a fresh `x-wsse` UsernameToken for
 * every upstream call, so a gateway with a nonce cache never sees a reused one.
 */
const WSSE = { username: 'alice', password: 's3cret' };
const OPTS = { allowLocalhost: false };
const TOKEN =
  /^UsernameToken Username="alice", PasswordDigest="[^"]+", Nonce="[^"]+", Created="[^"]+"$/;

/** Records each upstream call's `x-wsse` header, then fails the call (the header is what matters). */
function capturingFetcher(seen: (string | null)[]): Fetcher {
  return async (req) => {
    seen.push(new Headers(req.headers as HeadersInit).get('x-wsse'));
    throw new Error('stop');
  };
}

describe('gRPC relays sign WSSE per call (#1098)', () => {
  it('wsseMetadata builds a fresh token, and nothing without a username', () => {
    const a = wsseMetadata(WSSE)['x-wsse'];
    expect(a).toMatch(TOKEN);
    expect(a).not.toContain('s3cret');
    expect(wsseMetadata(WSSE)['x-wsse']).not.toBe(a);
    expect(wsseMetadata({ username: '', password: 'p' })).toEqual({});
    expect(wsseMetadata(undefined)).toEqual({});
    expect(wsseMetadata({ ...WSSE, passwordType: 'PasswordText' })['x-wsse']).toContain(
      'PasswordText'
    );
  });

  it('/api/grpc: a new token on every call', async () => {
    const seen: (string | null)[] = [];
    const spec = { url: 'https://grpc.example.com', service: 'pkg.Svc', method: 'Do', wsse: WSSE };
    expect(GrpcProxyRequestBodySchema.safeParse(spec).success).toBe(true);
    await executeGrpcProxy(spec, capturingFetcher(seen), OPTS);
    await executeGrpcProxy(spec, capturingFetcher(seen), OPTS);
    expect(seen[0]).toMatch(TOKEN);
    expect(seen[1]).toMatch(TOKEN);
    expect(seen[1]).not.toBe(seen[0]);
  });

  it('/api/grpc-web: a token on the upstream call', async () => {
    const seen: (string | null)[] = [];
    const spec = {
      url: 'https://grpc.example.com',
      service: 'pkg.Svc',
      method: 'Do',
      message: '',
      wsse: WSSE,
    };
    expect(GrpcWebProxyRequestBodySchema.safeParse(spec).success).toBe(true);
    const result = executeGrpcWebProxy(spec, capturingFetcher(seen), OPTS);
    if (!result.ok) throw new Error(result.payload.error);
    await collectGrpcWebEvents(result.events);
    expect(seen[0]).toMatch(TOKEN);
  });

  it('/api/grpc/reflection: a new token on every reflection call', async () => {
    const seen: (string | null)[] = [];
    const spec = { url: 'https://grpc.example.com/', request: { listServices: '' }, wsse: WSSE };
    expect(GrpcReflectionRequestBodySchema.safeParse(spec).success).toBe(true);
    await executeGrpcReflectionProxy(spec, capturingFetcher(seen), OPTS);
    await executeGrpcReflectionProxy(spec, capturingFetcher(seen), OPTS);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const token of seen) expect(token).toMatch(TOKEN);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('rejects a WSSE body without a username', () => {
    expect(
      GrpcProxyRequestBodySchema.safeParse({
        url: 'https://x',
        service: 's.S',
        method: 'M',
        wsse: { username: '', password: 'p' },
      }).success
    ).toBe(false);
  });
});
