import { attachPostmanSidecar } from '@shared/collections/postman/sidecar';
import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem, FormDataItem, HttpRequest } from '@/types';
import { exportBrunoCollection } from '../bruno-exporter';
import { buildDocModel, docModelToHtml, docModelToMarkdown } from '../docGenerator';
import { exportToInsomnia, exportToOpenAPI } from '../exporters';
import { importBrunoCollection } from '../importers/bruno';
import { importInsomniaCollection } from '../importers/insomnia';

const request = (name: string, over: Partial<HttpRequest> = {}): CollectionItem => ({
  id: name,
  name,
  type: 'request',
  request: {
    id: name,
    name,
    type: 'http',
    method: 'POST',
    url: 'https://a.test/x',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    ...over,
  },
});
const collection = (items: CollectionItem[], over: Partial<Collection> = {}): Collection => ({
  id: 'c',
  name: 'C',
  items,
  ...over,
});
const row = (key: string, value: string) => ({ id: key, key, value, enabled: true });
const field = (key: string, value: string, over: Partial<FormDataItem> = {}): FormDataItem => ({
  ...row(key, value),
  type: 'text',
  ...over,
});
const httpOf = (item: CollectionItem | undefined) => item?.request as HttpRequest;

describe('Bruno export keeps what the collection and folders define', () => {
  const source = collection(
    [
      {
        id: 'f',
        name: 'Users: admin',
        type: 'folder',
        variables: [row('role', 'admin')],
        preRequestScript: 'folderPre();',
        testScript: 'folderTest();',
        items: [
          request('Get', {
            url: 'https://a.test/users/:id',
            pathVariables: [row('id', '7')],
            body: { type: 'x-www-form-urlencoded', raw: 'a=1&b=two%20words' },
          }),
        ],
      },
      {
        id: 'g',
        name: 'Tokens',
        type: 'folder',
        auth: { type: 'bearer', bearer: { token: '{{t}}' } },
        items: [request('List')],
      },
    ],
    {
      auth: { type: 'basic', basic: { username: 'u', password: '{{p}}' } },
      preRequestScript: 'collectionPre();',
    }
  );

  it('survives a round trip', async () => {
    const exported = await exportBrunoCollection(source);
    if (exported.kind !== 'directory') throw new Error('expected a directory');
    const { collection: back, warnings } = await importBrunoCollection({
      kind: 'directory',
      entries: exported.entries,
    });

    expect(back.auth).toEqual({ type: 'basic', basic: { username: 'u', password: '{{p}}' } });
    expect(back.preRequestScript).toBe('collectionPre();');
    const [users, tokens] = back.items;
    expect(users).toMatchObject({
      name: 'Users: admin',
      preRequestScript: 'folderPre();',
      testScript: 'folderTest();',
    });
    expect(users?.auth).toBeUndefined();
    expect(users?.variables?.map((v) => [v.key, v.value])).toEqual([['role', 'admin']]);
    expect(httpOf(users?.items?.[0]).url).toBe('https://a.test/users/7');
    expect(httpOf(users?.items?.[0]).body.formData?.map((f) => [f.key, f.value])).toEqual([
      ['a', '1'],
      ['b', 'two words'],
    ]);
    expect(tokens?.auth).toEqual({ type: 'bearer', bearer: { token: '{{t}}' } });
    // Nothing reads as a deliberate "no auth": the requests still inherit.
    expect(warnings).toEqual([]);
  });

  it('says inherit only below configured auth, and none where that was chosen', async () => {
    const refused = attachPostmanSidecar(request('Open'), { noauth: true });
    const text = async (c: Collection, path: string) => {
      const out = await exportBrunoCollection(c);
      if (out.kind !== 'directory') throw new Error('expected a directory');
      return out.entries.find((e) => e.relativePath === path)?.content ?? '';
    };
    expect(await text(source, 'Users_admin/Get.bru')).toContain('auth: inherit');
    expect(await text(source, 'Users_admin/folder.bru')).toContain('mode: inherit');
    expect(await text(collection([request('Free')]), 'Free.bru')).not.toContain('auth:');
    expect(await text(collection([refused], { auth: source.auth }), 'Open.bru')).toContain(
      'auth: none'
    );
  });

  it("never writes a request over a folder's settings file", async () => {
    const out = await exportBrunoCollection(
      collection([{ id: 'f', name: 'F', type: 'folder', items: [request('folder')] }])
    );
    if (out.kind !== 'directory') throw new Error('expected a directory');
    expect(out.entries.map((e) => e.relativePath)).toEqual([
      'bruno.json',
      'F/folder.bru',
      'F/folder-2.bru',
    ]);
  });
});

describe('Insomnia export', () => {
  it('writes no body for a request without one, and keeps path variables', () => {
    const exported = exportToInsomnia(
      collection([request('Get', { url: 'https://a.test/:id', pathVariables: [row('id', '7')] })])
    );
    const back = httpOf(importInsomniaCollection(exported).collection.items[0]);
    expect(back.body).toEqual({ type: 'none' });
    expect(back.pathVariables?.map((v) => [v.key, v.value])).toEqual([['id', '7']]);
  });
});

describe('OpenAPI export', () => {
  type Operation = {
    servers?: Array<{ url: string }>;
    parameters?: Array<{ name: string; in: string }>;
    requestBody?: { content: Record<string, { schema: object; example?: unknown }> };
  };
  type Doc = { servers: Array<{ url: string }>; paths: Record<string, Record<string, Operation>> };
  const exportDoc = (c: Collection, warnings?: string[]) => exportToOpenAPI(c, warnings) as Doc;

  it('turns variables in the path into parameters and the base variable into the server', () => {
    const doc = exportDoc(
      collection(
        [
          request('A', { url: '{{baseUrl}}/users/{{userId}}?x=1' }),
          request('B', {
            url: 'https://b.test/items/{{item-id}}/:part',
            pathVariables: [row('part', '1')],
          }),
          request('C', { url: '{{unset}}' }),
        ],
        { variables: [row('baseUrl', 'https://a.test/v1/')] }
      )
    );
    expect(Object.keys(doc.paths)).toEqual(['/users/{userId}', '/items/{item-id}/{part}', '/']);
    expect(doc.servers.map((s) => s.url)).toEqual(['https://a.test/v1', 'https://b.test']);
    // The first server is the default; any other is named on its operation.
    expect(doc.paths['/users/{userId}']?.post?.servers).toBeUndefined();
    expect(doc.paths['/items/{item-id}/{part}']?.post?.servers).toEqual([
      { url: 'https://b.test' },
    ]);
    expect(doc.paths['/']?.post?.servers).toBeUndefined();
    expect(doc.paths['/items/{item-id}/{part}']?.post?.parameters).toEqual([
      expect.objectContaining({ name: 'item-id', in: 'path' }),
      expect.objectContaining({ name: 'part', in: 'path' }),
    ]);
  });

  it('describes form bodies without their secrets, and JSON bodies as JSON', () => {
    const doc = exportDoc(
      collection([
        request('Form', {
          url: 'https://a.test/form',
          body: {
            type: 'form-data',
            formData: [
              field('tag', 'one', { description: 'Labels' }),
              field('tag', 'two'),
              field('password', 'hunter2'),
              field('code', 'hunter2', { secret: true }),
              field('photo', 'AAAA', { type: 'file', fileName: 'a.png' }),
              field('off', 'x', { enabled: false }),
            ],
          },
        }),
        request('Json', {
          url: 'https://a.test/json',
          body: { type: 'json', raw: '{"a":null}' },
        }),
      ])
    );
    expect(doc.paths['/form']?.post?.requestBody?.content['multipart/form-data']?.schema).toEqual({
      type: 'object',
      properties: {
        tag: {
          type: 'array',
          items: { type: 'string', example: 'one' },
          description: 'Labels',
        },
        password: { type: 'string' },
        code: { type: 'string' },
        photo: { type: 'string', format: 'binary' },
      },
    });
    expect(doc.paths['/json']?.post?.requestBody?.content['application/json']).toEqual({
      schema: { type: 'object', properties: { a: { nullable: true } } },
      example: { a: null },
    });
  });

  it('leaves secret rows without an example', () => {
    const doc = exportDoc(
      collection([
        request('A', {
          url: 'https://a.test/x',
          params: [row('page', '1'), { ...row('code', 'hunter2'), secret: true }],
          headers: [row('X-Api-Key', 'hunter2')],
        }),
      ])
    );
    expect(doc.paths['/x']?.post?.parameters).toHaveLength(3);
    expect(JSON.stringify(doc)).not.toContain('hunter2');
    expect(doc.paths['/x']?.post?.parameters?.[0]).toMatchObject({ example: '1' });
  });

  it('reports a second request on the same operation', () => {
    const warnings: string[] = [];
    exportDoc(collection([request('First'), request('Second')]), warnings);
    expect(warnings).toEqual([expect.stringContaining('skipped "Second"')]);
  });
});

describe('generated docs', () => {
  const model = buildDocModel(
    collection([
      request('Upload', {
        headers: [
          { ...row('X-Mode', 'a|b\nc'), description: 'one | two' },
          row('X`Y', '1'),
          row('X\\Z', 'c\\|d'),
        ],
        body: {
          type: 'form-data',
          formData: [
            field('note', 'hi', { description: 'Free text' }),
            field('api_key', 'hunter2'),
            field('code', 'hunter2', { secret: true }),
            field('photo', 'BASE64', { type: 'file', fileName: 'a.png' }),
            field('other', 'BASE64', { type: 'file' }),
          ],
        },
      }),
      request('Text', { body: { type: 'text', raw: 'before\n```\nafter' } }),
    ])
  );

  it('keeps Markdown tables and code blocks whole', () => {
    const described = {
      ...model,
      operations: model.operations.map((op) => ({ ...op, description: 'one\ntwo' })),
    };
    const md = docModelToMarkdown(described);
    expect(md).toContain('| `X-Mode` | a\\|b<br>c | one \\| two |');
    expect(md).toContain('| `` X`Y `` | 1 |  |');
    expect(md).toContain('| X\\\\Z | c\\\\\\|d |  |');
    expect(md).toContain('````\nbefore\n```\nafter\n````');
    expect(md).toContain('> one\n> two');
  });

  it('lists form fields without secrets or file bytes', () => {
    for (const text of [docModelToMarkdown(model), docModelToHtml(model)]) {
      expect(text).toContain('note');
      expect(text).toContain('file: a.png');
      expect(text).toContain('file: not chosen');
      expect(text).not.toContain('hunter2');
      expect(text).not.toContain('BASE64');
    }
  });
});
