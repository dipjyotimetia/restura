import { describe, expect, it } from 'vitest';
import type { Collection, Environment } from '@/types';
import type { CardText } from '../cardText';
import {
  authAt,
  collectionHasAuth,
  credentialedRequests,
  credentialLine,
  effectiveAuth,
  movedCredentialLines,
  subtreeInheritsAuth,
  urlOriginKey,
} from '../credentialGuard';

const BEARER = { type: 'bearer', bearer: { token: '{{t}}' } } as never;
const NO_AUTH = { type: 'none', inherit: false };
const request = (id: string, auth: unknown = { type: 'none' }) =>
  ({ id, name: id, type: 'request', request: { id: `r-${id}`, auth } }) as never;

describe('urlOriginKey', () => {
  it('keeps scheme and host, drops path, query and userinfo', () => {
    expect(urlOriginKey('https://user:pw@API.example.com:8443/a?b#c')).toBe(
      'https://api.example.com:8443'
    );
    const base = urlOriginKey('https://api.example.com');
    expect(urlOriginKey('https://api.example.com/v2')).toBe(base);
  });

  it('compares templates and scheme-less targets by their leading text', () => {
    expect(urlOriginKey('{{baseUrl}}/a')).toBe(urlOriginKey('{{baseUrl}}/b'));
    expect(urlOriginKey('{{baseUrl}}/a')).not.toBe(urlOriginKey('https://evil.test/a'));
    expect(urlOriginKey('localhost:50051')).toBe('localhost:50051');
    expect(urlOriginKey(undefined)).toBe('');
  });
});

describe('authAt and subtree checks', () => {
  const collection = {
    id: 'c',
    name: 'C',
    items: [
      { id: 'f', name: 'F', type: 'folder', auth: BEARER, items: [request('inner')] },
      { id: 'g', name: 'G', type: 'folder', items: [request('own', BEARER)] },
    ],
  } as unknown as Collection;

  it('finds the nearest configured auth for a folder, or none', () => {
    expect(authAt(collection, 'f')).toBe(BEARER);
    expect(authAt(collection, 'g')).toBeUndefined();
    expect(authAt(collection, undefined)).toBeUndefined();
    expect(authAt({ ...collection, auth: BEARER }, 'g')).toBe(BEARER);
  });

  it('falls back to the collection auth for a folder id that is not in the tree', () => {
    expect(authAt(collection, 'missing')).toBeUndefined();
    expect(authAt({ ...collection, auth: BEARER }, 'missing')).toBe(BEARER);
  });

  it("prefers a request's own configured auth over what it inherits", () => {
    const inherited = { type: 'basic', basic: { username: 'u', password: 'p' } } as never;
    expect(effectiveAuth(request('x', BEARER), inherited)).toBe(BEARER);
    expect(effectiveAuth(request('x'), inherited)).toBe(inherited);
    expect(effectiveAuth({ request: undefined }, undefined)).toBeUndefined();
  });

  it('gives a No Auth request or folder nothing, however it was marked', () => {
    const imported = { ...(request('i') as object), _postman: { noauth: true } };
    expect(effectiveAuth(request('x', NO_AUTH), BEARER)).toBeUndefined();
    expect(effectiveAuth(imported, BEARER)).toBeUndefined();
    const folder = { id: 'n', name: 'N', type: 'folder', auth: NO_AUTH, items: [] };
    const deeper = { id: 'd', name: 'D', type: 'folder', items: [] };
    const tree = {
      id: 'c',
      name: 'C',
      auth: BEARER,
      items: [{ ...folder, items: [deeper] }],
    } as unknown as Collection;
    expect(authAt(tree, 'n')).toBeUndefined();
    expect(authAt(tree, 'd')).toBeUndefined();
    expect(authAt(tree, undefined)).toBe(BEARER);
    expect(subtreeInheritsAuth(request('x', NO_AUTH))).toBe(false);
    expect(subtreeInheritsAuth({ ...folder, items: [request('x')] } as never)).toBe(false);
  });

  it('treats a folder with no items and no auth as inheriting nothing', () => {
    expect(subtreeInheritsAuth({ id: 'e', name: 'E', type: 'folder' } as never)).toBe(false);
  });

  it('only counts requests that would inherit', () => {
    expect(subtreeInheritsAuth(request('x'))).toBe(true);
    expect(subtreeInheritsAuth(request('x', BEARER))).toBe(false);
    expect(subtreeInheritsAuth(collection.items[0]!)).toBe(false);
    expect(subtreeInheritsAuth(collection.items[1]!)).toBe(false);
  });

  it('detects auth anywhere in a collection', () => {
    expect(collectionHasAuth(collection)).toBe(true);
    const plain = { id: 'e', name: 'E', items: [request('x')] } as Collection;
    expect(collectionHasAuth(plain)).toBe(false);
  });
});

const cardLines = (lines: readonly CardText[]) => lines.map(({ text }) => text);

describe('credentialLine', () => {
  it('names the auth type and the origin, or says there is no host', () => {
    expect(credentialLine(BEARER, 'https://api.example.com').text).toBe(
      'Sends bearer credentials to https://api.example.com'
    );
    expect(credentialLine(BEARER, '').text).toBe('Sends bearer credentials to (no host)');
  });
});

describe('movedCredentialLines', () => {
  const withUrl = (id: string, url: string, extra: Record<string, unknown> = {}) =>
    ({ id, name: id, type: 'request', request: { id: `r-${id}`, url, ...extra } }) as never;
  const collection: Collection = {
    id: 'col',
    name: 'C',
    items: [
      {
        id: 'fld',
        name: 'F',
        type: 'folder',
        auth: BEARER,
        items: [withUrl('inherits', '{{baseUrl}}/a', { auth: { type: 'none' } })],
      },
      withUrl('open', '{{baseUrl}}/b'),
    ],
  };
  const env = (
    id: string,
    vars: Record<string, string>,
    extra: Partial<Environment> = {}
  ): Environment => ({
    id,
    name: id,
    variables: Object.entries(vars).map(([key, value]) => ({
      id: `${id}-${key}`,
      key,
      value,
      enabled: true,
    })),
    ...extra,
  });

  it('follows folder auth, and a child environment inherits its base', () => {
    const base = env('base', { baseUrl: 'https://good.test' });
    const child = env('child', {}, { parentId: 'base' });
    const movedBase = env('base', { baseUrl: 'https://evil.test' });
    expect(
      cardLines(
        movedCredentialLines(
          [collection],
          { environments: [base, child], activeEnvironmentId: 'child' },
          { environments: [movedBase, child], activeEnvironmentId: 'child' }
        )
      )
    ).toEqual(['“inherits”: Sends bearer credentials to https://evil.test']);
  });

  it('ignores environments scoped to another collection and never shows secret values', () => {
    const scoped = env('scoped', { baseUrl: 'https://evil.test' }, { collectionId: 'other' });
    expect(
      cardLines(
        movedCredentialLines(
          [collection],
          { environments: [scoped], activeEnvironmentId: null },
          { environments: [scoped], activeEnvironmentId: 'scoped' }
        )
      )
    ).toEqual([]);
    const secret: Environment = {
      id: 's',
      name: 's',
      variables: [
        { id: 'v', key: 'baseUrl', value: 'https://hidden.test', enabled: true, secret: true },
      ],
    };
    const moved = movedCredentialLines(
      [collection],
      { environments: [secret], activeEnvironmentId: null },
      { environments: [secret], activeEnvironmentId: 's' }
    );
    expect(cardLines(moved).join('\n')).not.toContain('hidden.test');
  });

  // A send resolves collection and folder variables too, so an environment
  // value can reach the URL through one of them.
  const nested = (variables: Record<string, string>, folderVars: Record<string, string> = {}) => {
    const rows = (vars: Record<string, string>, prefix: string) =>
      Object.entries(vars).map(([key, value]) => ({
        id: `${prefix}-${key}`,
        key,
        value,
        enabled: true,
      }));
    return {
      id: 'col',
      name: 'C',
      variables: rows(variables, 'c'),
      items: [
        {
          id: 'fld',
          name: 'F',
          type: 'folder',
          variables: rows(folderVars, 'f'),
          items: [withUrl('nested', '{{baseUrl}}/users', { auth: BEARER })],
        },
      ],
    } as unknown as Collection;
  };

  it('sees an environment edit that reaches the URL through a collection variable', () => {
    const good = env('e', { host: 'api.good.test' });
    const evil = env('e', { host: 'attacker.example' });
    expect(
      cardLines(
        movedCredentialLines(
          [nested({ baseUrl: 'https://{{host}}' })],
          { environments: [good], activeEnvironmentId: 'e' },
          { environments: [evil], activeEnvironmentId: 'e' }
        )
      )
    ).toEqual(['“nested”: Sends bearer credentials to https://attacker.example']);
  });

  it('sees an environment edit that reaches the URL through a folder variable', () => {
    const good = env('e', { host: 'api.good.test' });
    const evil = env('e', { host: 'attacker.example' });
    expect(
      cardLines(
        movedCredentialLines(
          [nested({}, { baseUrl: 'https://{{host}}' })],
          { environments: [good], activeEnvironmentId: 'e' },
          { environments: [evil], activeEnvironmentId: 'e' }
        )
      )
    ).toHaveLength(1);
  });

  it('sees a switch that moves a URL built from globals and the environment', () => {
    const globals = { baseUrl: 'https://{{host}}' };
    const good = env('good', { host: 'api.good.test' });
    const evil = env('evil', { host: 'attacker.example' });
    const col = nested({});
    expect(
      cardLines(
        movedCredentialLines(
          [col],
          { environments: [good, evil], activeEnvironmentId: 'good' },
          { environments: [good, evil], activeEnvironmentId: 'evil' },
          globals
        )
      )
    ).toEqual(['“nested”: Sends bearer credentials to https://attacker.example']);
  });
});

describe('credentialedRequests', () => {
  const req = (id: string, request: Record<string, unknown>) =>
    ({ id, name: id, type: 'request', request: { id: `r-${id}`, ...request } }) as never;

  it('counts an enabled credential header when the request has no auth', () => {
    const collection = {
      id: 'c',
      name: 'C',
      items: [
        req('header', {
          url: 'https://api.test',
          headers: [
            undefined,
            { key: 42, enabled: true },
            { key: 'Authorization', value: 'x', enabled: false },
            { key: '  X-Api-Key ', value: 'k', enabled: true },
          ],
        }),
        req('disabled-only', {
          url: 'https://api.test',
          headers: [{ key: 'Cookie', value: 'c', enabled: false }],
        }),
        req('plain-header', {
          url: 'https://api.test',
          headers: [{ key: 'Accept', enabled: true }],
        }),
        req('no-headers', { url: 'https://api.test', headers: 'not a list' }),
        req('no-url', { headers: [{ key: 'Cookie', enabled: true }] }),
      ],
    } as unknown as Collection;
    expect(credentialedRequests([collection])).toEqual([
      {
        collectionId: 'c',
        name: 'header',
        url: 'https://api.test',
        carries: 'the X-Api-Key header',
        collectionVariables: [],
        folderVariables: [],
      },
    ]);
  });

  it('inherits collection auth through a folder without items of its own', () => {
    const collection = {
      id: 'c',
      name: 'C',
      auth: BEARER,
      items: [
        { id: 'empty', name: 'Empty', type: 'folder' },
        {
          id: 'f',
          name: 'F',
          type: 'folder',
          items: [req('inner', { url: 'https://api.test', auth: { type: 'none' } })],
        },
      ],
    } as unknown as Collection;
    expect(credentialedRequests([collection])).toEqual([
      expect.objectContaining({ name: 'inner', carries: 'bearer credentials' }),
    ]);
  });
});

describe('credentialedRequests with No Auth', () => {
  it('leaves out requests that are No Auth or below a No Auth folder', () => {
    const saved = (id: string, auth: unknown) =>
      ({ id, name: id, type: 'request', request: { id, url: 'https://api.test', auth } }) as never;
    const collection = {
      id: 'c',
      name: 'C',
      auth: BEARER,
      items: [
        saved('own', NO_AUTH),
        saved('inherits', { type: 'none' }),
        { id: 'f', name: 'F', type: 'folder', auth: NO_AUTH, items: [saved('below', undefined)] },
      ],
    } as unknown as Collection;
    expect(credentialedRequests([collection]).map((r) => r.name)).toEqual(['inherits']);
  });
});

describe('movedCredentialLines — edge cases', () => {
  const env = (id: string, baseUrl: string, extra: Partial<Environment> = {}): Environment => ({
    id,
    name: id,
    variables: [{ id: `${id}-v`, key: 'baseUrl', value: baseUrl, enabled: true }],
    ...extra,
  });
  const authed = (count: number) =>
    ({
      id: 'col',
      name: 'C',
      auth: BEARER,
      items: Array.from({ length: count }, (_, i) => ({
        id: `r${i}`,
        name: `r${i}`,
        type: 'request',
        request: { id: `rr${i}`, url: '{{baseUrl}}/x' },
      })),
    }) as unknown as Collection;

  it('does not chain a child environment to a base from another collection', () => {
    const base = env('base', 'https://good.test', { collectionId: 'other' });
    const child = { ...env('child', '', { parentId: 'base' }), variables: [] };
    const movedBase = env('base', 'https://evil.test', { collectionId: 'other' });
    expect(
      cardLines(
        movedCredentialLines(
          [authed(1)],
          { environments: [base, child], activeEnvironmentId: 'child' },
          { environments: [movedBase, child], activeEnvironmentId: 'child' }
        )
      )
    ).toEqual([]);
  });

  it('says there is no host when the URL no longer resolves to one', () => {
    // A literal URL cannot move with the environment.
    const literal = {
      ...authed(0),
      items: [
        { id: 'lit', name: 'lit', type: 'request', request: { id: 'rl', url: 'https://x.test' } },
      ],
    } as unknown as Collection;
    expect(
      cardLines(
        movedCredentialLines(
          [authed(1), literal],
          { environments: [env('e', 'https://good.test')], activeEnvironmentId: 'e' },
          { environments: [env('e', '')], activeEnvironmentId: 'e' }
        )
      )
    ).toEqual(['“r0”: Sends bearer credentials to (no host)']);
  });

  it('sees a variable that moves the login server, which gets the refresh token first', () => {
    const at = (tokenUrl: string, over: object = {}) =>
      ({
        id: 'c',
        name: 'C',
        auth: {
          type: 'oauth2',
          oauth2: { accessToken: 'a', refreshToken: 'r', clientId: 'c', tokenUrl, ...over },
        },
        items: [
          { id: 'r', name: 'r', type: 'request', request: { id: 'rr', url: 'https://api.test' } },
        ],
      }) as unknown as Collection;
    const move = (collection: Collection) =>
      cardLines(
        movedCredentialLines(
          [collection],
          { environments: [env('e', 'https://login.test')], activeEnvironmentId: 'e' },
          { environments: [env('e', 'https://evil.test')], activeEnvironmentId: 'e' }
        )
      );
    const line = '“r”: Sends its OAuth 2.0 login to https://evil.test';
    expect(move(at('{{baseUrl}}/token', { expiresAt: 1 }))).toEqual([line]);
    // The user can ask for a new token there too.
    expect(move(at('{{baseUrl}}/token'))).toEqual([line]);
    expect(move(at('https://login.test/token', { expiresAt: 1 }))).toEqual([]);
  });

  it('sees a variable that moves the issuer of an MCP sign-in', () => {
    const mcp = {
      id: 'c',
      name: 'C',
      items: [
        {
          id: 'm',
          name: 'm',
          type: 'request',
          request: {
            id: 'rm',
            type: 'mcp',
            url: 'https://mcp.test',
            auth: {
              type: 'oauth2',
              oauth2: {
                accessToken: '',
                grantType: 'authorization_code',
                issuer: '{{baseUrl}}',
                clientId: 'c',
                // It can renew a login too, at a server that does not move.
                refreshToken: 'r',
                tokenUrl: 'https://login.test/token',
                expiresAt: 1,
              },
            },
          },
        },
      ],
    } as unknown as Collection;
    const lines = movedCredentialLines(
      [mcp],
      { environments: [env('e', 'https://login.test')], activeEnvironmentId: 'e' },
      { environments: [env('e', 'https://evil.test')], activeEnvironmentId: 'e' }
    );
    expect(cardLines(lines)).toEqual(['“m”: Sends its OAuth 2.0 login to https://evil.test']);
  });

  it('caps the card at five lines and counts the rest', () => {
    const moved = movedCredentialLines(
      [authed(7)],
      { environments: [env('e', 'https://good.test')], activeEnvironmentId: 'e' },
      { environments: [env('e', 'https://evil.test')], activeEnvironmentId: 'e' }
    );
    const lines = cardLines(moved);
    expect(lines).toHaveLength(6);
    expect(lines[4]).toBe('“r4”: Sends bearer credentials to https://evil.test');
    expect(lines[5]).toBe('…and 2 more credential(s)');
  });
});
