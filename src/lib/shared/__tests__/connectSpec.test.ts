import { beforeEach, describe, expect, it } from 'vitest';
import { useCollectionStore } from '@/store/useCollectionStore';
import { useEnvironmentStore } from '@/store/useEnvironmentStore';
import { useGlobalsStore } from '@/store/useGlobalsStore';
import { useRequestStore } from '@/store/useRequestStore';
import type {
  AuthConfig,
  Collection,
  CollectionItem,
  GrpcRequest,
  McpRequest,
  SseRequest,
} from '@/types';
import {
  createConnectScope,
  previewConnectText,
  resolveGrpcReflectionConnect,
  resolveMcpConnect,
  resolveSseConnect,
  resolveWebSocketConnect,
} from '../connectSpec';

const kv = (key: string, value: string, enabled = true) => ({
  id: `${key}-id`,
  key,
  value,
  enabled,
});

function sse(overrides: Partial<SseRequest> = {}): SseRequest {
  return {
    id: 'req-1',
    name: 'S',
    type: 'sse',
    url: 'https://{{host}}/events',
    headers: [],
    params: [],
    auth: { type: 'none' },
    ...overrides,
  };
}

function mcp(overrides: Partial<McpRequest> = {}): McpRequest {
  return {
    id: 'req-1',
    name: 'M',
    type: 'mcp',
    url: 'https://{{host}}/mcp',
    transport: 'streamable-http',
    headers: [],
    auth: { type: 'none' },
    ...overrides,
  };
}

function seed(
  request: SseRequest | McpRequest,
  collection: Partial<Collection> = {},
  folderExtra: Partial<CollectionItem> = {},
  requestExtra: object = {}
) {
  const folder: CollectionItem = {
    id: 'folder-1',
    name: 'Folder',
    type: 'folder',
    variables: [{ id: 'fv', key: 'folderVar', value: 'from-folder', enabled: true }],
    items: [{ id: 'req-1', name: 'R', type: 'request', request, ...requestExtra }],
    ...folderExtra,
  };
  useCollectionStore.setState({
    collections: [
      {
        id: 'c1',
        name: 'Col',
        items: [folder],
        variables: [{ id: 'cv', key: 'host', value: 'col.example.com', enabled: true }],
        ...collection,
      },
    ],
  });
  useRequestStore.getState().openTab(request, { savedRequestId: 'req-1' });
}

describe('connectSpec', () => {
  beforeEach(() => {
    useEnvironmentStore.setState({ environments: [], activeEnvironmentId: null });
    useGlobalsStore.setState({ vars: {} });
    useCollectionStore.setState({ collections: [] });
    useRequestStore.setState({ tabs: [], activeTabId: null });
    localStorage.clear();
  });

  describe('Variable scope', () => {
    it('resolves collection and folder variables in an SSE url, header and param', () => {
      const request = sse({
        headers: [kv('X-Folder', '{{folderVar}}')],
        params: [kv('q', '{{folderVar}}')],
      });
      seed(request);
      expect(resolveSseConnect(request)).toMatchObject({
        ok: true,
        url: 'https://col.example.com/events?q=from-folder',
        headers: { 'X-Folder': 'from-folder' },
      });
      // The stored template is untouched.
      expect(request.url).toBe('https://{{host}}/events');
    });

    it('resolves collection variables in a WebSocket url and handshake headers', () => {
      seed(sse());
      expect(
        resolveWebSocketConnect({
          url: 'wss://{{host}}/ws',
          headers: [kv('X-Tenant', '{{folderVar}}'), kv('Off', '{{folderVar}}', false)],
        })
      ).toEqual({
        ok: true,
        url: 'wss://col.example.com/ws',
        displayUrl: 'wss://col.example.com/ws',
        headers: { 'X-Tenant': 'from-folder' },
        credentialed: false,
      });
    });

    it('resolves collection variables in an MCP url and headers', () => {
      const request = mcp({ headers: [kv('X-F', '{{folderVar}}')] });
      seed(request);
      expect(resolveMcpConnect(request, createConnectScope(), false)).toMatchObject({
        ok: true,
        url: 'https://col.example.com/mcp',
        headers: { 'X-F': 'from-folder' },
      });
    });

    it('resolves collection variables in the gRPC reflection endpoint', () => {
      seed(sse());
      expect(resolveGrpcReflectionConnect('https://{{host}}:443')).toEqual({
        ok: true,
        url: 'https://col.example.com:443',
      });
    });

    it('previews text without refusing', () => {
      seed(sse());
      expect(previewConnectText('{{host}}')).toBe('col.example.com');
    });

    it("keeps a connect scope on its own collection after a switch to another collection's tab", () => {
      useCollectionStore.setState({
        collections: [
          { id: 'col-a', name: 'A', items: [{ id: 'item-a', name: 'a', type: 'request' }] },
          { id: 'col-b', name: 'B', items: [{ id: 'item-b', name: 'b', type: 'request' }] },
        ] as never,
      });
      useEnvironmentStore.setState({
        environments: [
          { id: 'env-b', name: 'B', collectionId: 'col-b', variables: [kv('bOnly', 'b-value')] },
        ],
        activeEnvironmentId: 'env-b',
      });
      useRequestStore.setState({
        tabs: [
          { id: 'tab-a', request: sse(), savedRequestId: 'item-a', isDirty: false },
          { id: 'tab-b', request: sse(), savedRequestId: 'item-b', isDirty: false },
        ],
        activeTabId: 'tab-a',
      } as never);
      const scope = createConnectScope();
      useRequestStore.setState({ activeTabId: 'tab-b' });
      // Unpinned, the store pass would now read collection B's environment.
      expect(useEnvironmentStore.getState().resolveVariables('{{bOnly}}')).toBe('b-value');
      expect(scope.resolveVariables('{{bOnly}}')).toBe('{{bOnly}}');
    });
  });

  describe('SSE auth', () => {
    const bearer: AuthConfig = { type: 'bearer', bearer: { token: 'folder-token' } };

    it('inherits folder auth when the request has none', () => {
      const request = sse();
      seed(request, {}, { auth: bearer });
      expect(resolveSseConnect(request)).toMatchObject({
        ok: true,
        headers: { Authorization: 'Bearer folder-token' },
      });
    });

    it('lets the request own auth win over inherited auth', () => {
      const request = sse({ auth: { type: 'bearer', bearer: { token: 'own' } } });
      seed(request, {}, { auth: bearer });
      expect(resolveSseConnect(request)).toMatchObject({
        headers: { Authorization: 'Bearer own' },
      });
    });

    it('refuses when the Postman send guard blocks the request', () => {
      const request = sse();
      seed(request, {}, { auth: bearer }, { _postman: { auth: { type: 'hawk' } } });
      const spec = resolveSseConnect(request);
      expect(spec.ok).toBe(false);
    });

    it('connects a Postman "No Auth" item without the credential above it', () => {
      const request = sse();
      seed(request, {}, { auth: bearer }, { _postman: { noauth: true } });
      const spec = resolveSseConnect(request);
      expect(spec.ok).toBe(true);
      expect(JSON.stringify(spec)).not.toContain('folder-token');
    });

    it.each([
      ['wsse', { type: 'wsse', wsse: { username: 'u', password: 'p' } }],
      ['aws-signature', { type: 'aws-signature', awsSignature: { accessKey: 'a' } }],
      ['digest', { type: 'digest', digest: { username: 'u', password: 'p' } }],
      ['oauth1', { type: 'oauth1', oauth1: { consumerKey: 'k' } }],
      ['ntlm', { type: 'ntlm', ntlm: { username: 'u', password: 'p' } }],
    ])('refuses %s auth instead of connecting without it', (_type, auth) => {
      const request = sse({ auth: auth as AuthConfig });
      seed(request);
      const spec = resolveSseConnect(request);
      expect(spec.ok).toBe(false);
      expect(!spec.ok && spec.error).toMatch(/can't be applied to SSE/);
    });

    it('refuses inherited sign-at-wire auth too', () => {
      const request = sse();
      seed(request, {}, { auth: { type: 'oauth1', oauth1: { consumerKey: 'k' } } as AuthConfig });
      expect(resolveSseConnect(request).ok).toBe(false);
    });
  });

  describe('WebSocket auth (#894)', () => {
    const bearer: AuthConfig = { type: 'bearer', bearer: { token: 'folder-token' } };
    const ws = (auth?: AuthConfig) => ({
      url: 'wss://{{host}}/ws',
      headers: [kv('authorization', 'row-value')],
      ...(auth ? { auth } : {}),
      savedRequestId: 'req-1',
    });

    it('turns its own header auth into a handshake header that replaces a same-name row', () => {
      seed(sse());
      const spec = resolveWebSocketConnect(
        ws({ type: 'basic', basic: { username: 'u', password: 'p' } })
      );
      expect(spec).toEqual({
        ok: true,
        url: 'wss://col.example.com/ws',
        displayUrl: 'wss://col.example.com/ws',
        headers: { Authorization: `Basic ${btoa('u:p')}` },
        credentialed: true,
      });
    });

    it('offers a Sec-WebSocket-Protocol header row as a subprotocol', () => {
      seed(sse());
      const spec = resolveWebSocketConnect({
        url: 'wss://x',
        headers: [kv('Sec-WebSocket-Protocol', 'chat, {{folderVar}}')],
        protocols: ['v1'],
      });
      expect(spec).toMatchObject({ headers: {}, protocols: ['v1', 'chat', 'from-folder'] });
    });

    it('refuses when the Postman send guard blocks the saved item, as SSE does (#1232)', () => {
      seed(sse(), {}, { auth: bearer }, { _postman: { auth: { type: 'hawk' } } });
      const spec = resolveWebSocketConnect(ws());
      expect(spec.ok).toBe(false);
    });

    it('connects a Postman "No Auth" item without the credential above it', () => {
      seed(sse(), {}, { auth: bearer }, { _postman: { noauth: true } });
      const spec = resolveWebSocketConnect(ws());
      expect(spec.ok).toBe(true);
      expect(JSON.stringify(spec)).not.toContain('folder-token');
    });

    it('marks inherited and main-side auth as credentialed for the cleartext guard (#898)', () => {
      seed(sse(), {}, { auth: bearer });
      expect(resolveWebSocketConnect(ws())).toMatchObject({ credentialed: true });
      const handle: AuthConfig = {
        type: 'bearer',
        bearer: { token: { kind: 'handle', id: 'h1' } },
      } as AuthConfig;
      expect(resolveWebSocketConnect(ws(handle), undefined, true)).toMatchObject({
        credentialed: true,
        mainSideAuth: handle,
      });
      const { savedRequestId: _drop, ...unsaved } = ws();
      expect(resolveWebSocketConnect(unsaved)).toMatchObject({ credentialed: false });
    });

    it('inherits folder auth when the connection has none, own auth wins otherwise', () => {
      seed(sse(), {}, { auth: bearer });
      expect(resolveWebSocketConnect(ws())).toMatchObject({
        headers: { Authorization: 'Bearer folder-token' },
      });
      expect(
        resolveWebSocketConnect(ws({ type: 'bearer', bearer: { token: 'own' } }))
      ).toMatchObject({ headers: { Authorization: 'Bearer own' } });
      // A connection not opened from the collection inherits nothing.
      const { savedRequestId: _drop, ...unsaved } = ws();
      expect(resolveWebSocketConnect(unsaved)).toMatchObject({
        headers: { authorization: 'row-value' },
      });
    });

    it('finds the inherited auth through the item a tab was opened from', () => {
      // Save to Collection gives the saved request a new id: the tab only
      // knows the item id, so inheritance is keyed on the item's request id.
      useCollectionStore.setState({
        collections: [
          {
            id: 'c1',
            name: 'Col',
            auth: bearer,
            items: [{ id: 'item-ws', name: 'Feed', type: 'request', request: { id: 'saved-ws' } }],
          } as never,
        ],
      });
      expect(
        resolveWebSocketConnect({ url: 'wss://x', headers: [], savedRequestId: 'item-ws' })
      ).toMatchObject({ ok: true, headers: { Authorization: 'Bearer folder-token' } });
    });

    it('puts an API key sent in the query on the handshake URL', () => {
      seed(sse());
      const spec = resolveWebSocketConnect(
        ws({ type: 'api-key', apiKey: { key: 'token', value: '{{folderVar}}', in: 'query' } })
      );
      expect(spec).toMatchObject({ ok: true, url: 'wss://col.example.com/ws?token=from-folder' });
    });

    it('adds a query API key without rewriting the typed query, replacing the same name', () => {
      seed(sse());
      const spec = resolveWebSocketConnect({
        url: 'wss://x.example.com/ws?at=10:30&q=a%20b&token=old',
        headers: [],
        auth: { type: 'api-key', apiKey: { key: 'token', value: 'n+1', in: 'query' } },
      });
      expect(spec).toMatchObject({
        ok: true,
        url: 'wss://x.example.com/ws?at=10:30&q=a%20b&token=n%2B1',
      });
    });

    it.each([
      ['wsse', { type: 'wsse', wsse: { username: 'u', password: 'p' } }],
      ['aws-signature', { type: 'aws-signature', awsSignature: { accessKey: 'a' } }],
      ['oauth1', { type: 'oauth1', oauth1: { consumerKey: 'k' } }],
    ])('refuses %s auth, own or inherited, instead of connecting without it', (_t, auth) => {
      seed(sse());
      const own = resolveWebSocketConnect(ws(auth as AuthConfig));
      expect(own.ok).toBe(false);
      expect(!own.ok && own.error).toMatch(/can't be applied to WebSocket/);
      seed(sse(), {}, { auth: auth as AuthConfig });
      expect(resolveWebSocketConnect(ws()).ok).toBe(false);
    });

    it('hands a keychain-stored secret to the desktop main process, never resolving it', () => {
      seed(sse());
      const auth = {
        type: 'bearer',
        bearer: { token: { kind: 'handle', id: 'handle-1' } },
      } as never;
      const desktop = resolveWebSocketConnect(ws(auth), createConnectScope(), true);
      expect(desktop).toMatchObject({ ok: true, mainSideAuth: auth });
      expect(desktop.ok && desktop.headers).not.toHaveProperty('Authorization');
      const web = resolveWebSocketConnect(ws(auth), createConnectScope(), false);
      expect(web.ok).toBe(false);
      expect(!web.ok && web.error).toMatch(/desktop app/);
    });
  });

  describe('gRPC reflection', () => {
    it('sends the call metadata resolved with the full scope', () => {
      seed(sse());
      const grpc = {
        id: 'req-1',
        name: 'G',
        type: 'grpc',
        url: 'https://{{host}}',
        service: '',
        method: '',
        methodType: 'unary',
        metadata: [kv('x-f', '{{folderVar}}')],
        message: '',
        auth: { type: 'none' },
      } as unknown as GrpcRequest;
      expect(resolveGrpcReflectionConnect(grpc.url, grpc, { inheritAuth: true })).toMatchObject({
        ok: true,
        url: 'https://col.example.com',
        credentials: { metadata: { 'x-f': 'from-folder' } },
      });
    });
  });

  describe('refusals', () => {
    it('turns a thrown resolver error into a refusal', () => {
      seed(sse());
      const scope = {
        ...createConnectScope(),
        resolveVariables: () => {
          throw new Error('boom');
        },
      };
      expect(resolveWebSocketConnect({ url: 'wss://x', headers: [] }, scope)).toEqual({
        ok: false,
        error: 'boom',
      });
      expect(resolveSseConnect(sse(), scope).ok).toBe(false);
      expect(resolveMcpConnect(mcp(), scope, false).ok).toBe(false);
      expect(resolveGrpcReflectionConnect('https://x', undefined, {}, scope).ok).toBe(false);
      expect(previewConnectText('{{a}}', scope)).toBe('{{a}}');
    });

    it('refuses a field that still references a desktop secret handle, without leaking it', () => {
      const request = sse({ headers: [kv('X-Key', '{{vault}}')] });
      seed(request, {
        variables: [
          {
            id: 'sv',
            key: 'vault',
            value: '',
            enabled: true,
            secretRef: { kind: 'handle', id: 'handle-1' },
          } as never,
        ],
      });
      const spec = resolveSseConnect(request);
      expect(spec.ok).toBe(false);
      expect(JSON.stringify(spec)).not.toContain('handle-1');
    });

    it('MCP and gRPC reflection refuse when the Postman send guard blocks the request', () => {
      const blocked = { ok: false, error: expect.stringMatching(/Postman/i) };
      const extra = { _postman: { auth: { type: 'hawk' } } };
      const folder = { auth: { type: 'bearer', bearer: { token: 'folder-token' } } as AuthConfig };
      seed(mcp(), {}, folder, extra);
      expect(resolveMcpConnect(mcp(), createConnectScope(), false)).toEqual(blocked);
      const request = { ...mcp(), type: 'grpc', metadata: [] } as unknown as GrpcRequest;
      seed(request as never, {}, folder, extra);
      expect(resolveGrpcReflectionConnect(request.url, request)).toEqual(blocked);
    });

    it('reports a thrown value that is not an Error', () => {
      const scope = {
        values: {},
        resolveVariables: () => {
          throw 'no such chain';
        },
      };
      expect(resolveGrpcReflectionConnect('https://x', undefined, {}, scope)).toEqual({
        ok: false,
        error: 'no such chain',
      });
    });
  });

  it('works with a scope that has no secrets at all', () => {
    const scope = { values: { host: 'h.test' }, resolveVariables: (text: string) => text };
    expect(resolveWebSocketConnect({ url: 'wss://{{host}}/ws', headers: [] }, scope)).toMatchObject(
      {
        ok: true,
        url: 'wss://h.test/ws',
        displayUrl: 'wss://h.test/ws',
      }
    );
  });

  it('gives a stdio MCP connect its launch, with variables resolved', () => {
    const request = mcp({ transport: 'stdio', stdio: { command: 'npx', args: ['{{host}}'] } });
    seed(request);
    expect(resolveMcpConnect(request, createConnectScope(), true)).toMatchObject({
      ok: true,
      transport: 'stdio',
      stdio: { command: 'npx', args: ['col.example.com'] },
    });
  });

  describe('credentials', () => {
    const vaultVar = {
      id: 'sv',
      key: 'vault',
      value: '',
      enabled: true,
      secretRef: { kind: 'handle', id: 'handle-1' },
    } as never;
    const grpc = (extra: object = {}) =>
      ({
        id: 'req-1',
        name: 'G',
        type: 'grpc',
        url: 'https://g.example.com',
        service: '',
        method: '',
        methodType: 'unary',
        metadata: [],
        message: '',
        auth: { type: 'none' },
        ...extra,
      }) as unknown as GrpcRequest;

    describe('displayUrl', () => {
      const secret = { id: 's', key: 'tok', value: 's3 cr', enabled: true, secret: true };
      const auth = {
        type: 'api-key',
        apiKey: { key: 'k', value: 'inline-key', in: 'query' },
      } as AuthConfig;

      it('masks secret-variable values and a query API key for both protocols', () => {
        const request = sse({ url: 'https://x.example.com/{{tok}}/a?room=1', auth });
        seed(request, { variables: [secret] });
        const sent = resolveSseConnect(request);
        const socket = resolveWebSocketConnect(
          { url: 'wss://x.example.com/{{tok}}/a?room=1', headers: [], auth },
          createConnectScope(),
          true
        );
        for (const spec of [sent, socket]) {
          if (!spec.ok) throw new Error(spec.error);
          expect(spec.url).toContain('inline-key');
          expect(spec.displayUrl).toContain('x.example.com/[REDACTED]/a?room=1');
          expect(spec.displayUrl).not.toMatch(/inline-key|s3/);
        }
      });
    });

    describe('WebSocket desktop secret variables (#890)', () => {
      const handle = { kind: 'handle', id: 'handle-1' };
      const conn = (extra: object = {}) => ({
        url: 'wss://{{host}}/ws?k={{vault}}',
        headers: [kv('X-Key', '{{vault}}')],
        protocols: ['v1.{{folderVar}}', '{{vault}}', '{{empty}}'],
        ...extra,
      });

      it('desktop keeps the tokens and hands main only the referenced SecretRefs', () => {
        const host = { id: 'cv', key: 'host', value: 'col.example.com', enabled: true };
        const empty = { id: 'e', key: 'empty', value: '', enabled: true };
        seed(sse(), { variables: [host, vaultVar, empty] });
        const spec = resolveWebSocketConnect(conn(), createConnectScope(), true);
        expect(spec).toEqual({
          ok: true,
          url: 'wss://col.example.com/ws?k={{vault}}',
          displayUrl: 'wss://col.example.com/ws?k={{vault}}',
          headers: { 'X-Key': '{{vault}}' },
          protocols: ['v1.from-folder', '{{vault}}'],
          secretVariables: { vault: handle },
          // A desktop secret on the handshake counts as a credential (#898).
          credentialed: true,
        });
      });

      it('desktop sends auth that references a secret variable to main unencoded', () => {
        seed(sse(), { variables: [vaultVar] });
        const auth = { type: 'basic', basic: { username: 'u', password: '{{vault}}' } };
        const spec = resolveWebSocketConnect(
          { url: 'wss://x.example.com', headers: [], auth: auth as AuthConfig },
          createConnectScope(),
          true
        );
        expect(spec).toMatchObject({
          ok: true,
          headers: {},
          mainSideAuth: { type: 'basic', basic: { username: 'u', password: '{{vault}}' } },
          secretVariables: { vault: handle },
        });
      });

      it('desktop leaves a query API key to main when the URL still holds a secret token', () => {
        seed(sse(), { variables: [vaultVar] });
        const auth = { type: 'api-key', apiKey: { key: 'k', value: 'v', in: 'query' } };
        const spec = resolveWebSocketConnect(
          { url: 'wss://x.example.com/{{vault}}', headers: [], auth: auth as AuthConfig },
          createConnectScope(),
          true
        );
        expect(spec).toMatchObject({
          ok: true,
          url: 'wss://x.example.com/{{vault}}',
          mainSideAuth: auth,
          secretVariables: { vault: handle },
        });
      });

      it('web refuses the connection instead of sending the token', () => {
        seed(sse(), { variables: [vaultVar] });
        const spec = resolveWebSocketConnect(conn(), createConnectScope(), false);
        expect(spec).toEqual({
          ok: false,
          error: expect.stringContaining('only the Restura desktop app'),
        });
        expect(JSON.stringify(spec)).not.toContain('handle-1');
      });

      it('resolves plain variables in subprotocols on web too', () => {
        seed(sse());
        const spec = resolveWebSocketConnect(
          { url: 'wss://x', headers: [], protocols: ['{{folderVar}}'] },
          createConnectScope(),
          false
        );
        expect(spec).toMatchObject({ ok: true, protocols: ['from-folder'] });
      });
    });

    it('SSE: a Basic password variable resolves before encoding', () => {
      const request = sse({
        auth: { type: 'basic', basic: { username: 'u', password: '{{host}}' } },
      });
      seed(request);
      expect(resolveSseConnect(request)).toMatchObject({
        ok: true,
        headers: { Authorization: `Basic ${btoa('u:col.example.com')}` },
      });
    });

    it('SSE: refuses a secret variable inside a Basic password', () => {
      const request = sse({
        auth: { type: 'basic', basic: { username: 'u', password: '{{vault}}' } },
      });
      seed(request, { variables: [vaultVar] });
      expect(resolveSseConnect(request).ok).toBe(false);
    });

    it('SSE: refuses a credential only Electron main could apply, not connect anonymously', () => {
      const auth: AuthConfig = {
        type: 'bearer',
        bearer: { token: { kind: 'handle', id: 'handle-1' } },
      } as never;
      const own = sse({ auth });
      seed(own);
      expect(resolveSseConnect(own).ok).toBe(false);
      const inheriting = sse();
      seed(inheriting, {}, { auth });
      expect(resolveSseConnect(inheriting).ok).toBe(false);
    });

    it('reflection: inherited auth goes only on an explicit discover', () => {
      const request = grpc();
      seed(request as never, {}, { auth: { type: 'bearer', bearer: { token: 'folder-token' } } });
      const silent = resolveGrpcReflectionConnect(request.url, request, { inheritAuth: false });
      expect(JSON.stringify(silent)).not.toContain('folder-token');
      const explicit = resolveGrpcReflectionConnect(request.url, request, { inheritAuth: true });
      expect(JSON.stringify(explicit)).toContain('folder-token');
    });

    it('reflection: own auth still goes on a silent discover, with variables resolved', () => {
      const request = grpc({ auth: { type: 'bearer', bearer: { token: '{{host}}' } } });
      seed(request as never);
      const spec = resolveGrpcReflectionConnect(request.url, request, { inheritAuth: false });
      expect(JSON.stringify(spec)).toContain('Bearer col.example.com');
    });

    it('reflection: refuses a secret variable in auth instead of sending the literal token', () => {
      const request = grpc({ auth: { type: 'bearer', bearer: { token: '{{vault}}' } } });
      seed(request as never, { variables: [vaultVar] });
      const spec = resolveGrpcReflectionConnect(request.url, request, { inheritAuth: true });
      expect(spec.ok).toBe(false);
      expect(JSON.stringify(spec)).not.toContain('{{vault}}');
    });

    it('leaves header names as written, matching the CLI', () => {
      const request = sse({ headers: [kv('X-{{host}}', 'v')] });
      seed(request);
      expect(resolveSseConnect(request)).toMatchObject({
        ok: true,
        headers: { 'X-{{host}}': 'v' },
      });
    });
  });
  describe('secret variables', () => {
    const plainSecret = { id: 'ps', key: 'sec', value: 'PLAINTEXT', enabled: true, secret: true };
    const alias = { id: 'al', key: 'alias', value: '{{sec}}', enabled: true };

    it('refuses a secret reached through another variable, naming the field', () => {
      const request = sse({ url: 'https://x.example.com/{{alias}}' });
      seed(request, { variables: [plainSecret, alias] as never });
      const spec = resolveSseConnect(request);
      expect(spec.ok).toBe(false);
      expect(JSON.stringify(spec)).toContain('URL');
      expect(JSON.stringify(spec)).not.toContain('PLAINTEXT');
    });

    it('still resolves a secret written directly in the field', () => {
      const request = sse({ url: 'https://x.example.com/{{sec}}' });
      seed(request, { variables: [plainSecret] as never });
      expect(resolveSseConnect(request)).toMatchObject({
        ok: true,
        url: 'https://x.example.com/PLAINTEXT',
      });
    });

    it('refuses the same alias on WebSocket and MCP', () => {
      const request = sse({ url: 'https://x.example.com' });
      seed(request, { variables: [plainSecret, alias] as never });
      expect(resolveWebSocketConnect({ url: 'wss://x/{{alias}}', headers: [] }).ok).toBe(false);
      const mcp = {
        id: 'req-1',
        type: 'mcp',
        url: 'https://x/{{alias}}',
        transport: 'streamable-http',
        headers: [],
        auth: { type: 'none' },
      } as unknown as McpRequest;
      expect(resolveMcpConnect(mcp).ok).toBe(false);
    });
  });

  describe('SSE cross-origin header strip', () => {
    const apiKey = (key: string): AuthConfig =>
      ({ type: 'api-key', apiKey: { key, value: 'v', in: 'header' } }) as AuthConfig;

    it('names an auth-added header, including an inherited one', () => {
      const own = sse({ auth: apiKey('X-Own') });
      seed(own);
      expect(resolveSseConnect(own)).toMatchObject({ ok: true, stripOnOriginChange: ['X-Own'] });
      const inheriting = sse();
      seed(inheriting, {}, { auth: apiKey('X-Folder') });
      expect(resolveSseConnect(inheriting)).toMatchObject({
        ok: true,
        stripOnOriginChange: ['X-Folder'],
      });
    });

    it('names the header as sent when its name is a variable', () => {
      const request = sse({ auth: apiKey('X-{{host}}') });
      seed(request);
      expect(resolveSseConnect(request)).toMatchObject({
        ok: true,
        stripOnOriginChange: ['X-col.example.com'],
      });
    });
  });
});

describe('SSE query rows', () => {
  const connect = (request: SseRequest) => {
    seed(request);
    const spec = resolveSseConnect(request);
    return spec.ok ? spec.url : spec.error;
  };

  it('sends every row of a repeated name, as an HTTP request does', () => {
    expect(connect(sse({ url: 'https://a.test/e', params: [kv('t', '1'), kv('t', '2')] }))).toBe(
      'https://a.test/e?t=1&t=2'
    );
  });

  it('lets a query API key replace a row of its name', () => {
    expect(
      connect(
        sse({
          url: 'https://a.test/e',
          params: [kv('key', 'typed'), kv('t', '1')],
          auth: { type: 'api-key', apiKey: { key: 'key', value: 'real', in: 'query' } },
        })
      )
    ).toBe('https://a.test/e?t=1&key=real');
  });

  it('keeps the typed query bytes beside a query API key, replacing one in the URL', () => {
    expect(
      connect(
        sse({
          url: 'https://a.test/e?at=10:30&key=old',
          params: [kv('q', 'a b')],
          auth: { type: 'api-key', apiKey: { key: 'key', value: 'r+l', in: 'query' } },
        })
      )
    ).toBe('https://a.test/e?at=10:30&q=a b&key=r%2Bl');
  });
});

describe('scheme-less URLs', () => {
  const ws = (url: string, desktop = false) =>
    resolveWebSocketConnect({ url, headers: [] }, undefined, desktop);

  it('gives SSE the default scheme an HTTP send uses', () => {
    for (const [typed, expected] of [
      ['localhost:3000/events', 'http://localhost:3000/events'],
      ['api.example.test/events', 'https://api.example.test/events'],
      ['http://api.example.test/events', 'http://api.example.test/events'],
      ['', ''],
    ] as const) {
      const request = sse({ url: typed });
      seed(request);
      expect(resolveSseConnect(request)).toMatchObject({ ok: true, url: expected });
    }
  });

  it('gives WebSocket the matching ws scheme, as the CLI does', () => {
    expect(ws('localhost:8080/live')).toMatchObject({ url: 'ws://localhost:8080/live' });
    expect(ws('echo.example.test')).toMatchObject({ url: 'wss://echo.example.test' });
    // An explicit wrong scheme is left for the manager to refuse.
    expect(ws('https://echo.example.test')).toMatchObject({ url: 'https://echo.example.test' });
    expect(ws('wss://echo.example.test')).toMatchObject({ url: 'wss://echo.example.test' });
    expect(ws(' ')).toMatchObject({ ok: true, url: ' ' });
  });
});
