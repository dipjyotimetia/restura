import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionItem, HttpRequest, RequestTab } from '@/types';
import { useCollectionStore } from '../../useCollectionStore';
import { useRequestStore } from '../../useRequestStore';
import { refreshTabsAtLaunch } from '../refreshTabsAtLaunch';

const request = (url: string, extra: Partial<HttpRequest> = {}): HttpRequest => ({
  id: 'r',
  name: 'Orders',
  type: 'http',
  method: 'GET',
  url,
  headers: [],
  params: [],
  body: { type: 'none' },
  auth: { type: 'none' },
  ...extra,
});
const saved = (id: string, value: HttpRequest): CollectionItem => ({
  id,
  name: 'Orders',
  type: 'request',
  request: value,
});
const tab = (savedRequestId: string, url: string, extra: Partial<RequestTab> = {}): RequestTab => ({
  id: `tab-${savedRequestId}`,
  request: request(url),
  isDirty: false,
  savedRequestId,
  ...extra,
});
const urls = () => useRequestStore.getState().tabs.map((t) => (t.request as HttpRequest).url);

describe('tabs restored after Restura was killed right after a save', () => {
  beforeEach(() => {
    useCollectionStore.setState({
      collections: [
        {
          id: 'c',
          name: 'API',
          items: [
            { id: 'f', name: 'Folder', type: 'folder', items: [saved('a', request('/new'))] },
            saved('b', request('/new', { auth: { type: 'bearer', bearer: { token: 'local' } } })),
          ],
        },
      ],
    });
  });

  it('shows the saved request in a tab without edits, and leaves every other tab alone', () => {
    const unlinked = tab('a', '/old');
    delete unlinked.savedRequestId;
    useRequestStore.setState({
      tabs: [
        tab('a', '/old'),
        tab('a', '/edited', { isDirty: true }),
        tab('gone', '/old'),
        tab('a', '/old', { modeOverride: 'websocket' }),
        unlinked,
      ],
    });
    refreshTabsAtLaunch();
    expect(urls()).toEqual(['/new', '/edited', '/old', '/old', '/old']);
    expect(useRequestStore.getState().tabs[0]?.isDirty).toBe(false);
  });

  it('does not replace a tab over a secret value kept in only one of the two', () => {
    const tabs = [
      tab('b', '/new', {
        request: request('/new', { auth: { type: 'bearer', bearer: { token: '' } } }),
      }),
    ];
    useRequestStore.setState({ tabs });
    refreshTabsAtLaunch();
    expect(useRequestStore.getState().tabs).toBe(tabs);
  });

  it('waits until collections and tabs have both loaded', () => {
    useRequestStore.setState({ tabs: [tab('a', '/old')] });
    const loaded = vi.spyOn(useCollectionStore.persist, 'hasHydrated').mockReturnValue(false);
    let finish: () => void = () => undefined;
    vi.spyOn(useCollectionStore.persist, 'onFinishHydration').mockImplementation((callback) => {
      finish = () => callback(useCollectionStore.getState());
      return () => undefined;
    });
    refreshTabsAtLaunch();
    expect(urls()).toEqual(['/old']);
    loaded.mockReturnValue(true);
    finish();
    expect(urls()).toEqual(['/new']);
    vi.restoreAllMocks();
  });
});
