// @vitest-environment node
/**
 * The official AWS, Azure and Google SDKs and the Langfuse exporter, unchanged,
 * against stand-ins for their real hosts that only the Settings proxy can reach.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ session: { fromPartition: vi.fn() } }));

import {
  CLOUD_HOSTS,
  type CloudCase,
  cloudCases,
  LANGFUSE_HOST,
  type MockCloudHandle,
  startMockCloud,
} from '../../../e2e/mocks/cloudSecrets';
import { NTLM_FIXTURE } from '../../../e2e/mocks/ntlmRoute';
import { type MockProxyServerHandle, startMockProxyServer } from '../../../e2e/mocks/proxyServer';
import { ensureCerts } from '../../../echo-local/certs';
import { createAgentTelemetryService } from '../lifecycle/agent-telemetry';
import { setExecutionPolicy } from '../security/execution-policy';
import {
  desktopExternalSecretResolver,
  replaceExternalSecretProfiles,
} from '../security/external-secret-providers';

const STORES = ['AWS Secrets Manager', 'Google Secret Manager', 'Azure Key Vault'];
let dir: string;
let caPem: string;
let cases: CloudCase[];
let cloud: MockCloudHandle;
let proxy: MockProxyServerHandle;

function configure({ password = 'pw', ntlm = false } = {}): void {
  if (ntlm) proxy.requireNtlm();
  else proxy.setBasicAuth('corp', 'pw');
  setExecutionPolicy({
    security: { allowLocalhost: false, allowPrivateIPs: false },
    proxy: {
      enabled: true,
      type: 'http',
      host: '127.0.0.1',
      port: proxy.port,
      bypassList: [],
      auth: ntlm
        ? {
            username: `${NTLM_FIXTURE.domain}\\${NTLM_FIXTURE.username}`,
            password: { kind: 'inline', value: NTLM_FIXTURE.password },
            scheme: 'ntlm',
          }
        : { username: 'corp', password: { kind: 'inline', value: password } },
    },
    timeout: 8_000,
    // Off for the user's own requests; these calls verify regardless.
    tls: { verifySsl: false, serverCipherOrder: false, minTlsVersion: 'TLSv1.2' },
    certificates: { caCert: { pem: caPem }, clientCertificates: [], caCertificates: [] },
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-cloud-'));
  const certs = ensureCerts({ dir, domain: CLOUD_HOSTS.join(',') });
  caPem = certs.caPem.toString();
  cases = cloudCases(dir);
  cloud = await startMockCloud({ key: certs.serverKey, cert: certs.serverCert });
  proxy = await startMockProxyServer({ connectTo: cloud.port });
  replaceExternalSecretProfiles(cases.map((c) => c.profile));
}, 30_000);

afterAll(async () => {
  await proxy.close();
  await cloud.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  proxy.reset();
  cloud.requests.length = 0;
});

describe.each(STORES)('%s', (name) => {
  const store = (): CloudCase => cases.find((c) => c.name === name)!;

  it.each([false, true])('is read through the proxy, sign-in included (NTLM: %s)', async (ntlm) => {
    configure({ ntlm });
    const { reference, value, hosts } = store();
    expect(await desktopExternalSecretResolver.resolve(reference)).toBe(value);
    expect(new Set(proxy.connectHosts())).toEqual(new Set(hosts.map((host) => `${host}:443`)));
  });

  it('names the proxy when it refuses the credentials', async () => {
    configure({ password: 'wrong' });
    await expect(desktopExternalSecretResolver.resolve(store().reference)).rejects.toMatchObject({
      code: 'proxy-refused',
      message: expect.stringMatching(/the proxy refused/),
    });
    expect(cloud.requests).toEqual([]);
  }, 30_000);

  it('is not read when its certificate does not verify', async () => {
    configure();
    const foreign = ensureCerts({ dir: join(dir, 'foreign') }).caPem.toString();
    setExecutionPolicy({
      ...(await import('../security/execution-policy.js')).getExecutionPolicy(),
      certificates: { caCert: { pem: foreign }, clientCertificates: [], caCertificates: [] },
    });
    await expect(desktopExternalSecretResolver.resolve(store().reference)).rejects.toMatchObject({
      code: 'provider-error',
    });
    expect(cloud.requests).toEqual([]);
  }, 30_000);
});

describe('Langfuse', () => {
  const deliver = async () => {
    const service = createAgentTelemetryService({ resolveCredential: async () => 'langfuse-key' });
    const delivery = service.enqueue(
      { id: 't', suiteId: 's', taskId: 'k', trial: 1, agentId: 'a', startedAt: 1, events: [] },
      {
        enabled: true,
        target: 'langfuse',
        baseUrl: `https://${LANGFUSE_HOST}`,
        environment: 'ci',
        sampleRate: 1,
        publicKey: { source: 'secret-handle', id: 'public' },
        secretKey: { source: 'secret-handle', id: 'secret' },
      }
    );
    await service.flush();
    await service.shutdown();
    return delivery;
  };

  it('receives a trace through the proxy', async () => {
    configure();
    expect((await deliver()).error).toBeUndefined();
    expect(proxy.connectHosts()).toContain(`${LANGFUSE_HOST}:443`);
    const [request] = cloud.requests;
    expect(request).toMatchObject({ host: LANGFUSE_HOST, path: '/api/public/otel/v1/traces' });
    expect(request!.headers.authorization).toBe(
      `Basic ${Buffer.from('langfuse-key:langfuse-key').toString('base64')}`
    );
  });
});
