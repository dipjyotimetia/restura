import { describe, expect, it } from 'vitest';
import {
  findAuthPlacement,
  findInheritedAuth,
  resolveEffectiveAuth,
} from '../../shared/auth/inheritance';
import { flattenCollection } from '../../shared/collection-run/flatten';
import { importPostmanCollection } from '../../shared/collections/postman';
import { postmanBlockedReasonFor } from '../../shared/collections/postman/auth-guard';
import {
  addItem,
  moveItem,
  stripForDuplicate,
  updateItem,
  updateRoot,
} from '../../shared/collections/tree-edit';
import { internalToOC } from '../../shared/opencollection/from-internal';
import { collectionToLayoutFiles } from '../../shared/opencollection/layout';
import {
  parseOpenCollectionYAML,
  serializeOpenCollectionYAML,
} from '../../shared/opencollection/serializer';
import { ocToInternal } from '../../shared/opencollection/to-internal';
import { layoutFilesToCollection } from '../../shared/sync/engine-layout';
import { mergeFiles } from '../../shared/sync/engine-merge';
import { reconcilePulledCollection } from '../../shared/sync/engine-reconcile';
import { prepareCollectionForSync } from '../../shared/sync/prepare-collection';
import { applyStructuredChoices, createStructuredMerge } from '../../shared/sync/structured-merge';
import type { AuthConfig, Collection, CollectionItem } from '../../shared/types';

/**
 * "No Auth" and auth types Restura cannot sign must survive every way a
 * collection leaves the app and comes back. Where either is lost, the request
 * inherits, and the collection's credential goes to an endpoint that was
 * deliberately left without one.
 */

const SECRET = 'collection-secret';
const BEARER: AuthConfig = { type: 'bearer', bearer: { token: SECRET } };
const NO_AUTH: AuthConfig = { type: 'none', inherit: false };
const NOAUTH_MARK = { _postman: { noauth: true } };
const HAWK_MARK = { _postman: { auth: { type: 'hawk', hawk: [{ key: 'authKey', value: 'hk' }] } } };

const base = (id: string) => ({ id: `r-${id}`, name: id, auth: { type: 'none' }, headers: [] });

/** One request of every kind that inherits auth. */
const KINDS: Record<string, (id: string) => Record<string, unknown>> = {
  http: (id) => ({
    ...base(id),
    type: 'http',
    method: 'GET',
    url: 'https://x/h',
    params: [],
    body: { type: 'none' },
  }),
  graphql: (id) => ({
    ...base(id),
    type: 'http',
    method: 'POST',
    url: 'https://x/g',
    params: [],
    body: { type: 'graphql', raw: '{ me }' },
  }),
  grpc: (id) => ({
    ...base(id),
    type: 'grpc',
    methodType: 'unary',
    url: 'https://x',
    service: 's.S',
    method: 'M',
    metadata: [],
    message: '{}',
  }),
  sse: (id) => ({ ...base(id), type: 'sse', url: 'https://x/s', params: [] }),
  mcp: (id) => ({ ...base(id), type: 'mcp', url: 'https://x/m', transport: 'streamable-http' }),
  websocket: (id) => ({
    ...base(id),
    type: 'websocket',
    url: 'wss://x/w',
    protocols: [],
    message: { body: '', format: 'text' },
    templates: [],
  }),
};

const item = (kind: string, name: string, extra: object = {}): CollectionItem =>
  ({
    id: `i-${name}`,
    name,
    type: 'request',
    request: KINDS[kind]?.(name),
    ...extra,
  }) as CollectionItem;

const folder = (name: string, items: CollectionItem[], extra: object = {}): CollectionItem => ({
  id: `i-${name}`,
  name,
  type: 'folder',
  items,
  ...extra,
});

/** Every kind: marked itself, in a marked folder, and plain beside them. */
function fixture(): Collection {
  const kinds = Object.keys(KINDS);
  return {
    id: 'c',
    name: 'API',
    auth: BEARER,
    items: [
      ...kinds.map((kind) => item(kind, `${kind} noauth`, NOAUTH_MARK)),
      ...kinds.map((kind) => item(kind, `${kind} hawk`, HAWK_MARK)),
      ...kinds.map((kind) => item(kind, `${kind} plain`)),
      folder(
        'Open',
        kinds.map((kind) => item(kind, `${kind} in noauth folder`)),
        NOAUTH_MARK
      ),
      folder(
        'Signed',
        [folder('Deeper', [...kinds.map((kind) => item(kind, `${kind} in hawk folder`))])],
        HAWK_MARK
      ),
    ],
  };
}

function requests(items: CollectionItem[]): CollectionItem[] {
  return items.flatMap((entry) => (entry.items ? requests(entry.items) : [entry]));
}

/** What a single send of each request puts on the wire: a credential, nothing, or a refusal. */
function outcomes(collection: Collection): Record<string, string> {
  return Object.fromEntries(
    requests(collection.items).map(({ name, request }) => {
      const id = request?.id ?? '';
      if (postmanBlockedReasonFor(collection, id, 'Restura')) return [name, 'refused'];
      const own = (request as { auth?: AuthConfig }).auth ?? { type: 'none' };
      const sent = resolveEffectiveAuth(own, findInheritedAuth(collection, id));
      return [name, sent.type === 'none' ? 'no credential' : sent.type];
    })
  );
}

/** The same for a collection run (`restura run` and the app's runner share this walk). */
function runOutcomes(collection: Collection): Record<string, string> {
  const leaves = flattenCollection(collection.items, {
    root: collection,
    rootAuth: collection.auth,
    sender: 'the CLI',
    guardOwner: 'path',
  });
  return Object.fromEntries(
    leaves.map((leaf) => {
      const own = (leaf.item.request as { auth?: AuthConfig }).auth ?? { type: 'none' };
      const sent = resolveEffectiveAuth(own, leaf.inheritedAuth);
      const outcome = sent.type === 'none' ? 'no credential' : sent.type;
      return [leaf.item.name, leaf.blocked ? 'refused' : outcome];
    })
  );
}

const EXPECTED = Object.fromEntries(
  Object.keys(KINDS).flatMap((kind) => [
    [`${kind} noauth`, 'no credential'],
    [`${kind} in noauth folder`, 'no credential'],
    [`${kind} hawk`, 'refused'],
    [`${kind} in hawk folder`, 'refused'],
    [`${kind} plain`, 'bearer'],
  ])
);

const viaFile = (c: Collection): Collection =>
  ocToInternal(parseOpenCollectionYAML(serializeOpenCollectionYAML(internalToOC(c))));
const viaFolder = (c: Collection): Collection =>
  layoutFilesToCollection(collectionToLayoutFiles(internalToOC(c)), 'c');
const viaBucket = (c: Collection): Collection => {
  const back = layoutFilesToCollection(prepareCollectionForSync(c).files, 'c');
  // The credential itself never travels; give it back to see who would use it.
  return updateRoot(back, { auth: BEARER });
};

describe.each([
  ['as imported', (c: Collection) => c],
  ['OpenCollection export and import', viaFile],
  ['a folder on disk', viaFolder],
  ['a folder on disk, twice', (c: Collection) => viaFolder(viaFolder(c))],
  ['bucket sync', viaBucket],
])('No Auth and unsupported auth after %s', (_label, roundTrip) => {
  const back = roundTrip(fixture());

  it('never hands an ancestor credential to them, on a send or a run', () => {
    expect(outcomes(back)).toEqual(EXPECTED);
    expect(runOutcomes(back)).toEqual(EXPECTED);
  });
});

it('writes each marker into the item itself, and never the unsupported credential', () => {
  const files = collectionToLayoutFiles(internalToOC(fixture()));
  expect(files['http-noauth.yaml']).toMatch(/\n {2}auth:\n {4}type: "none"\n$/);
  expect(files['http-hawk.yaml']).toMatch(/auth:\s+type: "none"\s+unsupported: "hawk"/);
  expect(files['open/_folder.yaml']).toMatch(/request:\s+auth:\s+type: "none"/);
  // A plain request says nothing, as in every file written before.
  expect(files['http-plain.yaml']).not.toContain('auth');
  const all = JSON.stringify(files);
  expect(all).not.toContain('authKey');
  expect(all).not.toContain('"hk"');
});

it('keeps the refusal of an unsupported auth on the collection itself', () => {
  const root = { ...fixture(), auth: undefined, items: [item('http', 'a')], ...HAWK_MARK };
  const back = viaFolder(root as unknown as Collection);
  expect(outcomes(back)).toEqual({ a: 'refused' });
  // An edit elsewhere, a save and a reload keep it.
  expect(outcomes(viaFolder(updateRoot(back, { preRequestScript: 'x()' })))).toEqual({
    a: 'refused',
  });
  // Nothing is above a collection, so its own "No Auth" is not worth a line.
  const open = { ...root, _postman: { noauth: true } } as unknown as Collection;
  expect(internalToOC(open).request).toBeUndefined();
});

describe('after edits of a collection opened from disk', () => {
  const opened = () => viaFolder(fixture());
  const idOf = (c: Collection, name: string): string => {
    const find = (items: CollectionItem[]): string | undefined => {
      for (const entry of items) {
        if (entry.name === name) return entry.id;
        const found = find(entry.items ?? []);
        if (found) return found;
      }
      return undefined;
    };
    return find(c.items) ?? '';
  };
  const get = (c: Collection, name: string) =>
    requests(c.items).find((entry) => entry.name === name) as CollectionItem;

  it.each(Object.keys(KINDS))('an edited, renamed or moved %s request keeps it', (kind) => {
    for (const [mark, outcome] of [
      ['noauth', 'no credential'],
      ['hawk', 'refused'],
    ] as const) {
      const name = `${kind} ${mark}`;
      const c = opened();
      const { request } = get(c, name);
      const edited = updateItem(c, idOf(c, name), {
        request: { ...request, url: 'https://elsewhere' },
      } as Partial<CollectionItem>);
      expect(outcomes(viaFolder(edited))[name]).toBe(outcome);
      const renamed = updateItem(c, idOf(c, name), { name: 'Other' });
      expect(outcomes(viaFolder(renamed)).Other).toBe(outcome);
      const target = folder('Target', [], { auth: BEARER });
      const moved = moveItem(addItem(c, target), idOf(c, name), { parentId: target.id });
      expect(outcomes(viaFolder(moved))[name]).toBe(outcome);
      const copy = { ...stripForDuplicate(structuredClone(get(c, name))), id: 'n', name: 'Copy' };
      expect(outcomes(viaFolder(addItem(c, copy))).Copy).toBe(outcome);
    }
  });

  it('a sibling edit does not wake inheritance up again in the folder', () => {
    const c = opened();
    const { request } = get(c, 'http in noauth folder');
    const edited = updateItem(c, idOf(c, 'http in noauth folder'), {
      request: { ...request, url: 'https://elsewhere' },
    } as Partial<CollectionItem>);
    expect(outcomes(viaFolder(edited))).toEqual(EXPECTED);
  });

  const setAuth = (c: Collection, name: string, auth: AuthConfig | undefined) => {
    const target = get(c, name);
    return target
      ? updateItem(c, target.id, {
          request: { ...target.request, auth },
        } as Partial<CollectionItem>)
      : updateItem(c, idOf(c, name), { auth });
  };

  it.each(['http noauth', 'http hawk'])('an auth chosen for "%s" replaces the marker', (name) => {
    const basic: AuthConfig = { type: 'basic', basic: { username: 'u', password: 'p' } };
    const c = setAuth(opened(), name, basic);
    expect(outcomes(viaFolder(c))[name]).toBe('basic');
    const file = collectionToLayoutFiles(internalToOC(c))[`${name.replace(' ', '-')}.yaml`];
    expect(file).toContain('type: "basic"');
    expect(file).not.toMatch(/"none"|unsupported/);
    // Removing it again is "Inherit", not the old import.
    const cleared = setAuth(viaFolder(c), name, { type: 'none' });
    expect(outcomes(viaFolder(cleared))[name]).toBe('bearer');
  });

  it('Inherit and No Auth chosen by the user survive too, on a request and on a folder', () => {
    const inherit: AuthConfig = { type: 'none', inherit: true };
    let c = opened();
    for (const name of ['http noauth', 'http hawk', 'Open', 'Signed'])
      c = setAuth(c, name, inherit);
    c = setAuth(c, 'http plain', NO_AUTH);
    expect(outcomes(c)).toEqual(outcomes(viaFolder(c)));
    expect(outcomes(viaFolder(c))).toMatchObject({
      'http noauth': 'bearer',
      'http hawk': 'bearer',
      'http in noauth folder': 'bearer',
      'http in hawk folder': 'bearer',
      'http plain': 'no credential',
    });
    c = setAuth(viaFolder(c), 'Open', NO_AUTH);
    expect(outcomes(viaFolder(c))['http in noauth folder']).toBe('no credential');
  });
});

describe('syncing and merging', () => {
  const files = () => collectionToLayoutFiles(internalToOC(fixture()));

  it('a pull that touches nothing keeps the local nodes, whichever way they are marked', () => {
    const local = fixture();
    const pulled = layoutFilesToCollection(prepareCollectionForSync(local).files, 'c');
    const { collection, conflicts } = reconcilePulledCollection(local, pulled);
    expect(conflicts).toEqual([]);
    expect(outcomes(collection)).toEqual(EXPECTED);
    const removed = { ...pulled, items: pulled.items.map((entry) => ({ ...entry })) };
    const changed = updateItem(removed, removed.items[0]?.id ?? '', { name: 'Renamed remotely' });
    expect(outcomes(reconcilePulledCollection(local, changed).collection)).toMatchObject({
      'Renamed remotely': 'no credential',
    });
  });

  it('a three-way file merge keeps "No Auth" set on one side and an edit on the other', () => {
    const before = files();
    const plain = before['http-plain.yaml'] ?? '';
    const local = { ...before, 'http-plain.yaml': `${plain}  auth:\n    type: none\n` };
    const remote = { ...before, 'http-plain.yaml': plain.replace('https://x/h', 'https://y/h') };
    const asMap = (record: Record<string, string>) => new Map(Object.entries(record));
    const { merged, conflicts } = mergeFiles(
      asMap(before),
      asMap(local),
      asMap(remote),
      () => null
    );
    expect(conflicts).toEqual([]);
    const back = layoutFilesToCollection(Object.fromEntries(merged), 'c');
    expect(requests(back.items).find((r) => r.name === 'http plain')?.request).toMatchObject({
      url: 'https://y/h',
      auth: NO_AUTH,
    });
  });

  it('in a structured git merge one side switching to "No Auth" beats a rotated token', () => {
    const doc = (auth?: object) => ({
      info: { type: 'http', name: 'a' },
      http: { url: 'https://x', ...(auth ? { auth } : {}) },
    });
    const merge = createStructuredMerge(
      doc({ type: 'bearer', token: 'one' }),
      doc({ type: 'none' }),
      doc({ type: 'bearer', token: 'two' })
    );
    const choices = Object.fromEntries(merge.conflicts.map((c) => [c.path, 'local'] as const));
    const resolved = applyStructuredChoices(merge, choices) as { http: { auth: { type: string } } };
    expect(resolved.http.auth.type).toBe('none');
  });
});

describe('documents from elsewhere', () => {
  const load = (yaml: string) => ocToInternal(parseOpenCollectionYAML(yaml));
  const doc = (itemAuth: string, folderAuth = '') => `opencollection: 1.0.0
info: { name: Doc }
request:
  auth: { type: bearer, token: ${SECRET} }
items:
  - info: { type: folder, name: F }
    ${folderAuth}
    items:
      - info: { type: http, name: a }
        http: { method: GET, url: https://x ${itemAuth} }
`;

  it.each([
    ['no auth block, as older versions wrote it', '', 'bearer'],
    ['inherit', ', auth: inherit', 'bearer'],
    ['a blank auth', ', auth: ', 'bearer'],
    ['type: none', ', auth: { type: none }', 'no credential'],
    ['an unreadable marker', ', auth: { type: none, unsupported: 5 }', 'no credential'],
    ['an unsupported type', ', auth: { type: none, unsupported: hawk }', 'refused'],
  ])('reads %s', (_label, auth, outcome) => {
    expect(outcomes(load(doc(auth)))).toEqual({ a: outcome });
  });

  it('refuses requests below a folder whose auth type Restura has no model for, and keeps the block', () => {
    const imported = load(doc('', 'request: { auth: { type: edgegrid, clientToken: ct } }'));
    expect(outcomes(imported)).toEqual({ a: 'refused' });
    expect(
      postmanBlockedReasonFor(imported, requests(imported.items)[0]?.request?.id ?? '', 'X')
    ).toMatch(/OpenCollection auth type "edgegrid" \(inherited from "F"\)/);
    const renamed = updateItem(imported, imported.items[0]?.id ?? '', { name: 'G' });
    expect(serializeOpenCollectionYAML(internalToOC(renamed))).toContain('clientToken: "ct"');
    // Kept by a store written before such a block was marked, too.
    delete (renamed.items[0] as { _postman?: unknown })._postman;
    expect(serializeOpenCollectionYAML(internalToOC(renamed))).toContain('clientToken: "ct"');
    const cleared = updateItem(imported, imported.items[0]?.id ?? '', {
      auth: { type: 'none', inherit: true },
    });
    expect(serializeOpenCollectionYAML(internalToOC(cleared))).not.toContain('edgegrid');
  });

  it('writes an untouched document back as it was', () => {
    for (const auth of ['{ type: none }', '{ type: none, unsupported: hawk }']) {
      const yaml = serializeOpenCollectionYAML(
        parseOpenCollectionYAML(doc(`, auth: ${auth}`, `request: { auth: ${auth} }`))
      );
      expect(serializeOpenCollectionYAML(internalToOC(load(yaml)))).toBe(yaml);
    }
  });
});

it('a tab opened before the request was marked follows the saved request', () => {
  const { collection } = importPostmanCollection({
    info: {
      name: 'P',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: SECRET }] },
    item: [{ name: 'a', request: { url: 'https://x', auth: { type: 'noauth' } } }],
  });
  const back = viaFolder(collection);
  const id = back.items[0]?.request?.id ?? '';
  const taken = (auth: AuthConfig) => findAuthPlacement(back, id, auth)?.noAuth;
  expect(taken({ type: 'none' })).toBe(true);
  expect(taken({ type: 'none', inherit: true })).toBe(false);
  expect(taken(BEARER)).toBe(false);
});
