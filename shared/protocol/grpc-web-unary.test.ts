// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { GrpcWebEndEvent } from './grpc-web-proxy';
import { enforceUnaryCardinality } from './grpc-web-unary';

describe('enforceUnaryCardinality (connect-es parity with desktop)', () => {
  const ok = (): GrpcWebEndEvent => ({
    type: 'end',
    grpcStatus: 0,
    grpcStatusText: 'OK',
    trailers: { 'grpc-status': '0', 'x-t': '1' },
    size: 12,
  });

  it('keeps an OK unary with exactly one message', () => {
    expect(enforceUnaryCardinality(ok(), 1)).toEqual(ok());
  });

  it('fails an OK unary with no message as UNIMPLEMENTED', () => {
    const end = enforceUnaryCardinality(ok(), 0);
    expect(end.grpcStatus).toBe(12);
    expect(end.grpcStatusText).toBe('UNIMPLEMENTED');
    expect(end.grpcMessage).toBe('protocol error: missing output message for unary method');
    expect(end.trailers).toEqual(ok().trailers);
    expect(end.size).toBe(12);
  });

  it('fails a unary with two messages as UNIMPLEMENTED', () => {
    const end = enforceUnaryCardinality(ok(), 2);
    expect(end.grpcStatus).toBe(12);
    expect(end.grpcMessage).toBe('protocol error: received extra output message for unary method');
  });

  it('leaves a non-OK unary with no message as the server status', () => {
    const failed: GrpcWebEndEvent = { ...ok(), grpcStatus: 5, grpcStatusText: 'NOT_FOUND' };
    expect(enforceUnaryCardinality(failed, 0)).toEqual(failed);
  });

  it('fails extra messages even when the server then reported an error (connect-es throws on read)', () => {
    const failed: GrpcWebEndEvent = { ...ok(), grpcStatus: 5, grpcStatusText: 'NOT_FOUND' };
    expect(enforceUnaryCardinality(failed, 2).grpcStatus).toBe(12);
  });
});
