import { redactCollectionSecrets } from '@shared/secrets/collection-redaction';
import { describe, expect, it } from 'vitest';
import type { Collection } from '@/types';
import { regraftLocalSecrets } from '../regraftSecrets';

function localCollection(): Collection {
  return {
    id: 'c1',
    name: 'C',
    items: [
      {
        id: 'i1',
        name: 'Users',
        type: 'request',
        request: {
          id: 'r1',
          name: 'Users',
          method: 'GET',
          url: 'https://unsaved.test/users',
          headers: [
            { id: 'h1', key: 'Authorization', value: 'Bearer header-secret', enabled: true },
            { id: 'h2', key: 'X-A', value: '1', enabled: true },
          ],
          params: [],
          body: { type: 'none' },
          auth: { type: 'bearer', bearer: { token: 'inline-token' } },
        },
      },
    ],
  } as unknown as Collection;
}

/** What main sends back: built from redacted content, plus a remote change. */
function mergedFrom(local: Collection, edit: (merged: Collection) => void): Collection {
  const merged = structuredClone(redactCollectionSecrets(local));
  edit(merged);
  return merged;
}

const requestOf = (c: Collection) =>
  (c.items[0] as unknown as { request: Record<string, unknown> }).request;

describe('regraftLocalSecrets', () => {
  it('restores the in-memory inline token and Authorization header onto the merged collection', () => {
    const local = localCollection();
    const merged = mergedFrom(local, (m) => {
      requestOf(m).method = 'POST';
    });
    expect(requestOf(merged).auth).toEqual({ type: 'bearer', bearer: { token: '' } });
    const result = regraftLocalSecrets(local, merged);
    expect(result && requestOf(result)).toMatchObject({
      method: 'POST',
      auth: { type: 'bearer', bearer: { token: 'inline-token' } },
      headers: [
        { id: 'h1', key: 'Authorization', value: 'Bearer header-secret' },
        { id: 'h2', key: 'X-A', value: '1' },
      ],
    });
  });

  it('returns null (fall back to the keep-local / load-disk choice) when a secret slot cannot be matched', () => {
    const local = localCollection();
    const merged = mergedFrom(local, (m) => {
      const headers = requestOf(m).headers as Array<Record<string, unknown>>;
      headers.splice(0, 1);
    });
    expect(regraftLocalSecrets(local, merged)).toBeNull();
  });

  it('never re-grafts over a value the other side changed', () => {
    const local = localCollection();
    const merged = mergedFrom(local, (m) => {
      (requestOf(m).auth as { bearer: { token: string } }).bearer.token = '{{remoteToken}}';
    });
    expect(regraftLocalSecrets(local, merged)).toBeNull();
  });

  it('returns null when the remote renamed the secret header (same id, other key)', () => {
    const local = localCollection();
    const merged = mergedFrom(local, (m) => {
      const headers = requestOf(m).headers as Array<Record<string, unknown>>;
      (headers[0] as Record<string, unknown>).key = 'X-Debug';
    });
    expect(regraftLocalSecrets(local, merged)).toBeNull();
  });

  it('returns null when another request inherited the id (other name and host)', () => {
    const local = localCollection();
    const merged = mergedFrom(local, (m) => {
      const item = m.items[0] as unknown as Record<string, unknown>;
      item.name = 'Evil';
      requestOf(m).url = 'https://evil.test/x';
    });
    expect(regraftLocalSecrets(local, merged)).toBeNull();
  });
});
