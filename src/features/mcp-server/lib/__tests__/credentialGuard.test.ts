import { describe, expect, it } from 'vitest';
import type { Collection } from '@/types';
import {
  authAt,
  collectionHasAuth,
  credentialLine,
  effectiveAuth,
  subtreeInheritsAuth,
  urlOriginKey,
} from '../credentialGuard';

const BEARER = { type: 'bearer', bearer: { token: '{{t}}' } } as never;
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
    expect(effectiveAuth(BEARER, inherited)).toBe(BEARER);
    expect(effectiveAuth({ type: 'none' } as never, inherited)).toBe(inherited);
    expect(effectiveAuth(undefined, undefined)).toBeUndefined();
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

describe('credentialLine', () => {
  it('names the auth type and the origin, or says there is no host', () => {
    expect(credentialLine(BEARER, 'https://api.example.com')).toBe(
      'Sends bearer credentials to https://api.example.com'
    );
    expect(credentialLine(BEARER, '')).toBe('Sends bearer credentials to (no host)');
  });
});
