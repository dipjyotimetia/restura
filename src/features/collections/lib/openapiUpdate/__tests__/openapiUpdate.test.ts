import { describe, expect, it } from 'vitest';
import type { Collection } from '@/types';
import { updateFromOpenApi } from '../openapiUpdate';
import { allRequests, edited, imported, json, query, requestNamed, rowsOf, spec } from './helpers';

const withoutCopy = ({ openapiImport: _copy, ...collection }: Collection): Collection => collection;
const names = (collection: Collection) => allRequests(collection.items).map(({ name }) => name);

const LIST = { summary: 'List orders', operationId: 'listOrders', tags: ['orders'] };
const CREATE = { summary: 'Create order', operationId: 'createOrder', tags: ['orders'] };

describe('updating a collection from a newer spec', () => {
  it('changes nothing for the same spec, and nothing the second time', async () => {
    const v1 = spec({ 'GET /orders': { ...LIST, parameters: [query('page', '1')] } });
    const v2 = spec({
      'GET /orders': { ...LIST, parameters: [query('page', '1'), query('sort')] },
    });
    const mine = await imported(v1);
    expect(updateFromOpenApi(mine, await imported(v1))).toMatchObject({
      added: 0,
      changed: 0,
      notes: [],
      isCurrent: true,
    });

    const first = updateFromOpenApi(mine, await imported(v2));
    expect(first).toMatchObject({ changed: 1, isCurrent: false });
    const second = updateFromOpenApi(first.collection, await imported(v2));
    expect(second.isCurrent).toBe(true);
    expect(second.collection.items).toBe(first.collection.items);
  });

  it('takes what only the spec changed and keeps ids, scripts, settings and credentials', async () => {
    const security = {
      security: [{ key: [] }],
      components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
    };
    const v1 = spec(
      { 'POST /orders': { ...CREATE, ...json({ sku: 'string', count: 1 }) } },
      security
    );
    const v2 = spec(
      {
        'POST /orders': {
          ...CREATE,
          summary: 'Place order',
          parameters: [query('dryRun', 'true')],
          ...json({ sku: 'string', count: 1, note: 'string' }),
        },
      },
      security
    );
    const mine = edited(await imported(v1), 'Create order', (request) => {
      request.testScript = 'rs.test("ok", () => {})';
      request.preRequestScript = 'rs.variables.set("a", "1")';
      request.settings = { timeout: 5 };
      request.description = 'my notes';
      request.auth = { type: 'bearer', bearer: { token: { kind: 'handle', id: 'h1' } } };
      request.body.raw = '{"sku":"ABC-1","count":3}';
    });

    const { collection, notes } = updateFromOpenApi(mine, await imported(v2));

    const before = requestNamed(mine, 'Create order');
    const after = requestNamed(collection, 'Place order');
    expect(after).toMatchObject({
      id: before.id,
      testScript: before.testScript,
      preRequestScript: before.preRequestScript,
      settings: before.settings,
      description: before.description,
      auth: before.auth,
    });
    expect(rowsOf(after.params)).toEqual({ dryRun: 'true' });
    expect(JSON.parse(after.body.raw ?? '')).toEqual({ sku: 'ABC-1', count: 3, note: 'string' });
    expect(notes).toEqual([]);
    expect(collection.id).toBe(mine.id);
  });

  it('keeps the edit and says so when both changed the same field', async () => {
    const v1 = spec({
      'GET /orders': { ...LIST, parameters: [query('limit', '10'), query('old', 'x')] },
      'POST /orders': { ...CREATE, ...json({ address: { city: 'Rome' } }) },
    });
    const v2 = spec({
      'GET /orders': { ...LIST, parameters: [query('limit', '50')] },
      'POST /orders': { ...CREATE, ...json({ address: { city: 'Oslo' } }) },
    });
    let mine = edited(await imported(v1), 'List orders', (request) => {
      for (const row of request.params) row.value = `my ${row.key}`;
    });
    mine = edited(mine, 'Create order', (request) => {
      request.body.raw = '{"address":{"city":"Pune"}}';
    });

    const { collection, notes, changed } = updateFromOpenApi(mine, await imported(v2));

    expect(rowsOf(requestNamed(collection, 'List orders').params)).toEqual({
      limit: 'my limit',
      old: 'my old',
    });
    expect(requestNamed(collection, 'Create order').body.raw).toBe('{"address":{"city":"Pune"}}');
    expect(changed).toBe(0);
    expect(notes).toEqual([
      'Kept your edits in "List orders": parameter limit (the spec has 50), parameter old (no longer in the spec)',
      'Kept your edits in "Create order": body field address.city (the spec has "Oslo")',
    ]);
  });

  it('leaves out what the user deleted, a request included', async () => {
    const v1 = spec({
      'GET /orders': { ...LIST, parameters: [query('page'), query('sort')] },
      'POST /orders': CREATE,
    });
    const mine = edited(await imported(v1), 'List orders', (request) => {
      request.params = request.params.filter(({ key }) => key !== 'sort');
    });
    const folder = mine.items[0];
    if (folder?.items) folder.items = folder.items.filter(({ name }) => name !== 'Create order');

    const { collection, added } = updateFromOpenApi(mine, await imported(v1));

    expect(names(collection)).toEqual(['List orders']);
    expect(rowsOf(requestNamed(collection, 'List orders').params)).toEqual({ page: '' });
    expect(added).toBe(0);
    // Still known to be deleted the next time.
    expect(updateFromOpenApi(collection, await imported(v1)).added).toBe(0);
  });

  it('keeps a request that the spec dropped, marked until the operation comes back', async () => {
    const v1 = spec({ 'GET /orders': LIST, 'POST /orders': CREATE });
    const v2 = spec({ 'GET /orders': LIST });
    const mine = await imported(v1);
    const dropped = updateFromOpenApi(mine, await imported(v2));
    expect(names(dropped.collection)).toEqual(['List orders', 'Create order']);
    expect(dropped.notes).toEqual(['Kept, but not in this spec: "Create order"']);
    const gone = (collection: Collection) =>
      collection.openapiImport?.operations.filter((operation) => operation.gone).length;
    expect(gone(dropped.collection)).toBe(1);

    const again = updateFromOpenApi(dropped.collection, await imported(v2));
    expect(again.isCurrent).toBe(true);
    expect(gone(again.collection)).toBe(1);

    const back = updateFromOpenApi(again.collection, await imported(v1));
    expect(names(back.collection)).toEqual(['List orders', 'Create order']);
    expect(gone(back.collection)).toBe(0);
  });

  it('names only the first five dropped requests', async () => {
    const seven = Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7].map((n) => [`GET /r${n}`, { summary: `R${n}` }])
    );
    const mine = await imported(spec(seven));
    const { notes } = updateFromOpenApi(mine, await imported(spec({ 'GET /orders': LIST })));
    expect(notes).toEqual(['Kept, but not in this spec: "R1", "R2", "R3", "R4", "R5" and 2 more']);
  });

  it('follows an operation to its new path by its ID, and reports the move', async () => {
    const mine = edited(await imported(spec({ 'GET /orders': LIST })), 'List orders', (request) => {
      request.testScript = 'kept';
    });
    const { collection, notes, added } = updateFromOpenApi(
      mine,
      await imported(spec({ 'GET /v2/orders': LIST }))
    );
    expect(added).toBe(0);
    expect(requestNamed(collection, 'List orders')).toMatchObject({
      url: '{{baseUrl}}/v2/orders',
      testScript: 'kept',
    });
    expect(notes).toEqual(['"List orders" moved from GET /orders to GET /v2/orders']);
  });

  it('adds a new request to the folder where its siblings are now', async () => {
    const v1 = spec({ 'GET /orders': LIST });
    const v2 = spec({
      'GET /orders': LIST,
      'POST /orders': CREATE,
      'GET /users': { summary: 'List users', tags: ['users'] },
      'GET /users/me': { summary: 'Me', tags: ['users'] },
      'GET /ping': { summary: 'Ping' },
    });
    const mine = await imported(v1);
    const [orders] = mine.items;
    if (orders) orders.name = 'My orders';

    const { collection, added } = updateFromOpenApi(mine, await imported(v2));

    expect(added).toBe(4);
    expect(
      collection.items.map(({ name, items }) => [name, items?.map((item) => item.name)])
    ).toEqual([
      ['My orders', ['List orders', 'Create order']],
      ['users', ['List users', 'Me']],
      ['Ping', undefined],
    ]);
  });

  it('puts a new request into a folder of that name when the import made none of its requests', async () => {
    const mine = await imported(spec({ 'GET /ping': { summary: 'Ping' } }));
    mine.items.push({ id: 'own', name: 'orders', type: 'folder', items: [] });
    const { collection } = updateFromOpenApi(mine, await imported(spec({ 'GET /orders': LIST })));
    const folders = collection.items.filter(({ type }) => type === 'folder');
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatchObject({ id: 'own', items: [{ name: 'List orders' }] });
  });

  describe('auth', () => {
    const components = {
      components: { securitySchemes: { key: { type: 'http', scheme: 'bearer' } } },
    };
    const secured = { security: [{ key: [] }] };
    const token = { type: 'bearer' as const, bearer: { token: 'mine' } };

    it('does not put a blank credential over the auth that a request inherits', async () => {
      const mine = await imported(spec({ 'GET /orders': LIST }, components));
      mine.auth = token;
      const { collection, notes } = updateFromOpenApi(
        mine,
        await imported(
          spec(
            { 'GET /orders': { ...LIST, ...secured }, 'POST /orders': { ...CREATE, ...secured } },
            components
          )
        )
      );
      expect(requestNamed(collection, 'List orders').auth.type).toBe('none');
      expect(requestNamed(collection, 'Create order').auth).toEqual({ type: 'none' });
      expect(notes).toEqual(['Kept your edits in "List orders": auth (the spec has bearer)']);
    });

    it('gives a new request its own auth when the collection has another kind', async () => {
      const mine = await imported(spec({ 'GET /orders': LIST }, components));
      mine.auth = { type: 'basic', basic: { username: 'u', password: 'p' } };
      const { collection } = updateFromOpenApi(
        mine,
        await imported(
          spec({ 'GET /orders': LIST, 'POST /orders': { ...CREATE, ...secured } }, components)
        )
      );
      expect(requestNamed(collection, 'Create order').auth.type).toBe('bearer');
    });

    it('takes a new scheme only when the user set nothing', async () => {
      const v1 = await imported(spec({ 'GET /orders': LIST, 'POST /orders': CREATE }, components));
      const v2 = await imported(
        spec(
          { 'GET /orders': { ...LIST, ...secured }, 'POST /orders': { ...CREATE, ...secured } },
          components
        )
      );
      const mine = edited(v1, 'Create order', (request) => {
        request.auth = { type: 'basic', basic: { username: 'u', password: 'p' } };
      });
      const { collection, notes } = updateFromOpenApi(mine, v2);
      expect(requestNamed(collection, 'List orders').auth.type).toBe('bearer');
      expect(requestNamed(collection, 'Create order').auth.type).toBe('basic');
      expect(notes).toEqual(['Kept your edits in "Create order": auth (the spec has bearer)']);
    });
  });

  describe('servers and variables', () => {
    const server = (url: string) => ({ servers: [{ url }] });
    const variables = (collection: Collection) => rowsOf(collection.variables ?? []);

    it('says where requests go when the spec moves its server', async () => {
      const mine = await imported(spec({ 'GET /orders': LIST }));
      const next = await imported(spec({ 'GET /orders': LIST }, server('https://new.shop.test')));
      const { collection, notes } = updateFromOpenApi(mine, next);
      expect(variables(collection)).toEqual({ baseUrl: 'https://new.shop.test' });
      expect(notes).toEqual([
        'Requests go to https://new.shop.test instead of https://api.shop.test (baseUrl)',
      ]);
    });

    it("keeps the user's own server and a secret variable", async () => {
      const mine = await imported(spec({ 'GET /orders': LIST }));
      mine.variables = [
        { id: 'b', key: 'baseUrl', value: 'http://localhost:8080', enabled: true },
        { id: 's', key: 'apiKey', value: '', enabled: true, secret: true },
      ];
      const next = await imported(spec({ 'GET /orders': LIST }, server('https://new.shop.test')));
      const { collection, notes } = updateFromOpenApi(mine, next);
      expect(collection.variables).toEqual(mine.variables);
      expect(notes).toEqual(['Kept your variable baseUrl (the spec has https://new.shop.test)']);
    });

    it('does not trade a real server for the stand-in of a spec that names none', async () => {
      const relative = spec({ 'GET /orders': LIST }, server('/api'));
      const mine = await imported(relative, 'https://shop.test/openapi.json');
      expect(variables(mine)).toEqual({ baseUrl: 'https://shop.test/api' });
      const fromFile = updateFromOpenApi(mine, await imported(relative));
      expect(fromFile.isCurrent).toBe(true);
      expect(fromFile.collection.openapiImport).toMatchObject({
        placeholderServer: false,
        variables: [{ key: 'baseUrl', value: 'https://shop.test/api' }],
      });
    });

    it('keeps the name of an extra server, so its requests do not go to another host', async () => {
      const at = (url: string, operation: object) => ({ ...operation, servers: [{ url }] });
      const v1 = spec({ 'GET /files': at('https://files.test', { summary: 'Files' }) });
      const v2 = spec({
        'GET /audio': at('https://audio.test', { summary: 'Audio' }),
        'GET /files': at('https://files.test', { summary: 'Files' }),
      });
      const mine = await imported(v1);
      const { collection, notes } = updateFromOpenApi(mine, await imported(v2));
      expect(variables(collection)).toEqual({
        baseUrl: 'https://api.shop.test',
        baseUrl2: 'https://files.test',
        baseUrl3: 'https://audio.test',
      });
      expect(requestNamed(collection, 'Files').url).toBe('{{baseUrl2}}/files');
      expect(requestNamed(collection, 'Audio').url).toBe('{{baseUrl3}}/audio');
      expect(notes).toEqual(['New requests to https://audio.test: "Audio"']);
    });

    it('says which requests move to another server', async () => {
      const mine = await imported(spec({ 'GET /files': { summary: 'Files' } }));
      const { notes } = updateFromOpenApi(
        mine,
        await imported(
          spec({ 'GET /files': { summary: 'Files', servers: [{ url: 'https://files.test' }] } })
        )
      );
      expect(notes).toEqual(['These go to https://files.test now: "Files"']);
    });

    it('keeps a variable that the spec no longer uses', async () => {
      const id = { name: 'id', in: 'path', schema: { type: 'string' }, example: '7' };
      const mine = await imported(spec({ 'GET /orders/{id}': { ...LIST, parameters: [id] } }));
      const { collection } = updateFromOpenApi(mine, await imported(spec({ 'GET /ping': {} })));
      expect(variables(collection)).toMatchObject({ id: '7' });
    });
  });

  it('follows the description until the user writes one', async () => {
    const described = (description: string) =>
      imported(spec({ 'GET /orders': LIST }, { info: { title: 'Shop', description } }));
    const mine = await described('one');
    expect(updateFromOpenApi(mine, await described('two')).collection.description).toBe('two');
    mine.description = 'my own';
    expect(updateFromOpenApi(mine, await described('two')).collection.description).toBe('my own');
  });

  describe('a collection without a copy of its spec', () => {
    it('changes nothing that is sent: rows are added switched off, body fields are listed', async () => {
      const v2 = spec({
        'GET /orders': { ...LIST, parameters: [query('page', '1'), query('sort', 'asc')] },
        'POST /orders': { ...CREATE, ...json({ sku: 'string', note: 'string' }) },
        'GET /ping': { summary: 'Ping' },
      });
      let mine = withoutCopy(
        await imported(
          spec({
            'GET /orders': { ...LIST, parameters: [query('page', '1')] },
            'POST /orders': { ...CREATE, ...json({ sku: 'string' }) },
          })
        )
      );
      mine = edited(mine, 'List orders', (request) => {
        request.url = 'https://api.shop.test/orders?x=1';
        for (const row of request.params) row.value = '9';
      });

      const { collection, notes, added } = updateFromOpenApi(mine, await imported(v2));

      expect(added).toBe(1);
      const list = requestNamed(collection, 'List orders');
      expect(list.url).toBe('https://api.shop.test/orders?x=1');
      expect(rowsOf(list.params)).toEqual({ page: '9', sort: '(off) asc' });
      expect(requestNamed(collection, 'Create order').body).toEqual(
        requestNamed(mine, 'Create order').body
      );
      expect(notes).toEqual([
        'Added switched off in "List orders": parameter sort',
        'Not added to the body of "Create order": note',
      ]);
      // From here on there is a copy, and an edit is told apart.
      expect(updateFromOpenApi(collection, await imported(v2)).isCurrent).toBe(true);
    });

    it('treats a damaged copy as none', async () => {
      const v1 = await imported(spec({ 'GET /orders': LIST }));
      const mine = { ...v1, openapiImport: { title: 'Shop', operations: 3 } as never };
      expect(updateFromOpenApi(mine, await imported(spec({ 'GET /orders': LIST })))).toMatchObject({
        added: 0,
        isCurrent: true,
      });
    });
  });

  it('finds requests that came back from a file with other ids', async () => {
    const v1 = spec({ 'GET /orders': LIST, 'POST /orders': CREATE });
    const mine = await imported(v1);
    for (const item of allRequests(mine.items)) item.id = `new-${item.id}`;
    expect(updateFromOpenApi(mine, await imported(v1))).toMatchObject({
      added: 0,
      isCurrent: true,
    });
  });
});
