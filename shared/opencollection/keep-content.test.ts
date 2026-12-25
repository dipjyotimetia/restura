import { describe, expect, it } from 'vitest';
import { updateItem } from '../collections/tree-edit';
import type { Collection, CollectionItem, HttpRequest, KeyValue } from '../types';
import { internalToOC } from './from-internal';
import { placeItems } from './item-files';
import { isSameContent, rewrittenRoot, settleFiles, withSequence } from './keep-content';
import { collectionToLayout } from './layout';
import type { OpenCollection } from './schemas';
import { assignSequence } from './sibling-order';
import { itemFilesByName, sourceFile, sourceTree } from './source-files';
import { ocToInternal } from './to-internal';

type Doc = Record<string, unknown>;

/** One request file as a person or another tool wrote it, and an edit made in the app. */
function saveOver(raw: Doc, edit: (request: HttpRequest) => Partial<HttpRequest>) {
  const onDisk = { opencollection: '1.0.0', info: { name: 'c' }, items: [raw] } as OpenCollection;
  const opened = ocToInternal(onDisk);
  const [item] = opened.items as [CollectionItem];
  const request = item.request as HttpRequest;
  const edited = updateItem(opened, item.id, {
    request: { ...request, ...edit(request) } as HttpRequest,
  });
  const file = sourceFile('a.yml', raw);
  const sources =
    file && sourceTree(edited.items, { [item.id]: 'a.yml' }, new Map([['a.yml', file]]));
  const layout = collectionToLayout(internalToOC(edited), { sources: sources ?? [] });
  const placed = placeItems(edited.items, layout.nodes);
  const settled = settleFiles({ layout, placed, withSecrets: layout }).get('a.yml');
  if (!settled) throw new Error('Not settled');
  const read = (document: unknown) => {
    const oc = { ...onDisk, items: [document] } as OpenCollection;
    const { id: _id, ...rest } = ocToInternal(oc).items[0]?.request as HttpRequest;
    return JSON.parse(JSON.stringify(rest, (key, value) => (key === 'id' ? undefined : value)));
  };
  return { ...settled, read, plain: layout.documents['a.yml'] };
}

const http = (block: Doc, extra: Doc = {}): Doc => ({
  info: { name: 'A', type: 'http', tags: ['x'] },
  http: { method: 'GET', url: 'https://a.test', ...block },
  ...extra,
});
const withoutEquals = (row: KeyValue): KeyValue =>
  row.key === 'wsdl' ? { ...row, nameOnly: true } : row;
const newUrl = () => ({ url: 'https://b.test' });

describe('settleFiles', () => {
  const FILES: Record<string, Doc> = {
    'the spec body': http({ body: { type: 'json', data: '{"a":1}' } }),
    'body variants': http({
      body: [
        { title: 'One', selected: true, body: { type: 'json', data: '1' } },
        { title: 'Two', body: { type: 'text', data: '2' } },
      ],
    }),
    'a form body': http({
      body: { type: 'form-urlencoded', data: [{ name: 'a', value: 'b', description: 'why' }] },
    }),
    'nested OAuth credentials': http({
      auth: { type: 'oauth2', flow: 'client_credentials', credentials: { clientId: 'x' } },
    }),
    'rows with notes': http({
      headers: [{ name: 'X-A', value: '1', description: { content: 'n', type: 'text/plain' } }],
      params: [{ name: 'q', value: '1', type: 'query', disabled: true }],
    }),
    'scripts it does not run': http(
      {},
      {
        runtime: {
          scripts: [
            { type: 'tests', code: 't()' },
            { type: 'hooks', code: 'h()' },
          ],
        },
      }
    ),
    'keys nobody knows': http(
      { x: 1 },
      { docs: 'read me', settings: { timeout: 5 }, 'x-team': 't' }
    ),
  };

  it.each(Object.entries(FILES))('reads back as edited, over %s', (_name, raw) => {
    const edits: Array<(request: HttpRequest) => Partial<HttpRequest>> = [
      newUrl,
      () => ({ auth: { type: 'bearer', bearer: { token: '{{t}}' } } }),
      () => ({ body: { type: 'text', raw: 'other' } }),
      () => ({ headers: [] }),
      () => ({ testScript: 'mine()' }),
      ({ headers }) => ({ headers: headers.map((row) => ({ ...row, value: 'changed' })) }),
    ];
    for (const edit of edits) {
      const { document, read, plain } = saveOver(raw, edit);
      expect(read(document)).toEqual(read(plain));
    }
  });

  it('keeps what the app does not model next to an edit', () => {
    const { document, unchanged } = saveOver(FILES['keys nobody knows'] as Doc, newUrl);
    expect(unchanged).toBe(false);
    expect(document).toMatchObject({
      info: { tags: ['x'] },
      http: { url: 'https://b.test', x: 1 },
      docs: 'read me',
      settings: { timeout: 5 },
      'x-team': 't',
    });
    const variants = saveOver(FILES['body variants'] as Doc, newUrl).document;
    expect((variants.http as Doc).body).toHaveLength(2);
  });

  describe('with a query in the URL', () => {
    const inUrl = http(
      {
        url: 'https://a.test/u?n=1&m=2&wsdl=',
        params: [
          { name: 'z', value: 'off', type: 'query', disabled: true },
          { name: 'm', value: '2', type: 'query', description: { content: 'why', type: 'x' } },
          { name: 'id', value: 7, type: 'path' },
        ],
      },
      { docs: 'read me' }
    );
    const save = (edit: (request: HttpRequest) => Partial<HttpRequest>, raw = inUrl) => {
      const { document, read, plain } = saveOver(raw, edit);
      expect(read(document)).toEqual(read(plain));
      expect(document).toMatchObject({ info: { tags: ['x'] }, docs: 'read me' });
      return document.http as { url: string; params?: Doc[] };
    };
    const setN = ({ params }: HttpRequest) => ({
      params: params.map((row) => (row.key === 'n' ? { ...row, value: '5' } : row)),
    });

    it('writes an edited param once, and keeps the notes of the others', () => {
      expect(save(setN)).toEqual({
        method: 'GET',
        url: 'https://a.test/u',
        params: [
          { name: 'n', value: '5' },
          { name: 'wsdl', value: '' },
          { name: 'z', value: 'off', type: 'query', disabled: true },
          { name: 'm', value: '2', type: 'query', description: { content: 'why', type: 'x' } },
          { name: 'id', value: 7, type: 'path' },
        ],
      });
    });

    it.each<[string, (request: HttpRequest) => Partial<HttpRequest>]>([
      ['a param is deleted', ({ params }) => ({ params: params.slice(1) })],
      ['none is left', () => ({ params: [], pathVariables: [] })],
      ['the path is edited', () => ({ url: 'https://b.test/v' })],
      ['a name loses its `=`', ({ params }) => ({ params: params.map(withoutEquals) })],
    ])('keeps what it does not model when %s', (_what, edit) => {
      const { url } = save(edit);
      expect(url).not.toMatch(/n=|m=/);
    });

    it('leaves the query where it is while neither was edited', () => {
      const headers = [{ id: 'h', key: 'X', value: '1', enabled: true }];
      expect(save(() => ({ headers }))).toMatchObject((inUrl as { http: Doc }).http);
    });

    it('takes the value of the URL where the table says another', () => {
      const raw = http(
        { url: 'https://a.test?n=1&m=2', params: [{ name: 'm', value: 'old', type: 'query' }] },
        { docs: 'read me' }
      );
      expect(save(setN, raw).params).toEqual([
        { name: 'n', value: '5' },
        { name: 'm', value: '2', type: 'query' },
      ]);
      const flags = http(
        { url: 'https://a.test?m', params: [{ name: 'm', value: '', type: 'query' }] },
        { docs: 'read me' }
      );
      const turnOff = ({ params }: HttpRequest) => ({
        params: params.map((row) => ({ ...row, enabled: false })),
      });
      expect(save(turnOff, flags)).toMatchObject({ url: 'https://a.test' });
    });
  });

  it('turns a row on that the file calls disabled, and nothing else', () => {
    const rows = [{ name: 'q', value: '1', type: 'query', disabled: true }];
    const raw = http({ params: rows, headers: rows }, { docs: 'read me' });
    const on = (list: KeyValue[]) => list.map((row) => ({ ...row, enabled: true }));
    const edit = ({ params, headers }: HttpRequest) => ({
      params: on(params),
      headers: on(headers),
    });
    const { document } = saveOver(raw, edit);
    const now = [{ name: 'q', value: '1', type: 'query' }];
    expect(document).toEqual({ ...raw, http: { ...(raw.http as Doc), params: now, headers: now } });
  });

  it('calls a request that was edited and put back unchanged', () => {
    for (const raw of Object.values(FILES)) {
      expect(saveOver(raw, () => ({}))).toMatchObject({ unchanged: true, document: raw });
    }
  });

  it('takes a credential along that sits in a key it does not know', () => {
    const raw = http({ auth: { type: 'oauth2', credentials: { clientSecret: 'LITERAL' } } });
    expect(JSON.stringify(saveOver(raw, newUrl).document)).not.toContain('LITERAL');
  });

  it('writes the plain form over a file that it cannot model', () => {
    const { document, plain } = saveOver(
      { ...http({}), info: { name: 'A', type: 'http' } },
      newUrl
    );
    expect(isSameContent(document, plain)).toBe(true);
  });
});

describe('rewrittenRoot', () => {
  it('is what a save makes of a root document nobody edited', () => {
    const root = {
      opencollection: '1.0.0',
      info: { name: 'c', version: '2' },
      extensions: { 'x-other': 1, 'x-restura-socketio': [] },
      items: [],
    } as unknown as OpenCollection;
    expect(rewrittenRoot(ocToInternal(root))).toEqual({
      opencollection: '1.0.0',
      info: { name: 'c', version: '2' },
      extensions: { 'x-other': 1 },
    });
  });
});

describe('withSequence', () => {
  const FILE = '# top\ninfo: # about\n  # the name\n  name: A\n  seq: 3\nhttp:\n  seq: 9\n';

  it('changes, adds or removes that one line', () => {
    expect(withSequence(FILE, 4)).toBe(FILE.replace('seq: 3', 'seq: 4'));
    expect(withSequence(FILE, undefined)).toBe(FILE.replace('  seq: 3\n', ''));
    const without = FILE.replace('  seq: 3\n', '');
    expect(withSequence(without, 1)).toBe(without.replace('  name: A', '  seq: 1\n  name: A'));
    expect(withSequence('info:\r\n  name: A\r\n', 1)).toBe('info:\r\n  seq: 1\r\n  name: A\r\n');
  });

  it.each([
    'info: { name: A }\n',
    'http:\n  url: a\n',
    'info:\n',
    'info:\n  a: [\n',
    'info:\n  name: A\n  "seq": 2\n',
  ])('leaves %j to a full rewrite', (text) => {
    expect(withSequence(text, 1)).toBeUndefined();
  });
});

describe('assignSequence', () => {
  const on = (sortName: string, seq?: number) => ({ sortName, seq, onDisk: true });
  const added = (sortName: string) => ({ sortName, onDisk: false });

  it('keeps the positions on disk while they give the right order', () => {
    expect(assignSequence([on('b', 2), on('a', 7)])).toEqual([2, 7]);
    expect(assignSequence([on('a'), on('b')])).toEqual([undefined, undefined]);
    expect(assignSequence([on('b', 2), added('a')])).toEqual([2, 3]);
    expect(assignSequence([on('b', 2), on('a'), added('c')])).toEqual([2, undefined, undefined]);
  });

  it('numbers all of them otherwise', () => {
    expect(assignSequence([on('a', 7), on('b', 2)])).toEqual([1, 2]);
    expect(assignSequence([on('b'), on('a')])).toEqual([1, 2]);
    expect(assignSequence([on('b'), added('a')])).toEqual([1, 2]);
    expect(assignSequence([added('x'), added('y')])).toEqual([1, 2]);
  });
});

describe('source files', () => {
  const item = (id: string, name: string, items?: CollectionItem[]) =>
    ({ id, name, type: items ? 'folder' : 'request', ...(items && { items }) }) as CollectionItem;

  it('match by name only where that is certain', () => {
    const mine = [item('1', 'A', [item('2', 'X')]), item('3', 'Twice'), item('4', 'Gone')];
    const theirs = [
      item('a', 'A', [item('b', 'X')]),
      item('c', 'Twice'),
      item('d', 'Twice'),
      item('e', 'Other'),
    ];
    const files = { a: 'a/_folder.yaml', b: 'a/x.yml', c: 't.yml', d: 'u.yml' };
    expect(itemFilesByName(mine, theirs, files)).toEqual({ 1: 'a/_folder.yaml', 2: 'a/x.yml' });
  });

  it('need a document with a name', () => {
    expect(sourceFile('a.yml', 'text')).toBeUndefined();
    expect(sourceFile('a.yml', { info: {} })).toBeUndefined();
    expect(sourceFile('a.yml', { info: { name: 'A', seq: 'x' } })?.seq).toBeUndefined();
  });

  it('are ignored when they do not line up with the items', () => {
    const collection = { id: 'c', name: 'c', items: [] } as Collection;
    const layout = collectionToLayout(
      { ...internalToOC(collection), items: [http({})] } as OpenCollection,
      { sources: [] }
    );
    expect(layout.nodes).toEqual([{ path: 'a.yaml', source: undefined }]);
  });
});
