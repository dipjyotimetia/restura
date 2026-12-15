import { describe, expect, it } from 'vitest';
import type {
  Collection,
  CollectionItem,
  GrpcRequest,
  InsomniaResource,
  WebSocketRequest,
} from '@/types';
import { exportBrunoCollection } from '../bruno-exporter';
import { exportToInsomnia } from '../exporters';
import { getCollectionExportWarnings, summarizeBrunoExportWarnings } from '../exportWarnings';
import { importBrunoCollection } from '../importers/bruno';
import { importInsomniaCollection } from '../importers/insomnia';
import {
  grpcMethodPath,
  grpcUrlToInsomnia,
  grpcUrlToRestura,
  protoMethodType,
  splitGrpcMethodPath,
} from '../importers/streamMapping';
import { validateImportedCollection } from '../importers/validateImported';
import { convertAuthToInsomnia } from '../insomniaStreamExport';
import { streamExportLosses } from '../streamExportLosses';

/** #909: Restura → Insomnia / Bruno → Restura keeps gRPC and WebSocket requests native. */

const PROTO = `syntax = "proto3";
package greet.v1;
service GreetService {
  rpc Greet(GreetRequest) returns (GreetResponse);
  rpc Chat(stream GreetRequest) returns (stream GreetResponse);
}
`;

const grpc = (overrides: Partial<GrpcRequest> = {}): GrpcRequest => ({
  id: 'g1',
  name: 'Greet',
  type: 'grpc',
  methodType: 'unary',
  url: 'https://greet.example.com',
  service: 'greet.v1.GreetService',
  method: 'Greet',
  metadata: [
    { id: 'm1', key: 'x-tenant', value: '{{tenant}}', enabled: true },
    { id: 'm2', key: 'x-debug', value: '1', enabled: false },
  ],
  message: '{\n  "name": "Ada"\n}',
  auth: { type: 'none' },
  ...overrides,
});

const ws = (overrides: Partial<WebSocketRequest> = {}): WebSocketRequest => ({
  id: 'w1',
  name: 'Feed',
  type: 'websocket',
  url: 'wss://feed.example.com/live?room={{room}}',
  protocols: ['graphql-ws'],
  headers: [{ id: 'h1', key: 'X-Client', value: 'restura', enabled: true }],
  message: { body: '{"type":"subscribe"}', format: 'json' },
  templates: [],
  auth: { type: 'bearer', bearer: { token: '{{token}}' } },
  ...overrides,
});

const item = (request: GrpcRequest | WebSocketRequest): CollectionItem => ({
  id: `i-${request.id}`,
  name: request.name,
  type: 'request',
  request,
});

const collectionOf = (...requests: Array<GrpcRequest | WebSocketRequest>): Collection => ({
  id: 'c',
  name: 'Streams',
  items: [
    { id: 'f', name: 'Folder', type: 'folder', items: [item(requests[0] as GrpcRequest)] },
    ...requests.slice(1).map(item),
  ],
});

/** Salient fields: ids are minted on import, so they are left out. */
function salient(request: GrpcRequest | WebSocketRequest | undefined): unknown {
  if (!request) return undefined;
  const { id: _id, ...rest } = request;
  const strip = (rows: Array<{ id: string }>) => rows.map(({ id: _rowId, ...row }) => row);
  return request.type === 'grpc'
    ? { ...rest, metadata: strip(request.metadata) }
    : { ...rest, headers: strip((rest as WebSocketRequest).headers) };
}

function requests(items: CollectionItem[]): Array<GrpcRequest | WebSocketRequest> {
  return items.flatMap((entry) =>
    entry.type === 'folder'
      ? requests(entry.items ?? [])
      : [entry.request as GrpcRequest | WebSocketRequest]
  );
}

async function viaBruno(collection: Collection) {
  const exported = await exportBrunoCollection(collection);
  if (exported.kind !== 'directory') throw new Error('expected a directory export');
  const imported = await importBrunoCollection({ kind: 'directory', entries: exported.entries });
  return { exported, imported };
}

describe('Restura → Insomnia → Restura', () => {
  it('round-trips a gRPC request (with its .proto) and a WebSocket connection', () => {
    const unary = grpc({ schema: { kind: 'proto', fileName: 'greet.proto', text: PROTO } });
    const stream = grpc({
      id: 'g2',
      name: 'Chat',
      method: 'Chat',
      methodType: 'bidirectional-streaming',
      url: 'http://localhost:8080',
      metadata: [],
      schema: { kind: 'proto', fileName: 'greet.proto', text: PROTO },
    });
    const feed = ws();
    const source = collectionOf(unary, stream, feed);
    const exported = exportToInsomnia(source);
    const imported = importInsomniaCollection(exported);

    // Insomnia lists top-level requests before folders, so compare by name.
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    expect(requests(imported.collection.items).sort(byName).map(salient)).toEqual(
      [unary, stream, feed].sort(byName).map(salient)
    );
    expect(imported.collection.items.find((i) => i.type === 'folder')?.items?.[0]?.name).toBe(
      'Greet'
    );
    expect(imported.warnings).toEqual([]);
    expect(getCollectionExportWarnings(source, 'insomnia')).toEqual([]);
    expect(validateImportedCollection(imported.collection)).toEqual({ ok: true });
  });

  it('writes Insomnia’s own resource shapes', () => {
    const { resources } = exportToInsomnia(
      collectionOf(grpc({ schema: { kind: 'proto', fileName: 'greet.proto', text: PROTO } }), ws())
    );
    const byType = (type: string) => resources.filter((r) => r._type === type);
    const [grpcRequest] = byType('grpc_request') as [InsomniaResource];
    const [protoFile] = byType('proto_file') as [InsomniaResource];
    const [webSocket] = byType('websocket_request') as [InsomniaResource];
    const [payload] = byType('websocket_payload') as [InsomniaResource];
    expect(grpcRequest).toMatchObject({
      _id: expect.stringMatching(/^greq_/),
      url: 'grpcs://greet.example.com',
      protoMethodName: '/greet.v1.GreetService/Greet',
      protoFileId: protoFile._id,
      body: { text: '{\n  "name": "Ada"\n}' },
      metadata: [
        { name: 'x-tenant', value: '{{tenant}}', disabled: false },
        { name: 'x-debug', value: '1', disabled: true },
      ],
    });
    expect(protoFile).toMatchObject({ _id: expect.stringMatching(/^pf_/), protoText: PROTO });
    expect(webSocket).toMatchObject({
      _id: expect.stringMatching(/^ws-req_/),
      url: 'wss://feed.example.com/live?room={{room}}',
      authentication: { type: 'bearer', token: '{{token}}' },
      headers: [
        { name: 'X-Client', value: 'restura', disabled: false },
        { name: 'Sec-WebSocket-Protocol', value: 'graphql-ws', disabled: false },
      ],
    });
    expect(payload).toMatchObject({
      parentId: webSocket._id,
      value: '{"type":"subscribe"}',
      mode: 'application/json',
    });
  });

  it('names every field Insomnia cannot hold', () => {
    const lossy = collectionOf(
      grpc({
        auth: { type: 'bearer', bearer: { token: 't' } },
        methodType: 'server-streaming',
        schema: { kind: 'descriptors', descriptors: ['AAAA'] },
        timeout: 5000,
        wireProtocol: 'connect',
      }),
      ws({
        message: { body: 'ff00', format: 'hex' },
        templates: [{ name: 'Ping', body: 'ping', format: 'text' }],
        options: { autoReconnect: true },
        frameAssertion: { enabled: true, script: 'rs.test("x", () => {})' },
      })
    );
    expect(getCollectionExportWarnings(lossy, 'insomnia')).toEqual([
      'Insomnia export omits gRPC auth (Insomnia gRPC requests send none): "Greet"',
      'Insomnia export omits gRPC reflection snapshots (reflect again after import): "Greet"',
      'Insomnia export omits the gRPC streaming kind (re-derived from the schema): "Greet"',
      'Insomnia export omits gRPC deadlines: "Greet"',
      'Insomnia export omits the gRPC wire protocol: "Greet"',
      'Insomnia export omits WebSocket reconnect and heartbeat options: "Feed"',
      'Insomnia export omits WebSocket frame assertions: "Feed"',
      'Insomnia export omits binary (hex) WebSocket messages, written as text: "Feed"',
      'Insomnia export omits WebSocket messages beyond the first (Insomnia keeps one per request): "Feed"',
    ]);
  });

  it('a WebSocket with only saved messages exports the first; one with none exports no payload', () => {
    const saved = ws({
      message: { body: '', format: 'text' },
      templates: [{ name: 'Hi', body: 'hi', format: 'text' }],
      auth: undefined,
      protocols: [],
    });
    const empty = ws({ id: 'w2', name: 'Empty', message: { body: '', format: 'text' } });
    const { resources } = exportToInsomnia(collectionOf(grpc(), saved, empty));
    const payloads = resources.filter((r) => r._type === 'websocket_payload');
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({ name: 'Hi', value: 'hi', mode: 'text/plain' });
    expect(resources.find((r) => r.name === 'Feed')?.authentication).toEqual({});
  });
});

describe('Restura → Bruno → Restura', () => {
  it('round-trips a gRPC request (with its .proto) and a WebSocket connection', async () => {
    const unary = grpc({
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
      schema: { kind: 'proto', fileName: 'greet.proto', text: PROTO },
      preRequestScript: 'rs.variables.set("a", 1);',
      testScript: 'rs.test("ok", () => {});',
    });
    const stream = grpc({
      id: 'g2',
      name: 'Chat',
      method: 'Chat',
      methodType: 'bidirectional-streaming',
      url: 'http://localhost:8080',
      metadata: [],
      schema: { kind: 'proto', fileName: 'greet.proto', text: PROTO },
    });
    const feed = ws({
      templates: [
        { name: 'subscribe', body: '{"type":"subscribe"}', format: 'json' },
        { name: 'ping', body: 'ping', format: 'text' },
      ],
    });
    const { exported, imported } = await viaBruno(collectionOf(unary, stream, feed));

    expect(requests(imported.collection.items).map(salient)).toEqual(
      [unary, stream, feed].map(salient)
    );
    // One shared proto file for identical sources.
    expect(exported.entries.filter((e) => e.relativePath.endsWith('.proto'))).toEqual([
      { relativePath: 'protos/greet.proto', content: PROTO },
    ]);
    expect(exported.warnings).toEqual([]);
    expect(imported.warnings).toEqual([]);
    expect(validateImportedCollection(imported.collection)).toEqual({ ok: true });
  });

  it('writes Bruno’s own grpc / ws blocks', async () => {
    const exported = await exportBrunoCollection(collectionOf(grpc(), ws()));
    if (exported.kind !== 'directory') throw new Error('expected a directory export');
    const file = (name: string) =>
      exported.entries.find((e) => e.relativePath.endsWith(`${name}.bru`))?.content ?? '';
    expect(file('Greet')).toContain('type: grpc');
    expect(file('Greet')).toContain('method: /greet.v1.GreetService/Greet');
    expect(file('Greet')).toContain('auth: inherit');
    expect(file('Greet')).toContain('methodType: unary');
    expect(file('Greet')).toContain('~x-debug: 1');
    expect(file('Feed')).toContain('type: ws');
    expect(file('Feed')).toContain('Sec-WebSocket-Protocol: graphql-ws');
    expect(file('Feed')).toContain('body:ws {');
  });

  it('keeps a draft that is not a saved message, and a lone draft as the one message', async () => {
    const withDraft = ws({
      message: { body: 'draft text', format: 'text' },
      templates: [{ name: 'saved', body: 'saved text', format: 'text' }],
    });
    const lone = ws({ id: 'w2', name: 'Lone', templates: [] });
    const { imported } = await viaBruno(collectionOf(grpc(), withDraft, lone));
    const [, first, second] = requests(imported.collection.items) as [
      GrpcRequest,
      WebSocketRequest,
      WebSocketRequest,
    ];
    expect(first.message).toEqual({ body: 'draft text', format: 'text' });
    expect(first.templates.map((t) => [t.name, t.body])).toEqual([
      ['saved', 'saved text'],
      ['draft', 'draft text'],
    ]);
    expect(second).toMatchObject({ message: lone.message, templates: [] });
  });

  it('names every field Bruno cannot hold', async () => {
    const lossy = collectionOf(
      grpc({
        schema: { kind: 'descriptors', descriptors: ['AAAA'] },
        timeout: 0,
        wireProtocol: 'grpc-web',
      }),
      grpc({
        id: 'g2',
        name: 'Other',
        schema: { kind: 'proto', fileName: 'greet.proto', text: 'syntax = "proto2";' },
      }),
      grpc({
        id: 'g3',
        name: 'Third',
        schema: { kind: 'proto', fileName: '', text: 'syntax = "proto3";' },
      }),
      ws({
        message: { body: 'ff00', format: 'hex' },
        options: { heartbeatInterval: 1000 },
        frameAssertion: { enabled: true, script: 'x' },
      })
    );
    const exported = await exportBrunoCollection(lossy);
    if (exported.kind !== 'directory') throw new Error('expected a directory export');
    expect(summarizeBrunoExportWarnings(exported.warnings)).toEqual([
      'Bruno export omits gRPC reflection snapshots (reflect again after import): "Greet"',
      'Bruno export omits gRPC deadlines: "Greet"',
      'Bruno export omits the gRPC wire protocol: "Greet"',
      'Bruno export omits WebSocket reconnect and heartbeat options: "Feed"',
      'Bruno export omits WebSocket frame assertions: "Feed"',
      'Bruno export omits binary (hex) WebSocket messages, written as text: "Feed"',
    ]);
    // Different sources under one name get distinct files.
    expect(
      exported.entries.filter((e) => e.relativePath.endsWith('.proto')).map((e) => e.relativePath)
    ).toEqual(['protos/greet.proto', 'protos/schema.proto']);
  });
});

describe('stream mapping helpers', () => {
  it('splits and joins gRPC method paths', () => {
    expect(splitGrpcMethodPath('/a.b.Svc/Call')).toEqual({ service: 'a.b.Svc', method: 'Call' });
    expect(splitGrpcMethodPath('Call')).toEqual({ service: '', method: 'Call' });
    expect(grpcMethodPath('', 'Call')).toBe('/Call');
    expect(grpcMethodPath('a.Svc', '')).toBe('');
  });

  it('normalises gRPC URLs both ways', () => {
    expect(grpcUrlToRestura('', 'plaintext')).toBe('');
    expect(grpcUrlToRestura('https://x.test', 'plaintext')).toBe('https://x.test');
    expect(grpcUrlToRestura('127.0.0.1:50051', 'tls-unless-loopback')).toBe(
      'http://127.0.0.1:50051'
    );
    expect(grpcUrlToRestura('GRPCS://x.test', 'plaintext')).toBe('https://x.test');
    expect(grpcUrlToInsomnia('http://x.test')).toBe('grpc://x.test');
    expect(grpcUrlToInsomnia('{{host}}')).toBe('{{host}}');
  });

  it('reads the streaming kind from proto source', () => {
    const proto = 'service S { rpc Up(stream A) returns (B); rpc Down(A) returns (stream B); }';
    expect(protoMethodType(proto, 'pkg.S', 'Up')).toBe('client-streaming');
    expect(protoMethodType(proto, 'S', 'Down')).toBe('server-streaming');
    expect(protoMethodType(proto, 'S', 'Missing')).toBe('unary');
    expect(protoMethodType(proto, 'Other', 'Up')).toBe('unary');
    expect(protoMethodType(proto, 'S', '')).toBe('unary');
    expect(protoMethodType('service S { rpc Up(stream A) returns (B);', 'S', 'Up')).toBe(
      'client-streaming'
    );
  });

  it('an unconfigured WebSocket or gRPC request loses nothing', () => {
    expect(streamExportLosses(grpc(), 'bruno')).toEqual([]);
    expect(streamExportLosses(ws({ options: {} }), 'insomnia')).toEqual([]);
  });
});

describe('stream export edge cases', () => {
  it('converts every auth kind to Insomnia, secrets as placeholders', () => {
    expect(convertAuthToInsomnia({ type: 'none' })).toEqual({});
    expect(convertAuthToInsomnia({ type: 'basic' })).toEqual({
      type: 'basic',
      username: '',
      password: '',
    });
    expect(
      convertAuthToInsomnia({
        type: 'basic',
        basic: { username: 'u', password: { kind: 'inline', value: 'p' } },
      })
    ).toMatchObject({ username: 'u', password: 'p' });
    expect(
      convertAuthToInsomnia({ type: 'bearer', bearer: { token: { kind: 'handle', id: 'h1' } } })
    ).toEqual({ type: 'bearer', token: '{{handle:h1}}' });
    expect(
      convertAuthToInsomnia({
        type: 'bearer',
        bearer: { token: { kind: 'handle', id: 'h1', label: 'Prod' } },
      })
    ).toEqual({ type: 'bearer', token: '{{handle:Prod}}' });
    const external = {
      kind: 'external',
      provider: 'aws-secrets-manager',
      profileId: 'prof',
      secretId: 'sec',
    } as const;
    expect(
      convertAuthToInsomnia({
        type: 'api-key',
        apiKey: { key: 'k', value: external, in: 'query' },
      })
    ).toEqual({
      type: 'apikey',
      key: 'k',
      value: '{{external:aws-secrets-manager:prof:sec}}',
      addTo: 'queryParams',
    });
    expect(
      convertAuthToInsomnia({
        type: 'api-key',
        apiKey: { key: '', value: { ...external, selector: 'f' }, in: 'header' },
      })
    ).toMatchObject({ value: '{{external:aws-secrets-manager:prof:sec:f}}', addTo: 'header' });
    expect(convertAuthToInsomnia({ type: 'api-key' })).toMatchObject({ key: '', addTo: 'header' });
    expect(
      convertAuthToInsomnia({ type: 'oauth2', oauth2: { accessToken: 'a' } } as never)
    ).toEqual({
      type: 'oauth2',
      accessToken: 'a',
    });
    expect(convertAuthToInsomnia({ type: 'digest' } as never)).toEqual({});
  });

  it('gives a different .proto under a taken name its own file, and a no-auth WebSocket inherits', async () => {
    const exported = await exportBrunoCollection(
      collectionOf(
        grpc({ schema: { kind: 'proto', fileName: 'a/b.proto', text: PROTO } }),
        grpc({
          id: 'g2',
          schema: { kind: 'proto', fileName: 'a/b.proto', text: `${PROTO}// v2\n` },
        }),
        ws({ auth: undefined, message: { body: '', format: 'text' } })
      )
    );
    if (exported.kind !== 'directory') throw new Error('expected a directory export');
    expect(
      exported.entries.filter((e) => e.relativePath.endsWith('.proto')).map((e) => e.relativePath)
    ).toEqual(['protos/a_b.proto', 'protos/a_b-2.proto']);
    const feed = exported.entries.find((e) => e.relativePath === 'Feed.bru')?.content ?? '';
    expect(feed).toContain('auth: inherit');
    expect(streamExportLosses(ws({ message: { body: '', format: 'text' } }), 'insomnia')).toEqual(
      []
    );
  });
});
