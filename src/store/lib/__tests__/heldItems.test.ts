import type { UnreadableFile } from '@shared/opencollection/unreadable-files';
import { describe, expect, it } from 'vitest';
import type { Collection, CollectionItem } from '@/types';
import { reconcileWithHeldItems } from '../heldItems';

type Items = Array<CollectionItem & { file?: string }>;

const http = (id: string, name: string, file?: string, url = `https://${name}.test`) => ({
  id,
  name,
  type: 'request' as const,
  request: {
    id: `r-${id}`,
    name,
    type: 'http' as const,
    method: 'GET' as const,
    url,
    headers: [],
    params: [],
    body: { type: 'none' as const },
    auth: { type: 'none' as const },
  },
  ...(file && { file }),
});
const folder = (id: string, name: string, items: Items, file?: string) => ({
  id,
  name,
  type: 'folder' as const,
  items,
  ...(file && { file }),
});

/** Split a described tree into a collection and its item-to-file map. */
function tree(items: Items): { collection: Collection; files: Record<string, string> } {
  const files: Record<string, string> = {};
  const strip = (level: Items): CollectionItem[] =>
    level.map(({ file, ...item }) => {
      if (file) files[item.id] = file;
      return item.items ? { ...item, items: strip(item.items) } : item;
    });
  return { collection: { id: 'c', name: 'C', items: strip(items) }, files };
}

function reload(open: Items, disk: Items, unreadable: string[]) {
  const before = tree(open);
  const after = tree(disk);
  const files = reconcileWithHeldItems(before.collection, after.collection, {
    previous: before.files,
    loaded: after.files,
    unreadable: unreadable.map((path): UnreadableFile => ({ path, kind: 'yaml', reason: 'x' })),
  });
  return { open: before.collection, items: after.collection.items, files };
}
const names = (items: CollectionItem[] = []): unknown[] =>
  items.map((item) => (item.items ? { [item.name]: names(item.items) } : item.name));

describe('reloading a folder with files that cannot be read', () => {
  it('keeps the last version of a request, in place and with its id', () => {
    const { open, items, files } = reload(
      [http('a', 'A', 'a.yaml'), http('b', 'B', 'b.yaml'), http('gone', 'Gone', 'gone.yaml')],
      [http('n1', 'A', 'a.yaml')],
      ['b.yaml', 'never-seen.yaml']
    );
    expect(names(items)).toEqual(['A', 'B']);
    expect(items[1]).toBe(open.items[1]);
    expect(files).toEqual({ a: 'a.yaml', b: 'b.yaml' });
  });

  it('puts it back in its folder, and rebuilds a folder that held nothing else', () => {
    const bag = { info: { name: 'Users' }, docs: 'kept', items: [] };
    const { items, files } = reload(
      [
        folder('u', 'Users', [http('a', 'A', 'users/a.yaml')], 'users/_folder.yaml'),
        folder('t', 'Teams', [
          folder('s', 'Sub', [
            http('b', 'B', 'teams/sub/b.yaml'),
            http('c', 'C', 'teams/sub/c.yaml'),
          ]),
        ]),
      ],
      [{ ...folder('n', 'Users', [], 'users/_folder.yaml'), _oc: bag } as Items[number]],
      ['users/a.yaml', 'teams/sub/b.yaml', 'teams/sub/c.yaml']
    );
    expect(names(items)).toEqual([{ Users: ['A'] }, { Teams: [{ Sub: ['B', 'C'] }] }]);
    // The cached copy of the folder is without the request: it must not be exported as is.
    expect(items[0]).toMatchObject({ id: 'u', _ocStale: true, _oc: { docs: 'kept' } });
    expect(items[0]).not.toHaveProperty('_oc.items');
    expect(files).toMatchObject({ u: 'users/_folder.yaml', b: 'teams/sub/b.yaml' });
  });

  it('keeps a whole folder while its settings cannot be read, and adds what is new in it', () => {
    const open = [
      folder(
        'u',
        'Users API',
        [http('a', 'A', 'users/a.yaml', 'https://old.test'), http('sse', 'Ticks')],
        'users/_folder.yaml'
      ),
    ];
    const unreadable = ['users/_folder.yaml'];
    const same = reload(
      open,
      [
        folder(
          'n',
          'users',
          [http('n1', 'A', 'users/a.yaml'), http('n3', 'Ticks')],
          'users/_folder.yaml'
        ),
      ],
      unreadable
    );
    expect(same.items).toEqual(same.open.items);
    expect(same.items[0]).toBe(same.open.items[0]);

    const { items, files } = reload(
      open,
      [
        folder('w', 'Wrap', [
          folder(
            'n',
            'users',
            [
              http('n1', 'A', 'users/a.yaml'),
              http('n2', 'New', 'users/new.yaml'),
              http('n4', 'Live'),
            ],
            'users/_folder.yaml'
          ),
        ]),
      ],
      unreadable
    );
    expect(names(items)).toEqual([{ 'Users API': ['A', 'Ticks', 'New', 'Live'] }, { Wrap: [] }]);
    expect(files).toEqual({ u: 'users/_folder.yaml', a: 'users/a.yaml', n2: 'users/new.yaml' });
  });

  it('keeps a folder that cannot be listed', () => {
    const { items } = reload(
      [folder('u', 'Users', [http('a', 'A', 'users/a.yaml')], 'users/_folder.yaml')],
      [],
      ['users']
    );
    expect(names(items)).toEqual([{ Users: ['A'] }]);
  });

  it('knows a request by its file when it comes back in another folder', () => {
    const { items } = reload(
      [
        folder(
          'p',
          'People',
          [http('a', 'A', 'users/a.yaml'), http('b', 'B', 'people/b.yaml')],
          'people/_folder.yaml'
        ),
      ],
      [
        folder('n', 'People', [http('n1', 'B', 'people/b.yaml')], 'people/_folder.yaml'),
        folder(
          'n2',
          'Users',
          [http('n3', 'A', 'users/a.yaml'), http('n4', 'C')],
          'users/_folder.yaml'
        ),
      ],
      []
    );
    expect(items[1]?.items?.[0]).toMatchObject({ id: 'a', request: { id: 'r-a' } });
  });
});
