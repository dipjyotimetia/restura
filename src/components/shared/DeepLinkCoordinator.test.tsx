import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  hydrated: { collection: false, environment: false, request: false },
  listeners: [] as Array<() => void>,
  toastError: vi.fn(),
  acknowledge: vi.fn(async () => undefined),
  requestShareImport: vi.fn(),
  handler: undefined as ((payload: unknown) => void) | undefined,
}));

function fakeStore(key: 'collection' | 'environment' | 'request', extra: object = {}) {
  return {
    persist: {
      hasHydrated: () => h.hydrated[key],
      onFinishHydration: (fn: () => void) => {
        h.listeners.push(fn);
        return () => undefined;
      },
    },
    getState: () => extra,
  };
}

vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => h.toastError(...a) } }));
vi.mock('@/lib/shared/platform', () => ({
  isElectron: () => true,
  getElectronAPI: () => ({
    deepLinks: {
      subscribe: (fn: (p: unknown) => void) => {
        h.handler = fn;
        return () => undefined;
      },
      acknowledge: h.acknowledge,
    },
  }),
}));
vi.mock('@/features/share/lib/shareClient', () => ({
  requestShareImport: (...a: unknown[]) => h.requestShareImport(...a),
}));
vi.mock('@/features/collections/lib/openCollectionItem', () => ({ openCollectionItem: vi.fn() }));
vi.mock('@/store/useCollectionStore', () => ({
  useCollectionStore: fakeStore('collection', {
    getCollectionById: () => undefined,
    getCollectionByItemId: () => undefined,
  }),
}));
vi.mock('@/store/useEnvironmentStore', () => ({
  useEnvironmentStore: fakeStore('environment', { environments: [] }),
}));
vi.mock('@/store/useRequestStore', () => ({ useRequestStore: fakeStore('request') }));

import { DeepLinkCoordinator } from './DeepLinkCoordinator';

describe('DeepLinkCoordinator', () => {
  beforeEach(() => {
    h.hydrated.collection = false;
    h.hydrated.environment = false;
    h.hydrated.request = false;
    h.listeners.length = 0;
    h.toastError.mockClear();
    h.acknowledge.mockClear();
    h.handler = undefined;
    h.requestShareImport.mockClear();
  });

  it('waits for all three stores and toasts when the link cannot be applied', () => {
    render(<DeepLinkCoordinator />);
    h.handler?.({ deliveryId: 'l1', id: 'req_1', kind: 'request' });
    h.hydrated.collection = true;
    h.hydrated.environment = true;
    for (const fn of [...h.listeners]) fn();
    expect(h.acknowledge).not.toHaveBeenCalled();
    h.hydrated.request = true;
    for (const fn of [...h.listeners]) fn();
    expect(h.acknowledge).toHaveBeenCalledTimes(1);
    expect(h.toastError).toHaveBeenCalledTimes(1);
  });

  it('passes the share id (not the delivery id) to the import gate and acks by delivery id', () => {
    h.hydrated.collection = true;
    h.hydrated.environment = true;
    h.hydrated.request = true;
    render(<DeepLinkCoordinator />);
    const key = 'Z'.repeat(43);
    h.handler?.({
      deliveryId: 'deep-link-1',
      kind: 'share',
      origin: 'https://share.example.com',
      id: 'AbCdEfGhIjKlMnOpQrStUvWx',
      key,
    });
    // Marked as a deep link, so its download stays public-HTTPS-only.
    expect(h.requestShareImport).toHaveBeenCalledWith(
      { origin: 'https://share.example.com', id: 'AbCdEfGhIjKlMnOpQrStUvWx', key },
      'deep-link'
    );
    expect(h.acknowledge).toHaveBeenCalledWith('deep-link-1');
    // A redelivery of the same envelope is deduped by delivery id.
    h.handler?.({
      deliveryId: 'deep-link-1',
      kind: 'share',
      origin: 'https://share.example.com',
      id: 'AbCdEfGhIjKlMnOpQrStUvWx',
      key,
    });
    expect(h.requestShareImport).toHaveBeenCalledTimes(1);
  });
});
