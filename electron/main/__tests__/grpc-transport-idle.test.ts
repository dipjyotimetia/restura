// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildNodeTransportBase, IDLE_CONNECTION_TIMEOUT_MS } from '../handlers/grpc-transport';

describe('gRPC transport base', () => {
  it('closes idle per-call HTTP/2 sessions quickly instead of connect-node 15 minute default', () => {
    const base = buildNodeTransportBase('http://example.test:50051', {
      ip: '203.0.113.1',
      port: 50051,
      family: 4,
    } as never);
    expect((base as { idleConnectionTimeoutMs?: number }).idleConnectionTimeoutMs).toBe(
      IDLE_CONNECTION_TIMEOUT_MS
    );
    expect(IDLE_CONNECTION_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});
