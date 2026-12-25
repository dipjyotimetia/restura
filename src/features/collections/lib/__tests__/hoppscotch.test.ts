import { findInheritedAuth } from '@shared/auth/inheritance';
import { exportPostmanV21 } from '@shared/collections/postman';
import { postmanBlockedReasonFor } from '@shared/collections/postman/auth-guard';
import { describe, expect, it, vi } from 'vitest';
import { storeManyFrom } from '@/lib/shared/__tests__/storeManyFrom';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { CollectionItem, HttpRequest } from '@/types';
import {
  importHoppscotchCollection,
  importHoppscotchEnvironment,
  importHoppscotchEnvironmentDetailed,
  isHoppscotchCollection,
  isHoppscotchEnvironment,
} from '../importers/hoppscotch';
import { validateImportedCollection } from '../importers/validateImported';

describe('importHoppscotchCollection', () => {
  it('imports a v12 collection with nested folders and inherits collection-level scripts', () => {
    const fixture = {
      v: 12,
      name: 'My APIs',
      preRequestScript: "console.log('collection pre');",
      testScript: "pm.test('collection test', () => {});",
      folders: [
        {
          v: 12,
          name: 'Users',
          preRequestScript: '',
          testScript: '',
          folders: [
            {
              v: 12,
              name: 'Admin',
              preRequestScript: '',
              testScript: '',
              folders: [],
              requests: [
                {
                  v: '17',
                  name: 'List admins',
                  method: 'GET',
                  endpoint: '{{API_HOST}}/admins',
                  headers: [],
                  params: [],
                  body: { contentType: null, body: null },
                  auth: { authType: 'none', authActive: true },
                  preRequestScript: '',
                  testScript: '',
                  description: '',
                  requestVariables: [],
                },
              ],
            },
          ],
          requests: [
            {
              v: '17',
              name: 'Get user',
              method: 'GET',
              endpoint: '{{API_HOST}}/users/{{id}}',
              headers: [{ key: 'Accept', value: 'application/json', active: true }],
              params: [{ key: 'verbose', value: 'true', active: true }],
              body: { contentType: 'application/json', body: '{"foo":1}' },
              auth: { authType: 'bearer', authActive: true, token: '{{TOKEN}}' },
              preRequestScript: "console.log('req pre');",
              testScript: "pm.test('status', () => pm.response.to.have.status(200));",
              description: 'Fetch a user',
              requestVariables: [],
            },
          ],
        },
      ],
      requests: [
        {
          v: '17',
          name: 'Health',
          method: 'GET',
          endpoint: '{{API_HOST}}/health',
          headers: [],
          params: [],
          preRequestScript: '',
          testScript: '',
        },
      ],
    };

    const result = importHoppscotchCollection(fixture);
    expect(result.collection.name).toBe('My APIs');
    expect(result.collection.items).toHaveLength(2); // 1 folder + 1 root request

    const folder = result.collection.items[0];
    expect(folder?.type).toBe('folder');
    expect(folder?.name).toBe('Users');
    expect(folder?.items).toHaveLength(2); // 1 nested folder + 1 request

    const nestedFolder = folder?.items?.[0];
    expect(nestedFolder?.type).toBe('folder');
    expect(nestedFolder?.name).toBe('Admin');
    expect(nestedFolder?.items).toHaveLength(1);

    // The "Get user" request should have collection-level scripts inherited as a header.
    const userRequest = folder?.items?.[1];
    expect(userRequest?.type).toBe('request');
    const httpReq = userRequest?.request as HttpRequest;
    expect(httpReq.method).toBe('GET');
    expect(httpReq.url).toBe('{{API_HOST}}/users/{{id}}');
    expect(httpReq.headers).toHaveLength(1);
    expect(httpReq.headers[0]?.key).toBe('Accept');
    expect(httpReq.params).toHaveLength(1);
    expect(httpReq.body.type).toBe('json');
    expect(httpReq.body.raw).toBe('{"foo":1}');
    expect(httpReq.auth.type).toBe('bearer');
    expect(httpReq.auth.bearer?.token).toBe('{{TOKEN}}');

    // "Get user" sits in the Users folder (no scripts of its own): the collection's
    // still apply, before the request for pre-request and after it for tests.
    expect(httpReq.preRequestScript).toMatch(/collection pre[\s\S]*req pre/);
    // Hoppscotch uses pm.*; Restura normalizes to its native rs.* namespace on import.
    expect(httpReq.testScript).toMatch(
      /rs\.test\('status', \(\) => rs\.response\.to\.have\.status\(200\)\);[\s\S]*inherited/
    );

    // Root-level request — its parent IS the root collection, so collection-level
    // scripts are inherited as a header comment.
    const rootReq = result.collection.items[1];
    const rootHttp = rootReq?.request as HttpRequest;
    expect(rootHttp.preRequestScript).toContain('inherited from collection');
    expect(rootHttp.preRequestScript).toContain("console.log('collection pre');");
    expect(rootHttp.testScript).toContain('inherited from collection');
    expect(rootHttp.testScript).toContain("rs.test('collection test'");

    expect(result.warnings).toEqual([]);
  });

  it('imports a v2 environment with secret variable and prefers currentValue', () => {
    const env = {
      v: 2,
      name: 'Production',
      variables: [
        {
          key: 'API_HOST',
          initialValue: 'https://api.example.com',
          currentValue: 'https://api.example.com',
          secret: false,
        },
        {
          key: 'TOKEN',
          initialValue: '',
          currentValue: 'secret-token-value',
          secret: true,
        },
      ],
    };

    const result = importHoppscotchEnvironment(env, { keepSecretValues: true });
    expect(result.name).toBe('Production');
    expect(result.variables).toHaveLength(2);
    const apiHost = result.variables.find((v) => v.key === 'API_HOST');
    expect(apiHost?.value).toBe('https://api.example.com');
    expect(apiHost?.secret).toBeUndefined();
    const token = result.variables.find((v) => v.key === 'TOKEN');
    expect(token?.value).toBe('secret-token-value');
    expect(token?.secret).toBe(true);
  });

  it('drops secret values by default and warns with the keys only (#1231)', () => {
    const result = importHoppscotchEnvironmentDetailed({
      v: 2,
      name: 'Production',
      variables: [
        { key: 'API_HOST', initialValue: 'https://api.example.com', secret: false },
        {
          key: 'TOKEN',
          initialValue: 'init-tok',
          currentValue: 'secret-token-value',
          secret: true,
        },
      ],
    });
    expect(result.environment.variables.map((v) => [v.key, v.value, v.secret])).toEqual([
      ['API_HOST', 'https://api.example.com', undefined],
      ['TOKEN', '', true],
    ]);
    expect(result.droppedSecretKeys).toEqual(['TOKEN']);
    expect(result.warnings).toMatchInlineSnapshot(`
      [
        {
          "construct": "secret-variable",
          "detail": "Secret variable imported without a value; re-enter it: TOKEN",
          "kind": "unmodelled-construct",
          "requestName": "Production",
        },
      ]
    `);
    expect(JSON.stringify(result)).not.toMatch(/secret-token-value|init-tok/);
  });

  it('rejects garbage input with a readable error', () => {
    expect(() => importHoppscotchCollection({ totally: 'wrong' })).toThrow(
      /Invalid Hoppscotch collection/
    );
    expect(() => importHoppscotchCollection(null)).toThrow(/Invalid Hoppscotch collection/);
    expect(() => importHoppscotchCollection({ name: 42 })).toThrow(/Invalid Hoppscotch collection/);
  });

  it('maps OAuth2 auth correctly', () => {
    const fixture = {
      v: 12,
      name: 'OAuth Test',
      preRequestScript: '',
      testScript: '',
      folders: [],
      requests: [
        {
          v: '17',
          name: 'OAuth call',
          method: 'POST',
          endpoint: 'https://api.example.com/secure',
          headers: [],
          params: [],
          auth: {
            authType: 'oauth-2',
            authActive: true,
            token: 'access-xyz',
            grantType: 'CLIENT_CREDENTIALS',
            clientID: 'client-123',
            clientSecret: 'secret-456',
            authURL: 'https://auth.example.com/authorize',
            accessTokenURL: 'https://auth.example.com/token',
            scope: 'read write',
          },
          preRequestScript: '',
          testScript: '',
        },
      ],
    };

    const result = importHoppscotchCollection(fixture);
    const req = result.collection.items[0]?.request as HttpRequest;
    expect(req.auth.type).toBe('oauth2');
    expect(req.auth.oauth2?.accessToken).toBe('access-xyz');
    expect(req.auth.oauth2?.grantType).toBe('client_credentials');
    expect(req.auth.oauth2?.clientId).toBe('client-123');
    expect(req.auth.oauth2?.clientSecret).toBe('secret-456');
    expect(req.auth.oauth2?.authorizationUrl).toBe('https://auth.example.com/authorize');
    expect(req.auth.oauth2?.tokenUrl).toBe('https://auth.example.com/token');
    expect(req.auth.oauth2?.scope).toBe('read write');
  });

  it('maps API key auth in header and query', () => {
    const fixture = {
      v: 12,
      name: 'API Key',
      preRequestScript: '',
      testScript: '',
      folders: [],
      requests: [
        {
          v: '17',
          name: 'header key',
          method: 'GET',
          endpoint: 'https://example.com',
          headers: [],
          params: [],
          auth: { authType: 'api-key', authActive: true, key: 'X-API-Key', value: 'abc' },
          preRequestScript: '',
          testScript: '',
        },
        {
          v: '17',
          name: 'query key',
          method: 'GET',
          endpoint: 'https://example.com',
          headers: [],
          params: [],
          auth: {
            authType: 'api-key',
            authActive: true,
            key: 'apikey',
            value: 'xyz',
            addTo: 'QUERY_PARAMS',
          },
          preRequestScript: '',
          testScript: '',
        },
      ],
    };

    const result = importHoppscotchCollection(fixture);
    const headerReq = result.collection.items[0]?.request as HttpRequest;
    expect(headerReq.auth.type).toBe('api-key');
    expect(headerReq.auth.apiKey?.in).toBe('header');
    const queryReq = result.collection.items[1]?.request as HttpRequest;
    expect(queryReq.auth.apiKey?.in).toBe('query');
  });

  it('warns on unsupported auth types', () => {
    const fixture = {
      v: 12,
      name: 'Unsupported',
      preRequestScript: '',
      testScript: '',
      folders: [],
      requests: [
        {
          v: '17',
          name: 'odd auth',
          method: 'GET',
          endpoint: 'https://example.com',
          headers: [],
          params: [],
          auth: { authType: 'magic-token', authActive: true },
          preRequestScript: '',
          testScript: '',
        },
      ],
    };

    const result = importHoppscotchCollection(fixture);
    const req = result.collection.items[0]?.request as HttpRequest;
    expect(req.auth.type).toBe('none');
    expect(result.warnings).toContainEqual({
      kind: 'unsupported-auth',
      authType: 'magic-token',
      requestName: 'odd auth',
    });
  });
});

describe('isHoppscotchCollection / isHoppscotchEnvironment', () => {
  it('detects a valid collection', () => {
    expect(
      isHoppscotchCollection({
        v: 12,
        name: 'Test',
        folders: [],
        requests: [],
      })
    ).toBe(true);
  });

  it('rejects non-collection input', () => {
    expect(isHoppscotchCollection({ random: 'thing' })).toBe(false);
    expect(isHoppscotchCollection(null)).toBe(false);
    expect(isHoppscotchCollection(undefined)).toBe(false);
  });

  it('detects a valid environment', () => {
    expect(
      isHoppscotchEnvironment({
        v: 2,
        name: 'env',
        variables: [],
      })
    ).toBe(true);
  });

  it('rejects non-environment input', () => {
    expect(isHoppscotchEnvironment({ name: 1 })).toBe(false);
  });
});

describe('Hoppscotch round-2 regressions', () => {
  // Shape of a real Hoppscotch "Export all collections" file: a top-level
  // array, `<<var>>` templating, collection/folder auth + headers, requests
  // that inherit, and OAuth 2 settings nested under `grantTypeInfo`.
  const exportAll = [
    {
      v: 2,
      name: 'Petstore',
      folders: [
        {
          v: 2,
          name: 'Admin',
          folders: [],
          requests: [
            {
              v: '6',
              endpoint: '<<baseUrl>>/admin/stats',
              name: 'Stats',
              params: [],
              headers: [],
              method: 'GET',
              auth: { authType: 'inherit', authActive: true },
              preRequestScript: '',
              testScript: '',
              body: { contentType: null, body: null },
              requestVariables: [],
            },
            {
              v: '6',
              endpoint: '<<baseUrl>>/admin/public',
              name: 'Public',
              params: [],
              headers: [],
              method: 'GET',
              auth: { authType: 'none', authActive: true },
              preRequestScript: '',
              testScript: '',
              body: { contentType: null, body: null },
              requestVariables: [],
            },
          ],
          auth: { authType: 'basic', authActive: true, username: '<<adminUser>>', password: 'pw' },
          headers: [{ key: 'X-Scope', value: 'admin', active: true }],
        },
      ],
      requests: [
        {
          v: '6',
          endpoint: '<<baseUrl>>/pets/<<petId>>',
          name: 'Get pet',
          params: [{ key: 'limit', value: '<<limit>>', active: true }],
          headers: [
            { key: 'X-Trace', value: '<<trace>>', active: true },
            { key: 'X-Client', value: 'override', active: true },
          ],
          method: 'GET',
          auth: { authType: 'inherit', authActive: true },
          preRequestScript: 'const flags = 1 << 2;',
          testScript: '',
          body: { contentType: 'application/json', body: '{"owner":"<<owner>>"}' },
          requestVariables: [],
        },
        {
          v: '6',
          endpoint: '<<authBase>>/token-check',
          name: 'OAuth nested',
          params: [],
          headers: [],
          method: 'POST',
          auth: {
            authType: 'oauth-2',
            authActive: true,
            addTo: 'HEADERS',
            grantTypeInfo: {
              grantType: 'AUTHORIZATION_CODE',
              authEndpoint: '<<authBase>>/authorize',
              tokenEndpoint: '<<authBase>>/token',
              clientID: '<<clientId>>',
              clientSecret: 'shh',
              scopes: 'read write',
              isPKCE: true,
              codeVerifierMethod: 'S256',
              token: 'tok-1',
            },
          },
          preRequestScript: '',
          testScript: '',
          body: { contentType: null, body: null },
          requestVariables: [],
        },
        {
          v: '6',
          endpoint: 'https://api.example.com/cc',
          name: 'Client credentials',
          params: [],
          headers: [],
          method: 'POST',
          auth: {
            authType: 'oauth-2',
            authActive: true,
            addTo: 'HEADERS',
            grantTypeInfo: {
              grantType: 'CLIENT_CREDENTIALS',
              authEndpoint: 'https://auth.example.com/oauth/token',
              clientID: 'svc',
              clientSecret: 'svc-secret',
              scopes: 'jobs',
              token: '',
            },
          },
          preRequestScript: '',
          testScript: '',
          body: { contentType: null, body: null },
          requestVariables: [],
        },
      ],
      auth: { authType: 'bearer', authActive: true, token: '<<token>>' },
      headers: [{ key: 'X-Client', value: 'restura', active: true }],
    },
    {
      v: 2,
      name: 'Billing',
      folders: [],
      requests: [
        {
          v: '6',
          endpoint: '<<billingUrl>>/invoices',
          name: 'Invoices',
          params: [],
          headers: [],
          method: 'GET',
          auth: { authType: 'inherit', authActive: true },
          preRequestScript: '',
          testScript: '',
          body: { contentType: null, body: null },
          requestVariables: [],
        },
      ],
      auth: { authType: 'inherit', authActive: true },
      headers: [],
    },
  ];

  function itemNamed(items: CollectionItem[] | undefined, name: string): CollectionItem {
    const item = items?.find((i) => i.name === name);
    if (!item) throw new Error(`no item named ${name}`);
    return item;
  }

  function requestOf(item: CollectionItem): HttpRequest {
    if (item.request?.type !== 'http') throw new Error(`${item.name} is not an HTTP request`);
    return item.request;
  }

  it('detects and imports a top-level array export, one folder per collection (I6)', () => {
    expect(isHoppscotchCollection(exportAll)).toBe(true);
    const { collection } = importHoppscotchCollection(exportAll);
    expect(collection.items.map((i) => [i.type, i.name])).toEqual([
      ['folder', 'Petstore'],
      ['folder', 'Billing'],
    ]);
    const invoices = requestOf(itemNamed(itemNamed(collection.items, 'Billing').items, 'Invoices'));
    expect(invoices.url).toBe('{{billingUrl}}/invoices');
  });

  it('imports a single-element array as that collection', () => {
    const { collection } = importHoppscotchCollection([exportAll[0]]);
    expect(collection.name).toBe('Petstore');
    expect(collection.auth).toEqual({ type: 'bearer', bearer: { token: '{{token}}' } });
  });

  it('maps collection/folder auth, inherit and headers onto Restura scopes (I5)', () => {
    const { collection, warnings } = importHoppscotchCollection(exportAll[0]);
    expect(collection.auth).toEqual({ type: 'bearer', bearer: { token: '{{token}}' } });

    const admin = itemNamed(collection.items, 'Admin');
    expect(admin.auth).toEqual({
      type: 'basic',
      basic: { username: '{{adminUser}}', password: 'pw' },
    });

    // `inherit` becomes Restura's inherit (auth 'none' resolves to the nearest
    // configured ancestor) without an unsupported-auth warning.
    const stats = requestOf(itemNamed(admin.items, 'Stats'));
    expect(stats.auth.type).toBe('none');
    expect(findInheritedAuth(collection, stats.id)?.type).toBe('basic');
    expect(warnings.filter((w) => w.kind === 'unsupported-auth')).toEqual([]);

    // Collection + folder headers reach every descendant; the closer scope wins.
    expect(stats.headers.map((h) => [h.key, h.value])).toEqual([
      ['X-Client', 'restura'],
      ['X-Scope', 'admin'],
    ]);
    const getPet = requestOf(itemNamed(collection.items, 'Get pet'));
    expect(getPet.headers.map((h) => [h.key, h.value])).toEqual([
      ['X-Trace', '{{trace}}'],
      ['X-Client', 'override'],
    ]);

    // An explicit "None" under an authenticated parent is kept as such.
    expect(warnings).toEqual([]);
  });

  it('rewrites <<var>> to {{var}} in every templated field, not in scripts (I6)', () => {
    const { collection } = importHoppscotchCollection(exportAll[0]);
    const getPet = requestOf(itemNamed(collection.items, 'Get pet'));
    expect(getPet.url).toBe('{{baseUrl}}/pets/{{petId}}');
    expect(getPet.params[0]?.value).toBe('{{limit}}');
    expect(getPet.body.raw).toBe('{"owner":"{{owner}}"}');
    expect(getPet.preRequestScript).toBe('const flags = 1 << 2;');
    expect(JSON.stringify(collection)).not.toMatch(/<<\w+>>/);
  });

  it('reads OAuth 2 settings nested under grantTypeInfo (I6)', () => {
    const { collection } = importHoppscotchCollection(exportAll[0]);
    const authCode = requestOf(itemNamed(collection.items, 'OAuth nested'));
    expect(authCode.auth).toEqual({
      type: 'oauth2',
      oauth2: {
        accessToken: 'tok-1',
        grantType: 'authorization_code',
        clientId: '{{clientId}}',
        clientSecret: 'shh',
        authorizationUrl: '{{authBase}}/authorize',
        tokenUrl: '{{authBase}}/token',
        scope: 'read write',
      },
    });
    // Hoppscotch names the client-credentials token endpoint `authEndpoint`.
    const cc = requestOf(itemNamed(collection.items, 'Client credentials'));
    expect(cc.auth.oauth2).toMatchObject({
      grantType: 'client_credentials',
      clientId: 'svc',
      tokenUrl: 'https://auth.example.com/oauth/token',
      scope: 'jobs',
    });
    expect(cc.auth.oauth2?.authorizationUrl).toBeUndefined();
  });

  it('never writes untrusted keys onto prototypes while rewriting', () => {
    const hostile = JSON.parse(
      '{"v":2,"name":"P","folders":[],"requests":[],"__proto__":{"polluted":"<<x>>"}}'
    );
    importHoppscotchCollection(hostile);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('Hoppscotch explicit No Auth below an authenticated parent', () => {
  const request = (name: string, auth: Record<string, unknown>) => ({
    v: '6',
    endpoint: '<<baseUrl>>/x',
    name,
    params: [],
    headers: [],
    method: 'GET',
    auth,
    preRequestScript: '',
    testScript: '',
    body: { contentType: null, body: null },
    requestVariables: [],
  });
  const fixture = {
    v: 2,
    name: 'Guarded',
    folders: [
      {
        v: 2,
        name: 'Public folder',
        folders: [],
        requests: [request('Under none folder', { authType: 'inherit', authActive: true })],
        auth: { authType: 'none', authActive: true },
        headers: [],
      },
    ],
    requests: [
      request('Explicit none', { authType: 'none', authActive: true }),
      request('Disabled auth', { authType: 'bearer', authActive: false, token: 'x' }),
      request('Inheriting', { authType: 'inherit', authActive: true }),
    ],
    auth: { authType: 'bearer', authActive: true, token: '<<token>>' },
    headers: [],
  };

  function idOf(items: CollectionItem[] | undefined, name: string): string {
    for (const item of items ?? []) {
      if (item.type === 'request' && item.name === name && item.request) return item.request.id;
      const nested = item.items ? idOf(item.items, name) : '';
      if (nested) return nested;
    }
    return '';
  }

  it('sends an explicit no-auth request, or one in such a folder, without the parent credential', () => {
    const { collection } = importHoppscotchCollection(fixture);
    for (const name of ['Explicit none', 'Disabled auth', 'Under none folder']) {
      const id = idOf(collection.items, name);
      expect(id).not.toBe('');
      expect(postmanBlockedReasonFor(collection, id, 'test')).toBeUndefined();
      expect(findInheritedAuth(collection, id)).toBeUndefined();
    }
    expect(findInheritedAuth(collection, idOf(collection.items, 'Inheriting'))?.type).toBe(
      'bearer'
    );
  });

  it('does not mark an explicit no-auth request when nothing above it is configured', () => {
    const { collection } = importHoppscotchCollection({ ...fixture, auth: undefined });
    const id = idOf(collection.items, 'Explicit none');
    expect(postmanBlockedReasonFor(collection, id, 'test')).toBeUndefined();
    expect(JSON.stringify(collection)).not.toContain('noauth');
  });
});

describe('Hoppscotch unsupported auth below an authenticated parent', () => {
  const request = (name: string, auth: Record<string, unknown>) => ({
    v: '6',
    endpoint: 'https://api.example.com/x',
    name,
    params: [],
    headers: [],
    method: 'GET',
    auth,
    preRequestScript: '',
    testScript: '',
    body: { contentType: null, body: null },
    requestVariables: [],
  });
  const fixture = (withParentAuth: boolean) => ({
    v: 2,
    name: 'Unsupported',
    folders: [
      {
        v: 2,
        name: 'Hawk folder',
        folders: [],
        requests: [request('Under hawk folder', { authType: 'inherit', authActive: true })],
        auth: { authType: 'hawk', authActive: true, authId: 'id', authKey: 'k-secret' },
        headers: [],
      },
    ],
    requests: [
      request('Magic call', { authType: 'magic-token', authActive: true, token: 'm-secret' }),
      request('Inheriting', { authType: 'inherit', authActive: true }),
    ],
    ...(withParentAuth ? { auth: { authType: 'bearer', authActive: true, token: 'parent' } } : {}),
    headers: [],
  });

  function idOf(items: CollectionItem[] | undefined, name: string): string {
    for (const item of items ?? []) {
      if (item.type === 'request' && item.name === name && item.request) return item.request.id;
      const nested = item.items ? idOf(item.items, name) : '';
      if (nested) return nested;
    }
    return '';
  }

  it('refuses to send the parent credential instead of the unsupported auth', () => {
    const { collection, warnings } = importHoppscotchCollection(fixture(true));
    expect(
      postmanBlockedReasonFor(collection, idOf(collection.items, 'Magic call'), 'test')
    ).toMatch(/magic-token/);
    expect(
      postmanBlockedReasonFor(collection, idOf(collection.items, 'Under hawk folder'), 'test')
    ).toMatch(/hawk/);
    expect(
      postmanBlockedReasonFor(collection, idOf(collection.items, 'Inheriting'), 'test')
    ).toBeUndefined();
    // The unsupported-auth warning is kept; no credential value reaches the marker.
    expect(warnings).toContainEqual(
      expect.objectContaining({ kind: 'unsupported-auth', authType: 'magic-token' })
    );
    expect(JSON.stringify(collection)).not.toMatch(/m-secret|k-secret/);
  });

  it('leaves an unsupported auth with nothing configured above sendable', () => {
    const { collection } = importHoppscotchCollection(fixture(false));
    expect(
      postmanBlockedReasonFor(collection, idOf(collection.items, 'Magic call'), 'test')
    ).toBeUndefined();
    expect(
      postmanBlockedReasonFor(collection, idOf(collection.items, 'Under hawk folder'), 'test')
    ).toBeUndefined();
    expect(JSON.stringify(collection)).not.toContain('_postman');
  });

  it('keeps the marker through the store migration (migrateCollectionAuth)', () => {
    const { collection } = importHoppscotchCollection(fixture(true));
    useCollectionStore.getState().addCollection(collection);
    const stored = useCollectionStore.getState().collections.find((c) => c.id === collection.id);
    if (!stored) throw new Error('collection was not stored');
    expect(postmanBlockedReasonFor(stored, idOf(stored.items, 'Magic call'), 'test')).toMatch(
      /magic-token/
    );
    useCollectionStore.getState().removeCollection(collection.id);
  });

  it('keeps the marker through desktop secret-handle conversion', async () => {
    vi.resetModules();
    let n = 0;
    const store = async () => ({ ok: true as const, id: `h-${++n}` });
    vi.doMock('@/lib/shared/platform', () => ({
      isElectron: () => true,
      getElectronAPI: () => ({
        secrets: { store, storeMany: storeManyFrom(store) },
      }),
    }));
    try {
      const { convertCollectionSecretsToHandles } = await import(
        '@/lib/shared/secretRef-migrations'
      );
      const { collection } = importHoppscotchCollection(fixture(true));
      const converted = await convertCollectionSecretsToHandles(collection);
      expect(converted.auth?.bearer?.token).toEqual(expect.objectContaining({ kind: 'handle' }));
      expect(
        postmanBlockedReasonFor(converted, idOf(converted.items, 'Magic call'), 'test')
      ).toMatch(/magic-token/);
      expect(
        postmanBlockedReasonFor(converted, idOf(converted.items, 'Inheriting'), 'test')
      ).toBeUndefined();
    } finally {
      vi.doUnmock('@/lib/shared/platform');
    }
  });

  it('exports the unsupported node to Postman as noauth, never as a Postman auth type', () => {
    const { collection } = importHoppscotchCollection(fixture(true));
    const { collection: v21 } = exportPostmanV21(collection);
    // Round-trip through JSON: assert on the wire shape, not the export types.
    const doc: unknown = JSON.parse(JSON.stringify(v21));
    const json = JSON.stringify(doc);
    expect(json).not.toMatch(/hoppscotch:|"hawk"|magic-token/);
    expect(doc).toMatchObject({
      item: expect.arrayContaining([
        expect.objectContaining({ name: 'Hawk folder', auth: { type: 'noauth' } }),
        expect.objectContaining({
          name: 'Magic call',
          request: expect.objectContaining({ auth: { type: 'noauth' } }),
        }),
      ]),
    });
  });
});

describe('Hoppscotch nodes without a name', () => {
  it('get a placeholder, so the store accepts the import', () => {
    const { collection } = importHoppscotchCollection({
      v: 2,
      name: '',
      folders: [],
      requests: [{ v: '1', name: '', method: 'GET', endpoint: 'https://x.test' }],
    });
    expect(collection.name).toBe('Unnamed Folder');
    expect(collection.items[0]?.name).toBe('Unnamed Request');
    expect(validateImportedCollection(collection)).toEqual({ ok: true });
  });
});

describe('Hoppscotch request bodies', () => {
  function importedBody(body: unknown) {
    const { collection, warnings } = importHoppscotchCollection({
      name: 'C',
      requests: [{ name: 'R', url: 'https://a.test', body }],
    });
    const request = collection.items[0]?.request as HttpRequest;
    const { formData, ...rest } = request.body;
    const rows = formData?.map((f) => [f.key, f.value, f.type, f.enabled]);
    return {
      url: request.url,
      body: { ...rest, ...(rows ? { rows } : {}) },
      warnings: warnings.map((w) => w.kind),
    };
  }

  it.each<[string | null, unknown, object]>([
    ['application/json', { a: 1 }, { type: 'json', raw: '{"a":1}' }],
    ['application/json', null, { type: 'json', raw: '' }],
    ['application/xml', '<a/>', { type: 'xml', raw: '<a/>' }],
    ['application/xml', null, { type: 'xml', raw: '' }],
    ['text/plain', 'hi', { type: 'text', raw: 'hi' }],
    ['text/html', null, { type: 'text', raw: '' }],
    ['application/octet-stream+binary', null, { type: 'binary' }],
    [
      // Bulk-edit text: `#` turns a row off, quotes hold special characters.
      'application/x-www-form-urlencoded',
      'a: 1\n#b: 2\n#\n\n"c:d": "x\\ny"\n"bad\\q": z\nflag',
      {
        type: 'x-www-form-urlencoded',
        rows: [
          ['a', '1', 'text', true],
          ['b', '2', 'text', false],
          ['c:d', 'x\ny', 'text', true],
          ['"bad\\q"', 'z', 'text', true],
          ['flag', '', 'text', true],
        ],
      },
    ],
    [
      'application/x-www-form-urlencoded',
      [{ key: 'a', value: '1' }, { key: 'b', active: false }, 'junk'],
      {
        type: 'x-www-form-urlencoded',
        rows: [
          ['a', '1', 'text', true],
          ['b', '', 'text', false],
          ['', '', 'text', true],
        ],
      },
    ],
    ['application/x-www-form-urlencoded', null, { type: 'x-www-form-urlencoded', rows: [] }],
    [
      // The file itself can't be exported: its row stays, to pick the file again.
      'multipart/form-data',
      [
        { key: 'avatar', active: true, isFile: true, value: [{}] },
        { key: 'title', active: false, isFile: false, value: 'x' },
        {},
      ],
      {
        type: 'form-data',
        rows: [
          ['avatar', '', 'file', true],
          ['title', 'x', 'text', false],
          ['', '', 'text', true],
        ],
      },
    ],
    ['multipart/form-data', null, { type: 'form-data', rows: [] }],
    [null, null, { type: 'none' }],
  ])('reads a %s body holding %j', (contentType, content, body) => {
    expect(importedBody({ contentType, body: content })).toEqual({
      url: 'https://a.test',
      body,
      warnings: [],
    });
  });

  it.each([{ contentType: 'image/png', body: 'x' }, { contentType: 7 }])(
    'reports a body it cannot read: %j',
    (body) => {
      expect(importedBody(body)).toMatchObject({
        body: { type: 'none' },
        warnings: ['unrecognized-body'],
      });
    }
  );
});

it('imports sparse Hoppscotch data: rows without a flag, variables without a value', () => {
  const { collection } = importHoppscotchCollection({
    name: 'C',
    variables: [{ key: 'old', value: 'v' }, { key: 'blank' }],
    requests: [{ name: 'R', headers: [{ key: 'X-A', value: '1', description: 'why' }] }],
  });
  expect(collection.variables?.map((v) => [v.key, v.value])).toEqual([
    ['old', 'v'],
    ['blank', ''],
  ]);
  const request = collection.items[0]?.request as HttpRequest;
  expect(request.url).toBe('');
  expect(request.headers).toMatchObject([
    { key: 'X-A', value: '1', enabled: true, description: 'why' },
  ]);
  expect(isHoppscotchEnvironment(null)).toBe(false);
});
