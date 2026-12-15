import type {
  AuthConfig,
  GrpcRequest,
  KeyValue,
  WebSocketPresetMessage,
  WebSocketRequest,
} from '@/types';
import {
  grpcMethodPath,
  grpcMethodTypeToBruno,
  subprotocolHeaders,
} from './importers/streamMapping';

/**
 * Bruno `.bru` export of gRPC and WebSocket requests in Bruno's own shape
 * (#909): `meta { type: grpc | ws }`, a `grpc { … }` / `ws { … }` block,
 * `metadata` / `headers`, and one `body:grpc` / `body:ws` block per message.
 * The inverse is `importers/brunoStreaming.ts`; what Bruno cannot hold is
 * reported through `streamExportLosses`.
 */

/** `authToBruno` from the exporter: null for no auth. */
type BrunoAuth = (
  auth: AuthConfig
) => { blocks: Record<string, unknown>; discriminator: string } | null;

const rows = (values: KeyValue[]) =>
  values.map((row) => ({ name: row.key, value: row.value, enabled: row.enabled !== false }));

/**
 * Uploaded `.proto` files written next to the requests, at a
 * collection-relative path (Bruno resolves `protoPath` from the collection
 * root). Identical sources share one file; different ones get unique names.
 */
export class BrunoProtoFiles {
  readonly entries: Array<{ relativePath: string; content: string }> = [];
  private readonly byText = new Map<string, string>();

  path(fileName: string, text: string): string {
    const existing = this.byText.get(text);
    if (existing) return existing;
    const base = fileName.replace(/[/\\:*?"<>|]/g, '_').replace(/\.proto$/i, '') || 'schema';
    let candidate = `protos/${base}.proto`;
    for (let n = 2; this.entries.some((e) => e.relativePath === candidate); n++) {
      candidate = `protos/${base}-${n}.proto`;
    }
    this.entries.push({ relativePath: candidate, content: text });
    this.byText.set(text, candidate);
    return candidate;
  }
}

/** The `jsonToBruV2` input for a gRPC or WebSocket request. */
export function brunoStreamJson(
  request: GrpcRequest | WebSocketRequest,
  name: string,
  seq: number,
  authToBruno: BrunoAuth,
  protos: BrunoProtoFiles
): Record<string, unknown> {
  // Restura's `none` inherits from the folder: Bruno's `inherit`.
  const auth = authToBruno(request.auth ?? { type: 'none' });
  const authMode = auth?.discriminator ?? 'inherit';
  const common = { ...(auth ? { auth: auth.blocks } : {}) };
  if (request.type === 'grpc') {
    const schema = request.schema;
    return {
      meta: { name, type: 'grpc', seq },
      grpc: {
        url: request.url,
        method: grpcMethodPath(request.service, request.method),
        body: 'grpc',
        auth: authMode,
        methodType: grpcMethodTypeToBruno(request.methodType),
        ...(schema?.kind === 'proto'
          ? { protoPath: protos.path(schema.fileName, schema.text) }
          : {}),
      },
      metadata: rows(request.metadata),
      body: { grpc: [{ name: 'message 1', content: request.message }] },
      ...common,
      ...(request.preRequestScript || request.testScript
        ? {
            script: {
              ...(request.preRequestScript ? { req: request.preRequestScript } : {}),
              ...(request.testScript ? { res: request.testScript } : {}),
            },
          }
        : {}),
    };
  }
  return {
    meta: { name, type: 'ws', seq },
    ws: { url: request.url, body: 'ws', auth: authMode },
    headers: rows([...request.headers, ...subprotocolHeaders(request.protocols)]),
    body: { ws: webSocketMessages(request) },
    ...common,
  };
}

const sameMessage = (
  a: Omit<WebSocketPresetMessage, 'name'>,
  b: Omit<WebSocketPresetMessage, 'name'>
) => a.body === b.body && a.format === b.format;

/**
 * Saved messages, plus the composer draft when it is not one of them (marked
 * `selected`, as Bruno marks the message to send). A lone draft is the one
 * message. Nothing is dropped; a hex message is written as its text.
 */
function webSocketMessages(request: WebSocketRequest): Array<Record<string, unknown>> {
  const draft = request.message;
  const hasDraft = draft.body !== '';
  const saved = request.templates.map((t) => ({
    name: t.name,
    type: t.format === 'json' ? 'json' : 'text',
    content: t.body,
    selected: hasDraft && sameMessage(t, draft),
  }));
  if (!hasDraft || saved.some((m) => m.selected)) return saved;
  const own = {
    name: saved.length === 0 ? 'message 1' : 'draft',
    type: draft.format === 'json' ? 'json' : 'text',
    content: draft.body,
    selected: saved.length > 0,
  };
  return [...saved, own];
}
