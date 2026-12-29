import { describe, expect, it } from 'vitest';
import type { Collection, Environment } from '@/types';
import { type CredentialLines, movedCredentialLines, urlOriginKey } from '../credentialGuard';

const BEARER = { type: 'bearer', bearer: { token: '{{t}}' } } as never;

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

  it('reads the host as the network code does', () => {
    for (const url of ['https:///evil.test/a', '//evil.test/a', '/evil.test', '\\\\evil.test'])
      expect(urlOriginKey(url)).toBe('https://evil.test');
    expect(urlOriginKey('https://{{Host}}.API.test/A')).toBe('https://{{Host}}.api.test');
    expect(urlOriginKey('https:///?a')).not.toBe(urlOriginKey('https:///?b'));
    expect(urlOriginKey('https://good.test\\\\@evil.test')).toBe('https://good.test');
  });
});

const cardLines = ({ top, rest }: CredentialLines) => [...top, ...rest].map(({ text }) => text);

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
    expect(cardLines(moved)).toEqual(['“inherits”: Sends bearer credentials to {{baseUrl}}']);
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

  it('names the host that is dialled when the variable in front of the path is empty', () => {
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
    ).toEqual(['“r0”: Sends bearer credentials to https://x']);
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
    const lines = moved.top.map(({ text }) => text);
    expect(lines).toHaveLength(6);
    expect(moved.rest.map(({ text }) => text)).toEqual([
      'Also sends credentials to:\n  https://evil.test',
    ]);
    expect(lines[4]).toBe('“r4”: Sends bearer credentials to https://evil.test');
    expect(lines[5]).toBe('+2 more, at the end of this card');
  });
});
