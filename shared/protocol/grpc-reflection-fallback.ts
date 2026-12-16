/**
 * When a failed `grpc.reflection.v1` query justifies retrying on v1alpha: only
 * when the v1 service is missing on the server (UNIMPLEMENTED / NOT_FOUND, or
 * an HTTP 404 / 501 for the method path). Auth, network, deadline or protocol
 * failures would only repeat on v1alpha, and the v1 error is the real one.
 * Shared by the renderer's reflection client (desktop + web) and the Worker /
 * self-host / CLI reflection core, so every backend falls back alike.
 */
import { GrpcStatusCode } from './grpc-status';

export function isReflectionUnavailable(error: unknown, statusCode?: number): boolean {
  if (statusCode === GrpcStatusCode.UNIMPLEMENTED || statusCode === GrpcStatusCode.NOT_FOUND) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  // Word-bounded so a DNS failure (`getaddrinfo ENOTFOUND`) is not "not found".
  return /unimplemented|\bnot[ _]?found\b|\b(404|501)\b/i.test(message);
}
