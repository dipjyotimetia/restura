import { describe, expect, it } from 'vitest';
import { addItem, moveItem, removeItem, updateItem, updateRoot } from '../collections/tree-edit';
import {
  countCollectionInlineSecrets,
  redactCollectionSecrets,
} from '../secrets/collection-redaction';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  CollectionRequest,
  GrpcRequest,
  HttpRequest,
  KafkaRequest,
  KeyValue,
  McpRequest,
  MqttRequest,
  Request,
  SocketIoRequest,
  SseRequest,
  WebSocketRequest,
} from '../types';
import { isConnectionPresetRequest } from '../types';
import { internalToOC } from './from-internal';
import { grpcSchemaHash } from './grpc-schema-extension';
import { parseOpenCollectionYAML, serializeOpenCollectionYAML } from './serializer';
import { ocToInternal } from './to-internal';

/**
 * Generic OpenCollection fidelity harness (#863 #866 #869).
 *
 * Every request type has:
 *  - a FIELD POLICY declared with `satisfies Record<keyof X, FieldPolicy>` —
 *    adding a field to the type without classifying it here fails type-check;
 *  - a FULLY-POPULATED fixture typed `Required<X>` — adding a field without
 *    populating it fails type-check.
 *
 * The harness then runs internal → OC → YAML → OC → internal and deep-equals
 * every `roundtrip` field, with the request placed both at the collection root
 * and inside a nested `Folder/Sub` folder (placement must survive too).
 *
 * `known-gap` is an honest escape hatch for fields the OC serializer does not
 * carry yet — it is listed, so a reviewer sees it, rather than silently lost.
 */

type FieldPolicy = 'roundtrip' | 'regenerated' | 'known-gap';

type WithOC<T> = T & { _oc?: unknown };

const kv = (key: string, value: string, extra: Partial<KeyValue> = {}): KeyValue => ({
  id: `kv-${key}`,
  key,
  value,
  enabled: true,
  ...extra,
});

// ---------------------------------------------------------------------------
// Auth fixtures (exhaustive per block)
// ---------------------------------------------------------------------------

const OAUTH1: Required<NonNullable<AuthConfig['oauth1']>> = {
  consumerKey: 'ck',
  consumerSecret: 'cs',
  accessToken: 'at',
  accessTokenSecret: 'ats',
  signatureMethod: 'HMAC-SHA256',
  realm: 'photos',
  nonce: 'fixed-nonce',
  timestamp: '1700000000',
  addParamsToBody: true,
};

const NTLM: Required<NonNullable<AuthConfig['ntlm']>> = {
  username: 'alice',
  password: 'ntlm-pw',
  domain: 'CORP',
  workstation: 'WS01',
};

const WSSE: Required<NonNullable<AuthConfig['wsse']>> = {
  username: 'bob',
  password: 'wsse-pw',
  passwordType: 'PasswordText',
};

const AUTHS: Record<'oauth1' | 'ntlm' | 'wsse', AuthConfig> = {
  oauth1: { type: 'oauth1', oauth1: OAUTH1 },
  ntlm: { type: 'ntlm', ntlm: NTLM },
  wsse: { type: 'wsse', wsse: WSSE },
};

// ---------------------------------------------------------------------------
// Per-type field policies + fixtures
// ---------------------------------------------------------------------------

const HTTP_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  method: 'roundtrip',
  url: 'roundtrip',
  headers: 'roundtrip',
  params: 'roundtrip',
  // OC `http.params` rows with `type: path`.
  pathVariables: 'roundtrip',
  body: 'roundtrip',
  auth: 'roundtrip',
  preRequestScript: 'roundtrip',
  testScript: 'roundtrip',
  // OC `runtime.actions` (`set-variable`).
  responseVariables: 'roundtrip',
  description: 'roundtrip',
  // Not yet carried by the OC serializer — out of scope for #863/#869.
  settings: 'known-gap',
  contractRef: 'known-gap',
  // Carried by the collection-level x-restura-graphql extension (#867).
  graphqlSchema: 'roundtrip',
  // Carried by the same x-restura-graphql extension entries (#889).
  graphqlSubscriptionProtocol: 'roundtrip',
} as const satisfies Record<keyof HttpRequest, FieldPolicy>;

const HTTP_FIXTURE: Required<HttpRequest> = {
  id: 'http-1',
  name: 'Create user',
  type: 'http',
  method: 'POST',
  url: 'https://api.example.test/users/:userId/:off',
  headers: [
    kv('X-Trace', 't-1', { description: 'trace id' }),
    kv('X-Off', 'v', { enabled: false }),
  ],
  params: [kv('page', '2')],
  pathVariables: [
    kv('userId', '{{uid}}', { description: 'the user' }),
    kv('off', '1', { enabled: false }),
  ],
  body: { type: 'json', raw: '{"name":"Ada"}' },
  auth: AUTHS.oauth1,
  preRequestScript: 'rs.variables.set("a", 1);',
  testScript: 'rs.test("ok", () => {});',
  responseVariables: [
    {
      id: 'rv-1',
      name: 'userId',
      expression: 'res.body.id',
      scope: 'runtime',
      enabled: true,
      description: 'the new user',
    },
    {
      id: 'rv-2',
      name: 'trace',
      expression: "res.headers['x-trace']",
      scope: 'environment',
      enabled: false,
    },
  ],
  description: 'Creates a user',
  settings: { timeout: 1000, followRedirects: true, maxRedirects: 5, verifySsl: true },
  contractRef: { operationId: 'createUser' },
  graphqlSchema: {
    sdl: 'type Query {\n  user: String\n}',
    source: 'introspection',
    fileName: 'schema.json',
    importedAt: 1700000000000,
  },
  graphqlSubscriptionProtocol: 'subscriptions-transport-ws',
};

const GRPC_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  methodType: 'roundtrip',
  url: 'roundtrip',
  service: 'roundtrip',
  method: 'roundtrip',
  metadata: 'roundtrip',
  message: 'roundtrip',
  auth: 'roundtrip',
  preRequestScript: 'roundtrip',
  testScript: 'roundtrip',
  // Carried by the collection-level x-restura-grpc extension (#871 #921).
  schema: 'roundtrip',
  timeout: 'roundtrip',
  wireProtocol: 'roundtrip',
} as const satisfies Record<keyof GrpcRequest, FieldPolicy>;

const GRPC_FIXTURE: Required<GrpcRequest> = {
  id: 'grpc-1',
  name: 'Say hello',
  type: 'grpc',
  methodType: 'server-streaming',
  url: 'grpc://localhost:50051',
  service: 'greet.v1.GreetService',
  method: 'Greet',
  metadata: [kv('x-tenant', 'acme')],
  message: '{"name":"Ada"}',
  auth: AUTHS.ntlm,
  preRequestScript: 'rs.variables.set("g", 1);',
  testScript: 'rs.test("grpc", () => {});',
  // Provenance (hash + fetchedAt, #937) round-trips with the snapshot.
  schema: {
    kind: 'proto',
    fileName: 'greet.proto',
    text: 'syntax = "proto3";\npackage greet.v1;',
    hash: grpcSchemaHash({
      kind: 'proto',
      fileName: 'greet.proto',
      text: 'syntax = "proto3";\npackage greet.v1;',
    }),
    fetchedAt: 1_760_000_000_000,
  },
  timeout: 5000,
  wireProtocol: 'grpc-web',
};

const SSE_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  url: 'roundtrip',
  headers: 'roundtrip',
  params: 'roundtrip',
  auth: 'roundtrip',
  eventFilter: 'roundtrip',
  reconnectOnResume: 'roundtrip',
  autoReconnect: 'roundtrip',
  preRequestScript: 'roundtrip',
  testScript: 'roundtrip',
} as const satisfies Record<keyof SseRequest, FieldPolicy>;

const SSE_FIXTURE: Required<SseRequest> = {
  id: 'sse-1',
  name: 'Ticker',
  type: 'sse',
  url: 'https://stream.example.test/events',
  headers: [kv('Accept', 'text/event-stream'), kv('X-Off', 'v', { enabled: false })],
  params: [kv('symbol', 'ACME', { description: 'ticker' })],
  auth: AUTHS.wsse,
  eventFilter: ['price', 'trade'],
  reconnectOnResume: false,
  autoReconnect: false,
  preRequestScript: 'rs.variables.set("s", 1);',
  testScript: 'rs.test("sse", () => {});',
};

const MCP_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  url: 'roundtrip',
  transport: 'roundtrip',
  stdio: 'roundtrip',
  roots: 'roundtrip',
  headers: 'roundtrip',
  auth: 'roundtrip',
  defaultMethod: 'roundtrip',
  defaultParams: 'roundtrip',
  preRequestScript: 'roundtrip',
  testScript: 'roundtrip',
} as const satisfies Record<keyof McpRequest, FieldPolicy>;

const MCP_FIXTURE: Required<McpRequest> = {
  id: 'mcp-1',
  name: 'Call echo',
  type: 'mcp',
  url: 'https://mcp.example.test/mcp',
  transport: 'http-sse',
  stdio: {
    command: 'npx',
    args: ['-y', '@scope/mcp-server', '--root', '/srv/data dir'],
    cwd: '/srv',
    env: [
      kv('LOG_LEVEL', 'debug'),
      kv('OFF', 'x', { enabled: false, description: 'disabled' }),
      { ...kv('API_TOKEN', ''), secretRef: { kind: 'handle', id: 'h-1', label: 'token' } },
    ],
  },
  roots: [{ uri: 'file:///srv/data', name: 'data' }, { uri: 'file:///srv/logs' }],
  headers: [kv('X-Client', 'restura')],
  auth: AUTHS.oauth1,
  defaultMethod: 'tools/call',
  defaultParams: '{"name":"echo","arguments":{"text":"hi"}}',
  preRequestScript: 'rs.variables.set("m", 1);',
  testScript: 'rs.test("mcp", () => {});',
};

// Kafka / MQTT connection presets (#984). Nested optionals are populated too so
// the deep-equal covers every carried connection/operation field. No field is
// a secret: credentials live in the desktop secure store, never on the preset.
const KAFKA_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  description: 'roundtrip',
  connection: 'roundtrip',
  produce: 'roundtrip',
  consume: 'roundtrip',
  messageAssertion: 'roundtrip',
} as const satisfies Record<keyof KafkaRequest, FieldPolicy>;

const KAFKA_FIXTURE: Required<KafkaRequest> = {
  id: 'kafka-1',
  name: 'Orders topic',
  type: 'kafka',
  description: 'Produce to the orders topic',
  connection: {
    bootstrapBrokers: ['{{kafkaHost}}:9092', 'broker-2:9093'],
    clientId: 'restura-orders',
    securityProtocol: 'SASL_SSL',
    sasl: { mechanism: 'SCRAM-SHA-512', username: '{{kafkaUser}}' },
    tls: {
      caPath: '/certs/ca.pem',
      certPath: '/certs/c.pem',
      keyPath: '/certs/k.pem',
      rejectUnauthorized: false,
    },
    registry: { url: 'https://registry.example.test', username: 'reg' },
    acks: -1,
    compression: 'zstd',
    idempotent: true,
    transactionalId: 'tx-1',
  },
  produce: {
    topic: 'orders.{{env}}',
    key: 'order-{{$randomInt}}',
    keyEncoding: 'utf8',
    value: '{"id":"{{orderId}}"}',
    valueEncoding: 'json',
    headers: [kv('trace', '{{traceId}}'), kv('X-Off', 'v', { enabled: false, description: 'off' })],
    partition: 3,
  },
  consume: { groupId: 'restura-orders', topics: ['orders.{{env}}', 'dlq'], mode: 'earliest' },
  messageAssertion: { enabled: true, script: 'rs.test("has id", () => {});' },
};

const MQTT_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  description: 'roundtrip',
  connection: 'roundtrip',
  publish: 'roundtrip',
  subscribe: 'roundtrip',
  templates: 'roundtrip',
  messageAssertion: 'roundtrip',
} as const satisfies Record<keyof MqttRequest, FieldPolicy>;

const MQTT_FIXTURE: Required<MqttRequest> = {
  id: 'mqtt-1',
  name: 'Device telemetry',
  type: 'mqtt',
  description: 'Telemetry broker',
  connection: {
    brokerUrl: 'mqtts://{{mqttHost}}:8883',
    protocolVersion: 4,
    clientId: 'restura-dev',
    keepalive: 30,
    cleanStart: false,
    connectTimeout: 10_000,
    autoReconnect: false,
    username: 'device',
    tls: { caPath: '/certs/ca.pem', rejectUnauthorized: true },
    lwt: { topic: 'devices/gone', payload: 'bye', qos: 1, retain: true },
    sessionExpiryInterval: 120,
  },
  publish: { topic: 'devices/{{id}}/cmd', payload: '{"on":true}', qos: 2, retain: true },
  subscribe: { topicFilter: 'devices/+/telemetry', qos: 1 },
  templates: [
    {
      name: 'Reboot',
      topic: 'devices/{{id}}/cmd',
      payload: 'reboot',
      qos: 1,
      retain: false,
      contentType: 'text/plain',
      responseTopic: 'devices/{{id}}/ack',
      userProperties: { source: 'restura' },
    },
  ],
  messageAssertion: { enabled: true, script: 'rs.test("topic", () => {});' },
};

// WebSocket / Socket.IO connections (#1209). WebSocket is a native OC item
// (+ `x-restura-websocket` for Restura-only fields); Socket.IO rides in the
// `x-restura-socketio` root list like Kafka / MQTT.
const WEBSOCKET_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  description: 'roundtrip',
  url: 'roundtrip',
  protocols: 'roundtrip',
  headers: 'roundtrip',
  message: 'roundtrip',
  templates: 'roundtrip',
  options: 'roundtrip',
  frameAssertion: 'roundtrip',
  auth: 'roundtrip',
} as const satisfies Record<keyof WebSocketRequest, FieldPolicy>;

const WEBSOCKET_FIXTURE: Required<WebSocketRequest> = {
  id: 'ws-1',
  name: 'Echo socket',
  type: 'websocket',
  description: 'Echo server',
  url: 'wss://{{wsHost}}/echo?room=1',
  protocols: ['graphql-ws', 'json'],
  headers: [kv('X-Trace', '{{traceId}}'), kv('X-Off', 'v', { enabled: false, description: 'off' })],
  message: { body: '{"hello":"{{name}}"}', format: 'json' },
  templates: [
    { name: 'Ping', body: 'ping', format: 'text' },
    { name: 'Bytes', body: 'de ad be ef', format: 'hex' },
  ],
  options: {
    autoReconnect: false,
    maxReconnectAttempts: 3,
    reconnectDelay: 2500,
    heartbeatInterval: 30_000,
    heartbeatMessage: 'hb',
    perMessageDeflate: false,
  },
  frameAssertion: { enabled: true, script: 'rs.test("ok", () => {});' },
  auth: { type: 'api-key', apiKey: { key: 'X-Api-Key', value: '{{wsKey}}', in: 'header' } },
};

const SOCKETIO_FIELDS = {
  id: 'regenerated',
  name: 'roundtrip',
  type: 'roundtrip',
  description: 'roundtrip',
  url: 'roundtrip',
  namespace: 'roundtrip',
  path: 'roundtrip',
  handshakeAuth: 'roundtrip',
  handshakeAuthMode: 'roundtrip',
  handshakeAuthJson: 'roundtrip',
  query: 'roundtrip',
  headers: 'roundtrip',
  transports: 'roundtrip',
  subscribedEvents: 'roundtrip',
  emit: 'roundtrip',
  templates: 'roundtrip',
  options: 'roundtrip',
  messageAssertion: 'roundtrip',
} as const satisfies Record<keyof SocketIoRequest, FieldPolicy>;

const SOCKETIO_FIXTURE: Required<SocketIoRequest> = {
  id: 'sio-1',
  name: 'Chat',
  type: 'socketio',
  description: 'Chat server',
  url: 'https://{{chatHost}}',
  namespace: '/chat',
  path: '/io',
  handshakeAuth: [kv('room', '{{room}}')],
  handshakeAuthMode: 'json',
  handshakeAuthJson: '{"token":"{{token}}","user":{"id":{{uid}},"admin":true}}',
  query: [kv('v', '2'), kv('debug', '1', { enabled: false })],
  headers: [kv('X-Client', 'restura')],
  transports: ['websocket'],
  subscribedEvents: ['message', 'typing'],
  emit: { eventName: 'message', args: '["hi", {"to":"{{user}}"}]', ack: true },
  templates: [{ name: 'Join', eventName: 'join', args: '"{{room}}"', ack: false }],
  options: {
    autoReconnect: true,
    reconnectionAttempts: 9,
    reconnectionDelay: 750,
    reconnectionDelayMax: 9000,
    randomizationFactor: 0.25,
    timeout: 5000,
    forceNew: true,
    volatile: true,
    compress: false,
    ackTimeoutMs: 2500,
  },
  messageAssertion: { enabled: false, script: 'rs.test("event", () => {});' },
};

interface Case {
  label: string;
  fixture: CollectionRequest;
  policy: Record<string, FieldPolicy>;
}

const CASES: Case[] = [
  { label: 'http', fixture: HTTP_FIXTURE, policy: HTTP_FIELDS },
  { label: 'grpc', fixture: GRPC_FIXTURE, policy: GRPC_FIELDS },
  { label: 'sse', fixture: SSE_FIXTURE, policy: SSE_FIELDS },
  { label: 'mcp', fixture: MCP_FIXTURE, policy: MCP_FIELDS },
  { label: 'kafka', fixture: KAFKA_FIXTURE, policy: KAFKA_FIELDS },
  { label: 'mqtt', fixture: MQTT_FIXTURE, policy: MQTT_FIELDS },
  { label: 'websocket', fixture: WEBSOCKET_FIXTURE, policy: WEBSOCKET_FIELDS },
  { label: 'socketio', fixture: SOCKETIO_FIXTURE, policy: SOCKETIO_FIELDS },
];

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/** Deep-strip `id` keys — ids are regenerated on import by design. */
function stripIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripIds);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'id') continue;
      out[k] = stripIds(v);
    }
    return out;
  }
  return value;
}

function pickRoundtrip(
  r: CollectionRequest,
  policy: Record<string, FieldPolicy>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, p] of Object.entries(policy)) {
    if (p !== 'roundtrip') continue;
    out[field] = (r as unknown as Record<string, unknown>)[field];
  }
  return stripIds(out) as Record<string, unknown>;
}

const reqItem = (r: CollectionRequest, idSuffix: string): CollectionItem => ({
  id: `item-${r.id}-${idSuffix}`,
  name: r.name,
  type: 'request',
  request: { ...r, id: `${r.id}-${idSuffix}` },
});

/** Export → YAML → parse → import. Mirrors the real export/import + Save-to-Files path. */
function roundTrip(c: WithOC<Collection>): WithOC<Collection> {
  const yaml = serializeOpenCollectionYAML(internalToOC(c));
  return ocToInternal(parseOpenCollectionYAML(yaml));
}

function findFolder(items: CollectionItem[], name: string): CollectionItem {
  const f = items.find((i) => i.type === 'folder' && i.name === name);
  if (!f) throw new Error(`folder ${name} not found in [${items.map((i) => i.name).join(', ')}]`);
  return f;
}

function findAnyRequest(items: CollectionItem[] | undefined, name: string): CollectionRequest {
  const it = (items ?? []).find((i) => i.type === 'request' && i.name === name);
  if (!it?.request) {
    throw new Error(
      `request ${name} not found in [${(items ?? []).map((i) => i.name).join(', ')}]`
    );
  }
  return it.request;
}

function findRequest(items: CollectionItem[] | undefined, name: string): Request {
  const it = (items ?? []).find((i) => i.type === 'request' && i.name === name);
  if (!it?.request || isConnectionPresetRequest(it.request)) {
    throw new Error(
      `request ${name} not found in [${(items ?? []).map((i) => i.name).join(', ')}]`
    );
  }
  return it.request;
}

describe('OpenCollection fidelity harness', () => {
  describe.each(CASES)('$label', ({ fixture, policy }) => {
    const collection: Collection = {
      id: 'c',
      name: 'Fidelity',
      items: [
        reqItem(fixture, 'root'),
        {
          id: 'f',
          name: 'Folder',
          type: 'folder',
          items: [
            {
              id: 'sub',
              name: 'Sub',
              type: 'folder',
              items: [reqItem(fixture, 'nested')],
            },
          ],
        },
      ],
    };

    it('every roundtrip field survives export → import at the root', () => {
      const back = roundTrip(collection);
      const r = findAnyRequest(back.items, fixture.name);
      expect(pickRoundtrip(r, policy)).toEqual(pickRoundtrip(fixture, policy));
    });

    it('stays inside Folder/Sub with every roundtrip field intact (#866)', () => {
      const back = roundTrip(collection);
      // Exactly one root copy — the nested one was not hoisted.
      expect(back.items.filter((i) => i.type === 'request')).toHaveLength(1);
      const sub = findFolder(findFolder(back.items, 'Folder').items ?? [], 'Sub');
      const r = findAnyRequest(sub.items, fixture.name);
      expect(pickRoundtrip(r, policy)).toEqual(pickRoundtrip(fixture, policy));
    });

    it('is stable across a second round trip (export of an import)', () => {
      const once = roundTrip(collection);
      const twice = roundTrip(once);
      expect(stripIds(twice.items)).toEqual(stripIds(once.items));
    });
  });
});

describe('GraphQL HTTP method round-trip (#885)', () => {
  const gql = (method: HttpRequest['method']): HttpRequest => ({
    id: `gql-${method}`,
    name: `Q ${method}`,
    type: 'http',
    method,
    url: 'https://api.example.test/graphql',
    headers: [],
    params: [],
    body: { type: 'graphql', raw: 'query Q { me { id } }', graphqlVariables: '{}' },
    auth: { type: 'none' },
  });

  it('keeps GET on a GraphQL item and emits it as the spec graphql.method', () => {
    const collection: Collection = { id: 'c', name: 'G', items: [reqItem(gql('GET'), 'g')] };
    const oc = internalToOC(collection) as { items: Array<{ graphql: Record<string, unknown> }> };
    expect(oc.items[0]?.graphql.method).toBe('GET');
    const back = roundTrip(collection);
    expect((findRequest(back.items, 'Q GET') as HttpRequest).method).toBe('GET');
  });

  it('leaves POST implicit and imports a missing or unknown method as POST', () => {
    const collection: Collection = {
      id: 'c',
      name: 'G',
      items: [reqItem(gql('POST'), 'p'), reqItem({ ...gql('PUT'), name: 'Q PUT' }, 'u')],
    };
    const oc = internalToOC(collection) as { items: Array<{ graphql: Record<string, unknown> }> };
    expect(oc.items[0]?.graphql).not.toHaveProperty('method');
    const back = roundTrip(collection);
    expect((findRequest(back.items, 'Q POST') as HttpRequest).method).toBe('POST');
    expect((findRequest(back.items, 'Q PUT') as HttpRequest).method).toBe('POST');
  });
});

describe('OAuth1 / NTLM / WSSE auth round-trip (#869)', () => {
  const bare = (auth: AuthConfig): Request[] => [
    { ...HTTP_FIXTURE, auth },
    { ...GRPC_FIXTURE, auth },
    { ...SSE_FIXTURE, auth },
    { ...MCP_FIXTURE, auth },
  ];

  describe.each(Object.entries(AUTHS))('%s', (_type, auth) => {
    it('round-trips on HTTP, gRPC, SSE and MCP requests', () => {
      const collection: Collection = {
        id: 'c',
        name: 'Auth',
        items: bare(auth).map((r) => reqItem(r, 'a')),
      };
      const back = roundTrip(collection);
      for (const r of bare(auth)) {
        expect(findRequest(back.items, r.name).auth).toEqual(auth);
      }
    });

    it('round-trips at folder and collection level', () => {
      const collection: Collection = {
        id: 'c',
        name: 'Auth',
        auth,
        items: [{ id: 'f', name: 'Secure', type: 'folder', auth, items: [] }],
      };
      const back = roundTrip(collection);
      expect(back.auth).toEqual(auth);
      expect(findFolder(back.items, 'Secure').auth).toEqual(auth);
    });
  });

  it('emits spec field names for the OC auth blocks', () => {
    const oc = internalToOC({
      id: 'c',
      name: 'Auth',
      auth: AUTHS.oauth1,
      items: [],
    });
    expect((oc.request as { auth: unknown }).auth).toMatchObject({
      type: 'oauth1',
      consumerKey: 'ck',
      consumerSecret: 'cs',
      accessToken: 'at',
      accessTokenSecret: 'ats',
      signatureMethod: 'HMAC-SHA256',
      realm: 'photos',
    });
  });

  it('redacts oauth1/ntlm/wsse secrets by default and keeps non-secret fields', () => {
    const collection: Collection = {
      id: 'c',
      name: 'Auth',
      auth: AUTHS.ntlm,
      items: [
        { id: 'f', name: 'F', type: 'folder', auth: AUTHS.wsse, items: [] },
        reqItem({ ...HTTP_FIXTURE, auth: AUTHS.oauth1 }, 'r'),
      ],
    };
    expect(countCollectionInlineSecrets(collection)).toBe(5);
    const yaml = serializeOpenCollectionYAML(internalToOC(redactCollectionSecrets(collection)));
    for (const secret of ['cs', 'at', 'ats', 'ntlm-pw', 'wsse-pw']) {
      expect(yaml).not.toContain(`"${secret}"`);
    }
    const back = ocToInternal(parseOpenCollectionYAML(yaml));
    expect(back.auth?.ntlm).toMatchObject({ username: 'alice', domain: 'CORP', password: '' });
    expect(findFolder(back.items, 'F').auth?.wsse).toMatchObject({ username: 'bob', password: '' });
    expect(findRequest(back.items, HTTP_FIXTURE.name).auth.oauth1).toMatchObject({
      consumerKey: 'ck',
      consumerSecret: '',
      accessTokenSecret: '',
    });
  });

  it('exports SecretRef handles value-less, never as plaintext', () => {
    const auth: AuthConfig = {
      type: 'oauth1',
      oauth1: {
        consumerKey: 'ck',
        consumerSecret: { kind: 'handle', id: 'h-1', label: 'consumer' },
        accessTokenSecret: { kind: 'handle', id: 'h-2' },
      },
    };
    const collection: Collection = {
      id: 'c',
      name: 'Auth',
      items: [reqItem({ ...SSE_FIXTURE, auth }, 'h')],
    };
    expect(countCollectionInlineSecrets(collection)).toBe(0);
    const oc = internalToOC(redactCollectionSecrets(collection));
    const entry = (oc.extensions?.['x-restura-sse'] as Array<{ sse: { auth: unknown } }>)[0];
    expect(entry?.sse.auth).toMatchObject({
      type: 'oauth1',
      consumerSecret: '{{handle:consumer}}',
      accessTokenSecret: '{{handle:h-2}}',
    });
  });

  it('imported OAuth1 secrets are counted once (typed model), not double-counted via _oc', () => {
    const imported = ocToInternal(
      parseOpenCollectionYAML(`opencollection: 1.0.0
info:
  name: Imp
request:
  auth:
    type: oauth1
    consumerKey: ck
    consumerSecret: secret-1
    accessTokenSecret: secret-2
items: []
`)
    );
    expect(imported.auth?.type).toBe('oauth1');
    expect(countCollectionInlineSecrets(imported)).toBe(2);
  });
});

describe('SSE/MCP extension entries — backward compatibility', () => {
  it('imports legacy root-level entries with no folder path at the root', () => {
    const back = ocToInternal(
      parseOpenCollectionYAML(`opencollection: 1.0.0
info:
  name: Legacy
items:
  - info:
      name: Folder
    items: []
extensions:
  x-restura-sse:
    - info:
        type: sse
        name: Old SSE
      sse:
        url: https://old.example.test/sse
  x-restura-mcp:
    - info:
        type: mcp
        name: Old MCP
      mcp:
        url: https://old.example.test/mcp
        transport: streamable-http
`)
    );
    expect(back.items.map((i) => i.name)).toEqual(['Folder', 'Old SSE', 'Old MCP']);
    expect(findRequest(back.items, 'Old SSE')).toMatchObject({ params: [], headers: [] });
  });

  it('falls back to the root when an entry references a folder that does not exist', () => {
    const back = ocToInternal(
      parseOpenCollectionYAML(`opencollection: 1.0.0
info:
  name: Dangling
items: []
extensions:
  x-restura-sse:
    - info:
        type: sse
        name: Orphan
      folderPath: ["Missing"]
      sse:
        url: https://x.example.test/sse
`)
    );
    expect(findRequest(back.items, 'Orphan').type).toBe('sse');
  });

  it('an unchanged import re-exports byte-identically with nested SSE/MCP', () => {
    const collection: Collection = {
      id: 'c',
      name: 'Stable',
      items: [
        {
          id: 'f',
          name: 'Folder',
          type: 'folder',
          items: [
            reqItem(SSE_FIXTURE, 'n'),
            reqItem(MCP_FIXTURE, 'n'),
            reqItem(KAFKA_FIXTURE, 'n'),
            reqItem(MQTT_FIXTURE, 'n'),
          ],
        },
      ],
    };
    const yaml1 = serializeOpenCollectionYAML(internalToOC(collection));
    const imported = ocToInternal(parseOpenCollectionYAML(yaml1));
    const yaml2 = serializeOpenCollectionYAML(internalToOC(imported));
    expect(yaml2).toBe(yaml1);
  });
});

describe('HTTP extension methods round-trip (#857)', () => {
  const withMethod = (method: string): Collection => ({
    id: 'c',
    name: 'Methods',
    items: [reqItem({ ...HTTP_FIXTURE, method }, 'root')],
  });

  it.each(['PROPFIND', 'QUERY', 'PURGE', 'customVerb'])(
    'preserves %s verbatim through export → YAML → import',
    (method) => {
      const r = findRequest(roundTrip(withMethod(method)).items, HTTP_FIXTURE.name);
      expect((r as HttpRequest).method).toBe(method);
    }
  );

  it('normalises a lower-case known method to upper case on import', () => {
    const r = findRequest(roundTrip(withMethod('post')).items, HTTP_FIXTURE.name);
    expect((r as HttpRequest).method).toBe('POST');
  });
});

describe('folder metadata survives edits on and below the folder (B1)', () => {
  const FOLDER_YAML = `
opencollection: "1.0.0"
info:
  name: C
items:
  - info:
      name: F
      description: Outer folder
    docs: Long outer docs
    request:
      headers:
        - name: X-Tenant
          value: acme
      settings:
        timeout: 5000
    items:
      - info:
          name: G
          description: Inner folder
        docs: Long inner docs
        request:
          headers:
            - name: X-Inner
              value: "1"
        items:
          - info:
              type: http
              name: R
            http:
              method: GET
              url: "http://x"
          - info:
              type: http
              name: S
            http:
              method: GET
              url: "http://s"
  - info:
      name: H
      description: Target folder
    docs: Target docs
    items: []
`;

  type OcNode = {
    info: { name: string; description?: unknown };
    docs?: unknown;
    request?: { headers?: unknown; settings?: unknown };
    items?: OcNode[];
    http?: { url?: string };
  };

  const load = () => ocToInternal(parseOpenCollectionYAML(FOLDER_YAML));
  const exportNodes = (c: WithOC<Collection>): OcNode[] =>
    parseOpenCollectionYAML(serializeOpenCollectionYAML(internalToOC(c))).items as OcNode[];
  const node = (nodes: OcNode[] | undefined, name: string): OcNode => {
    const n = (nodes ?? []).find((i) => i.info.name === name);
    if (!n) throw new Error(`node ${name} not found`);
    return n;
  };
  const idOf = (c: Collection, ...path: string[]): string => {
    let items: CollectionItem[] | undefined = c.items;
    let found: CollectionItem | undefined;
    for (const name of path) {
      found = (items ?? []).find((i) => i.name === name);
      items = found?.items;
    }
    if (!found) throw new Error(`item ${path.join('/')} not found`);
    return found.id;
  };
  const expectFolderMetadata = (nodes: OcNode[]) => {
    const f = node(nodes, 'F');
    expect(f.info.description).toBe('Outer folder');
    expect(f.docs).toBe('Long outer docs');
    expect(f.request?.headers).toEqual([{ name: 'X-Tenant', value: 'acme' }]);
    expect(f.request?.settings).toEqual({ timeout: 5000 });
    const g = node(f.items, 'G');
    expect(g.info.description).toBe('Inner folder');
    expect(g.docs).toBe('Long inner docs');
    expect(g.request?.headers).toEqual([{ name: 'X-Inner', value: '1' }]);
  };

  it('editing a nested request keeps every ancestor folder description, docs and defaults', () => {
    const c = load();
    const r = c.items[0]?.items?.[0]?.items?.[0];
    if (!r?.request) throw new Error('fixture');
    const edited = updateItem(c, r.id, { request: { ...r.request, url: 'http://y' } as never });
    const nodes = exportNodes(edited);
    expectFolderMetadata(nodes);
    expect(node(node(node(nodes, 'F').items, 'G').items, 'R').http?.url).toBe('http://y');
  });

  it('renaming a folder keeps its description, docs and defaults', () => {
    const c = load();
    const edited = updateItem(c, idOf(c, 'F', 'G'), { name: 'G2' });
    const f = node(exportNodes(edited), 'F');
    expect(f.docs).toBe('Long outer docs');
    const g = node(f.items, 'G2');
    expect(g.info.description).toBe('Inner folder');
    expect(g.docs).toBe('Long inner docs');
    expect(g.request?.headers).toEqual([{ name: 'X-Inner', value: '1' }]);
  });

  it('add / remove / move keep source and target folder metadata and never re-emit stale children', () => {
    const c = load();
    const removed = removeItem(c, idOf(c, 'F', 'G', 'S'));
    const afterRemove = exportNodes(removed);
    expectFolderMetadata(afterRemove);
    expect(node(node(afterRemove, 'F').items, 'G').items?.map((i) => i.info.name)).toEqual(['R']);

    const moved = moveItem(removed, idOf(removed, 'F', 'G', 'R'), { parentId: idOf(c, 'H') });
    const afterMove = exportNodes(moved);
    expectFolderMetadata(afterMove);
    expect(node(node(afterMove, 'F').items, 'G').items ?? []).toEqual([]);
    const h = node(afterMove, 'H');
    expect(h.info.description).toBe('Target folder');
    expect(h.docs).toBe('Target docs');
    expect(h.items?.map((i) => i.info.name)).toEqual(['R']);

    const added = addItem(
      c,
      reqItem({ ...HTTP_FIXTURE, auth: { type: 'none' } }, 'added'),
      idOf(c, 'F', 'G')
    );
    const afterAdd = exportNodes(added);
    expectFolderMetadata(afterAdd);
    expect(node(node(afterAdd, 'F').items, 'G').items?.map((i) => i.info.name)).toEqual([
      'R',
      'S',
      HTTP_FIXTURE.name,
    ]);
  });

  it('a stale folder survives a full export -> import -> edit -> export cycle', () => {
    const c = load();
    const r = c.items[0]?.items?.[0]?.items?.[0];
    if (!r?.request) throw new Error('fixture');
    const once = roundTrip(updateItem(c, r.id, { name: 'R renamed' }));
    expectFolderMetadata(exportNodes(once));
  });
});

describe('request fields the exporter used to drop (B2, B3)', () => {
  it('exports the description of a GraphQL-body request (B2)', () => {
    const gql: HttpRequest = {
      ...HTTP_FIXTURE,
      auth: { type: 'none' },
      description: 'Fetches the viewer',
      body: { type: 'graphql', raw: 'query Q { me { id } }', graphqlVariables: '{}' },
    };
    const back = findRequest(
      roundTrip({ id: 'c', name: 'G', items: [reqItem(gql, 'root')] }).items,
      gql.name
    ) as HttpRequest;
    expect(back.body.type).toBe('graphql');
    expect(back.description).toBe('Fetches the viewer');
  });

  it.each<[string, HttpRequest['body']]>([
    ['protobuf', { type: 'protobuf', raw: 'name: "Ada"' }],
    [
      'multipart-mixed',
      {
        type: 'multipart-mixed',
        multipartParts: [
          { id: 'p1', contentType: 'application/json', content: '{"a":1}' },
          {
            id: 'p2',
            contentType: 'text/plain',
            content: 'hello',
            headers: { 'Content-ID': '<part2>' },
          },
        ],
      },
    ],
  ])('round-trips a %s body (B3)', (_label, body) => {
    const r: HttpRequest = { ...HTTP_FIXTURE, auth: { type: 'none' }, body: structuredClone(body) };
    const back = findRequest(
      roundTrip({ id: 'c', name: 'B', items: [reqItem(r, 'root')] }).items,
      r.name
    ) as HttpRequest;
    expect(back.body).toEqual(body);
  });
});

describe('root byte-stability with private variables (P1)', () => {
  it('adding a private variable keeps an unchanged import byte-identical', () => {
    const yaml = serializeOpenCollectionYAML(
      parseOpenCollectionYAML(`
opencollection: "1.0.0"
info:
  name: P
docs: Root docs only
config:
  environments:
    - name: default
      variables:
        - name: base
          value: "https://api.example.test"
items: []
`)
    );
    const imported = ocToInternal(parseOpenCollectionYAML(yaml));
    const withPrivate = updateRoot(imported, {
      variables: [...(imported.variables ?? []), { ...kv('localToken', 'abc'), private: true }],
    });
    expect(serializeOpenCollectionYAML(internalToOC(withPrivate))).toBe(yaml);
  });
});
