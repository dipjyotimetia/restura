import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  electron: true,
  hasDeepLinks: true,
  toastError: vi.fn(),
  acknowledge: vi.fn(async () => undefined),
  requestShareImport: vi.fn(),
  openCollectionItem: vi.fn((_item: unknown) => true),
  handler: undefined as ((payload: unknown) => void) | undefined,
  environments: [] as Array<{ id: string }>,
  setActiveEnvironment: vi.fn(),
  collections: {} as Record<string, { id: string; items: unknown[] }>,
  setActiveCollection: vi.fn(),
  throwOnLookup: false,
}));

function hydratedStore(state: () => object) {
  return {
    persist: { hasHydrated: () => true, onFinishHydration: () => () => undefined },
    getState: state,
  };
}

vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => h.toastError(...a) } }));
vi.mock('@/lib/shared/platform', () => ({
  isElectron: () => h.electron,
  getElectronAPI: () =>
    h.hasDeepLinks
      ? {
          deepLinks: {
            subscribe: (fn: (p: unknown) => void) => {
              h.handler = fn;
              return () => undefined;
            },
            acknowledge: h.acknowledge,
          },
        }
      : {},
}));
vi.mock('@/features/share/lib/shareEvents', () => ({
  requestShareImport: (...a: unknown[]) => h.requestShareImport(...a),
}));
vi.mock('@/features/collections/lib/openCollectionItem', () => ({
  openCollectionItem: (item: unknown) => h.openCollectionItem(item),
}));
vi.mock('@/store/useCollectionStore', () => ({
  useCollectionStore: hydratedStore(() => ({
    getCollectionById: (id: string) => {
      if (h.throwOnLookup) throw new Error('store broke');
      return h.collections[id];
    },
    getCollectionByItemId: (itemId: string) =>
      Object.values(h.collections).find((c) => JSON.stringify(c.items).includes(`"${itemId}"`)),
    setActiveCollection: h.setActiveCollection,
  })),
}));
vi.mock('@/store/useEnvironmentStore', () => ({
  useEnvironmentStore: hydratedStore(() => ({
    environments: h.environments,
    setActiveEnvironment: h.setActiveEnvironment,
  })),
}));
vi.mock('@/store/useRequestStore', () => ({ useRequestStore: hydratedStore(() => ({})) }));

import { DeepLinkCoordinator } from './DeepLinkCoordinator';

let delivery = 0;
const deliver = (payload: object) => h.handler?.({ deliveryId: `d${++delivery}`, ...payload });

const events: Array<{ type: string; detail: unknown }> = [];
const record = (e: Event) => events.push({ type: e.type, detail: (e as CustomEvent).detail });
const EVENTS = [
  'restura:deep-link-import',
  'restura:open-environments',
  'restura:open-settings',
  'restura:reveal-collection',
];

beforeEach(() => {
  h.electron = true;
  h.hasDeepLinks = true;
  h.handler = undefined;
  h.environments = [];
  h.collections = {};
  h.throwOnLookup = false;
  for (const fn of [
    h.toastError,
    h.acknowledge,
    h.requestShareImport,
    h.openCollectionItem,
    h.setActiveEnvironment,
    h.setActiveCollection,
  ]) {
    fn.mockClear();
  }
  events.length = 0;
  for (const name of EVENTS) window.addEventListener(name, record);
});

afterEach(() => {
  for (const name of EVENTS) window.removeEventListener(name, record);
});

describe('DeepLinkCoordinator link kinds', () => {
  it('does nothing outside Electron or without the deep-link API', () => {
    h.electron = false;
    render(<DeepLinkCoordinator />);
    expect(h.handler).toBeUndefined();
    h.electron = true;
    h.hasDeepLinks = false;
    render(<DeepLinkCoordinator />);
    expect(h.handler).toBeUndefined();
  });

  it('opens the import dialog for an import link', () => {
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'import', url: 'https://x.test/spec.json', format: 'openapi' });
    expect(events).toEqual([
      {
        type: 'restura:deep-link-import',
        detail: { url: 'https://x.test/spec.json', format: 'openapi' },
      },
    ]);
    expect(h.toastError).not.toHaveBeenCalled();
    expect(h.acknowledge).toHaveBeenCalledTimes(1);
  });

  it('shows a known environment without making it active, and refuses an unknown one', () => {
    h.environments = [{ id: 'env-1' }];
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'environment', id: 'env-1' });
    expect(h.setActiveEnvironment).not.toHaveBeenCalled();
    expect(events.map((e) => e.type)).toEqual(['restura:open-environments']);
    deliver({ kind: 'environment', id: 'env-2' });
    expect(h.toastError).toHaveBeenCalledTimes(1);
  });

  it('says so when a link cannot be read', () => {
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'unreadable' });
    expect(h.toastError.mock.calls).toEqual([
      ['This link could not be read', expect.objectContaining({ description: expect.any(String) })],
    ]);
    expect(h.acknowledge).toHaveBeenCalledTimes(1);
  });

  it('reveals a known collection and refuses an unknown one', () => {
    h.collections = { c1: { id: 'c1', items: [] } };
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'collection', id: 'c1' });
    expect(h.setActiveCollection).toHaveBeenCalledWith('c1');
    expect(events).toEqual([{ type: 'restura:reveal-collection', detail: 'c1' }]);
    deliver({ kind: 'collection', id: 'nope' });
    expect(h.toastError).toHaveBeenCalledTimes(1);
  });

  it('opens a request nested in folders, never a folder with the same id', () => {
    const nested = { id: 'r1', type: 'request', request: { id: 'r1' } };
    h.collections = {
      c1: {
        id: 'c1',
        items: [
          { id: 'f0', type: 'folder', items: [] },
          { id: 'f1', type: 'folder', items: [{ id: 'f2', type: 'folder', items: [nested] }] },
        ],
      },
    };
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'request', id: 'r1' });
    expect(h.openCollectionItem).toHaveBeenCalledWith(nested);
    deliver({ kind: 'request', id: 'f2' });
    expect(h.openCollectionItem).toHaveBeenCalledTimes(1);
    expect(h.toastError).toHaveBeenCalledTimes(1);
  });

  it('opens a settings section', () => {
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'settings', section: 'security' });
    expect(events).toEqual([{ type: 'restura:open-settings', detail: 'security' }]);
  });

  it('passes a split API origin through for share links', () => {
    render(<DeepLinkCoordinator />);
    const key = 'K'.repeat(43);
    deliver({
      kind: 'share',
      origin: 'https://app.example',
      api: 'https://api.example',
      id: 'AbCdEfGhIjKlMnOpQrStUvWx',
      key,
    });
    expect(h.requestShareImport).toHaveBeenCalledWith(
      {
        origin: 'https://app.example',
        api: 'https://api.example',
        id: 'AbCdEfGhIjKlMnOpQrStUvWx',
        key,
      },
      'deep-link'
    );
  });

  it('logs a failing link, tells the user, and still acknowledges it', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.throwOnLookup = true;
    render(<DeepLinkCoordinator />);
    deliver({ kind: 'collection', id: 'c1' });
    expect(error).toHaveBeenCalledWith('[deep-link] failed to apply link', expect.any(Error));
    expect(h.toastError).toHaveBeenCalledTimes(1);
    expect(h.acknowledge).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
