// @vitest-environment node
//
// HTTPS the app makes for itself (AI providers, S3 sync, telemetry) on a
// company network: a private CA, and a name only the Settings proxy resolves.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}));

import { type MockHttpServerHandle, startMockHttpServer } from '../../../e2e/mocks/httpServer';
import { type MockProxyServerHandle, startMockProxyServer } from '../../../e2e/mocks/proxyServer';
import { startTlsFront, type TlsFrontHandle } from '../../../e2e/mocks/tlsFront';
import { ensureCerts } from '../../../echo-local/certs';
import { createAgentTelemetryService } from '../lifecycle/agent-telemetry';
import { setExecutionPolicy } from '../security/execution-policy';
import { createServiceFetch, type ServiceFetch } from '../security/service-fetch';

const HOST = 'svc.corp.test';
let dir: string;
let certs: ReturnType<typeof ensureCerts>;
let http: MockHttpServerHandle;
let front: TlsFrontHandle;
/** Refuses a client without a certificate. */
let mtlsFront: TlsFrontHandle;
let proxy: MockProxyServerHandle;
const opened: ServiceFetch[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-service-'));
  certs = ensureCerts({ dir, domain: HOST });
  http = await startMockHttpServer();
  const identity = { key: certs.serverKey, cert: certs.serverCert };
  front = await startTlsFront(http.port, identity);
  mtlsFront = await startTlsFront(http.port, {
    ...identity,
    ca: certs.caPem,
    requestCert: true,
    rejectUnauthorized: true,
  });
  proxy = await startMockProxyServer();
});
afterAll(async () => {
  await Promise.all([front.close(), mtlsFront.close(), proxy.close(), http.close()]);
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  proxy.reset();
  proxy.setBasicAuth('corp', 's3cret');
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((service) => service.close()));
});

function configure({ customCa = true, verifySsl = true, certForHost = false } = {}): void {
  const identity = { cert: certs.clientCert.toString(), key: certs.clientKey.toString() };
  setExecutionPolicy({
    security: { allowLocalhost: true, allowPrivateIPs: false },
    proxy: {
      enabled: true,
      type: 'http',
      host: '127.0.0.1',
      port: proxy.port,
      bypassList: [],
      auth: { username: 'corp', password: { kind: 'inline', value: 's3cret' } },
    },
    timeout: 5_000,
    tls: { verifySsl, serverCipherOrder: false, minTlsVersion: 'TLSv1.2' },
    certificates: {
      ...(customCa ? { caCert: { pem: certs.caPem.toString() } } : {}),
      // The global certificate is for the user's requests, not for a provider.
      clientCert: { format: 'pem', ...identity },
      clientCertificates: certForHost
        ? [{ id: 'svc', host: HOST, cert: { format: 'pem', ...identity } }]
        : [],
      caCertificates: [],
    },
  });
}

async function get(url: string, localRuntime = false) {
  const service = await createServiceFetch(url, { allowLocalhost: localRuntime, localRuntime });
  opened.push(service);
  return service.fetch(url);
}
const target = () => `https://${HOST}:${front.port}/json`;

describe('createServiceFetch', () => {
  it('goes through the proxy and trusts the custom CA', async () => {
    configure();
    expect((await get(target())).status).toBe(200);
    expect(proxy.connectHosts()).toEqual([`${HOST}:${front.port}`]);
  });

  it('presents a client certificate only when it is scoped to the host', async () => {
    const url = `https://${HOST}:${mtlsFront.port}/json`;
    configure();
    await expect(get(url)).rejects.toThrow();
    expect(mtlsFront.clientNames()).toEqual([]);
    configure({ certForHost: true });
    expect((await get(url)).status).toBe(200);
    expect(mtlsFront.clientNames()).toEqual(['restura-client']);
  });

  it('verifies the certificate although "Verify SSL certificates" is off', async () => {
    configure({ customCa: false, verifySsl: false });
    await expect(get(target())).rejects.toThrow();
  });

  it('reaches a model server on this machine without the proxy', async () => {
    configure();
    expect((await get(`http://127.0.0.1:${http.port}/json`, true)).status).toBe(200);
    expect(proxy.connectHosts()).toEqual([]);
  });
});

describe('OTLP telemetry', () => {
  const trace = {
    id: 't',
    suiteId: 's',
    taskId: 'k',
    trial: 1,
    agentId: 'a',
    startedAt: 10,
    finishedAt: 20,
    events: [],
  };
  const exportTo = async (endpoint: string) => {
    const service = createAgentTelemetryService();
    service.enqueue(trace, {
      enabled: true,
      target: 'otlp',
      endpoint,
      environment: 'ci',
      sampleRate: 1,
      auth: { mode: 'none' },
    });
    await service.shutdown();
  };

  it('is exported through the proxy, and directly to a collector on this machine', async () => {
    configure();
    await exportTo(`https://${HOST}:${front.port}/v1/traces`);
    expect(proxy.connectHosts()).toEqual([`${HOST}:${front.port}`]);
    proxy.reset();
    await exportTo(`http://127.0.0.1:${http.port}/v1/traces`);
    expect(proxy.connectHosts()).toEqual([]);
  });
});
