import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection, CollectionItem, HttpRequest } from '@/types';
import { exportToHAR, exportToInsomnia, getCollectionExportWarnings } from '../exporters';
import { importInsomniaCollection } from '../importers/insomnia';

const collectionWith = (request: Partial<HttpRequest>): Collection => ({
  id: 'c',
  name: 'C',
  items: [
    {
      id: 'i',
      name: 'r',
      type: 'request',
      request: {
        id: 'r',
        name: 'r',
        type: 'http',
        method: 'POST',
        url: 'https://api.example.com/upload',
        headers: [],
        params: [],
        body: { type: 'none' },
        auth: { type: 'none' },
        ...request,
      },
    },
  ],
});

describe('Insomnia GraphQL export', () => {
  it('writes application/graphql with query, variables and operationName and re-imports them', () => {
    const body: HttpRequest['body'] = {
      type: 'graphql',
      raw: 'query Q($id: ID) { node(id: $id) { id } }',
      graphqlVariables: '{\n  "id": "{{id}}"\n}',
      graphqlOperationName: 'Q',
    };
    const exported = exportToInsomnia(collectionWith({ body }));
    const resource = exported.resources.find((r) => r._type === 'request');
    expect(resource?.body?.mimeType).toBe('application/graphql');
    expect(JSON.parse(resource?.body?.text ?? '')).toEqual({
      query: body.raw,
      variables: { id: '{{id}}' },
      operationName: 'Q',
    });
    const reimported = importInsomniaCollection(exported).collection.items[0];
    expect(reimported?.type === 'request' && reimported.request?.type === 'http').toBe(true);
    if (reimported?.type === 'request' && reimported.request?.type === 'http')
      expect(reimported.request.body).toEqual(body);
  });
});

const multipart = collectionWith({
  body: {
    type: 'form-data',
    formData: [
      { id: '1', key: 'title', value: 'hello', enabled: true, type: 'text' },
      { id: '2', key: 'off', value: 'x', enabled: false, type: 'text' },
      {
        id: '3',
        key: 'doc',
        value: 'QUJD',
        enabled: true,
        type: 'file',
        fileName: 'a.pdf',
        contentType: 'application/pdf',
      },
    ],
  },
});

const urlencoded = collectionWith({
  body: {
    type: 'x-www-form-urlencoded',
    formData: [
      { id: '1', key: 'q', value: 'a b', enabled: true, type: 'text' },
      { id: '2', key: 'off', value: 'y', enabled: false, type: 'text' },
    ],
  },
});

const insomniaBody = (collection: Collection) =>
  exportToInsomnia(collection).resources.find((r) => r._type === 'request')?.body as
    | { mimeType: string; text: string; params?: unknown[] }
    | undefined;

interface HarPostData {
  mimeType: string;
  text?: string;
  params?: unknown[];
}
const harPostData = (collection: Collection): HarPostData | undefined =>
  (exportToHAR(collection) as { log: { entries: Array<{ request: { postData?: HarPostData } }> } })
    .log.entries[0]?.request.postData;

describe('Insomnia export of field-based bodies', () => {
  it('emits multipart fields as params, files typed as file without their bytes', () => {
    expect(insomniaBody(multipart)).toEqual({
      mimeType: 'multipart/form-data',
      text: '',
      params: [
        { name: 'title', value: 'hello', disabled: false },
        { name: 'off', value: 'x', disabled: true },
        { name: 'doc', value: '', fileName: 'a.pdf', type: 'file', disabled: false },
      ],
    });
  });

  it('round-trips a multipart file field through the importer as a file with its fileName', () => {
    const { collection } = importInsomniaCollection(exportToInsomnia(multipart));
    const body = (collection.items[0]?.request as HttpRequest).body;
    expect(body.type).toBe('form-data');
    expect(body.formData?.map((f) => [f.key, f.type, f.value, f.fileName, f.enabled])).toEqual([
      ['title', 'text', 'hello', undefined, true],
      ['off', 'text', 'x', undefined, false],
      // Bytes are not portable through Insomnia; the field and its name are.
      ['doc', 'file', '', 'a.pdf', true],
    ]);
  });

  it('emits urlencoded fields as params and round-trips through the importer', () => {
    expect(insomniaBody(urlencoded)?.params).toEqual([
      { name: 'q', value: 'a b', disabled: false },
      { name: 'off', value: 'y', disabled: true },
    ]);
    const { collection } = importInsomniaCollection(exportToInsomnia(urlencoded));
    const body = (collection.items[0]?.request as HttpRequest).body;
    expect(body.type).toBe('x-www-form-urlencoded');
    expect(body.formData?.map((f) => [f.key, f.value, f.enabled])).toEqual([
      ['q', 'a b', true],
      ['off', 'y', false],
    ]);
  });

  it('warns when an auth type Insomnia export cannot carry is dropped', () => {
    const kept: AuthConfig[] = [
      { type: 'digest', digest: { username: 'u', password: 'p' } },
      { type: 'oauth1', oauth1: { consumerKey: 'k', consumerSecret: 's' } },
      { type: 'ntlm', ntlm: { username: 'u', password: 'p' } },
      {
        type: 'aws-signature',
        awsSignature: { accessKey: 'a', secretKey: 's', region: 'r', service: 's3' },
      },
    ];
    const wsse: AuthConfig = { type: 'wsse', wsse: { username: 'u', password: 'p' } };
    for (const auth of [...kept, wsse]) {
      const warnings = getCollectionExportWarnings(collectionWith({ auth }), 'insomnia');
      expect(warnings.some((w) => /Insomnia export omits .* auth/.test(w))).toBe(auth === wsse);
    }
    expect(
      getCollectionExportWarnings(
        collectionWith({ auth: { type: 'bearer', bearer: { token: 't' } } }),
        'insomnia'
      )
    ).toEqual([]);
  });
});

describe('HAR export of field-based bodies', () => {
  it('emits enabled multipart fields as postData.params', () => {
    expect(harPostData(multipart)).toEqual({
      mimeType: 'multipart/form-data',
      params: [
        { name: 'title', value: 'hello' },
        { name: 'doc', fileName: 'a.pdf', contentType: 'application/pdf' },
      ],
    });
  });

  it('emits urlencoded fields as params plus the serialized text', () => {
    expect(harPostData(urlencoded)).toEqual({
      mimeType: 'application/x-www-form-urlencoded',
      params: [{ name: 'q', value: 'a b' }],
      text: 'q=a%20b',
    });
  });
});

describe('HAR export of variables and raw bodies', () => {
  const variable = (key: string, value: string, extra: object = {}) => ({
    id: key + value,
    key,
    value,
    enabled: true,
    ...extra,
  });
  const inFolder = (
    request: Partial<HttpRequest>,
    folder: CollectionItem['variables']
  ): Collection => {
    const flat = collectionWith(request);
    return {
      ...flat,
      variables: [
        variable('host', 'root.test'),
        variable('id', '7'),
        variable('off', 'x', { enabled: false }),
        variable(' ', 'blank'),
      ],
      items: [
        { id: 'empty', name: 'Empty', type: 'folder' as const },
        {
          id: 'f',
          name: 'F',
          type: 'folder' as const,
          items: flat.items,
          ...(folder ? { variables: folder } : {}),
        },
        {
          id: 'ws',
          name: 'ws',
          type: 'request' as const,
          request: { id: 'ws', name: 'ws', type: 'websocket' } as unknown as HttpRequest,
        },
      ],
    };
  };

  it('fills in the nearest shareable value, in form fields too, and reports the rest', () => {
    const source = inFolder(
      {
        url: 'https://{{host}}/{{off}}',
        body: {
          type: 'form-data',
          formData: [
            { id: '1', key: 'k{{id}}', value: '{{id}}-{{token}}', enabled: true, type: 'text' },
            { id: '2', key: 'doc', value: '', enabled: true, type: 'file' },
          ],
        },
      },
      [variable('host', 'folder.test'), variable('id', 's', { secret: true })]
    );
    const warnings: string[] = [];
    const { log } = exportToHAR(source, warnings) as {
      log: { entries: Array<{ request: { url: string } }> };
    };
    expect(log.entries.map((e) => e.request.url)).toEqual(['https://folder.test/{{off}}']);
    // The folder's secret `id` hides the collection's shareable one.
    expect(harPostData(source)?.params).toEqual([
      { name: 'k{{id}}', value: '{{id}}-{{token}}' },
      { name: 'doc', fileName: '' },
    ]);
    expect(warnings).toEqual([expect.stringContaining('{{off}}, {{id}}, {{token}} as written')]);
    expect(harPostData({ ...source, items: source.items[1]!.items! })?.params).toContainEqual({
      name: 'k7',
      value: '7-{{token}}',
    });
  });

  it.each([
    ['xml', 'application/xml'],
    ['text', 'text/plain'],
    ['protobuf', 'text/plain'],
  ] as const)('writes a raw %s body as %s', (type, mimeType) => {
    expect(harPostData(collectionWith({ body: { type, raw: 'data' } }))).toEqual({
      mimeType,
      text: 'data',
    });
  });
});
