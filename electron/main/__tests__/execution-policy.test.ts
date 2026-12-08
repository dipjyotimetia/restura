import { describe, expect, it, vi } from 'vitest';

const mockHandle = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ ipcMain: { handle: mockHandle } }));

import { IPC } from '../../shared/channels';
import {
  assertExecutionPolicyReady,
  getExecutionPolicy,
  isExecutionPolicyReady,
  registerExecutionPolicyIPC,
  setExecutionPolicy,
} from '../security/execution-policy';

const handle = { kind: 'handle' as const, id: 'secret-id', label: 'Production secret' };

const policy = {
  security: { allowLocalhost: false, allowPrivateIPs: true },
  proxy: {
    enabled: true,
    type: 'https' as const,
    host: 'proxy.example.test',
    port: 8443,
    bypassList: ['localhost'],
    auth: { username: 'proxy-user', password: handle },
  },
  timeout: 45_000,
  tls: {
    verifySsl: false,
    serverCipherOrder: true,
    minTlsVersion: 'TLSv1.2' as const,
    cipherSuites: 'HIGH:!aNULL',
  },
  certificates: {
    clientCert: { format: 'pfx' as const, pfx: 'cGZ4', passphrase: handle },
    caCert: { pem: '-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----' },
    clientCertificates: [
      {
        id: 'client-1',
        host: '*.example.test',
        port: 443,
        cert: { format: 'pem' as const, cert: 'CERT', key: 'KEY', passphrase: handle },
      },
    ],
    caCertificates: [
      {
        id: 'ca-1',
        host: 'api.example.test',
        pem: '-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----',
      },
    ],
  },
};

describe('execution policy', () => {
  it('is not ready until the renderer acknowledgement is accepted', () => {
    expect(isExecutionPolicyReady()).toBe(false);
    expect(() => assertExecutionPolicyReady()).toThrow(
      'Execution policy has not been acknowledged'
    );
  });

  it('stores a validated full snapshot while preserving opaque SecretRefs', () => {
    setExecutionPolicy(policy);

    expect(isExecutionPolicyReady()).toBe(true);
    expect(getExecutionPolicy()).toEqual(policy);
    expect(getExecutionPolicy().proxy.auth?.password).toEqual(handle);
    expect(getExecutionPolicy().certificates.clientCert?.passphrase).toEqual(handle);
    expect(() => assertExecutionPolicyReady()).not.toThrow();
  });

  it('does not expose a mutable reference to its stored snapshot', () => {
    setExecutionPolicy(policy);
    const snapshot = getExecutionPolicy();
    snapshot.security.allowLocalhost = true;

    expect(getExecutionPolicy().security.allowLocalhost).toBe(false);
  });

  it('rejects malformed policy snapshots before acknowledging them', () => {
    expect(() => setExecutionPolicy({ ...policy, timeout: 0 })).toThrow('timeout');
  });

  it('rejects oversized policy collections at the IPC validation boundary', () => {
    expect(() =>
      setExecutionPolicy({
        ...policy,
        proxy: {
          ...policy.proxy,
          bypassList: Array.from({ length: 101 }, (_, index) => `host-${index}.example.test`),
        },
      })
    ).toThrow('bypassList');
  });

  it('rejects empty certificate material', () => {
    expect(() =>
      setExecutionPolicy({
        ...policy,
        certificates: {
          ...policy.certificates,
          clientCert: { format: 'pfx', pfx: '' },
        },
      })
    ).toThrow('pfx');
  });

  it('registers a validated IPC handler that stores the snapshot', async () => {
    registerExecutionPolicyIPC();
    const call = mockHandle.mock.calls.find(
      ([channel]) => channel === IPC.security.setExecutionPolicy
    );
    expect(call).toBeDefined();
    const handler = call?.[1] as (event: unknown, payload: unknown) => Promise<unknown>;
    const trusted = {
      sender: { id: 1, isDestroyed: () => false },
      senderFrame: { url: 'file:///app/dist/web/index.html' },
    };

    await expect(handler(trusted, { ...policy, timeout: 12_345 })).resolves.toEqual({ ok: true });
    expect(getExecutionPolicy().timeout).toBe(12_345);
    await expect(handler(trusted, { ...policy, timeout: 0 })).rejects.toThrow();
    expect(getExecutionPolicy().timeout).toBe(12_345);
  });
});
