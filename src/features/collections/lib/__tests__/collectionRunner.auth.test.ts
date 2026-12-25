import { beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => vi.fn());
vi.mock('@/lib/shared/transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/transport')>()),
  executeProxiedRequest: (...args: unknown[]) => transport(...args),
}));

import {
  collectionOf,
  expiringLogin,
  httpRequest,
  nextClient,
  rotatingIdp,
} from '@/features/auth/lib/__tests__/rotatingIdp';
import { httpProtocol } from '@/features/http/protocol';
import { protocolRegistry } from '@/features/registry/registry';
import { useCollectionStore } from '@/store/useCollectionStore';
import type { Collection } from '@/types';
import { runCollection } from '../collectionRunner';
import { flattenRunnables } from '../flattenRunnables';

function run(collection: Collection, baseVars: Record<string, string> = {}) {
  useCollectionStore.setState({ collections: [collection] });
  return runCollection(
    {
      collection,
      scopeName: collection.name,
      runnables: flattenRunnables(collection.items, undefined, undefined, collection.auth),
      baseVars,
      iterations: 2,
      dataRows: [],
      delayMs: 0,
      stopOnFailure: false,
    },
    () => {},
    new AbortController().signal
  );
}

beforeEach(() => {
  nextClient();
  if (!protocolRegistry.get('http')) protocolRegistry.register(httpProtocol);
});

// The login is resolved once for the whole run, and these tokens last 30 seconds,
// so every send refreshes: one that used a replaced refresh token would end the login.
describe('a collection run with a rotating refresh token', () => {
  it('leaves the last token on the collection that owns the login', async () => {
    const idp = rotatingIdp({ expiresIn: 30 });
    transport.mockImplementation(idp.execute);
    await run(collectionOf(expiringLogin('rt-1'), httpRequest('a'), httpRequest('b')));
    expect(idp.tokenRequests).toEqual(['rt-1', 'rt-2', 'rt-3', 'rt-4']);
    expect(idp.sent).toEqual(['Bearer at-2', 'Bearer at-3', 'Bearer at-4', 'Bearer at-5']);
    const saved = useCollectionStore.getState().collections[0];
    expect(saved?.auth?.oauth2?.refreshToken).toEqual({ kind: 'inline', value: 'rt-5' });
    expect(saved?.items[0]?.request).toMatchObject({ auth: { type: 'none' } });
  });

  it('leaves the last token on a request that owns the login', async () => {
    const idp = rotatingIdp({ expiresIn: 30 });
    transport.mockImplementation(idp.execute);
    await run(collectionOf(undefined, httpRequest('a', expiringLogin('rt-1'))));
    expect(idp.tokenRequests).toEqual(['rt-1', 'rt-2']);
    expect(useCollectionStore.getState().collections[0]?.items[0]?.request).toMatchObject({
      auth: { oauth2: { refreshToken: { kind: 'inline', value: 'rt-3' } } },
    });
  });

  it('never puts the login of one request on the collection', async () => {
    transport.mockImplementation(rotatingIdp({ expiresIn: 30 }).execute);
    const admin = httpRequest('a', expiringLogin('{{admin_rt}}'));
    await run(collectionOf(expiringLogin('{{rt}}'), admin), { admin_rt: 'rt-1', rt: 'user' });
    const saved = useCollectionStore.getState().collections[0];
    expect(saved?.items[0]?.request).toMatchObject({
      auth: { oauth2: { refreshToken: { kind: 'inline', value: 'rt-3' } } },
    });
    expect(saved?.auth?.oauth2).toMatchObject({ accessToken: 'at-0', refreshToken: '{{rt}}' });
  });
});
