/**
 * Streamed replies the proxy wrote itself (upstream unreachable, request
 * refused). They look like any other error response, so the transport marks them
 * and readers can tell "the server said 502" from "there was no server answer".
 */
const proxyErrors = new WeakSet<Response>();

export function markProxyError(response: Response): Response {
  proxyErrors.add(response);
  return response;
}

export function isProxyError(response: Response): boolean {
  return proxyErrors.has(response);
}
