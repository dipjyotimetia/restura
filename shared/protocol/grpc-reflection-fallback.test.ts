// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isReflectionUnavailable } from './grpc-reflection-fallback';
import { GrpcStatusCode } from './grpc-status';

describe('isReflectionUnavailable', () => {
  it('is true for UNIMPLEMENTED / NOT_FOUND status codes', () => {
    expect(isReflectionUnavailable(new Error('x'), GrpcStatusCode.UNIMPLEMENTED)).toBe(true);
    expect(isReflectionUnavailable(new Error('x'), GrpcStatusCode.NOT_FOUND)).toBe(true);
  });

  it.each([
    'HTTP 404 Not Found',
    'HTTP 501',
    'unimplemented: unknown service grpc.reflection.v1.ServerReflection',
    'not_found: no such service',
    'Service NotFound',
  ])('is true for "%s"', (message) => {
    expect(isReflectionUnavailable(new Error(message))).toBe(true);
  });

  it.each([
    'Reflection request timed out',
    'unauthenticated: bad token',
    'HTTP 505 — the server requires HTTP/2 for bidi-streaming reflection',
    'HTTP 415 Unsupported Media Type',
    'getaddrinfo ENOTFOUND grpc.example.com',
    'socket hang up',
  ])('is false for "%s"', (message) => {
    expect(isReflectionUnavailable(new Error(message))).toBe(false);
  });

  it('is false for other status codes with a neutral message', () => {
    expect(isReflectionUnavailable(new Error('denied'), GrpcStatusCode.PERMISSION_DENIED)).toBe(
      false
    );
  });
});
