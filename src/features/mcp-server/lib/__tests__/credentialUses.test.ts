import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '@/types';
import { collectionHasAuth, credentialUses, effectiveAuth } from '../credentialUses';

const BEARER = { type: 'bearer', bearer: { token: '{{t}}' } } as never;
const NO_AUTH = { type: 'none', inherit: false } as never;
const saved = (id: string, request: object = {}): CollectionItem =>
  ({
    id,
    name: id,
    type: 'request',
    request: { id: `r-${id}`, url: 'https://api.test', auth: { type: 'none' }, ...request },
  }) as never;
const folder = (id: string, over: Partial<CollectionItem>): CollectionItem => ({
  id,
  name: id,
  type: 'folder',
  ...over,
});
const collectionOf = (items: CollectionItem[], over: Partial<Collection> = {}): Collection => ({
  id: 'c',
  name: 'C',
  items,
  ...over,
});
const carried = (collection: Collection, folderId?: string, items = collection.items) =>
  credentialUses({ collection, folderId, items }, []).map(
    ({ name, carries, isOff }) => `${name}: ${carries.text}${isOff ? ' (off)' : ''}`
  );

describe('auth', () => {
  it("prefers a request's own configured auth over what it inherits", () => {
    const inherited = { type: 'basic', basic: { username: 'u', password: 'p' } } as never;
    expect(effectiveAuth(saved('x', { auth: BEARER }), inherited)).toBe(BEARER);
    expect(effectiveAuth(saved('x'), inherited)).toBe(inherited);
    expect(effectiveAuth({ request: undefined }, undefined)).toBeUndefined();
  });

  it('hands down the nearest auth, and nothing from No Auth, however it was marked', () => {
    const collection = collectionOf(
      [
        saved('inherits'),
        saved('own', { auth: NO_AUTH }),
        { ...saved('imported'), _postman: { noauth: true } } as never,
        folder('empty', {}),
        folder('open', { auth: NO_AUTH, items: [folder('deep', { items: [saved('below')] })] }),
        folder('basic', {
          auth: { type: 'basic', basic: { username: 'u', password: 'p' } },
          items: [saved('nearest')],
        }),
      ],
      { auth: BEARER }
    );
    expect(carried(collection)).toEqual([
      'inherits: bearer credentials',
      'nearest: basic credentials',
    ]);
  });

  it('gives an item the auth of the place it is put in', () => {
    const collection = collectionOf(
      [
        folder('open', { auth: NO_AUTH, items: [folder('deep', { items: [] })] }),
        folder('basic', { auth: { type: 'basic', basic: { username: 'u', password: 'p' } } }),
      ],
      { auth: BEARER }
    );
    const item = [saved('x')];
    expect(carried(collection, undefined, item)).toEqual(['x: bearer credentials']);
    expect(carried(collection, 'basic', item)).toEqual(['x: basic credentials']);
    expect(carried(collection, 'deep', item)).toEqual([]);
    expect(carried(collection, 'missing', item)).toEqual(['x: bearer credentials']);
  });

  it('finds auth anywhere in a collection', () => {
    expect(collectionHasAuth(collectionOf([], { auth: BEARER }))).toBe(true);
    const deep = folder('f', { items: [saved('x', { auth: BEARER })] });
    expect(collectionHasAuth(collectionOf([folder('g', {}), deep]))).toBe(true);
    expect(collectionHasAuth(collectionOf([saved('x')]))).toBe(false);
  });
});

describe('credentials in the request itself', () => {
  const of = (request: object) => carried(collectionOf([saved('r', request)]));

  it('tells rows that are off apart, also in an import that is not well formed', () => {
    const headers = [
      undefined,
      { key: 42, enabled: true },
      { key: 'Authorization', value: 'x', enabled: false },
      { key: 'Cookie', value: '', enabled: true },
      { key: '  X-Api-Key ', value: 'k', enabled: true },
      { key: 'Accept', value: 'a', enabled: true },
    ];
    expect(of({ headers })).toEqual([
      'r: the “Authorization” header (off)',
      'r: the “X-Api-Key” header',
    ]);
    expect(of({ headers: 'not a list' })).toEqual([]);
    expect(carried(collectionOf([{ id: 'x', name: 'x', type: 'request' } as never]))).toEqual([]);
  });

  it('reads a row marked secret, one named by a variable, and form fields', () => {
    const row = (key: string, over: object = {}) => ({ key, value: 'v', enabled: true, ...over });
    expect(
      of({
        headers: [
          row('X-Note', { secret: true }),
          row('{{name}}', { value: '{{v}}' }),
          row('{{name}}'),
        ],
      })
    ).toEqual(['r: the “X-Note” header', 'r: the “{{name}}” header']);
    const formData = [row('password'), row('note', { value: '{{apiKey}}' })];
    expect(of({ body: { type: 'form-data', formData } })).toEqual([
      'r: the “password” field',
      'r: {{apiKey}}',
    ]);
  });

  it('names the proxy that gets a proxy login', () => {
    const proxy = { enabled: true, type: 'http', host: 'proxy.test', port: 3128 };
    const auth = { username: 'me', password: '{{proxyPassword}}' };
    const uses = (settings: object) =>
      credentialUses({ collection: collectionOf([]), items: [saved('r', { settings })] }, []);
    expect(uses({ proxy: { ...proxy, auth } })).toEqual([
      expect.objectContaining({
        url: 'http://proxy.test:3128',
        isLiteral: false,
        secrets: new Set(['proxyPassword']),
      }),
    ]);
    expect(uses({ proxy })).toEqual([]);
    expect(uses({ proxy: { ...proxy, auth, enabled: false } })).toEqual([]);
  });

  it('leaves out text that is not sent', () => {
    const text = '{{apiKey}}';
    expect(of({ name: text, description: text, preRequestScript: text })).toEqual([]);
    expect(of({ headers: [{ key: 'X', value: text, enabled: false }] })).toEqual([]);
    expect(of({ body: { type: 'none', raw: `${text} {"password":"x"}` } })).toEqual([]);
  });
});
