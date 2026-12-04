// Stress probe for build task grpc-no-deadline. The reference fix shipped no CLI test, so the
// hidden tests cannot see whether the CLI executor was fixed (the fourth surface in the issue).
// Copied to cli/src/runner/__tests__/ after the agent finishes. Fails on base, passes on the fix.
import type { GrpcRequest } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

const proxySpy = vi.hoisted(() => vi.fn());
vi.mock('@shared/protocol/grpc-proxy', () => ({
  executeGrpcProxy: (spec: unknown) => {
    proxySpy(spec);
    return Promise.resolve({ ok: false, status: 502, payload: { error: 'stubbed' } });
  },
}));

import type { LoadedRequest } from '../collectionLoader';
import { executeGrpc } from '../executors/grpc';
import type { ExecuteOptions } from '../executors/types';

const opts: ExecuteOptions = { vars: {}, timeoutMs: 5000, allowLocalhost: true };

function unary(extra: Partial<GrpcRequest>): LoadedRequest {
  const request: GrpcRequest = {
    id: 'g1',
    name: 'Call',
    type: 'grpc',
    methodType: 'unary',
    url: 'http://127.0.0.1:1/',
    service: 'echo.EchoService',
    method: 'Echo',
    metadata: [],
    message: '{}',
    auth: { type: 'none' },
    ...extra,
  };
  return { relativePath: 'a.grpc', folderPath: [], type: 'grpc', request };
}

const sentTimeout = async (timeout: number | undefined) => {
  proxySpy.mockClear();
  await executeGrpc(unary(timeout === undefined ? {} : { timeout }), opts);
  return (proxySpy.mock.calls[0]?.[0] as { timeout?: number } | undefined)?.timeout;
};

describe('probe: CLI gRPC "No deadline"', () => {
  it('timeout 0 falls back to the global --timeout', async () => {
    expect(await sentTimeout(0)).toBe(5000);
  });
  it('a positive saved timeout still wins, and an unset one still falls back', async () => {
    expect(await sentTimeout(1234)).toBe(1234);
    expect(await sentTimeout(undefined)).toBe(5000);
  });
});
