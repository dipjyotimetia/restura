import { attachPostmanSidecar } from '@shared/collections/postman/sidecar';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthConfig, Collection, HttpRequest } from '@/types';
import { convertCollectionSecretsToHandles } from '../secretRef-migrations';

const stored: string[] = [];
const keep = (value: string) => {
  stored.push(value);
  return `h${stored.length}`;
};
vi.mock('../platform', () => ({
  isElectron: () => true,
  getElectronAPI: () => ({
    secrets: {
      store: async ({ value }: { value: string }) => ({ ok: true, id: keep(value) }),
      storeMany: async (batch: Array<{ value: string }>) => ({
        ok: true,
        ids: batch.map(({ value }) => keep(value)),
      }),
    },
  }),
}));

const bearer = (token: string): AuthConfig => ({ type: 'bearer', bearer: { token } });
const request = (auth: AuthConfig, extra: Partial<HttpRequest> = {}): HttpRequest => ({
  id: 'r',
  name: 'R',
  type: 'http',
  method: 'GET',
  url: 'http://h/',
  headers: [],
  params: [],
  body: { type: 'none' },
  auth,
  ...extra,
});

describe('storing imported secrets in the keychain', () => {
  beforeEach(() => stored.splice(0));

  it('leaves a value with a {{variable}} in the collection, so it still resolves', async () => {
    const proxy = {
      enabled: true,
      type: 'http' as const,
      host: 'p',
      port: 1,
      auth: { username: 'u', password: '{{proxyPw}}' },
    };
    const collection: Collection = {
      id: 'c',
      name: 'C',
      auth: bearer('{{collTok}}'),
      items: [
        {
          id: 'f',
          name: 'F',
          type: 'folder',
          auth: { type: 'bearer', bearer: { token: { kind: 'inline', value: 'pre-{{x}}' } } },
          items: [],
        },
        {
          id: 'i',
          name: 'R',
          type: 'request',
          request: request(bearer('real-secret'), { settings: { proxy } }),
        },
      ],
    };
    const out = await convertCollectionSecretsToHandles(collection);
    expect(out.auth).toEqual(collection.auth);
    expect(out.items[0]?.auth).toEqual(collection.items[0]?.auth);
    expect(out.items[1]?.request).toMatchObject({
      auth: { bearer: { token: { kind: 'handle' } } },
      settings: { proxy: { auth: { password: '{{proxyPw}}' } } },
    });
    expect(stored).toEqual(['real-secret']);
  });

  it('keeps a variable name in the Postman sidecar', async () => {
    const node: Collection = attachPostmanSidecar(
      { id: 'c', name: 'C', items: [] },
      {
        auth: {
          type: 'hawk',
          hawk: [
            { key: 'authKey', value: '{{hawkKey}}' },
            { key: 'authId', value: 'id' },
          ],
        },
      }
    );
    const out = JSON.stringify(await convertCollectionSecretsToHandles(node));
    expect(out).toContain('{{hawkKey}}');
    expect(stored).toEqual(['id']);
  });
});
