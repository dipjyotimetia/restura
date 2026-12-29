/** Updates that could send a request elsewhere, or as something else, without a word. */
import { resolveEffectiveAuth } from '@shared/auth/inheritance';
import { describe, expect, it } from 'vitest';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { updateFromOpenApi } from '../openapiUpdate';
import { allRequests, edited, imported, json, query, requestNamed, rowsOf, spec } from './helpers';

const withoutCopy = ({ openapiImport: _copy, ...collection }: Collection): Collection => collection;
const names = (collection: Collection) => allRequests(collection.items).map(({ name }) => name);
const variables = (collection: Collection) => rowsOf(collection.variables ?? []);
const at = (url: string, summary: string, more: object = {}) => ({
  summary,
  servers: [{ url }],
  ...more,
});
const op = (summary: string, more: object = {}) => ({ summary, ...more });
const goneIds = ({ openapiImport }: Collection) =>
  openapiImport?.operations
    .filter(({ gone, itemId }) => gone && itemId)
    .map(({ itemId }) => itemId);

const ownRequest = (name: string, method: 'GET' | 'POST', url: string): CollectionItem => ({
  id: name,
  name,
  type: 'request',
  request: {
    id: `${name}-request`,
    name,
    type: 'http',
    method,
    url,
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  },
});

describe('names of extra servers', () => {
  const root = { 'GET /o': op('Orders') };

  it('does not give a new server the name of one that the spec dropped', async () => {
    const mine = await imported(spec({ ...root, 'GET /files': at('https://files.test', 'Files') }));
    const without = updateFromOpenApi(mine, await imported(spec(root))).collection;
    const next = await imported(spec({ ...root, 'POST /pay': at('https://pay.test', 'Pay') }));

    for (const from of [mine, without]) {
      const { collection, notes } = updateFromOpenApi(from, next);
      expect(variables(collection)).toMatchObject({
        baseUrl2: 'https://files.test',
        baseUrl3: 'https://pay.test',
      });
      expect(requestNamed(collection, 'Pay').url).toBe('{{baseUrl3}}/pay');
      expect(requestNamed(collection, 'Files').url).toBe('{{baseUrl2}}/files');
      expect(notes).toContain('New requests to https://pay.test: "Pay"');
    }
  });

  it.each([
    [
      'a variable',
      (mine: Collection) => {
        mine.variables?.push({
          id: 'x',
          key: 'baseUrl2',
          value: 'https://mine.test',
          enabled: true,
        });
      },
    ],
    [
      'a request',
      (mine: Collection) => {
        mine.items.push(ownRequest('Own', 'GET', '{{baseUrl2}}/x'));
      },
    ],
  ])('does not take a name that %s of the user has', async (_what, change) => {
    const mine = await imported(spec(root));
    change(mine);
    const { collection } = updateFromOpenApi(
      mine,
      await imported(spec({ ...root, 'POST /pay': at('https://pay.test', 'Pay') }))
    );
    expect(requestNamed(collection, 'Pay').url).toBe('{{baseUrl3}}/pay');
    expect(variables(collection).baseUrl3).toBe('https://pay.test');
  });

  it('keeps them without a copy too', async () => {
    const files = { 'GET /files': at('https://files.test', 'Files') };
    const mine = withoutCopy(await imported(spec(files)));
    const { collection } = updateFromOpenApi(
      mine,
      await imported(spec({ 'GET /audio': at('https://audio.test', 'Audio'), ...files }))
    );
    expect(requestNamed(collection, 'Audio').url).toBe('{{baseUrl3}}/audio');
    expect(variables(collection)).toMatchObject({
      baseUrl2: 'https://files.test',
      baseUrl3: 'https://audio.test',
    });
  });

  it('reports the move of an extra server when the first one is relative', async () => {
    const relative = { servers: [{ url: '/api' }] };
    const v = (url: string) => imported(spec({ ...root, 'GET /a': at(url, 'A') }, relative));
    const { notes, collection } = updateFromOpenApi(
      await v('https://a.test'),
      await v('https://b.test')
    );
    expect(notes).toEqual(['Requests go to https://b.test instead of https://a.test (baseUrl2)']);
    expect(variables(collection).baseUrl2).toBe('https://b.test');
  });
});

describe('a server that moves', () => {
  const files = (url: string) => ({ 'GET /files': at(url, 'Files') });
  const o = { 'GET /o': op('Orders') };
  const next = { ...o, ...files('https://new.test'), 'GET /more': at('https://new.test', 'More') };

  it('is reported when the spec left it out for a while', async () => {
    const mine = await imported(spec({ ...o, ...files('https://files.test') }));
    const without = updateFromOpenApi(mine, await imported(spec(o))).collection;
    const { collection, notes } = updateFromOpenApi(without, await imported(spec(next)));
    expect(requestNamed(collection, 'More').url).toBe('{{baseUrl3}}/more');
    expect(variables(collection).baseUrl3).toBe('https://new.test');
    expect(notes).toEqual([
      'These go to https://new.test now: "Files"',
      'New requests to https://new.test: "More"',
    ]);
    expect(updateFromOpenApi(collection, await imported(spec(next))).isCurrent).toBe(true);
  });

  it('is reported when its variable is deleted or switched off', async () => {
    const moved = await imported(spec(o, { servers: [{ url: 'https://new.test' }] }));
    const mine = await imported(spec(o));
    mine.variables = [];
    expect(updateFromOpenApi(mine, moved).notes).toEqual([
      'Kept your baseUrl (the spec has https://new.test)',
    ]);
    mine.variables = [{ id: 'b', key: 'baseUrl', value: 'https://api.shop.test', enabled: false }];
    expect(updateFromOpenApi(mine, moved).notes).toEqual([
      'Kept your baseUrl switched off (the spec has https://new.test)',
    ]);
  });

  it('keeps its name when the user has another variable for it', async () => {
    const document = spec(files('https://files.test'));
    const mine = await imported(document);
    mine.variables?.push({ id: '9', key: 'baseUrl9', value: 'https://files.test', enabled: true });
    expect(updateFromOpenApi(mine, await imported(document)).isCurrent).toBe(true);
  });
});

describe('variables that come from an environment', () => {
  const id = { name: 'id', in: 'path', schema: { type: 'string' } };
  const document = spec({ 'GET /o/{id}': op('Order', { parameters: [id] }) });

  it('are not hidden by the ones of the spec', async () => {
    const mine = withoutCopy(await imported(document));
    mine.variables = [];
    const { collection, notes } = updateFromOpenApi(mine, await imported(document));
    expect(collection.variables?.map(({ key, enabled }) => [key, enabled])).toEqual([
      ['baseUrl', false],
      ['id', false],
    ]);
    expect(notes).toEqual([
      'Added switched off, as your requests use the name already: baseUrl, id',
    ]);
    expect(updateFromOpenApi(collection, await imported(document)).isCurrent).toBe(true);
  });
});

describe('credentials', () => {
  const components = {
    components: {
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer' },
        partner: { type: 'apiKey', in: 'header', name: 'X-Partner-Key' },
      },
    },
  };
  const secret: AuthConfig = { type: 'bearer', bearer: { token: 'SECRET' } };
  const sent = (collection: Collection, name: string) =>
    resolveEffectiveAuth(requestNamed(collection, name).auth, collection.auth);
  const o = { 'GET /o': op('Orders') };

  it("does not send the collection's to a server it was not meant for", async () => {
    const mine = { ...(await imported(spec(o, components))), auth: secret };
    const { collection } = updateFromOpenApi(
      mine,
      await imported(
        spec(
          {
            ...o,
            'POST /up': at('https://other.test', 'Up', { security: [{ bearer: [] }] }),
            'GET /pub': at('https://other.test', 'Pub'),
            'GET /same': op('Same', { security: [{ bearer: [] }] }),
          },
          components
        )
      )
    );
    expect(JSON.stringify([sent(collection, 'Up'), sent(collection, 'Pub')])).not.toContain(
      'SECRET'
    );
    expect(sent(collection, 'Same')).toEqual(secret);
  });

  it('does not take one API key for another', async () => {
    const mine: Collection = {
      ...(await imported(spec(o, components))),
      auth: { type: 'api-key', apiKey: { key: 'X-Admin-Key', value: 'ADMIN', in: 'header' } },
    };
    const partner = { 'GET /p': op('Partner', { security: [{ partner: [] }] }) };
    const { collection } = updateFromOpenApi(
      mine,
      await imported(spec({ ...o, ...partner }, components))
    );
    expect(sent(collection, 'Partner').apiKey?.key).toBe('X-Partner-Key');
  });

  it('of a folder with "No Auth" is not expected to come from above', async () => {
    const tag = { tags: ['t'], security: [{ bearer: [] }] };
    const mine = await imported(spec({ 'GET /a': op('A', tag) }, components));
    mine.auth = secret;
    const [folder] = mine.items;
    if (folder) folder.auth = { type: 'none', inherit: false };
    const { collection } = updateFromOpenApi(
      mine,
      await imported(spec({ 'GET /a': op('A', tag), 'GET /b': op('B', tag) }, components))
    );
    expect(requestNamed(collection, 'B').auth.type).toBe('bearer');
  });

  it('says that an edited one stays when the operation becomes public', async () => {
    const v1 = spec({ 'GET /o': op('Orders', { security: [{ bearer: [] }] }) }, components);
    const mine = edited({ ...(await imported(v1)), auth: secret }, 'Orders', (request) => {
      request.auth = { type: 'bearer', bearer: { token: 'own' } };
    });
    const { collection, notes } = updateFromOpenApi(mine, await imported(spec(o, components)));
    expect(sent(collection, 'Orders').bearer?.token).toBe('own');
    expect(notes).toEqual(['Kept your edits in "Orders": auth (the spec has none)']);
  });

  it.each([true, false])(
    'takes a scheme that a new server gets later (collection auth: %s)',
    async (hasAuth) => {
      const v1 = await imported(spec(o, components));
      const mine = hasAuth ? { ...v1, auth: secret } : v1;
      const other = (more: object) =>
        imported(spec({ ...o, 'GET /pub': at('https://other.test', 'Pub', more) }, components));
      const first = updateFromOpenApi(mine, await other({})).collection;
      const next = updateFromOpenApi(first, await other({ security: [{ bearer: [] }] }));
      expect(requestNamed(next.collection, 'Pub').auth.type).toBe('bearer');
      expect(next.notes).toEqual([]);
    }
  );

  it('keeps a "No Auth" that the user set', async () => {
    const mine = edited(
      { ...(await imported(spec(o, components))), auth: secret },
      'Orders',
      (r) => {
        r.auth = { type: 'none', inherit: false };
      }
    );
    const v2 = spec({ 'GET /o': op('Orders', { security: [{ bearer: [] }] }) }, components);
    const { collection, notes } = updateFromOpenApi(mine, await imported(v2));
    expect(sent(collection, 'Orders')).toEqual({ type: 'none', inherit: false });
    expect(notes).toEqual(['Kept your edits in "Orders": auth (the spec has bearer)']);
  });

  it('does not start to send it when the spec makes an operation public', async () => {
    const v1 = spec({ 'GET /o': op('Orders', { security: [{ bearer: [] }] }) }, components);
    const mine = { ...(await imported(v1)), auth: secret };
    const next = await imported(spec(o, components));
    const { collection } = updateFromOpenApi(mine, next);
    expect(sent(collection, 'Orders')).toEqual({ type: 'none', inherit: false });
    const again = updateFromOpenApi(collection, next);
    expect(again.isCurrent).toBe(true);

    // The "No Auth" was the update's, so the scheme is taken when it comes back.
    const back = updateFromOpenApi(again.collection, await imported(v1));
    expect(requestNamed(back.collection, 'Orders').auth.type).toBe('bearer');
    expect(back.notes).toEqual([]);
  });
});

describe('requests of the user', () => {
  it('are not taken for a new operation', async () => {
    const v1 = { 'GET /users/me': op('Me') };
    const mine = await imported(spec(v1));
    const copy = structuredClone(allRequests(mine.items)[0] as CollectionItem);
    mine.items.push(
      { ...copy, id: 'copy', name: 'Me copy' },
      ownRequest('Login', 'POST', 'https://idp.test/token'),
      ownRequest('Early', 'POST', '{{baseUrl}}/token')
    );
    const own = mine.items.slice(-3);
    const { collection, added } = updateFromOpenApi(
      mine,
      await imported(
        spec({ ...v1, 'GET /users/{id}': op('User'), 'POST /token': op('Token', json({ a: 1 })) })
      )
    );
    expect(added).toBe(2);
    for (const item of own) {
      expect(collection.items.find(({ id }) => id === item.id)).toBe(item);
    }
  });

  it('on another server are left alone without a copy', async () => {
    const mine = withoutCopy(await imported(spec({ 'GET /o': op('Orders') })));
    const login = ownRequest('Login', 'POST', '{{authUrl}}/token');
    mine.items.push(login);
    const { collection, added } = updateFromOpenApi(
      mine,
      await imported(spec({ 'GET /o': op('Orders'), 'POST /token': op('Token', json({ a: 1 })) }))
    );
    expect(added).toBe(1);
    expect(collection.items).toContain(login);
  });

  it('stay deleted when the operation leaves the spec and comes back', async () => {
    const both = spec({ 'GET /o': op('Orders'), 'GET /p': op('P') });
    const mine = await imported(both);
    mine.items = mine.items.filter(({ name }) => name !== 'P');
    const without = updateFromOpenApi(mine, await imported(spec({ 'GET /o': op('Orders') })));
    expect(without.isCurrent).toBe(true);
    expect(names(updateFromOpenApi(without.collection, await imported(both)).collection)).toEqual([
      'Orders',
    ]);
  });
});

describe('ids that a reload gave to another request of the same name', () => {
  // `GET /a` was deleted in the folder, and `DELETE /b`, also "List", got its id.
  const reloaded = async () => {
    const mine = await imported(spec({ 'GET /a': op('List'), 'DELETE /b': op('List') }));
    const [a, b] = mine.items as [CollectionItem, CollectionItem];
    return { ...mine, items: [{ ...b, id: a.id }] };
  };

  it("do not put one operation's change into the other's request", async () => {
    const { collection, added } = updateFromOpenApi(
      await reloaded(),
      await imported(
        spec({
          'GET /a': op('List', { parameters: [query('forA')] }),
          'DELETE /b': op('List', { parameters: [query('forB')] }),
        })
      )
    );
    expect(added).toBe(0);
    expect(rowsOf(requestNamed(collection, 'List').params)).toEqual({ forB: '' });
  });

  it('do not mark a request that the spec still has', async () => {
    const { collection, notes } = updateFromOpenApi(
      await reloaded(),
      await imported(spec({ 'DELETE /b': op('List') }))
    );
    expect(goneIds(collection)).toEqual([]);
    expect(notes).toEqual([]);
  });
});

describe('a request whose place the user changed', () => {
  it('stays marked when the new place is another operation', async () => {
    const mine = edited(await imported(spec({ 'GET /x': op('Get X') })), 'Get X', (request) => {
      request.method = 'POST';
    });
    const next = await imported(spec({ 'POST /x': op('Post X') }));
    const first = updateFromOpenApi(mine, next).collection;
    const id = allRequests(first.items).find(({ name }) => name === 'Get X')?.id;
    expect(goneIds(first)).toEqual([id]);
    expect(goneIds(updateFromOpenApi(first, next).collection)).toEqual([id]);
  });

  it('is told apart from one whose path is a part of its own', async () => {
    const paths = (more: object) =>
      imported(spec({ 'GET /r/{id}': op('Report', more), 'GET /r/{id}.json': op('Json') }));
    const mine = edited(await paths({}), 'Json', (request) => {
      request.url = '{{baseUrl}}/r/5.json';
    });
    mine.items = mine.items.filter(({ name }) => name !== 'Report');
    const next = await paths({ parameters: [query('onlyReport')] });
    expect(updateFromOpenApi(mine, next).isCurrent).toBe(true);
  });
});

describe('a body that stays', () => {
  const form = {
    requestBody: {
      content: {
        'application/x-www-form-urlencoded': {
          schema: { type: 'object', properties: { a: { type: 'string' } } },
        },
      },
    },
  };
  const v = (body: object) => imported(spec({ 'POST /o': op('O', body) }));
  const contentType = (collection: Collection) =>
    requestNamed(collection, 'O')
      .headers.filter(({ key }) => key === 'Content-Type')
      .map(({ value }) => value);

  it('keeps its Content-Type, now and in later updates', async () => {
    const mine = edited(await v(json({ a: 1 })), 'O', (request) => {
      request.body.raw = '{"a":"mine"}';
    });
    const before = contentType(mine);
    const { collection, notes } = updateFromOpenApi(mine, await v(form));
    expect(requestNamed(collection, 'O').body.raw).toBe('{"a":"mine"}');
    expect(contentType(collection)).toEqual(before);
    expect(notes).toEqual(['Kept your edits in "O": body (the spec has x-www-form-urlencoded)']);
    expect(updateFromOpenApi(collection, await v(form)).isCurrent).toBe(true);
  });

  it('goes with its Content-Type when it was not edited', async () => {
    const { collection } = updateFromOpenApi(await v(json({ a: 1 })), await v(form));
    expect(requestNamed(collection, 'O').body.type).toBe('x-www-form-urlencoded');
    expect(contentType(collection)).toEqual(contentType(await v(form)));
  });
});
