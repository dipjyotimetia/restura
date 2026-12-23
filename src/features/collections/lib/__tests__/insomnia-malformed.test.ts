import { describe, expect, it } from 'vitest';
import type { CollectionItem, HttpRequest } from '@/types';
import { requestOf } from '../../../../../tests/helpers/requestOf';
import { importInsomniaCollection } from '../importers/insomnia';
import { validateImportedCollection } from '../importers/validateImported';

const http = (item: CollectionItem | undefined) => requestOf(item) as HttpRequest;

/** One odd value in a hand-edited export must not refuse everything else in it. */
describe('Insomnia exports with odd values', () => {
  it('v5: unquoted scalars become text and unusable parts are left out', () => {
    const { collection, environments } = importInsomniaCollection({
      type: 'collection.insomnia.rest/5.0',
      name: 2024,
      collection: [
        null,
        {
          name: 'Folder',
          authentication: 'nope',
          children: [
            {
              name: 7,
              method: true,
              url: 'https://x.test',
              headers: [null, { name: 'X-Port', value: 8080 }, { name: 'X-Empty', value: null }],
              parameters: { a: 1 },
              body: {
                mimeType: 'application/x-www-form-urlencoded',
                params: [{ name: 'n', value: 1 }, 'x'],
              },
              scripts: { preRequest: [], afterResponse: 'console.log(1)' },
            },
            { name: 'No body', url: 'https://x.test', body: [], scripts: 'x' },
            { name: 'Odd type', url: 'u', body: { mimeType: 'constructor', text: 5, params: 1 } },
          ],
        },
      ],
      environments: { name: 'Base', data: { a: 1 }, subEnvironments: [null, { name: 'S' }] },
    });

    expect(validateImportedCollection(collection)).toEqual({ ok: true });
    expect(collection.name).toBe('2024');
    const children = collection.items[0]?.items ?? [];
    const first = http(children[0]);
    expect(children[0]?.name).toBe('7');
    expect(first.headers.map((h) => [h.key, h.value])).toEqual([
      ['X-Port', '8080'],
      ['X-Empty', ''],
    ]);
    expect(first.params).toEqual([]);
    expect(first.body.formData).toMatchObject([{ key: 'n', value: '1' }]);
    expect(first.preRequestScript).toBeUndefined();
    expect(first.testScript).toBe('console.log(1)');
    expect(http(children[1]).body).toEqual({ type: 'none' });
    expect(http(children[2]).body).toEqual({ type: 'text', raw: '5' });
    expect(environments?.map((e) => e.name)).toEqual(['Base', 'S']);
  });

  it('v4: stray resources are skipped and the rest imports', () => {
    const { collection } = importInsomniaCollection({
      _type: 'export',
      __export_format: 4,
      resources: [
        null,
        'x',
        { _id: 'wrk', _type: 'workspace', name: 'W' },
        { _id: 'r', _type: 'request', parentId: 'wrk', name: 'R', url: 'u', headers: 'x' },
      ],
    });
    expect(validateImportedCollection(collection)).toEqual({ ok: true });
    expect(collection.items.map((i) => i.name)).toEqual(['R']);
  });

  it('v5: a document without environments or a collection imports empty', () => {
    const result = importInsomniaCollection({ type: 'collection.insomnia.rest/5.0' });
    expect(result.collection.items).toEqual([]);
    expect(result.environments).toBeUndefined();
  });
});
