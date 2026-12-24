import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, CollectionItem, HttpRequest, RequestTab } from '@/types';

const warning = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { warning, error: vi.fn(), success: vi.fn() } }));

import { useCollectionStore } from '../../useCollectionStore';
import { useRequestStore } from '../../useRequestStore';
import { adoptReloadedCollection } from '../adoptReloadedCollection';
import { reconcileCollectionIds } from '../reconcileCollectionIds';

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
});
