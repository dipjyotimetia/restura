import { authTypeSupported } from '@shared/protocol/auth-capabilities';
import { v4 as uuid } from 'uuid';
import type { GrpcRequest, GrpcSchemaSnapshot, KeyValue, WebSocketRequest } from '@/types';
import { convertInsomniaAuth } from './insomniaAuth';
import { translateTemplated } from './insomniaTemplate';
import {
  grpcUrlToRestura,
  protoMethodType,
  splitGrpcMethodPath,
  splitSubprotocols,
  webSocketFormat,
} from './streamMapping';
import type { ImportWarning } from './types';

/**
 * Insomnia gRPC / WebSocket requests → Restura gRPC requests and WebSocket
 * connections (#909). The inverse is `../insomniaStreamExport.ts`.
 *
 * v4 keeps them as `grpc_request` / `websocket_request` resources, a proto
 * file as a `proto_file` resource (`protoText`) and a WebSocket message as a
 * `websocket_payload` child; v5 nests them in `collection[]` (no type field:
 * see {@link insomniaV5Kind}) with the message as the node's `body`, and
 * leaves proto sources out. Socket.IO requests still import as HTTP, named
 * in a `protocol-downgraded` warning.
 */

type Raw = Record<string, unknown>;

/** The request kinds Insomnia holds besides HTTP. */
export type InsomniaStreamKind = 'grpc' | 'websocket' | 'socketio';

const V4_KINDS: Record<string, InsomniaStreamKind> = {
  grpc_request: 'grpc',
  websocket_request: 'websocket',
  socketio_request: 'socketio',
};

/** A v4 resource's kind; undefined for a plain `request`. */
export function insomniaV4Kind(type: string): InsomniaStreamKind | undefined {
  return V4_KINDS[type];
}

/**
 * A v5 node's kind. Insomnia v5 has no type field on items: gRPC requests
 * carry `protoMethodName` / `protoFileId` / `reflectionApi` (and a `greq_`
 * id), Socket.IO ones `eventListeners` (a `socketio-req_` id), WebSocket ones
 * a `ws-req_` id and a `ws://` / `wss://` URL.
 */
export function insomniaV5Kind(item: Raw): InsomniaStreamKind | undefined {
  const meta = isRaw(item.meta) ? item.meta : {};
  const id = typeof meta.id === 'string' ? meta.id : '';
  if (
    id.startsWith('greq_') ||
    'protoMethodName' in item ||
    'protoFileId' in item ||
    'reflectionApi' in item
  )
    return 'grpc';
  if (id.startsWith('socketio-req_') || 'eventListeners' in item) return 'socketio';
  if (id.startsWith('ws-req_') || /^wss?:\/\//i.test(str(item.url))) return 'websocket';
  return undefined;
}

/** The v4 resources imported as requests: plain `request`s plus every {@link insomniaV4Kind}. */
export function insomniaV4Requests<T extends { _type: string }>(resources: readonly T[]): T[] {
  return resources.filter(
    (resource) => resource._type === 'request' || insomniaV4Kind(resource._type)
  );
}

/** A v4 `proto_file` resource, keyed by its `_id`. */
export interface InsomniaProtoFile {
  name: string;
  text: string;
  /** Part of a `proto_directory`: its imports are other files, so it is not attached alone. */
  inDirectory: boolean;
}

/** The v4 proto files by id, and WebSocket payloads by their request's id. */
export function insomniaV4StreamParts(resources: readonly Raw[]): {
  protoFiles: Map<string, InsomniaProtoFile>;
  payloads: Map<string, Raw>;
} {
  const directories = new Set(
    resources.filter((r) => r._type === 'proto_directory').map((r) => str(r._id))
  );
  const protoFiles = new Map<string, InsomniaProtoFile>();
  const payloads = new Map<string, Raw>();
  for (const resource of resources) {
    if (resource._type === 'proto_file') {
      protoFiles.set(str(resource._id), {
        name: str(resource.name),
        text: str(resource.protoText),
        inDirectory: directories.has(str(resource.parentId)),
      });
    } else if (resource._type === 'websocket_payload') {
      payloads.set(str(resource.parentId), resource);
    }
  }
  return { protoFiles, payloads };
}

/**
 * An Insomnia gRPC request. Insomnia gRPC requests send no auth, so the
 * caller guards an authenticated ancestor like an explicit "No Auth".
 * `protoFiles` is undefined for v5, which carries no proto sources.
 */
export function convertInsomniaGrpc(
  source: Raw,
  protoFiles: ReadonlyMap<string, InsomniaProtoFile> | undefined,
  warnings: ImportWarning[]
): GrpcRequest {
  const name = str(source.name) || 'Unnamed Request';
  const body = isRaw(source.body) ? source.body : {};
  const fields = translateTemplated(
    { url: str(source.url), metadata: rows(source.metadata), message: str(body.text) },
    name,
    warnings
  );
  const { service, method } = splitGrpcMethodPath(str(source.protoMethodName));
  const request: GrpcRequest = {
    id: uuid(),
    name,
    type: 'grpc',
    methodType: 'unary',
    url: grpcUrlToRestura(fields.url, 'plaintext'),
    service,
    method,
    metadata: fields.metadata,
    message: fields.message || '{}',
    auth: { type: 'none' },
  };
  const schema = protoSchema(str(source.protoFileId), protoFiles, name, warnings);
  if (schema) {
    request.schema = schema;
    request.methodType = protoMethodType(schema.text, service, method);
  }
  const reflection = isRaw(source.reflectionApi) ? source.reflectionApi : {};
  if (reflection.enabled === true) {
    warnings.push(
      unmodelled(
        'insomnia-buf-reflection',
        name,
        `Insomnia Buf Schema Registry reflection (${str(reflection.module) || 'no module'}) is not supported; use server reflection or upload the .proto`
      )
    );
  }
  return request;
}

function protoSchema(
  protoFileId: string,
  protoFiles: ReadonlyMap<string, InsomniaProtoFile> | undefined,
  name: string,
  warnings: ImportWarning[]
): Extract<GrpcSchemaSnapshot, { kind: 'proto' }> | undefined {
  if (!protoFileId) return undefined;
  const file = protoFiles?.get(protoFileId);
  if (file?.text && !file.inDirectory) {
    return { kind: 'proto', fileName: file.name || 'insomnia.proto', text: file.text };
  }
  let detail = 'Insomnia v5 exports leave out proto files';
  if (protoFiles) {
    detail = file?.inDirectory
      ? `Insomnia proto file "${file.name}" belongs to a proto directory (its imports were not exported with it)`
      : 'The Insomnia proto file is not in the export';
  }
  warnings.push(
    unmodelled('grpc-proto-file', name, `${detail}; use server reflection or upload the .proto`)
  );
  return undefined;
}

/**
 * An Insomnia WebSocket request; `payload` is its message (v4
 * `websocket_payload`, v5 `body`). Insomnia keeps one message, which becomes
 * the composer draft. Query parameters join the URL (Restura has no separate
 * table); subprotocol headers move to `protocols`.
 */
export function convertInsomniaWebSocket(
  source: Raw,
  payload: unknown,
  warnings: ImportWarning[]
): WebSocketRequest {
  const name = str(source.name) || 'Unnamed Request';
  const message = isRaw(payload) ? payload : {};
  const fields = translateTemplated(
    {
      url: str(source.url),
      headers: rows(source.headers),
      parameters: rows(source.parameters),
      authentication: isRaw(source.authentication) ? source.authentication : undefined,
      body: str(message.value),
    },
    name,
    warnings
  );
  const { headers, protocols } = splitSubprotocols(fields.headers);
  const request: WebSocketRequest = {
    id: uuid(),
    name,
    type: 'websocket',
    url: urlWithQuery(fields.url, fields.parameters, name, warnings),
    protocols,
    headers,
    message: { body: fields.body, format: webSocketFormat(message.mode) },
    templates: [],
  };
  const auth = convertInsomniaAuth(fields.authentication, name, warnings);
  if (authTypeSupported('websocket', auth.type)) {
    if (auth.type !== 'none') request.auth = auth;
  } else {
    warnings.push({ kind: 'unsupported-auth', authType: auth.type, requestName: name });
  }
  const description = str(source.description);
  if (description) request.description = description;
  return request;
}

/** Enabled query parameters appended to the URL; disabled ones are reported. */
function urlWithQuery(
  url: string,
  parameters: KeyValue[],
  name: string,
  warnings: ImportWarning[]
): string {
  const disabled = parameters.filter((p) => !p.enabled).map((p) => p.key);
  if (disabled.length > 0) {
    warnings.push(
      unmodelled(
        'disabled-query',
        name,
        `Disabled WebSocket query parameter(s) ${disabled.join(', ')} were not imported`
      )
    );
  }
  const query = parameters
    .filter((p) => p.enabled && p.key)
    .map((p) => `${p.key}=${p.value}`)
    .join('&');
  if (!query) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${query}`;
}

function rows(value: unknown): KeyValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRaw).map((row) => ({
    id: uuid(),
    key: str(row.name),
    value: str(row.value),
    enabled: row.disabled !== true,
  }));
}

function unmodelled(construct: string, requestName: string, detail: string): ImportWarning {
  return { kind: 'unmodelled-construct', construct, requestName, detail };
}

function isRaw(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
