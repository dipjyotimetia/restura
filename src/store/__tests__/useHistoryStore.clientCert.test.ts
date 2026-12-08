import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from '@/types';
import { scrubHistoryItem, toHistoryRequestSafely, useHistoryStore } from '../useHistoryStore';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const KEY = '-----BEGIN PRIVATE KEY-----\nhistory-secret\n-----END PRIVATE KEY-----';
const CERT = '-----BEGIN CERTIFICATE-----\npublic\n-----END CERTIFICATE-----';

const certRequest = (): Request =>
  ({
    id: 'r1',
    type: 'http',
    name: 'r',
    method: 'GET',
    url: 'https://api.test/x',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
    settings: {
      clientCert: {
        format: 'pem',
        cert: CERT,
        key: KEY,
        pfx: 'pfx-bytes-secret',
        passphrase: 'inline-pass',
      },
    },
  }) as unknown as Request;

type Migrate = (state: unknown, version: number) => unknown;

describe('history: per-request client-cert key material (ADR-0007, http.mtls)', () => {
  beforeEach(() => {
    platform.electron = false;
    useHistoryStore.getState().clearHistory();
  });

  it('web: a send never writes the key / pfx / inline passphrase to history', () => {
    useHistoryStore.getState().addHistoryItem(certRequest());
    const json = JSON.stringify(useHistoryStore.getState().history);
    for (const leaked of ['history-secret', 'pfx-bytes-secret', 'inline-pass']) {
      expect(json).not.toContain(leaked);
    }
    expect(json).toContain('BEGIN CERTIFICATE');
  });

  it('web: a keychain-handle passphrase is kept', () => {
    const request = certRequest() as unknown as { settings: { clientCert: object } };
    request.settings.clientCert = {
      ...request.settings.clientCert,
      passphrase: { kind: 'handle', id: 'cert-pass-1' },
    };
    useHistoryStore.getState().addHistoryItem(request as unknown as Request);
    expect(JSON.stringify(useHistoryStore.getState().history)).toContain('cert-pass-1');
  });

  it('desktop: key material is kept (history is encrypted at rest)', () => {
    platform.electron = true;
    useHistoryStore.getState().addHistoryItem(certRequest());
    expect(JSON.stringify(useHistoryStore.getState().history)).toContain('history-secret');
  });

  it('web: migrating an old row removes key material already on disk', async () => {
    const legacy = {
      history: [{ id: 'old', timestamp: 1, request: certRequest() }],
      favorites: [],
      pageSize: 20,
    };
    const migrate = useHistoryStore.persist.getOptions().migrate as Migrate;
    const migrated = await migrate(structuredClone(legacy), 4);
    const json = JSON.stringify(migrated);
    expect(json).not.toContain('history-secret');
    expect(json).not.toContain('inline-pass');
    expect(json).toContain('"old"');
  });

  it('fails closed when the scrub throws: no structured field survives unscrubbed', () => {
    const request = certRequest() as unknown as Record<string, unknown>;
    request.url = 'https://user:pw@api.test/x';
    Object.defineProperty(request, 'headers', {
      enumerable: true,
      get() {
        throw new Error('corrupt row');
      },
    });
    request.auth = { type: 'bearer', bearer: { token: 'tok-plaintext' } };
    const safe = toHistoryRequestSafely(request as unknown as Request);
    const json = JSON.stringify(safe);
    for (const leaked of ['history-secret', 'tok-plaintext', 'inline-pass', 'pw@']) {
      expect(json).not.toContain(leaked);
    }
    expect(safe).toMatchObject({ id: 'r1', type: 'http', method: 'GET', auth: { type: 'none' } });
    expect(safe).not.toHaveProperty('settings');
    expect(safe).not.toHaveProperty('headers');

    const item = scrubHistoryItem({ id: 'h', timestamp: 0, request } as never);
    expect(JSON.stringify(item)).not.toContain('tok-plaintext');
  });
});
