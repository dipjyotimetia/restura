import { internalToOC } from '@shared/opencollection/from-internal';
import { loadCollectionFromFile } from '@shared/opencollection/node/fs-reader';
import {
  authToInternal,
  getAndResetUnrecognizedScripts,
  ocToInternal,
  ocVariableToKeyValue,
} from '@shared/opencollection/to-internal';
import { describe, expect, it } from 'vitest';

describe('request description round-trip', () => {
  it('preserves an HTTP request description through export → import', () => {
    const internal = {
      id: 'c',
      name: 'C',
      items: [
        {
          id: 'r',
          name: 'R',
          type: 'request',
          request: {
            id: 'r',
            name: 'R',
            type: 'http',
            method: 'GET',
            url: 'https://api.example/y',
            headers: [],
            params: [],
            body: { type: 'none' },
            auth: { type: 'none' },
            description: 'AI-enriched docs survive the round-trip.',
          },
        },
      ],
    } as never;
    const back = ocToInternal(internalToOC(internal));
    // biome-ignore lint/suspicious/noExplicitAny: discriminated union test access
    expect((back.items[0]?.request as any).description).toBe(
      'AI-enriched docs survive the round-trip.'
    );
  });
});

describe('ocToInternal', () => {
  it('maps a single HTTP request', async () => {
    const oc = await loadCollectionFromFile('tests/fixtures/opencollection/simple-http.yaml');
    const collection = ocToInternal(oc);
    expect(collection.name).toBe('Simple HTTP Demo');
    expect(collection.items.length).toBe(1);
    const item = collection.items[0]!;
    expect(item.type).toBe('request');
    expect(item.request?.type).toBe('http');
    // biome-ignore lint/suspicious/noExplicitAny: TODO(maintainability): narrow this discriminated-union access to HttpRequest
    expect((item.request as any).method).toBe('GET');
  });

  it('maps multi-protocol fixture: http, graphql (as http), grpc, websocket, socket.io and SSE via extensions', async () => {
    const oc = await loadCollectionFromFile('tests/fixtures/opencollection/multi-protocol.yaml');
    const collection = ocToInternal(oc);
    const types = collection.items.map((i) => i.request?.type ?? `folder:${i.name}`);
    // Expect the HTTP item, the GraphQL-as-HTTP item, the gRPC, the WebSocket-as-folder, and the SSE-from-extensions
    expect(types).toContain('http');
    expect(types).toContain('grpc');
    expect(types).toContain('sse'); // from extensions['x-restura-sse']
    // GraphQL was mapped to HttpRequest, so 2 'http' entries are valid
    const httpCount = types.filter((t) => t === 'http').length;
    expect(httpCount).toBeGreaterThanOrEqual(2);
    // WebSocket / Socket.IO are native connection items since #1209.
    const ws = collection.items.find((i) => i.name === 'Stock Ticker');
    expect(ws?.request).toMatchObject({ type: 'websocket', url: 'ws://{{API_HOST}}/stream' });
    // The legacy `{ key: value }` map shape of x-restura-socketio still imports.
    const sio = collection.items.find((i) => i.name === 'Chat Room');
    expect(sio?.request).toMatchObject({ type: 'socketio', namespace: '/chat' });
    const r = sio?.request as { handshakeAuth: { key: string; value: string }[] };
    expect(r.handshakeAuth.map((a) => [a.key, a.value])).toEqual([['token', 'demo-token']]);
  });

  it('preserves OpenCollection passthrough on each item via _oc bag', async () => {
    const oc = await loadCollectionFromFile('tests/fixtures/opencollection/simple-http.yaml');
    const collection = ocToInternal(oc);
    // biome-ignore lint/suspicious/noExplicitAny: TODO(maintainability): narrow this _oc passthrough access (untyped extension bag)
    expect((collection.items[0] as any)._oc).toBeDefined();
    // biome-ignore lint/suspicious/noExplicitAny: TODO(maintainability): narrow this _oc passthrough access (untyped extension bag)
    expect((collection as any)._oc).toBeDefined();
  });

  it('extracts root variables from first environment', async () => {
    const oc = await loadCollectionFromFile('tests/fixtures/opencollection/multi-protocol.yaml');
    const collection = ocToInternal(oc);
    expect(collection.variables?.length).toBe(1);
    expect(collection.variables?.[0]?.key).toBe('API_HOST');
  });
});

/** Hand-written and generated documents leave out most keys. */
describe('sparse OpenCollection documents', () => {
  const load = (items: unknown[], extra: object = {}) =>
    ocToInternal({
      opencollection: '1.0.0',
      info: { name: 'Sparse' },
      items,
      ...extra,
    } as unknown as Parameters<typeof ocToInternal>[0]);

  it('loads a document without items, and skips entries that are not items', () => {
    expect(load(undefined as never).items).toEqual([]);
    expect(load([null, 'x', 7]).items).toEqual([]);
  });

  it.each([
    [{ items: [] }, 'folder', 'Folder', undefined],
    [{ info: { type: 'folder' } }, 'folder', 'Folder', undefined],
    [
      { info: { type: 'http' } },
      'request',
      'Unnamed',
      { type: 'http', name: 'HTTP', method: 'GET', url: '', params: [], body: { type: 'none' } },
    ],
    [
      { info: { type: 'graphql' } },
      'request',
      'Unnamed',
      { type: 'http', name: 'GraphQL', url: '', body: { type: 'graphql', raw: '' } },
    ],
    [
      { info: { type: 'grpc' } },
      'request',
      'Unnamed',
      { type: 'grpc', name: 'gRPC', url: '', service: '', method: '', message: '""' },
    ],
    [{}, 'folder', 'Unnamed (Unknown type: undefined)', undefined],
    [{ info: { type: 'soap', name: 'S' } }, 'folder', 'S (Unknown type: soap)', undefined],
  ])('fills in what %j leaves out', (item, type, name, request) => {
    const [loaded] = load([item]).items;
    expect(loaded).toMatchObject({ type, name, ...(request && { request }) });
  });

  it('keeps folder scripts of both phases', () => {
    const scripts = [
      { type: 'before-request', code: 'before()' },
      { type: 'tests', code: 'after()' },
    ];
    const [folder] = load([{ info: { type: 'folder', name: 'F' }, request: { scripts } }]).items;
    expect(folder).toMatchObject({ preRequestScript: 'before()', testScript: 'after()' });
  });

  it.each([
    ['text', 'text'],
    [{ content: 'rich', type: 'text/markdown' }, 'rich'],
    ['', undefined],
    [{ content: '' }, undefined],
    [{ type: 'text/markdown' }, undefined],
    [null, undefined],
  ])('reads the description %j', (description, expected) => {
    const [item] = load([{ info: { type: 'http', name: 'R', description } }]).items;
    expect((item?.request as { description?: string }).description).toBe(expected);
  });

  it.each([
    ['serverStreaming', 'server-streaming'],
    ['server-streaming', 'server-streaming'],
    ['clientStreaming', 'client-streaming'],
    ['client-streaming', 'client-streaming'],
    ['bidirectional', 'bidirectional-streaming'],
    ['bidi-streaming', 'bidirectional-streaming'],
    ['unary', 'unary'],
    ['other', 'unary'],
  ])('reads the gRPC method type %s', (methodType, expected) => {
    const [item] = load([{ info: { type: 'grpc' }, grpc: { methodType } }]).items;
    expect(item?.request).toMatchObject({ methodType: expected });
  });

  it('splits a gRPC method path, keeps an object message, and counts actions it cannot run', () => {
    const [item] = load([
      {
        info: { type: 'grpc', name: 'Get' },
        grpc: { method: '/acme.Users/Get', message: { id: 1 } },
        runtime: { actions: [{ type: 'launch-rocket' }] },
      },
    ]).items;
    expect(item?.request).toMatchObject({
      service: 'acme.Users',
      method: 'Get',
      message: '{"id":1}',
    });
    expect(getAndResetUnrecognizedScripts()).toEqual([{ type: 'action', requestName: 'Get' }]);
  });

  it.each([
    [{ raw: {} }, { type: 'text', raw: '' }],
    [{ raw: { format: 'yaml', value: 'a: 1' } }, { type: 'text', raw: 'a: 1' }],
    [{ graphql: { query: '{ a }' } }, { type: 'graphql', raw: '{"query":"{ a }"}' }],
  ])('reads the body %j', (body, expected) => {
    const [item] = load([{ info: { type: 'http' }, http: { body } }]).items;
    expect((item?.request as { body: unknown }).body).toEqual(expected);
  });

  it.each([
    [{ type: 'basic' }, { type: 'basic', basic: { username: '', password: '' } }],
    [{ type: 'bearer' }, { type: 'bearer', bearer: { token: '' } }],
    [{ type: 'apikey' }, { type: 'api-key', apiKey: { key: '', value: '', in: 'header' } }],
    [
      { type: 'awsv4' },
      {
        type: 'aws-signature',
        awsSignature: { accessKey: '', secretKey: '', region: '', service: '' },
      },
    ],
    [{ type: 'digest' }, { type: 'digest', digest: { username: '', password: '' } }],
    [{ type: 'oauth2' }, { type: 'oauth2', oauth2: { accessToken: '' } }],
    [
      {
        type: 'oauth2',
        accessToken: 'at',
        tokenType: 'MAC',
        clientId: 'id',
        clientSecret: 'cs',
        tokenUrl: 'https://t',
        authorizationUrl: 'https://a',
        scope: 'read',
      },
      {
        type: 'oauth2',
        oauth2: {
          accessToken: 'at',
          tokenType: 'MAC',
          clientId: 'id',
          clientSecret: 'cs',
          tokenUrl: 'https://t',
          authorizationUrl: 'https://a',
          scope: 'read',
        },
      },
    ],
    [{ type: 'kerberos', ticket: 'x' }, { type: 'none' }],
    ['inherit', { type: 'none' }],
  ])('reads the auth %j', (auth, expected) => {
    expect(authToInternal(auth)).toEqual(expected);
  });

  it.each([
    [null, { key: '', value: '', enabled: true }],
    [{ name: 'a' }, { key: 'a', value: '', enabled: true }],
    [
      { name: 'a', value: 8080, disabled: true, description: 'port' },
      { key: 'a', value: '8080', enabled: false, description: 'port' },
    ],
    [
      { name: 'a', value: 'x', secret: true },
      { key: 'a', value: '', enabled: true, secret: true },
    ],
  ])('reads the variable %j', (variable, expected) => {
    expect(ocVariableToKeyValue(variable)).toEqual({ id: expect.any(String), ...expected });
  });

  it('puts an extension item at the root when its folder is gone or the path is malformed', () => {
    const sse = (name: string, folderPath?: unknown) => ({
      info: { name },
      url: 'https://a.test',
      folderPath,
    });
    const { items } = load([{ info: { type: 'folder', name: 'F' } }], {
      extensions: {
        'x-restura-sse': [sse('in', ['F']), sse('gone', ['X']), sse('bad', [7]), sse('root')],
      },
    });
    expect(items.map((i) => i.name)).toEqual(['F', 'gone', 'bad', 'root']);
    expect(items[0]?.items?.map((i) => i.name)).toEqual(['in']);
  });
});
