import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Collection } from '@/types';
import { updateFromOpenApi } from '../openapiUpdate';
import { allRequests, imported, json, query, spec } from './helpers';

const place = fc.constantFrom(
  ...['GET', 'POST'].flatMap((method) =>
    ['/a', '/a/{id}', '/a/me', '/b', '/b/{id}.json'].map((path) => `${method} ${path}`)
  )
);
const operation = fc.record({
  summary: fc.constantFrom('List', 'Get', 'Send'),
  params: fc.uniqueArray(fc.constantFrom('p', 'q', 'r'), { maxLength: 3 }),
  value: fc.constantFrom('1', '2'),
  server: fc.constantFrom(undefined, 'https://two.test', 'https://three.test'),
});
const document = fc
  .record({
    operations: fc.dictionary(place, operation, { maxKeys: 5 }),
    root: fc.constantFrom('https://one.test', 'https://two.test', '/relative'),
  })
  .map(({ operations, root }) =>
    spec(
      Object.fromEntries(
        Object.entries(operations).map(([at, { summary, params, value, server }]) => [
          at,
          {
            summary,
            parameters: params.map((name) => query(name, value)),
            ...(at.startsWith('POST') && json({ field: value })),
            ...(server && { servers: [{ url: server }] }),
          },
        ])
      ),
      { servers: [{ url: root }] }
    )
  );
const edit = fc.record({
  what: fc.constantFrom('param', 'off', 'method', 'server', 'delete', 'duplicate', 'variable'),
  index: fc.nat(9),
});

/** Makes one edit. Text of the user is `mine-…`, so that a lost one can be told. */
function applyEdit(collection: Collection, what: string, index: number, mark: string): void {
  const items = allRequests(collection.items);
  const item = items[index % Math.max(items.length, 1)];
  if (what === 'variable') {
    const variables = collection.variables ?? [];
    const row = variables[index % Math.max(variables.length, 1)];
    if (row) row.value = `https://${mark}.test`;
  } else if (item?.request?.type === 'http') {
    const { request } = item;
    const row = request.params[0];
    if (what === 'param' && row) row.value = mark;
    else if (what === 'off' && row) row.enabled = false;
    else if (what === 'method') request.method = 'PUT';
    else if (what === 'server') request.url = `https://${mark}.test/a`;
    else if (what === 'delete') collection.items = collection.items.filter((own) => own !== item);
    else if (what === 'duplicate') {
      collection.items.push({ ...structuredClone(item), id: `${item.id}-${mark}` });
    }
  }
}

const marks = (collection: Collection) =>
  JSON.stringify([collection.items, collection.variables])
    .match(/mine-\d+/g)
    ?.sort() ?? [];

describe('any run of specs and edits', () => {
  it('loses no edit or request, and a second update with the same spec changes nothing', async () => {
    const rounds = fc.array(fc.tuple(fc.array(edit, { maxLength: 3 }), document), {
      minLength: 1,
      maxLength: 3,
    });
    await fc.assert(
      fc.asyncProperty(document, rounds, fc.boolean(), async (first, later, hasCopy) => {
        let mine = await imported(first);
        if (!hasCopy) delete mine.openapiImport;
        let count = 0;
        for (const [edits, next] of later) {
          mine = structuredClone(mine);
          for (const { what, index } of edits) applyEdit(mine, what, index, `mine-${count++}`);
          const before = structuredClone(mine);
          const { collection, added } = updateFromOpenApi(mine, await imported(next));
          expect(mine).toEqual(before);
          expect(marks(collection)).toEqual(marks(mine));
          const ids = allRequests(collection.items).map(({ id }) => id);
          expect(new Set(ids).size).toBe(ids.length);
          expect(ids).toEqual(expect.arrayContaining(allRequests(mine.items).map(({ id }) => id)));
          expect(ids.length).toBe(allRequests(mine.items).length + added);

          const again = updateFromOpenApi(collection, await imported(next));
          expect(again.isCurrent).toBe(true);
          expect(again.collection.items).toBe(collection.items);
          mine = collection;
        }
      }),
      { numRuns: 60 }
    );
  });
});
