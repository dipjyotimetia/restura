import {
  exportPostmanV3Tree,
  exportPostmanV21,
  importPostmanCollection,
} from '@shared/collections/postman';
import { collectionSchema } from '@shared/schemas/app';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importCurlCommand } from '@/features/collections/lib/importers/curl';
import type { AuthConfig, Collection, CollectionItem } from '@/types';
import { storeManyFrom } from './storeManyFrom';

/**
 * #1226: desktop handle conversion must not turn an inheriting Postman request
 * into an explicit, blank-secret auth block on export. Older imports copied the
 * nearest ancestor's auth into each inheriting request (new ones leave `none`),
 * so the copies are written out below; conversion reuses the ancestor's handle
 * for a request whose WHOLE auth is identical to that ancestor's, so `sameAuth`
 * still sees inheritance.
 */

type Raw = Record<string, unknown>;

type StoreResult = { ok: true; id: string } | { ok: false; error: string };

async function loadConverter(
  impl?: (args: { value: string; label: string }, call: number) => Promise<StoreResult>
) {
  vi.resetModules();
  let n = 0;
  const store = vi.fn(
    async (args: { value: string; label: string }): Promise<StoreResult> =>
      impl ? impl(args, ++n) : { ok: true, id: `h-${++n}` }
  );
  vi.doMock('../platform', () => ({
    isElectron: () => true,
    getElectronAPI: () => ({ secrets: { storeMany: storeManyFrom(store) } }),
  }));
  const { convertCollectionSecretsToHandles } = await import('../secretRef-migrations');
  return { convertCollectionSecretsToHandles, store };
}

afterEach(() => {
  vi.doUnmock('../platform');
});

const bearer = (token: string) => ({
  type: 'bearer',
  bearer: [{ key: 'token', value: token, type: 'string' }],
});

function v21(auth: unknown, item: unknown[]): Raw {
  return {
    info: {
      name: 'Col',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    ...(auth ? { auth } : {}),
    item,
  };
}

const req = (name: string, auth?: unknown) => ({
  name,
  request: { method: 'GET', url: 'https://api.example.com/x', ...(auth ? { auth } : {}) },
});

function findIn(items: CollectionItem[], name: string): CollectionItem | undefined {
  for (const item of items) {
    if (item.name === name) return item;
    const hit = item.items ? findIn(item.items, name) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

function find(items: CollectionItem[], name: string): CollectionItem {
  const hit = findIn(items, name);
  if (!hit) throw new Error(`no item ${name}`);
  return hit;
}

function findRaw(items: unknown, name: string): Raw {
  for (const item of (items as Raw[]) ?? []) {
    if (item.name === name) return item;
    const nested = item.items ?? item.item;
    if (nested) {
      try {
        return findRaw(nested, name);
      } catch {
        /* keep looking */
      }
    }
  }
  throw new Error(`no raw item ${name}`);
}

/** A Restura-native tree (no Postman sidecars), for shapes the importer never emits. */
function native(auth: AuthConfig, items: unknown[]): Collection {
  return { id: 'c', name: 'Col', auth, items } as unknown as Collection;
}

function nativeReq(name: string, auth: AuthConfig): unknown {
  return {
    id: `r-${name}`,
    type: 'request',
    name,
    request: {
      id: `q-${name}`,
      type: 'http',
      name,
      method: 'GET',
      url: 'https://api.example.com/x',
      headers: [],
      params: [],
      body: { type: 'none' },
      auth,
    },
  };
}

const requestAuth = (c: Collection, name: string) =>
  (find(c.items, name).request as { auth: AuthConfig }).auth;
const tokenOf = (auth: AuthConfig | undefined) => auth?.bearer?.token;

describe('convertCollectionSecretsToHandles keeps Postman inheritance (#1226)', () => {
  it('collection auth: the inheriting request round-trips as inherit (v3 and v2.1)', async () => {
    const { convertCollectionSecretsToHandles, store } = await loadConverter();
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [req('Inherits', bearer('tok-col'))])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    // One credential, one keychain entry, shared by collection and request.
    expect(store).toHaveBeenCalledTimes(1);
    expect(tokenOf(requestAuth(converted, 'Inherits'))).toEqual(tokenOf(converted.auth));
    expect(tokenOf(converted.auth)).toMatchObject({ kind: 'handle', id: 'h-1' });

    // v3: the request omits `auth` (= inherit), it is not an explicit blank block.
    const { tree } = exportPostmanV3Tree(converted);
    expect(findRaw(tree.items, 'Inherits').auth).toBeUndefined();
    // Re-import: the request still inherits the collection auth.
    const back = importPostmanCollection(tree).collection;
    expect(requestAuth(back, 'Inherits')).toEqual({ type: 'none' });

    // v2.1 delegates to the same rule.
    const v2 = exportPostmanV21(converted).collection as unknown as Raw;
    expect((findRaw(v2.item, 'Inherits').request as Raw).auth).toBeUndefined();
    const back2 = importPostmanCollection(v2).collection;
    expect(requestAuth(back2, 'Inherits')).toEqual({ type: 'none' });
  });

  it('reuses the NEAREST ancestor (folder), never a further one', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [
        { name: 'F', auth: bearer('tok-folder'), item: [req('InFolder', bearer('tok-folder'))] },
        req('AtRoot', bearer('tok-col')),
      ])
    );

    const converted = await convertCollectionSecretsToHandles(collection);
    const folder = find(converted.items, 'F');

    expect(tokenOf(requestAuth(converted, 'InFolder'))).toEqual(tokenOf(folder.auth));
    expect(tokenOf(requestAuth(converted, 'AtRoot'))).toEqual(tokenOf(converted.auth));
    expect(tokenOf(folder.auth)).not.toEqual(tokenOf(converted.auth));

    const { tree } = exportPostmanV3Tree(converted);
    expect(findRaw(tree.items, 'InFolder').auth).toBeUndefined();
    expect(findRaw(tree.items, 'AtRoot').auth).toBeUndefined();
  });

  it('a request with its own, different credential keeps its own handle and exports explicitly', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [req('Own', bearer('tok-own'))])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(tokenOf(requestAuth(converted, 'Own'))).not.toEqual(tokenOf(converted.auth));
    const { tree } = exportPostmanV3Tree(converted);
    expect(findRaw(tree.items, 'Own').auth).toMatchObject({ type: 'bearer' });
  });

  it('only a WHOLE-config match shares: same secret, different api-key name stays distinct', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const apikey = (key: string) => ({
      type: 'apikey',
      apikey: [
        { key: 'key', value: key },
        { key: 'value', value: 'same-secret' },
        { key: 'in', value: 'header' },
      ],
    });
    const { collection } = importPostmanCollection(
      v21(apikey('X-Col'), [req('Other', apikey('X-Req'))])
    );

    const converted = await convertCollectionSecretsToHandles(collection);
    const own = requestAuth(converted, 'Other').apiKey?.value;

    expect(own).toMatchObject({ kind: 'handle' });
    expect(own).not.toEqual(converted.auth?.apiKey?.value);
  });

  it('never dedupes across siblings (no ancestor auth)', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const { collection } = importPostmanCollection(
      v21(undefined, [req('A', bearer('same')), req('B', bearer('same'))])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(tokenOf(requestAuth(converted, 'A'))).not.toEqual(tokenOf(requestAuth(converted, 'B')));
  });

  it('an explicit-noauth folder cuts the chain: no reuse of the collection handle below it', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [
        { name: 'F', auth: { type: 'noauth' }, item: [req('Below', bearer('tok-col'))] },
      ])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(tokenOf(requestAuth(converted, 'Below'))).toMatchObject({ kind: 'handle' });
    expect(tokenOf(requestAuth(converted, 'Below'))).not.toEqual(tokenOf(converted.auth));
  });

  it('a pass-through folder with no auth: the request reuses the collection handle', async () => {
    const { convertCollectionSecretsToHandles, store } = await loadConverter();
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [{ name: 'Plain', item: [req('Deep', bearer('tok-col'))] }])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(store).toHaveBeenCalledTimes(1);
    expect(tokenOf(requestAuth(converted, 'Deep'))).toEqual(tokenOf(converted.auth));
    const { tree } = exportPostmanV3Tree(converted);
    expect(findRaw(tree.items, 'Deep').auth).toBeUndefined();
    const v2 = exportPostmanV21(converted).collection as unknown as Raw;
    expect((findRaw(v2.item, 'Deep').request as Raw).auth).toBeUndefined();
  });

  it('a plain `none` folder (no explicit-noauth marker) passes the ancestor through, like the exporters', async () => {
    const { convertCollectionSecretsToHandles, store } = await loadConverter();
    const collection = native({ type: 'bearer', bearer: { token: 'tok-col' } }, [
      {
        id: 'f',
        type: 'folder',
        name: 'NoneFolder',
        auth: { type: 'none' },
        items: [nativeReq('Below', { type: 'bearer', bearer: { token: 'tok-col' } })],
      },
    ]);

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(store).toHaveBeenCalledTimes(1);
    expect(tokenOf(requestAuth(converted, 'Below'))).toEqual(tokenOf(converted.auth));
    const { tree } = exportPostmanV3Tree(converted);
    expect(findRaw(tree.items, 'Below').auth).toBeUndefined();
  });

  it('an unsupported-auth folder cuts the chain (converter and v2.1 export)', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const hawk = {
      type: 'hawk',
      hawk: [
        { key: 'authId', value: 'hawk-id' },
        { key: 'authKey', value: 'hawk-key' },
      ],
    };
    const jwt = { type: 'jwt', jwt: [{ key: 'secret', value: 'jwt-secret' }] };
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [
        { name: 'H', auth: hawk, item: [req('UnderHawk', bearer('tok-col'))] },
        { name: 'J', auth: jwt, item: [req('JExplicit', bearer('tok-col')), req('JInherit')] },
      ])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    // Same plaintext as the collection, but the chain is cut: its own handle.
    for (const name of ['UnderHawk', 'JExplicit']) {
      expect(tokenOf(requestAuth(converted, name))).toMatchObject({ kind: 'handle' });
      expect(tokenOf(requestAuth(converted, name))).not.toEqual(tokenOf(converted.auth));
    }
    // v2.1: a jwt folder is a hard cut; nothing below it may export as inherit.
    const v2 = exportPostmanV21(converted).collection as unknown as Raw;
    expect((findRaw(v2.item, 'JExplicit').request as Raw).auth).toMatchObject({ type: 'bearer' });
    expect((findRaw(v2.item, 'JInherit').request as Raw).auth).toEqual({ type: 'noauth' });
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('Rate limit exceeded'))],
    ['returns ok:false', () => Promise.resolve({ ok: false as const, error: 'locked' })],
  ])('ancestor store %s: the request stays inline and equal to the ancestor', async (_l, fail) => {
    const { convertCollectionSecretsToHandles, store } = await loadConverter(() => fail());
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [req('Inherits', bearer('tok-col'))])
    );

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(store).toHaveBeenCalledTimes(1);
    expect(tokenOf(converted.auth)).not.toMatchObject({ kind: 'handle' });
    expect(requestAuth(converted, 'Inherits')).toEqual(converted.auth);
  });

  it('a partially converted ancestor is reused whole (no half-reuse, no extra store calls)', async () => {
    const { convertCollectionSecretsToHandles, store } = await loadConverter(async (_a, call) =>
      call === 1 ? { ok: true, id: 'h-1' } : Promise.reject(new Error('Rate limit exceeded'))
    );
    const oauth2 = { type: 'oauth2', oauth2: { accessToken: 'at', clientSecret: 'cs' } } as const;
    const collection = native(oauth2, [nativeReq('Inherits', oauth2)]);

    const converted = await convertCollectionSecretsToHandles(collection);

    expect(store).toHaveBeenCalledTimes(2);
    expect(converted.auth?.oauth2?.accessToken).toMatchObject({ kind: 'handle', id: 'h-1' });
    expect(converted.auth?.oauth2?.clientSecret).toBe('cs');
    expect(requestAuth(converted, 'Inherits')).toEqual(converted.auth);
  });

  it('web is a no-op', async () => {
    vi.resetModules();
    vi.doMock('../platform', () => ({ isElectron: () => false, getElectronAPI: () => undefined }));
    const { convertCollectionSecretsToHandles } = await import('../secretRef-migrations');
    const { collection } = importPostmanCollection(
      v21(bearer('tok-col'), [req('Inherits', bearer('tok-col'))])
    );
    expect(await convertCollectionSecretsToHandles(collection)).toBe(collection);
  });
});

describe('request proxy passwords', () => {
  const withProxy = (password: string) =>
    ({
      id: 'c',
      name: 'Col',
      items: [
        {
          id: 'r',
          name: 'Req',
          type: 'request',
          request: {
            type: 'http',
            auth: { type: 'none' },
            settings: { proxy: { enabled: true, auth: { username: 'me', password } } },
          },
        },
      ],
    }) as unknown as Collection;

  it('moves the password into the keychain', async () => {
    const { convertCollectionSecretsToHandles, store } = await loadConverter();
    const out = await convertCollectionSecretsToHandles(withProxy('s3cret'));
    expect(JSON.stringify(out)).not.toContain('s3cret');
    expect(out.items[0]?.request).toMatchObject({
      settings: { proxy: { auth: { username: 'me', password: { kind: 'handle', id: 'h-1' } } } },
    });
    expect(store).toHaveBeenCalledWith({ value: 's3cret', label: 'Col/Req/proxy.password' });
  });

  it('leaves an imported cURL command the collection store accepts', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter();
    const { collection } = importCurlCommand(
      'curl -x http://me:s3cret@proxy.test:8080 https://a.test'
    );
    const out = await convertCollectionSecretsToHandles(collection);
    expect(JSON.stringify(out)).toContain('"kind":"handle"');
    expect(collectionSchema.safeParse(out).success).toBe(true);
  });

  it('leaves a blank or refused one as it is', async () => {
    const { convertCollectionSecretsToHandles } = await loadConverter(async () => ({
      ok: false,
      error: 'locked',
    }));
    for (const password of ['', 's3cret']) {
      const source = withProxy(password);
      expect(await convertCollectionSecretsToHandles(source)).toEqual(source);
    }
  });
});
