import { isConfiguredAuth } from '@shared/auth/inheritance';
import type { GrpcRequest, WebSocketRequest } from '@/types';

/**
 * What an Insomnia or Bruno export of a gRPC / WebSocket request cannot carry
 * (#909), as "… export omits <label>" phrases. `exportWarnings.ts` and the
 * Bruno exporter list each label with the names of the affected requests.
 */
export function streamExportLosses(
  request: GrpcRequest | WebSocketRequest,
  format: 'insomnia' | 'bruno'
): string[] {
  return request.type === 'grpc' ? grpcLosses(request, format) : webSocketLosses(request, format);
}

function grpcLosses(request: GrpcRequest, format: 'insomnia' | 'bruno'): string[] {
  const losses: string[] = [];
  if (format === 'insomnia' && isConfiguredAuth(request.auth)) {
    losses.push('gRPC auth (Insomnia gRPC requests send none)');
  }
  if (request.schema?.kind === 'descriptors') {
    losses.push('gRPC reflection snapshots (reflect again after import)');
  }
  if (format === 'insomnia' && request.methodType !== 'unary' && request.schema?.kind !== 'proto') {
    losses.push('the gRPC streaming kind (re-derived from the schema)');
  }
  if (request.timeout !== undefined) losses.push('gRPC deadlines');
  if (request.wireProtocol) losses.push('the gRPC wire protocol');
  return losses;
}

function webSocketLosses(request: WebSocketRequest, format: 'insomnia' | 'bruno'): string[] {
  const losses: string[] = [];
  const messages = [
    ...(request.message.body !== '' ? [request.message] : []),
    ...request.templates,
  ];
  if (request.options && Object.keys(request.options).length > 0) {
    losses.push('WebSocket reconnect and heartbeat options');
  }
  if (request.frameAssertion?.script) losses.push('WebSocket frame assertions');
  if (messages.some((m) => m.format === 'hex')) {
    losses.push('binary (hex) WebSocket messages, written as text');
  }
  const distinct = new Set(messages.map((m) => `${m.format}\u0000${m.body}`));
  if (format === 'insomnia' && distinct.size > 1) {
    losses.push('WebSocket messages beyond the first (Insomnia keeps one per request)');
  }
  return losses;
}
