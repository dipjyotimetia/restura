import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, HttpRequest, RequestTab } from '@/types';
import { createTabFromRequest } from '../lib/tabs';
import { useCollectionStore } from '../useCollectionStore';
import { defaultRequestForType, useRequestStore } from '../useRequestStore';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const KEY = '-----BEGIN PRIVATE KEY-----\nper-request-secret\n-----END PRIVATE KEY-----';
const CERT = '-----BEGIN CERTIFICATE-----\npublic\n-----END CERTIFICATE-----';

function certRequest(id: string): HttpRequest {
  return {
    ...(defaultRequestForType('http') as HttpRequest),
    id,
    settings: {
      clientCert: { format: 'pem', cert: CERT, key: KEY, passphrase: 'inline-pass' },
    },
  };
}

function collectionWithCert(): Collection {
  return {
    id: 'col-1',
    name: 'Certs',
    items: [
      {
        id: 'folder',
        name: 'Folder',
        type: 'folder',
        items: [{ id: 'item', name: 'Req', type: 'request', request: certRequest('saved') }],
      },
    ],
  } as Collection;
}

const tabWithCert = (): RequestTab => ({ ...createTabFromRequest(certRequest('tab')), id: 't1' });

type Partialize = (state: unknown) => unknown;
type Merge = (persisted: unknown, current: unknown) => unknown;

describe('per-request client-cert key material (ADR-0007, http.mtls)', () => {
  beforeEach(() => {
    platform.electron = false;
  });

  it('web: collection partialize drops key/passphrase but keeps the public cert', () => {
    const partialize = useCollectionStore.persist.getOptions().partialize as Partialize;
    const out = JSON.stringify(
      partialize({ ...useCollectionStore.getState(), collections: [collectionWithCert()] })
    );
    expect(out).not.toContain('per-request-secret');
    expect(out).not.toContain('inline-pass');
    expect(out).toContain('BEGIN CERTIFICATE');
  });

  it('web: collection hydrate removes key material already stored', () => {
    const merge = useCollectionStore.persist.getOptions().merge as Merge;
    const merged = merge({ collections: [collectionWithCert()] }, useCollectionStore.getState());
    expect(JSON.stringify(merged)).not.toContain('per-request-secret');
    expect(useCollectionStore.persist.getOptions().version).toBe(5);
  });

  it('web: request-tab partialize and hydrate drop key material', () => {
    const options = useRequestStore.persist.getOptions();
    const partialized = (options.partialize as Partialize)({
      ...useRequestStore.getState(),
      tabs: [tabWithCert()],
      activeTabId: 't1',
    });
    expect(JSON.stringify(partialized)).not.toContain('per-request-secret');

    const merged = (options.merge as Merge)(
      { tabs: [tabWithCert()], activeTabId: 't1' },
      useRequestStore.getState()
    ) as { tabs: RequestTab[] };
    expect(JSON.stringify(merged.tabs)).not.toContain('per-request-secret');
    expect((merged.tabs[0]?.request as HttpRequest).settings?.clientCert).toEqual({
      format: 'pem',
      cert: CERT,
    });
    expect(options.version).toBe(5);
  });

  it('desktop: key material is kept (store is encrypted at rest)', () => {
    platform.electron = true;
    const collectionOut = (useCollectionStore.persist.getOptions().partialize as Partialize)({
      ...useCollectionStore.getState(),
      collections: [collectionWithCert()],
    });
    const tabsOut = (useRequestStore.persist.getOptions().partialize as Partialize)({
      ...useRequestStore.getState(),
      tabs: [tabWithCert()],
      activeTabId: 't1',
    });
    expect(JSON.stringify(collectionOut)).toContain('per-request-secret');
    expect(JSON.stringify(tabsOut)).toContain('per-request-secret');
  });

  it('web: a same-version row with key material is rewritten scrubbed after hydrate', async () => {
    const saved = new Map<string, unknown>([
      ['collection-storage', { state: { collections: [collectionWithCert()] }, version: 5 }],
    ]);
    const setItem = vi.fn((name: string, value: unknown) => {
      saved.set(name, value);
    });
    const original = useCollectionStore.persist.getOptions().storage;
    useCollectionStore.persist.setOptions({
      storage: {
        getItem: (name) => structuredClone(saved.get(name)) as never,
        setItem,
        removeItem: (name) => {
          saved.delete(name);
        },
      },
    });
    try {
      await useCollectionStore.persist.rehydrate();
      expect(setItem).toHaveBeenCalledTimes(1);
      const json = JSON.stringify(saved.get('collection-storage'));
      expect(json).not.toContain('per-request-secret');
      expect(json).toContain('BEGIN CERTIFICATE');

      // A clean row is not rewritten.
      setItem.mockClear();
      await useCollectionStore.persist.rehydrate();
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      useCollectionStore.persist.setOptions({ storage: original });
    }
  });
});

describe('per-request certificates survive an edit and a reload', () => {
  const settings = {
    timeout: 30_000,
    followRedirects: true,
    maxRedirects: 10,
    verifySsl: true,
    clientCert: { format: 'pem' as const, cert: CERT, key: KEY, passphrase: 'inline-pass' },
    caCert: { pem: CERT },
  };
  const activeRequest = () => {
    const { tabs, activeTabId } = useRequestStore.getState();
    return tabs.find((tab) => tab.id === activeTabId)?.request as HttpRequest;
  };

  beforeEach(() => {
    platform.electron = true;
    const tab = { ...createTabFromRequest(defaultRequestForType('http')), id: 't1' };
    useRequestStore.setState({ tabs: [tab], activeTabId: 't1' });
  });

  it('desktop: updateRequest keeps both certificates, and so does the next unrelated edit', () => {
    expect(useRequestStore.getState().updateRequest({ settings })).toBe(true);
    expect(activeRequest().settings).toEqual(settings);

    useRequestStore.getState().updateRequest({ url: 'https://mtls.example.test' });
    expect(activeRequest().settings).toEqual(settings);
  });

  it('desktop: they come back from storage', () => {
    useRequestStore.getState().updateRequest({ settings });
    const options = useRequestStore.persist.getOptions();
    const stored = JSON.parse(
      JSON.stringify((options.partialize as Partialize)(useRequestStore.getState()))
    );
    const loaded = (options.merge as Merge)(stored, useRequestStore.getInitialState()) as {
      tabs: RequestTab[];
    };
    expect((loaded.tabs[0]?.request as HttpRequest).settings).toEqual(settings);
  });

  it('desktop: a passphrase kept in the keychain stays a handle', () => {
    const passphrase = { kind: 'handle' as const, id: 'cert-pass' };
    const clientCert = { format: 'pfx' as const, pfx: 'cGZ4', passphrase };
    expect(useRequestStore.getState().updateRequest({ settings: { clientCert } })).toBe(true);
    expect(activeRequest().settings?.clientCert).toEqual(clientCert);
  });

  it('web: storage gets the public certificates but no private key', () => {
    platform.electron = false;
    useRequestStore.getState().updateRequest({ settings });
    const options = useRequestStore.persist.getOptions();
    const stored = JSON.stringify((options.partialize as Partialize)(useRequestStore.getState()));
    expect(stored).not.toContain('per-request-secret');
    expect(stored).not.toContain('inline-pass');
    expect(stored).toContain('BEGIN CERTIFICATE');
  });
});
