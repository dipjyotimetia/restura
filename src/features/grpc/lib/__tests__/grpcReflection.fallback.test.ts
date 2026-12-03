import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GrpcReflectionClient } from '../grpcReflection';

const mockFetch = vi.fn();
(globalThis as unknown as { fetch: typeof mockFetch }).fetch = mockFetch;

const ok = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });
const fail = (status: number, error: string) => ({
  ok: false,
  status,
  statusText: error,
  json: () => Promise.resolve({ error }),
});

describe('G-12: reflection version fallback + all-failed reporting', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('does not fall back to v1alpha on an auth error and surfaces the v1 error', async () => {
    mockFetch.mockResolvedValueOnce(fail(401, 'token expired'));
    const result = await new GrpcReflectionClient('https://api.example.com').discoverServices();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/token expired/);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('falls back to v1alpha when v1 is unimplemented', async () => {
    mockFetch.mockResolvedValueOnce(ok({ errorResponse: { errorCode: 12, errorMessage: 'x' } }));
    mockFetch.mockResolvedValueOnce(ok({ listServicesResponse: { service: [] } }));
    const result = await new GrpcReflectionClient('https://api.example.com').discoverServices();
    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('reports failure when every listed service fails to load', async () => {
    mockFetch.mockResolvedValueOnce(ok({ listServicesResponse: { service: [{ name: 'a.B' }] } }));
    mockFetch.mockResolvedValueOnce(
      ok({ errorResponse: { errorCode: 7, errorMessage: 'permission denied for a.B' } })
    );
    const result = await new GrpcReflectionClient('https://api.example.com').discoverServices();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/permission denied for a\.B/);
  });
});
