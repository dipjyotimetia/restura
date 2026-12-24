import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection, CollectionItem, HttpRequest } from '@/types';
import { exportBrunoCollection } from '../bruno-exporter';
import { importBrunoCollection } from '../importers';

const bru = (extra = '', head = 'get {\n  url: {{host}}/users?dry=true&x=a b\n}') =>
  `meta {\n  name: Users\n  type: http\n  seq: 1\n}\n\n${head}\n\n${extra}`;
const QUERY = 'params:query {\n  dry: true\n  x: a b\n  ~off: 1\n}\n';

const requestOf = (items: CollectionItem[], name: string): HttpRequest => {
  const all = (list: CollectionItem[]): CollectionItem[] =>
    list.flatMap((i) => [i, ...all(i.items ?? [])]);
  const hit = all(items).find((i) => i.name === name && i.request);
  if (hit?.request?.type !== 'http') throw new Error(`no request ${name}`);
  return hit.request;
};
const single = async (content: string) => {
  const result = await importBrunoCollection({ kind: 'single', content });
  return { request: requestOf(result.collection.items, 'Users'), warnings: result.warnings };
};
const directory = (files: Record<string, string>) =>
  importBrunoCollection({
    kind: 'directory',
    entries: Object.entries(files).map(([relativePath, content]) => ({ relativePath, content })),
  });

describe('Bruno query parameters', () => {
  it('imports a query that is in the URL and in params:query once', async () => {
    const { request } = await single(bru(QUERY));
    expect(request.url).toBe('{{host}}/users');
    expect(request.params.map((p) => [p.key, p.value, p.enabled])).toEqual([
      ['dry', 'true', true],
      ['x', 'a b', true],
      ['off', '1', false],
    ]);
  });

  it('exports the query in both places, as Bruno does, and reads it back', async () => {
    const { request } = await single(bru(QUERY));
    const collection: Collection = {
      id: 'c',
      name: 'C',
      items: [{ id: 'i', name: 'Users', type: 'request', request }],
    };
    const out = await exportBrunoCollection(collection);
    if (out.kind !== 'directory') throw new Error('expected files');
    const file = out.entries.find((e) => e.relativePath === 'Users.bru')?.content ?? '';
    expect(file).toContain('url: {{host}}/users?dry=true&x=a b\n');
    const back = requestOf((await importBrunoCollection(out)).collection.items, 'Users');
    expect(back.url).toBe(request.url);
    expect(back.params.map((p) => p.key)).toEqual(['dry', 'x', 'off']);
  });
});

describe('Bruno request details', () => {
  it('keeps the case of a custom method in both directions', async () => {
    const { request } = await single(bru('', 'http {\n  method: PURGE\n  url: http://h/\n}'));
    expect(request.method).toBe('PURGE');
    const out = await exportBrunoCollection({
      id: 'c',
      name: 'C',
      items: [{ id: 'i', name: 'Users', type: 'request', request }],
    });
    if (out.kind !== 'directory') throw new Error('expected files');
    const back = requestOf((await importBrunoCollection(out)).collection.items, 'Users');
    expect(back.method).toBe('PURGE');
  });

  it('maps the settings Restura has', async () => {
    const { request } = await single(
      bru('settings {\n  followRedirects: false\n  maxRedirects: 3\n  timeout: 2500\n}\n')
    );
    expect(request.settings).toEqual({ followRedirects: false, maxRedirects: 3, timeout: 2500 });
    const plain = await single(bru('settings {\n  encodeUrl: true\n  timeout: 0\n}\n'));
    expect(plain.request.settings).toBeUndefined();
  });

  it('keeps an OAuth 2.0 header prefix and reports a token placed in the URL', async () => {
    const oauth = (extra: string) =>
      bru(
        `auth:oauth2 {\n  grant_type: client_credentials\n  ${extra}\n}\n`,
        'get {\n  url: http://h/\n  auth: oauth2\n}'
      );
    const token = await single(oauth('token_header_prefix: Token'));
    expect(token.request.auth.oauth2?.tokenType).toBe('Token');
    expect(token.warnings).toEqual([]);
    const url = await single(oauth('token_placement: url'));
    expect(url.request.auth.oauth2?.tokenType).toBeUndefined();
    expect(url.warnings).toMatchObject([{ construct: 'oauth2-token-placement' }]);

    const auth: AuthConfig = token.request.auth;
    const out = await exportBrunoCollection({
      id: 'c',
      name: 'C',
      items: [{ id: 'i', name: 'Users', type: 'request', request: { ...token.request, auth } }],
    });
    if (out.kind !== 'directory') throw new Error('expected files');
    expect(out.entries.map((e) => e.content).join('')).toContain('token_header_prefix: Token');
  });

  it('names the file of a file body it cannot read', async () => {
    const head = 'post {\n  url: http://h/\n  body: file\n}';
    const { request, warnings } = await single(
      bru('body:file {\n  file: @file(a/logo.png) @contentType(image/png)\n}\n', head)
    );
    expect(request.body).toEqual({ type: 'binary' });
    expect(warnings).toMatchObject([{ construct: 'body-file' }]);
  });
});

describe('Bruno zip with a top folder', () => {
  const files = {
    'bruno.json': '{"version":"1","name":"Shop","type":"collection"}',
    'collection.bru':
      'headers {\n  X-Team: core\n}\n\nauth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: t1\n}\n',
    'environments/dev.bru': 'vars {\n  host: http://h\n}\n',
    'users/list.bru': bru(QUERY),
  };
  const under = (folder: string) =>
    Object.fromEntries(Object.entries(files).map(([path, text]) => [`${folder}/${path}`, text]));

  it.each(['Shop', 'repo-main/api'])('reads the collection inside %s/', async (folder) => {
    const result = await directory({ ...under(folder), [`${folder}/._collection.bru`]: 'junk' });
    expect(result.collection.name).toBe('Shop');
    expect(result.collection.auth).toMatchObject({ type: 'bearer', bearer: { token: 't1' } });
    expect(result.environments?.map((e) => e.name)).toEqual(['dev']);
    expect(result.collection.items.map((i) => i.name)).toEqual(['users']);
    const request = requestOf(result.collection.items, 'Users');
    expect(request.headers.map((h) => h.key)).toEqual(['X-Team']);
    expect(result.warnings).toEqual([]);
  });

  it('names request files outside the collection folder', async () => {
    const extra = Object.fromEntries(['a', 'b', 'c', 'd'].map((n) => [`old/${n}.bru`, bru()]));
    const result = await directory({ ...under('Shop'), ...extra });
    expect(result.warnings).toMatchObject([
      { construct: 'outside-collection', detail: expect.stringContaining('4 request file(s)') },
    ]);
  });

  it('keeps the folders when there is no collection file, and refuses more than one', async () => {
    const bare = await directory({ 'x/a.bru': bru() });
    expect(bare.collection.items.map((i) => i.name)).toEqual(['x']);
    await expect(directory({ ...under('one'), ...under('two') })).rejects.toThrow(
      '2 Bruno collections (one, two)'
    );
    const flat = await directory({ 'collection.bru': files['collection.bru'], 'a.bru': bru() });
    expect(flat.collection.auth?.type).toBe('bearer');
  });
});
