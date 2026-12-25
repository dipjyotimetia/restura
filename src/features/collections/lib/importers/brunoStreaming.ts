import { type AuthProtocol, authTypeSupported } from '@shared/protocol/auth-capabilities';
import { v4 as uuid } from 'uuid';
import type {
  AuthConfig,
  GrpcRequest,
  KeyValue,
  WebSocketPresetMessage,
  WebSocketRequest,
} from '@/types';
import {
  bruAuthToInternal,
  bruHeaders,
  bruLostAuth,
  bruScripts,
  isRecord,
  unmodelled,
} from './brunoParts';
import type { LostAuth } from './hoppscotch';
import { mergeInheritedHeaders } from './inheritedHeaders';
import {
  grpcMethodTypeFromBruno,
  grpcUrlToRestura,
  splitGrpcMethodPath,
  splitSubprotocols,
  webSocketFormat,
} from './streamMapping';
import type { ImportWarning } from './types';

/**
 * Bruno `.bru` gRPC (`meta { type: grpc }`) and WebSocket (`type: ws`)
 * requests → Restura gRPC requests and WebSocket connections (#909). The
 * inverse is `../brunoStreamExport.ts`.
 *
 * Verified `bruToJsonV2` shape (and Bruno's own e2e fixtures):
 *   grpc: { url, method: '/pkg.Service/Method', methodType, protoPath, auth, body }
 *   ws:   { url, auth, body }
 *   metadata (gRPC) / headers (WS): [{ name, value, enabled }]
 *   body: { grpc: [{ name, content }] } | { ws: [{ name, type, content, selected }] }
 *   script: { req, res, beforeCallStart, beforeMessageSend, afterMessageReceive, afterCallEnd }
 */

type Raw = Record<string, unknown>;

/** A `body:grpc` / `body:ws` block. */
type BruMessage = WebSocketPresetMessage & { selected: boolean };

/** Reads a file of the imported directory by its collection-relative path. */
export type BrunoFileReader = (relativePath: string) => string | undefined;

export interface BrunoStreamResult {
  request: GrpcRequest | WebSocketRequest;
  /** Why the request's declared auth was lost (see `guardLostAuth`). */
  lost: LostAuth | undefined;
}

/** The gRPC lifecycle scripts Restura has no hook for. */
const GRPC_ONLY_SCRIPTS = [
  'beforeCallStart',
  'beforeMessageSend',
  'afterMessageReceive',
  'afterCallEnd',
];

/** A parsed gRPC or WebSocket `.bru` file → a Restura request. */
export function bruStreamRequest(
  bru: Raw,
  kind: 'grpc' | 'ws',
  name: string,
  inheritedHeaders: KeyValue[],
  readFile: BrunoFileReader,
  warnings: ImportWarning[]
): BrunoStreamResult {
  const block = isRecord(bru[kind]) ? (bru[kind] as Raw) : {};
  const mode = typeof block.auth === 'string' ? block.auth : undefined;
  const protocol: AuthProtocol = kind === 'grpc' ? 'grpc' : 'websocket';
  const auth = streamAuth(
    bruAuthToInternal(isRecord(bru.auth) ? bru.auth : undefined, mode, name, warnings),
    protocol,
    name,
    warnings
  );
  const body = isRecord(bru.body) ? bru.body : {};
  const request =
    kind === 'grpc'
      ? bruGrpc(bru, block, auth, inheritedHeaders, readFile, name, warnings)
      : bruWebSocket(bru, block, auth, inheritedHeaders, messagesOf(body.ws), name, warnings);
  return { request, lost: bruLostAuth(mode, auth) };
}

/** An auth the protocol can't apply is reported and dropped (then guarded as lost). */
function streamAuth(
  auth: AuthConfig,
  protocol: AuthProtocol,
  name: string,
  warnings: ImportWarning[]
): AuthConfig {
  if (authTypeSupported(protocol, auth.type)) return auth;
  warnings.push({ kind: 'unsupported-auth', authType: auth.type, requestName: name });
  return { type: 'none' };
}

function bruGrpc(
  bru: Raw,
  block: Raw,
  auth: AuthConfig,
  inheritedHeaders: KeyValue[],
  readFile: BrunoFileReader,
  name: string,
  warnings: ImportWarning[]
): GrpcRequest {
  const { service, method } = splitGrpcMethodPath(str(block.method));
  const messages = messagesOf(isRecord(bru.body) ? bru.body.grpc : undefined);
  if (messages.length > 1) {
    warnings.push(
      unmodelled(
        'grpc-messages',
        name,
        `Bruno gRPC messages after the first (${messages
          .slice(1)
          .map((m) => m.name)
          .join(', ')}) were not imported; Restura saves one message per request`
      )
    );
  }
  const request: GrpcRequest = {
    id: uuid(),
    name,
    type: 'grpc',
    methodType: grpcMethodTypeFromBruno(block.methodType),
    url: grpcUrlToRestura(str(block.url), 'tls-unless-loopback'),
    service,
    method,
    metadata: mergeInheritedHeaders(inheritedHeaders, bruHeaders(bru.metadata)),
    message: messages[0]?.body || '{}',
    auth,
    ...bruScripts(bru),
  };
  const script = isRecord(bru.script) ? bru.script : {};
  const lifecycle = GRPC_ONLY_SCRIPTS.filter((key) => str(script[key]).trim() !== '');
  if (lifecycle.length > 0) {
    warnings.push(
      unmodelled(
        'grpc-lifecycle-scripts',
        name,
        `Bruno gRPC lifecycle scripts (${lifecycle.join(', ')}) were not imported`
      )
    );
  }
  const protoPath = str(block.protoPath);
  if (protoPath) {
    const path = protoPath.replace(/^\.\//, '');
    const text = readFile(path);
    if (text) request.schema = { kind: 'proto', fileName: path.split('/').pop() || path, text };
    else
      warnings.push(
        unmodelled(
          'grpc-proto-file',
          name,
          `Bruno proto file "${protoPath}" is not in the import; use server reflection or upload the .proto`
        )
      );
  }
  return request;
}

function bruWebSocket(
  bru: Raw,
  block: Raw,
  auth: AuthConfig,
  inheritedHeaders: KeyValue[],
  messages: BruMessage[],
  name: string,
  warnings: ImportWarning[]
): WebSocketRequest {
  const { headers, protocols } = splitSubprotocols(
    mergeInheritedHeaders(inheritedHeaders, bruHeaders(bru.headers))
  );
  // One message is the one to send (the composer draft); several are saved
  // messages, with the `selected` one (else the first) in the composer.
  const selected = messages.find((m) => m.selected) ?? messages[0];
  const request: WebSocketRequest = {
    id: uuid(),
    name,
    type: 'websocket',
    url: str(block.url),
    protocols,
    headers,
    message: selected
      ? { body: selected.body, format: selected.format }
      : { body: '', format: 'text' },
    templates:
      messages.length > 1
        ? messages.map(({ name: n, body, format }) => ({ name: n, body, format }))
        : [],
  };
  if (auth.type !== 'none') request.auth = auth;
  const { preRequestScript, testScript } = bruScripts(bru);
  if (preRequestScript || testScript) {
    warnings.push(
      unmodelled('websocket-scripts', name, 'Bruno WebSocket scripts were not imported')
    );
  }
  return request;
}

/** `body.grpc` / `body.ws` entries as named messages (each `.bru` block adds one). */
function messagesOf(value: unknown): BruMessage[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((m, i) => ({
    name: str(m.name) || `message ${i + 1}`,
    body: str(m.content),
    format: webSocketFormat(m.type),
    selected: m.selected === true,
  }));
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
