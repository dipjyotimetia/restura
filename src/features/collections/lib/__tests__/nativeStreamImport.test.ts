import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import type { CollectionItem, CollectionRequest, GrpcRequest, WebSocketRequest } from '@/types';
import { importBrunoCollection } from '../importers/bruno';
import { importInsomniaCollection } from '../importers/insomnia';
import { summarizeWarnings } from '../importers/types';
import { validateImportedCollection } from '../importers/validateImported';

/**
 * #909: Insomnia (v4 + v5) and Bruno gRPC / WebSocket requests import as
 * native Restura gRPC requests and WebSocket connections. The fixtures follow
 * the real export shapes: Insomnia's `insomnia-data` models and v5 smoke-test
 * YAML (`packages/insomnia-smoke-test/fixtures/grpc.yaml`), Bruno's e2e
 * `.bru` fixtures (`e2e/tests/grpc`, `e2e/tests/websockets`).
 */

function flat(items: CollectionItem[]): CollectionItem[] {
  return items.flatMap((item) => (item.type === 'folder' ? flat(item.items ?? []) : [item]));
}

function byName(items: CollectionItem[], name: string): CollectionRequest {
  const request = flat(items).find((item) => item.name === name)?.request;
  if (!request) throw new Error(`no request named ${name}`);
  return request;
}

const grpcOf = (items: CollectionItem[], name: string) => byName(items, name) as GrpcRequest;
const wsOf = (items: CollectionItem[], name: string) => byName(items, name) as WebSocketRequest;
const details = (warnings: Array<{ kind: string }>) =>
  warnings.flatMap((w) => ('detail' in w && typeof w.detail === 'string' ? [w.detail] : []));

const ROUTE_GUIDE_PROTO = `syntax = "proto3";
package routeguide;

service RouteGuide {
  rpc GetFeature(Point) returns (Feature) {}
  rpc ListFeatures(Rectangle) returns (stream Feature) {
    option deprecated = false;
  }
  rpc RecordRoute(stream Point) returns (RouteSummary) {}
  rpc RouteChat(stream RouteNote) returns (stream RouteNote) {}
}
`;

describe('Insomnia v4 gRPC / WebSocket import', () => {
  const v4 = {
    _type: 'export',
    __export_format: 4,
    __export_date: '2026-11-02T10:00:00.000Z',
    __export_source: 'insomnia.desktop.app:v10.3.0',
    resources: [
      { _id: 'wrk_1', _type: 'workspace', name: 'Route Guide', scope: 'collection' },
      {
        _id: 'env_1',
        _type: 'environment',
        parentId: 'wrk_1',
        name: 'Base Environment',
        data: { host: 'localhost:50051', token: 't0k' },
      },
      {
        _id: 'pf_1',
        _type: 'proto_file',
        parentId: 'wrk_1',
        name: 'route_guide.proto',
        protoText: ROUTE_GUIDE_PROTO,
      },
      { _id: 'pd_1', _type: 'proto_directory', parentId: 'wrk_1', name: 'protos' },
      {
        _id: 'pf_2',
        _type: 'proto_file',
        parentId: 'pd_1',
        name: 'imports_other.proto',
        protoText: 'import "common.proto";',
      },
      { _id: 'fld_1', _type: 'request_group', parentId: 'wrk_1', name: 'gRPC' },
      {
        _id: 'greq_1',
        _type: 'grpc_request',
        parentId: 'fld_1',
        name: 'GetFeature',
        url: '{{ _.host }}',
        description: '',
        protoFileId: 'pf_1',
        protoMethodName: '/routeguide.RouteGuide/GetFeature',
        metadata: [
          { name: 'x-trace', value: 'on' },
          { name: 'x-off', value: '1', disabled: true },
        ],
        body: { text: '{\n\t"latitude": 409146138,\n\t"longitude": -746188906\n}' },
        reflectionApi: { enabled: false, url: 'https://buf.build', apiKey: '', module: '' },
        metaSortKey: -1,
      },
      {
        _id: 'greq_2',
        _type: 'grpc_request',
        parentId: 'fld_1',
        name: 'ListFeatures',
        url: 'grpcs://maps.example.com',
        protoFileId: 'pf_1',
        protoMethodName: '/routeguide.RouteGuide/ListFeatures',
        metadata: [],
        body: { text: '{}' },
        reflectionApi: { enabled: false, url: '', apiKey: '', module: '' },
      },
      {
        _id: 'greq_3',
        _type: 'grpc_request',
        parentId: 'fld_1',
        name: 'RouteChat',
        url: 'localhost:50051',
        protoFileId: 'pf_1',
        protoMethodName: '/routeguide.RouteGuide/RouteChat',
        metadata: [],
        body: {},
        reflectionApi: { enabled: false, url: '', apiKey: '', module: '' },
      },
      {
        _id: 'greq_4',
        _type: 'grpc_request',
        parentId: 'wrk_1',
        name: 'Buf reflected',
        url: 'grpc://eliza.example.com',
        protoFileId: '',
        protoMethodName: '/connectrpc.eliza.v1.ElizaService/Say',
        metadata: [],
        body: { text: '{"sentence":"hi"}' },
        reflectionApi: {
          enabled: true,
          url: 'https://buf.build',
          apiKey: '',
          module: 'buf.build/connectrpc/eliza',
        },
      },
      {
        _id: 'greq_5',
        _type: 'grpc_request',
        parentId: 'wrk_1',
        name: 'In a proto directory',
        url: 'localhost:1',
        protoFileId: 'pf_2',
        protoMethodName: '/x.Y/Z',
        metadata: [],
        body: { text: '{}' },
      },
      {
        _id: 'greq_6',
        _type: 'grpc_request',
        parentId: 'wrk_1',
        name: 'Missing proto',
        url: 'localhost:1',
        protoFileId: 'pf_gone',
        protoMethodName: 'NoService',
        metadata: [],
        body: { text: '{}' },
      },
      { _id: 'fld_2', _type: 'request_group', parentId: 'wrk_1', name: 'Live' },
      {
        _id: 'ws-req_1',
        _type: 'websocket_request',
        parentId: 'fld_2',
        name: 'Chat',
        url: 'wss://chat.example.com/socket',
        description: 'Team chat',
        metaSortKey: -2,
        headers: [
          { name: 'X-Client', value: 'restura' },
          { name: 'Sec-WebSocket-Protocol', value: 'chat.v2, chat.v1' },
        ],
        parameters: [
          { name: 'room', value: '{{ _.room }}' },
          { name: 'debug', value: '1', disabled: true },
        ],
        authentication: { type: 'bearer', token: '{{ _.token }}' },
        settingEncodeUrl: true,
        settingStoreCookies: true,
        settingSendCookies: true,
        settingFollowRedirects: 'global',
      },
      {
        _id: 'ws-payload_1',
        _type: 'websocket_payload',
        parentId: 'ws-req_1',
        name: 'New Payload',
        value: '{"type":"join"}',
        mode: 'application/json',
      },
      {
        _id: 'ws-req_2',
        _type: 'websocket_request',
        parentId: 'wrk_1',
        name: 'Ticker',
        url: 'ws://ticker.example.com?symbol=ACME',
        headers: [],
        parameters: [{ name: 'depth', value: '5' }],
        authentication: { type: 'digest', username: 'u', password: 'p' },
      },
      {
        _id: 'socketio-req_1',
        _type: 'socketio_request',
        parentId: 'wrk_1',
        name: 'Presence',
        url: 'https://io.example.com',
      },
    ],
  };

  const result = importInsomniaCollection(v4);
  const items = result.collection.items;

  it('imports gRPC requests natively, with URL, method, metadata, message and proto', () => {
    expect(grpcOf(items, 'GetFeature')).toMatchObject({
      type: 'grpc',
      methodType: 'unary',
      url: '{{host}}',
      service: 'routeguide.RouteGuide',
      method: 'GetFeature',
      message: '{\n\t"latitude": 409146138,\n\t"longitude": -746188906\n}',
      metadata: [
        expect.objectContaining({ key: 'x-trace', value: 'on', enabled: true }),
        expect.objectContaining({ key: 'x-off', value: '1', enabled: false }),
      ],
      auth: { type: 'none' },
      schema: { kind: 'proto', fileName: 'route_guide.proto', text: ROUTE_GUIDE_PROTO },
    });
  });

  it('maps grpc:// / grpcs:// / bare hosts to http(s) and reads the streaming kind from the proto', () => {
    expect(grpcOf(items, 'ListFeatures')).toMatchObject({
      url: 'https://maps.example.com',
      methodType: 'server-streaming',
    });
    expect(grpcOf(items, 'RouteChat')).toMatchObject({
      url: 'http://localhost:50051',
      methodType: 'bidirectional-streaming',
      message: '{}',
    });
    expect(grpcOf(items, 'Buf reflected')).toMatchObject({
      url: 'http://eliza.example.com',
      service: 'connectrpc.eliza.v1.ElizaService',
      method: 'Say',
    });
    expect(grpcOf(items, 'Missing proto')).toMatchObject({ service: '', method: 'NoService' });
  });

  it('reports only what cannot map: Buf reflection and protos it cannot attach', () => {
    const lost = details(result.warnings);
    expect(lost).toContain(
      'Insomnia Buf Schema Registry reflection (buf.build/connectrpc/eliza) is not supported; use server reflection or upload the .proto'
    );
    expect(lost).toContain(
      'Insomnia proto file "imports_other.proto" belongs to a proto directory (its imports were not exported with it); use server reflection or upload the .proto'
    );
    expect(lost).toContain(
      'The Insomnia proto file is not in the export; use server reflection or upload the .proto'
    );
    expect(grpcOf(items, 'In a proto directory').schema).toBeUndefined();
  });

  it('imports WebSocket requests natively with headers, subprotocols, query, auth and message', () => {
    expect(wsOf(items, 'Chat')).toMatchObject({
      type: 'websocket',
      url: 'wss://chat.example.com/socket?room={{room}}',
      protocols: ['chat.v2', 'chat.v1'],
      headers: [expect.objectContaining({ key: 'X-Client', value: 'restura' })],
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
      message: { body: '{"type":"join"}', format: 'json' },
      templates: [],
      description: 'Team chat',
    });
    expect(wsOf(items, 'Chat').headers).toHaveLength(1);
    expect(details(result.warnings)).toContain(
      'Disabled WebSocket query parameter(s) debug were not imported'
    );
  });

  it('appends parameters to a URL with a query, and refuses an auth WebSocket cannot send', () => {
    const ticker = wsOf(items, 'Ticker');
    expect(ticker.url).toBe('ws://ticker.example.com?symbol=ACME&depth=5');
    expect(ticker.auth).toBeUndefined();
    expect(ticker.message).toEqual({ body: '', format: 'text' });
    expect(result.warnings).toContainEqual({
      kind: 'unsupported-auth',
      authType: 'digest',
      requestName: 'Ticker',
    });
  });

  it('keeps folders, downgrades Socket.IO by name, and validates', () => {
    const grpcFolder = items.find((item) => item.name === 'gRPC');
    expect(grpcFolder?.items?.map((item) => item.name)).toEqual([
      'GetFeature',
      'ListFeatures',
      'RouteChat',
    ]);
    expect(result.warnings.filter((w) => w.kind === 'protocol-downgraded')).toEqual([
      {
        kind: 'protocol-downgraded',
        format: 'Insomnia',
        protocol: 'Socket.IO',
        requestNames: ['Presence'],
      },
    ]);
    expect(byName(items, 'Presence').type).toBe('http');
    expect(validateImportedCollection(result.collection)).toEqual({ ok: true });
  });

  it('guards a gRPC request below an authenticated folder (Insomnia gRPC sends no auth)', () => {
    const guarded = importInsomniaCollection({
      ...v4,
      resources: [
        { _id: 'wrk_1', _type: 'workspace', name: 'W' },
        {
          _id: 'fld_1',
          _type: 'request_group',
          parentId: 'wrk_1',
          name: 'Authed',
          authentication: { type: 'bearer', token: 'secret' },
        },
        {
          _id: 'greq_1',
          _type: 'grpc_request',
          parentId: 'fld_1',
          name: 'Call',
          url: 'localhost:1',
          protoMethodName: '/a.B/C',
          body: { text: '{}' },
        },
      ],
    });
    expect(details(guarded.warnings)).toContainEqual(expect.stringContaining('"Authed"'));
    expect(JSON.stringify(guarded.collection)).toContain('noauth');
  });
});

describe('Insomnia v5 gRPC / WebSocket import', () => {
  const yaml = `type: collection.insomnia.rest/5.0
schema_version: "5.1"
name: PreRelease gRPC
meta:
  id: wrk_fa7f579cf7064595b89ff01f9c1846a7
collection:
  - name: Route Guide Example
    meta:
      id: fld_36dabb32ef974700a40840e030ac68e0
      sortKey: -1638201347079
    children:
      - url: localhost:50051
        name: Unary
        meta:
          id: greq_08841c5e470441a0aabb7e4d31e0b8b9
          isPrivate: false
          sortKey: -1638200268776
        body:
          text: |-
            {
            	"latitude":"409146138",
            	"longitude":"-746188906"
            }
        protoFileId: pf_5ec276c683544562935672a39ed2abe7
        protoMethodName: /routeguide.RouteGuide/GetFeature
        reflectionApi:
          enabled: false
          url: https://buf.build
          apiKey: ""
          module: buf.build/connectrpc/eliza
        metadata:
          - name: x-api-key
            value: "{{ _.apiKey }}"
      - url: localhost:50051
        name: UnaryWithOutProtoFile
        meta:
          id: greq_825ee0360547402fa96801b6d7b34613
        body:
          text: "{}"
        reflectionApi:
          enabled: false
          url: https://buf.build
          apiKey: ""
          module: buf.build/connectrpc/eliza
  - url: wss://echo.example.com
    name: Echo
    meta:
      id: ws-req_1a2b
      created: 1736278634829
      modified: 1736278634829
      description: ""
    settings:
      encodeUrl: true
      followRedirects: global
      cookies:
        send: true
        store: true
    authentication:
      type: apikey
      key: X-Key
      value: abc
      addTo: header
    headers:
      - name: Origin
        value: https://app.example.com
    parameters: []
    body:
      meta:
        id: ws-payload_1a2b
      name: Hello
      value: hello there
      mode: text/plain
  - url: https://io.example.com
    name: Presence
    meta:
      id: socketio-req_9
    eventListeners:
      - eventName: joined
`;
  const result = importInsomniaCollection(load(yaml));
  const items = result.collection.items;

  it('imports gRPC nodes natively', () => {
    expect(grpcOf(items, 'Unary')).toMatchObject({
      type: 'grpc',
      url: 'http://localhost:50051',
      service: 'routeguide.RouteGuide',
      method: 'GetFeature',
      message: '{\n\t"latitude":"409146138",\n\t"longitude":"-746188906"\n}',
      metadata: [expect.objectContaining({ key: 'x-api-key', value: '{{apiKey}}' })],
    });
    expect(grpcOf(items, 'UnaryWithOutProtoFile')).toMatchObject({ service: '', method: '' });
  });

  it('names the one thing v5 cannot carry: the proto source', () => {
    const lost = result.warnings.filter(
      (w) => w.kind === 'unmodelled-construct' && w.construct === 'grpc-proto-file'
    );
    expect(lost).toEqual([
      {
        kind: 'unmodelled-construct',
        construct: 'grpc-proto-file',
        requestName: 'Unary',
        detail:
          'Insomnia v5 exports leave out proto files; use server reflection or upload the .proto',
      },
    ]);
  });

  it('imports WebSocket nodes natively, with the body as the message', () => {
    expect(wsOf(items, 'Echo')).toMatchObject({
      type: 'websocket',
      url: 'wss://echo.example.com',
      headers: [expect.objectContaining({ key: 'Origin' })],
      auth: { type: 'api-key', apiKey: { key: 'X-Key', value: 'abc', in: 'header' } },
      message: { body: 'hello there', format: 'text' },
    });
  });

  it('names the Socket.IO node it still imports as HTTP', () => {
    expect(byName(items, 'Presence').type).toBe('http');
    const summary = summarizeWarnings(result.warnings);
    expect(summary.find((s) => s.kind === 'protocol-downgraded')?.sample).toBe(
      '1 Socket.IO request from Insomnia was imported as HTTP (protocol-specific data was dropped): "Presence"'
    );
    expect(validateImportedCollection(result.collection)).toEqual({ ok: true });
  });

  it('detects a WebSocket node by its URL when it has no Insomnia id', () => {
    const bare = importInsomniaCollection({
      type: 'collection.insomnia.rest/5.0',
      collection: [
        { name: 'Feed', url: 'ws://feed.test', headers: [] },
        { name: 'Svc', url: 'h:1', protoMethodName: '/a.B/C' },
      ],
    });
    expect(bare.collection.items.map((item) => item.request?.type)).toEqual(['websocket', 'grpc']);
  });
});

describe('Bruno .bru gRPC / WebSocket import', () => {
  const sayHello = `meta {
  name: SayHello
  type: grpc
  seq: 1
}

grpc {
  url: grpc://localhost:50051
  method: /hello.HelloService/SayHello
  body: grpc
  auth: inherit
  methodType: unary
  protoPath: ./protos/hello.proto
}

metadata {
  test-bin: hello
  ~test: off
}

body:grpc {
  name: message 1
  content: '''
    {
      "greeting": "amoveo"
    }
  '''
}

script:pre-request {
  bru.setVar("x", 1);
}

script:grpc:before-call-start {
  console.log("start");
}
`;
  const bidi = `meta {
  name: BidiHello
  type: grpc
  seq: 4
}

grpc {
  url: {{host}}
  method: /hello.HelloService/BidiHello
  body: grpc
  auth: bearer
  methodType: bidi-streaming
  protoPath: ../../outside/hello.proto
}

auth:bearer {
  token: {{token}}
}

body:grpc {
  name: message 1
  content: '''
    {
      "greeting": "cuius"
    }
  '''
}

body:grpc {
  name: message 2
  content: '''
    {
      "greeting": "adfectus"
    }
  '''
}
`;
  const remote = `meta {
  name: Remote
  type: grpc
  seq: 5
}

grpc {
  url: api.example.com:443
  method: /svc.Api/Get
  body: grpc
  auth: digest
  methodType: server-streaming
}

auth:digest {
  username: u
  password: p
}
`;
  const wsHeaders = `meta {
  name: ws-test-request-with-headers
  type: ws
  seq: 2
}

ws {
  url: ws://localhost:8081/ws
  body: ws
  auth: inherit
}

headers {
  Authorization: Dummy
  X-BRUNO-COLLECTION-VAR: {{variable}}
  Sec-WebSocket-Protocol: soap
  Sec-WebSocket-Protocol: mqtt
}

body:ws {
  name: message 1
  content: '''
    {
      "func":"headers"
    }
  '''
}
`;
  const wsMulti = `meta {
  name: ws-multi-msg
  type: ws
  seq: 1
}

ws {
  url: wss://localhost:8081/ws/echo
  body: ws
  auth: apikey
}

auth:apikey {
  key: X-Key
  value: k
  placement: header
}

body:ws {
  name: subscribe
  type: json
  content: '''
    {
      "action": "subscribe"
    }
  '''
}

body:ws {
  name: hello
  type: text
  selected: true
  content: '''
    hello world
  '''
}

script:pre-request {
  console.log(1);
}
`;
  const wsEmpty = `meta {
  name: bare
  type: ws
  seq: 3
}

ws {
  url: ws://localhost:8081/bare
  auth: oauth1
}
`;

  const importDir = () =>
    importBrunoCollection({
      kind: 'directory',
      entries: [
        {
          relativePath: 'bruno.json',
          content: '{"version":"1","name":"Grpcbin","type":"collection"}',
        },
        { relativePath: 'collection.bru', content: 'headers {\n  x-collection: yes\n}\n' },
        { relativePath: 'protos/hello.proto', content: 'syntax = "proto3";' },
        { relativePath: 'HelloService/SayHello.bru', content: sayHello },
        { relativePath: 'HelloService/BidiHello.bru', content: bidi },
        { relativePath: 'Remote.bru', content: remote },
        { relativePath: 'ws/headers.bru', content: wsHeaders },
        { relativePath: 'ws/multi.bru', content: wsMulti },
        { relativePath: 'ws/bare.bru', content: wsEmpty },
      ],
    });

  it('imports gRPC requests natively, with the proto file from the collection', async () => {
    const { collection } = await importDir();
    const say = grpcOf(collection.items, 'SayHello');
    expect(say).toMatchObject({
      type: 'grpc',
      url: 'http://localhost:50051',
      service: 'hello.HelloService',
      method: 'SayHello',
      methodType: 'unary',
      auth: { type: 'none' },
      schema: { kind: 'proto', fileName: 'hello.proto', text: 'syntax = "proto3";' },
      preRequestScript: 'bru.setVar("x", 1);',
    });
    expect(JSON.parse(say.message)).toEqual({ greeting: 'amoveo' });
    expect(say.metadata.map((m) => [m.key, m.value, m.enabled])).toEqual([
      ['x-collection', 'yes', true],
      ['test-bin', 'hello', true],
      ['test', 'off', false],
    ]);
    expect(validateImportedCollection(collection)).toEqual({ ok: true });
  });

  it('maps method type and auth, keeps the first message and names what it drops', async () => {
    const { collection, warnings } = await importDir();
    expect(grpcOf(collection.items, 'BidiHello')).toMatchObject({
      url: '{{host}}',
      methodType: 'bidirectional-streaming',
      auth: { type: 'bearer', bearer: { token: '{{token}}' } },
    });
    expect(JSON.parse(grpcOf(collection.items, 'BidiHello').message)).toEqual({
      greeting: 'cuius',
    });
    expect(grpcOf(collection.items, 'Remote')).toMatchObject({
      url: 'https://api.example.com:443',
      methodType: 'server-streaming',
      auth: { type: 'none' },
      message: '{}',
    });
    expect(details(warnings)).toEqual(
      expect.arrayContaining([
        'Bruno gRPC messages after the first (message 2) were not imported; Restura saves one message per request',
        'Bruno gRPC lifecycle scripts (beforeCallStart) were not imported',
        'Bruno proto file "../../outside/hello.proto" is not in the import; use server reflection or upload the .proto',
        'Bruno WebSocket scripts were not imported',
      ])
    );
    expect(warnings).toContainEqual({
      kind: 'unsupported-auth',
      authType: 'digest',
      requestName: 'Remote',
    });
  });

  it('imports WebSocket requests natively with headers, subprotocols, auth and messages', async () => {
    const { collection, warnings } = await importDir();
    const headers = wsOf(collection.items, 'ws-test-request-with-headers');
    expect(headers).toMatchObject({
      type: 'websocket',
      url: 'ws://localhost:8081/ws',
      protocols: ['soap', 'mqtt'],
      templates: [],
    });
    expect(headers.headers.map((h) => h.key)).toEqual([
      'x-collection',
      'Authorization',
      'X-BRUNO-COLLECTION-VAR',
    ]);
    expect(JSON.parse(headers.message.body)).toEqual({ func: 'headers' });
    expect(headers.auth).toBeUndefined();

    const multi = wsOf(collection.items, 'ws-multi-msg');
    expect(multi.auth).toEqual({
      type: 'api-key',
      apiKey: { key: 'X-Key', value: 'k', in: 'header' },
    });
    expect(multi.templates.map((t) => [t.name, t.format])).toEqual([
      ['subscribe', 'json'],
      ['hello', 'text'],
    ]);
    expect(multi.message).toEqual({ body: 'hello world', format: 'text' });

    const bare = wsOf(collection.items, 'bare');
    expect(bare.message).toEqual({ body: '', format: 'text' });
    expect(warnings).toContainEqual({
      kind: 'unsupported-auth',
      authType: 'oauth1',
      requestName: 'bare',
    });
    expect(warnings.some((w) => w.kind === 'protocol-downgraded')).toBe(false);
  });

  it('a single .bru file has no directory to read a proto from', async () => {
    const { collection, warnings } = await importBrunoCollection({
      kind: 'single',
      content: sayHello,
    });
    expect(grpcOf(collection.items, 'SayHello').schema).toBeUndefined();
    expect(details(warnings)).toContainEqual(expect.stringContaining('./protos/hello.proto'));
  });

  it('still names an unknown Bruno request type it imports as HTTP', async () => {
    const { warnings } = await importBrunoCollection({
      kind: 'single',
      content:
        'meta {\n  name: Mystery\n  type: sse\n  seq: 1\n}\n\nget {\n  url: https://x.test\n}\n',
    });
    expect(warnings).toContainEqual(
      expect.objectContaining({
        kind: 'protocol-downgraded',
        protocol: 'sse',
        requestNames: ['Mystery'],
      })
    );
  });
});

describe('stream import edge cases', () => {
  const v4 = (resources: Array<Record<string, unknown>>) => ({
    _type: 'export',
    __export_format: 4,
    resources: [{ _id: 'wrk_1', _type: 'workspace', name: 'W' }, ...resources],
  });

  it('falls back to default names for an unnamed proto file, Buf module and message', () => {
    const { collection, warnings } = importInsomniaCollection(
      v4([
        { _id: 'pf_1', _type: 'proto_file', parentId: 'wrk_1', protoText: 'syntax = "proto3";' },
        {
          _id: 'greq_1',
          _type: 'grpc_request',
          name: 'G',
          parentId: 'wrk_1',
          url: 'grpc://h:1',
          protoFileId: 'pf_1',
          protoMethodName: '/S/M',
          reflectionApi: { enabled: true, url: 'https://buf.build' },
        },
        {
          _id: 'ws-req_1',
          _type: 'websocket_request',
          name: 'W',
          parentId: 'wrk_1',
          url: 'ws://h',
        },
        {
          _id: 'ws-payload_1',
          _type: 'websocket_payload',
          parentId: 'ws-req_1',
          value: 'raw',
          mode: 'text/plain',
        },
      ])
    );
    expect(grpcOf(collection.items, 'G').schema).toMatchObject({ fileName: 'insomnia.proto' });
    expect(details(warnings)).toEqual([expect.stringContaining('(no module)')]);
    expect(wsOf(collection.items, 'W').message).toEqual({ body: 'raw', format: 'text' });
  });

  it('a WebSocket with no payload resource has an empty message', () => {
    const { collection } = importInsomniaCollection(
      v4([
        {
          _id: 'ws-req_1',
          _type: 'websocket_request',
          name: 'W',
          parentId: 'wrk_1',
          url: 'ws://h',
        },
      ])
    );
    expect(wsOf(collection.items, 'W').message).toEqual({ body: '', format: 'text' });
  });

  it('a Bruno gRPC / ws file with no protocol block or names still imports', async () => {
    const result = await importBrunoCollection({
      kind: 'directory',
      entries: [
        { relativePath: 'bruno.json', content: '{"name":"B"}' },
        {
          relativePath: 'g.bru',
          content: `meta {\n  name: G\n  type: grpc\n  seq: 1\n}\n\ngrpc {\n  url: grpc://h:1\n  method: /S/M\n  methodType: not-a-kind\n}\n`,
        },
        { relativePath: 'w.bru', content: `meta {\n  name: W\n  type: ws\n  seq: 2\n}\n` },
      ],
    });
    expect(grpcOf(result.collection.items, 'G')).toMatchObject({
      url: 'http://h:1',
      service: 'S',
      method: 'M',
      methodType: 'unary',
      message: '{}',
    });
    expect(wsOf(result.collection.items, 'W')).toMatchObject({ url: '', templates: [] });
  });
});
