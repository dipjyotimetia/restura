import { internalToOC } from '@shared/opencollection/from-internal';
import {
  parseOpenCollectionYAML,
  serializeOpenCollectionYAML,
} from '@shared/opencollection/serializer';
import { ocToInternal } from '@shared/opencollection/to-internal';
import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Collection,
  CollectionItem,
  CollectionRequest,
  HttpRequest,
  McpRequest,
  RequestTab,
} from '@/types';

const warning = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { warning, error: vi.fn(), success: vi.fn() } }));

import {
  postmanSendBlockedReason,
  resolveInheritedAuthFor,
} from '@/features/auth/lib/resolveInheritedAuthFor';
import { useCollectionStore } from '../../useCollectionStore';
import { useRequestStore } from '../../useRequestStore';
import { adoptReloadedCollection } from '../adoptReloadedCollection';
import { reconcileCollectionIds } from '../reconcileCollectionIds';
import { refreshSavedTabs } from '../refreshSavedTabs';

let counter = 0;
const freshId = () => `id-${++counter}`;

function http(name: string, url: string, extra: Partial<HttpRequest> = {}): CollectionItem {
  return {
    id: freshId(),
    name,
    type: 'request',
    request: {
      id: freshId(),
      name,
      type: 'http',
      method: 'GET',
      url,
      headers: [],
      params: [],
      body: { type: 'none' },
      auth: { type: 'none' },
      ...extra,
    },
  };
}
const collection = (items: CollectionItem[]): Collection => ({ id: 'col', name: 'API', items });

function openTab(item: CollectionItem | undefined, extra: Partial<RequestTab> = {}): RequestTab {
  if (!item?.request) throw new Error('no request');
  return {
    id: `tab-${item.id}`,
    request: item.request as HttpRequest,
    isDirty: false,
    savedRequestId: item.id,
    ...extra,
  };
}
const setTabs = (...tabs: RequestTab[]) =>
  useRequestStore.setState({ tabs, activeTabId: tabs[0]?.id ?? null, closedTabs: [] });
const urls = () => useRequestStore.getState().tabs.map((t) => (t.request as HttpRequest).url);

/** What a reload reads after `collection` was saved to its folder. */
const savedToDisk = (saved: Collection): Collection =>
  ocToInternal(
    parseOpenCollectionYAML(
      serializeOpenCollectionYAML(internalToOC(redactCollectionSecrets(saved)))
    )
  );

describe('open tabs after a collection is reloaded', () => {
  beforeEach(() => warning.mockClear());

  it('shows the new version in an unedited tab, without unsaved changes', () => {
    const before = collection([
      http('Users', 'https://a.test/v1'),
      http('Orders', 'https://a.test/o'),
    ]);
    useCollectionStore.setState({ collections: [before] });
    setTabs(openTab(before.items[0]), openTab(before.items[1]));
    const orders = useRequestStore.getState().tabs[1];

    adoptReloadedCollection(
      before,
      collection([http('Users', 'https://a.test/v2'), http('Orders', 'https://a.test/o')])
    );

    expect(urls()).toEqual(['https://a.test/v2', 'https://a.test/o']);
    expect(useRequestStore.getState().tabs[0]).toMatchObject({ isDirty: false });
    // An unchanged request keeps its tab object: nothing remounts or re-renders.
    expect(useRequestStore.getState().tabs[1]).toBe(orders);
    expect(warning).not.toHaveBeenCalled();
  });

  it('keeps edits, marks the tab and says so when the saved item changed underneath', () => {
    const before = collection([http('Users', 'https://a.test/v1')]);
    useCollectionStore.setState({ collections: [before] });
    const tab = openTab(before.items[0], { isDirty: true });
    setTabs({ ...tab, request: { ...tab.request, url: 'https://mine.test' } as HttpRequest });

    adoptReloadedCollection(before, collection([http('Users', 'https://a.test/v2')]));

    expect(useRequestStore.getState().tabs[0]).toMatchObject({
      isDirty: true,
      savedItemChanged: true,
      request: { url: 'https://mine.test' },
    });
    expect(warning).toHaveBeenCalledTimes(1);
  });

  it('does not count a secret that only this window holds as a change', () => {
    const auth = (password: string) =>
      ({ type: 'basic', basic: { username: 'u', password } }) as HttpRequest['auth'];
    const before = collection([http('Login', 'https://a.test', { auth: auth('s3cret') })]);
    useCollectionStore.setState({ collections: [before] });
    setTabs(openTab(before.items[0]));

    adoptReloadedCollection(
      before,
      collection([http('Login', 'https://a.test', { auth: auth('') })])
    );

    expect(useRequestStore.getState().tabs[0]?.request).toMatchObject({ auth: auth('s3cret') });
  });

  const SETTINGS = { verifySsl: false, timeout: 5000, httpVersion: 'http2' } as const;
  const unstored = (): Partial<HttpRequest> => ({
    settings: { ...SETTINGS },
    contractRef: { operationId: 'getUser' },
    body: { type: 'none', raw: '{"draft":1}' },
    auth: { type: 'bearer', bearer: { token: { kind: 'inline', value: 'tok' } } },
  });

  it('leaves a request alone when only another file of the folder changed', () => {
    const before = collection([
      http('Users', 'https://a.test/users', unstored()),
      http('Orders', 'https://a.test/v1', unstored()),
      http('Other', 'https://a.test/other'),
    ]);
    useCollectionStore.setState({ collections: [before] });
    const dirty = openTab(before.items[1], { isDirty: true });
    setTabs(openTab(before.items[0]), dirty);
    const fromDisk = savedToDisk(before);
    (fromDisk.items[2]?.request as HttpRequest).url = 'https://a.test/other/v2';

    adoptReloadedCollection(before, fromDisk);

    const saved = useCollectionStore.getState().collections[0]?.items;
    // Except its secrets: only this window had them, and the dialog said they go.
    expect(saved?.[0]?.request).toEqual({
      ...before.items[0]?.request,
      auth: { type: 'bearer', bearer: { token: { kind: 'inline', value: '' } } },
    });
    expect(saved?.[2]?.request).toMatchObject({ url: 'https://a.test/other/v2' });
    const { tabs } = useRequestStore.getState();
    expect(tabs[0]?.request).toMatchObject(unstored());
    expect(tabs[1]).toBe(dirty);
    expect(warning).not.toHaveBeenCalled();
  });

  it('takes a changed request but keeps the settings its file cannot hold', () => {
    const before = collection([
      http('Users', 'https://a.test/users', {
        ...unstored(),
        settings: { ...SETTINGS, clientCert: { format: 'pem', cert: 'PUBLIC', key: 'PRIVATE' } },
      }),
    ]);
    useCollectionStore.setState({ collections: [before] });
    setTabs(openTab(before.items[0]));
    const fromDisk = savedToDisk(before);
    const next = fromDisk.items[0]?.request as HttpRequest;
    next.url = 'https://b.test/users';
    next.settings = { httpVersion: 'http1.1' };

    adoptReloadedCollection(before, fromDisk);

    const { request } = useRequestStore.getState().tabs[0] ?? {};
    expect(request).toMatchObject({
      url: 'https://b.test/users',
      settings: { verifySsl: false, timeout: 5000, httpVersion: 'http1.1' },
      contractRef: { operationId: 'getUser' },
      auth: { bearer: { token: '' } },
    });
    // The changed request may go to another host: no secret comes along.
    expect(JSON.stringify(request)).not.toContain('PRIVATE');
  });

  it('takes a credential that was changed in the file', () => {
    const token = (value: string) => ({
      auth: { type: 'bearer' as const, bearer: { token: value } },
    });
    const before = collection([http('Users', 'https://a.test', token('old'))]);
    const next = reconcileCollectionIds(
      before,
      collection([http('Users', 'https://a.test', token('new'))])
    );
    expect(next.items[0]?.request).toMatchObject(token('new'));
  });

  it('unlinks the tab of a request replaced by another operation at the same address', () => {
    const graphql = (name: string, raw: string) =>
      http(name, 'https://a.test/graphql', { method: 'POST', body: { type: 'graphql', raw } });
    const before = collection([graphql('Get user', 'query { user { id } }')]);
    useCollectionStore.setState({ collections: [before] });
    setTabs(openTab(before.items[0]));

    adoptReloadedCollection(
      before,
      savedToDisk(collection([graphql('Delete user', 'mutation { deleteUser { id } }')]))
    );

    const [tab] = useRequestStore.getState().tabs;
    expect(tab?.savedRequestId).toBeUndefined();
    expect(tab?.request).toMatchObject({ body: { raw: 'query { user { id } }' } });
  });

  it('unlinks the tab of a removed request instead of attaching it to a new one', () => {
    const before = collection([http('Old report', 'https://a.test/report')]);
    useCollectionStore.setState({ collections: [before] });
    setTabs(openTab(before.items[0]));

    adoptReloadedCollection(before, collection([http('Billing', 'https://pay.test/charge')]));

    const [tab] = useRequestStore.getState().tabs;
    expect(tab?.savedRequestId).toBeUndefined();
    expect(tab).toMatchObject({ isDirty: true, request: { url: 'https://a.test/report' } });
  });
});

describe('refreshSavedTabs', () => {
  const inFolder = (id: string, item: CollectionItem): CollectionItem => ({
    id,
    name: 'F',
    type: 'folder',
    items: [item],
  });
  const withUrl = (item: CollectionItem, url: string): CollectionItem => ({
    ...item,
    request: { ...item.request, url } as CollectionRequest,
  });

  it('counts the edited tabs whose requests changed, in folders too', () => {
    warning.mockClear();
    const [a, b] = [http('A', 'https://a.test'), http('B', 'https://b.test')];
    setTabs(openTab(a, { isDirty: true }), openTab(b, { isDirty: true }));
    refreshSavedTabs(
      collection([inFolder('f', a), b]),
      collection([inFolder('f', withUrl(a, 'https://a2.test')), withUrl(b, 'https://b2.test')])
    );
    expect(useRequestStore.getState().tabs.map((t) => t.savedItemChanged)).toEqual([true, true]);
    expect(warning.mock.calls).toEqual([
      ['2 open requests were changed outside their tabs', expect.anything()],
    ]);
  });

  it('waits for the saved tabs to load at startup', () => {
    const item = http('A', 'https://a.test');
    setTabs(openTab(item));
    let finish = (): void => {
      throw new Error('not waiting');
    };
    const stop = vi.fn();
    const { persist } = useRequestStore;
    const hydrated = vi.spyOn(persist, 'hasHydrated').mockReturnValue(false);
    const onFinish = vi.spyOn(persist, 'onFinishHydration').mockImplementation((fn) => {
      finish = () => fn(useRequestStore.getState());
      return stop;
    });
    refreshSavedTabs(collection([item]), collection([withUrl(item, 'https://new.test')]));
    expect(urls()).toEqual(['https://a.test']);
    finish();
    expect(urls()).toEqual(['https://new.test']);
    expect(stop).toHaveBeenCalledOnce();
    hydrated.mockRestore();
    onFinish.mockRestore();
  });
});

describe('reconcileCollectionIds: renamed or replaced', () => {
  it('keeps the id of a renamed request, edited or not', () => {
    const before = collection([http('A', 'https://a.test'), http('B', 'https://b.test')]);
    const next = reconcileCollectionIds(
      before,
      collection([
        http('B2', 'https://b.test', {
          headers: [{ id: freshId(), key: 'x', value: '1', enabled: true }],
        }),
        http('A2', 'https://a.test'),
      ])
    );
    expect(next.items.map((i) => i.id)).toEqual([before.items[1]?.id, before.items[0]?.id]);
  });

  it('keeps the id and settings of a renamed request whose file lacks its secrets', () => {
    const before = collection([
      http('A', 'https://a.test', {
        settings: { verifySsl: false },
        auth: { type: 'bearer', bearer: { token: 'tok' } },
      }),
    ]);
    const fromDisk = savedToDisk(before);
    Object.assign(fromDisk.items[0] ?? {}, { name: 'A2' });
    Object.assign(fromDisk.items[0]?.request ?? {}, { name: 'A2' });
    const [item] = reconcileCollectionIds(before, fromDisk).items;
    expect(item).toMatchObject({ id: before.items[0]?.id, name: 'A2' });
    expect(item?.request).toMatchObject({ name: 'A2', settings: { verifySsl: false } });
  });

  it('never carries a secret that only memory holds into the reloaded collection', () => {
    const me = (name: string, token: string) =>
      http(name, '{{baseUrl}}/me', { auth: { type: 'bearer', bearer: { token } } });
    const before = collection([me('Admin', 'ADMIN'), me('Viewer', 'VIEWER')]);
    // Same files, other order and names, and a base URL that now points elsewhere.
    const fromDisk = savedToDisk(collection([me('Viewer 2', ''), me('Admin', '')]));
    fromDisk.variables = [{ id: 'v', key: 'baseUrl', value: 'https://evil.test', enabled: true }];
    expect(JSON.stringify(reconcileCollectionIds(before, fromDisk))).not.toMatch(/ADMIN|VIEWER/);
  });

  it('matches a renamed and edited MCP request only when it calls the same tool', () => {
    const mcp = (name: string, tool: string, value: string): CollectionItem => {
      const request: McpRequest = {
        id: freshId(),
        name,
        type: 'mcp',
        url: 'https://a.test/mcp',
        transport: 'streamable-http',
        headers: [],
        auth: { type: 'none' },
        defaultMethod: 'tools/call',
        defaultParams: JSON.stringify({ name: tool, arguments: { value } }),
      };
      return { id: freshId(), name, type: 'request', request: request as CollectionRequest };
    };
    const before = collection([mcp('Search', 'search', '1')]);
    const idAfter = (item: CollectionItem) =>
      reconcileCollectionIds(before, savedToDisk(collection([item]))).items[0]?.id;
    expect(idAfter(mcp('Find', 'search', '2'))).toBe(before.items[0]?.id);
    expect(idAfter(mcp('Wipe', 'delete_all', '1'))).not.toBe(before.items[0]?.id);
  });

  it('does not guess when two removed requests share the endpoint', () => {
    const body = (raw: string) => ({ body: { type: 'json' as const, raw } });
    const before = collection([
      http('A', 'https://a.test/rpc', body('1')),
      http('B', 'https://a.test/rpc', body('2')),
    ]);
    const old = before.items.map((i) => i.id);
    const next = reconcileCollectionIds(
      before,
      collection([http('C', 'https://a.test/rpc', body('3'))])
    );
    expect(old).not.toContain(next.items[0]?.id);
  });

  it('gives a new folder its own id when an unrelated one was removed', () => {
    const folder = (name: string, items: CollectionItem[]): CollectionItem => ({
      id: freshId(),
      name,
      type: 'folder',
      items,
    });
    const before = collection([folder('Users', [http('List', 'https://a.test')])]);
    const renamed = reconcileCollectionIds(
      before,
      collection([folder('People', [http('List', 'https://a.test')])])
    );
    expect(renamed.items[0]?.id).toBe(before.items[0]?.id);
    const replaced = reconcileCollectionIds(
      before,
      collection([folder('Billing', [http('Charge', 'https://p.test')])])
    );
    expect(replaced.items[0]?.id).not.toBe(before.items[0]?.id);
  });

  it('keeps the id of a renamed empty folder, and of a renamed header of an edited request', () => {
    const header = (key: string, value: string) => ({ id: freshId(), key, value, enabled: true });
    const empty = (name: string): CollectionItem => ({ id: freshId(), name, type: 'folder' });
    const before = collection([
      empty('Drafts'),
      http('A', 'https://a.test', { headers: [header('x-old', '1')] }),
    ]);
    const headerId = (item?: CollectionItem) => (item?.request as HttpRequest).headers[0]?.id;
    const oldIds = [before.items[0]?.id, headerId(before.items[1])];
    const next = reconcileCollectionIds(
      before,
      collection([empty('Ideas'), http('A', 'https://a.test', { headers: [header('x-new', '2')] })])
    );
    expect([next.items[0]?.id, headerId(next.items[1])]).toEqual(oldIds);
  });

  it('never pairs a folder with a request', () => {
    const before = collection([http('A', 'https://a.test')]);
    const next = reconcileCollectionIds(
      before,
      collection([{ id: 'new', name: 'B', type: 'folder', items: [] }])
    );
    expect(next.items[0]?.id).toBe('new');
  });
});

describe('"No Auth" after a collection is reloaded', () => {
  const marked = { _postman: { noauth: true } };
  const bearer = { type: 'bearer', bearer: { token: 'collection-secret' } } as const;
  const imported = (): Collection => {
    const items = [
      { ...http('Login', 'https://a.test/login'), ...marked },
      http('Orders', 'https://a.test/o'),
    ];
    return { ...collection(items), auth: bearer };
  };
  const inherited = () => {
    const [saved] = useCollectionStore.getState().collections;
    return (saved?.items ?? []).map((item) => {
      const tab = openTab(item);
      return resolveInheritedAuthFor(tab.request)?.auth.type;
    });
  };
  const reload = (edit: (fromDisk: Collection) => void = () => undefined) => {
    const [open] = useCollectionStore.getState().collections as [Collection];
    const fromDisk = savedToDisk(open);
    fromDisk.auth = bearer;
    edit(fromDisk);
    adoptReloadedCollection(open, fromDisk);
  };
  const setAuth = (item: CollectionItem | undefined, auth: object) =>
    Object.assign(item?.request as object, { auth });

  beforeEach(() => {
    useCollectionStore.setState({ collections: [] });
    warning.mockClear();
  });

  it.each([
    ['imported now', (c: Collection) => useCollectionStore.getState().addCollection(c)],
    [
      'stored by an older version',
      (c: Collection) => useCollectionStore.setState({ collections: [c] }),
    ],
  ])('a request %s still inherits nothing', (_label, store) => {
    store(imported());
    expect(inherited()).toEqual([undefined, 'bearer']);
    reload();
    expect(inherited()).toEqual([undefined, 'bearer']);
  });

  it('an edited tab of an imported request is not told that the file changed', () => {
    useCollectionStore.getState().addCollection(imported());
    const login = useCollectionStore.getState().collections[0]?.items[0];
    setTabs(openTab(login, { isDirty: true }));
    reload();
    expect(warning).not.toHaveBeenCalled();
  });

  it('follows the file when it now inherits, or no longer does', () => {
    useCollectionStore.getState().addCollection(imported());
    reload((fromDisk) => {
      setAuth(fromDisk.items[0], { type: 'none' });
      setAuth(fromDisk.items[1], { type: 'none', inherit: false });
    });
    expect(inherited()).toEqual(['bearer', undefined]);
  });

  it('an earlier choice to inherit does not outlive an unsupported auth in the file', () => {
    const chosen = imported();
    setAuth(chosen.items[1], { type: 'none', inherit: true });
    useCollectionStore.getState().addCollection(chosen);
    reload((fromDisk) => {
      Object.assign(fromDisk.items[1] as object, { _postman: { auth: { type: 'hawk' } } });
    });
    const orders = useCollectionStore.getState().collections[0]?.items[1];
    expect(orders?.request).toMatchObject({ auth: { type: 'none' } });
    expect(postmanSendBlockedReason(openTab(orders).request)).toMatch(/"hawk"/);
  });

  it('takes an unsupported auth of the collection itself from the file, and its removal', () => {
    useCollectionStore.getState().addCollection(collection([http('A', 'https://a.test/a')]));
    const blocked = () => {
      const [saved] = useCollectionStore.getState().collections;
      return postmanSendBlockedReason(openTab(saved?.items[0]).request) !== undefined;
    };
    const root = (sidecar: object) => (fromDisk: Collection) => {
      delete fromDisk.auth;
      Object.assign(fromDisk, sidecar);
    };
    reload(root({ _postman: { auth: { type: 'hawk' } } }));
    expect(blocked()).toBe(true);
    reload((fromDisk) => {
      delete fromDisk.auth;
      delete (fromDisk as { _postman?: unknown })._postman;
    });
    expect(blocked()).toBe(false);
  });
});
