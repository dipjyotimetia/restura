import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Collection, CollectionItem, CollectionRequest, Request } from '@/types';

const allowed = vi.hoisted(() => ({ value: false }));

vi.mock('../useSettingsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useSettingsStore')>();
  return { ...actual, clientCertKeyMaterialAllowed: () => allowed.value };
});

import {
  collectionsClientCertForPlatform,
  requestClientCertForPlatform,
  scrubCollectionsClientCert,
  scrubRequestClientCert,
} from './clientCertPersistence';

const fullCert = {
  enabled: true,
  cert: 'CERT',
  key: 'PRIVATE-KEY',
  pfx: 'PFX-BYTES',
  passphrase: 'hunter2',
};

function req(clientCert?: unknown): CollectionRequest {
  return {
    id: 'r1',
    name: 'r1',
    method: 'GET',
    url: 'https://example.test',
    ...(clientCert !== undefined && { settings: { clientCert } }),
  } as unknown as CollectionRequest;
}

function certOf(request: unknown) {
  return (request as { settings: { clientCert: Record<string, unknown> } }).settings.clientCert;
}

describe('scrubRequestClientCert', () => {
  it('returns the same object when there is no client cert', () => {
    const r = req();
    expect(scrubRequestClientCert(r)).toBe(r);
  });

  it('returns the same object when the client cert is not an object', () => {
    const r = req('not-an-object');
    expect(scrubRequestClientCert(r)).toBe(r);
  });

  it('returns the same object when there is no private material to strip', () => {
    const r = req({ enabled: true, cert: 'CERT' });
    expect(scrubRequestClientCert(r)).toBe(r);
  });

  it('strips key, pfx and an inline passphrase but keeps the public cert', () => {
    const r = req(fullCert);
    const out = scrubRequestClientCert(r);
    expect(out).not.toBe(r);
    expect(certOf(out)).toEqual({ enabled: true, cert: 'CERT' });
    // input untouched
    expect(certOf(r).key).toBe('PRIVATE-KEY');
  });
});

describe('scrubCollectionsClientCert', () => {
  it('passes non-array input through', () => {
    const notArray = undefined as unknown as Collection[];
    expect(scrubCollectionsClientCert(notArray)).toBe(notArray);
  });

  it('keeps identity for collections, falsy entries and items with nothing to scrub', () => {
    const clean: Collection = {
      id: 'c1',
      name: 'c1',
      items: [
        { id: 'i1', name: 'i1', type: 'request', request: req({ cert: 'CERT' }) },
        null as unknown as CollectionItem,
        { id: 'f1', name: 'f1', type: 'folder', items: [] },
      ],
    } as unknown as Collection;
    const noItems = { id: 'c2', name: 'c2' } as unknown as Collection;
    const input = [clean, null as unknown as Collection, noItems];
    const out = scrubCollectionsClientCert(input);
    expect(out[0]).toBe(clean);
    expect(out[1]).toBeNull();
    expect(out[2]).toBe(noItems);
  });

  it('scrubs requests nested inside folders', () => {
    const collection = {
      id: 'c1',
      name: 'c1',
      items: [
        {
          id: 'f1',
          name: 'f1',
          type: 'folder',
          items: [{ id: 'i1', name: 'i1', type: 'request', request: req(fullCert) }],
        },
      ],
    } as unknown as Collection;
    const [out] = scrubCollectionsClientCert([collection]);
    expect(out).not.toBe(collection);
    const folder = out?.items[0] as CollectionItem & { items: CollectionItem[] };
    expect(folder.request).toBeUndefined();
    expect(certOf(folder.items[0]?.request)).toEqual({ enabled: true, cert: 'CERT' });
  });
});

describe('platform gates', () => {
  beforeEach(() => {
    allowed.value = false;
  });

  it('scrubs on web/self-host', () => {
    const collections = [
      {
        id: 'c1',
        name: 'c1',
        items: [{ id: 'i1', name: 'i1', type: 'request', request: req(fullCert) }],
      },
    ] as unknown as Collection[];
    expect(collectionsClientCertForPlatform(collections)).not.toBe(collections);
    const r = req(fullCert) as unknown as Request;
    expect(certOf(requestClientCertForPlatform(r))).toEqual({ enabled: true, cert: 'CERT' });
  });

  it('passes through unchanged on desktop', () => {
    allowed.value = true;
    const collections = [{ id: 'c1', name: 'c1', items: [] }] as unknown as Collection[];
    expect(collectionsClientCertForPlatform(collections)).toBe(collections);
    const r = req(fullCert) as unknown as Request;
    expect(requestClientCertForPlatform(r)).toBe(r);
  });
});
