/**
 * The official AWS, Azure and Google SDKs and the Langfuse exporter, unchanged,
 * against stand-ins for their real hosts that only `HTTPS_PROXY` can reach.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_HOSTS,
  type CloudCase,
  cloudCases,
  LANGFUSE_HOST,
  type MockCloudHandle,
  startMockCloud,
  writeAwsProfile,
} from '../../../../e2e/mocks/cloudSecrets';
import { NTLM_FIXTURE } from '../../../../e2e/mocks/ntlmRoute';
import {
  type MockProxyServerHandle,
  startMockProxyServer,
} from '../../../../e2e/mocks/proxyServer';
import { ensureCerts } from '../../../../echo-local/certs';
import { exportCliAgentTelemetry, preflightCliTelemetry } from '../agentTelemetry.js';
import { defaultAwsCredentials } from '../executors/broker-auth.js';
import { createSdkExternalSecretResolver } from '../external-secret-providers.js';
import { pullS3CollectionFiles } from '../s3CollectionSource.js';

const STORES = ['AWS Secrets Manager', 'Google Secret Manager', 'Azure Key Vault'];
const defaultCAs = tls.getCACertificates('default');
let dir: string;
let cases: CloudCase[];
let cloud: MockCloudHandle;
let proxy: MockProxyServerHandle;

const useProxy = (userinfo: string): void => {
  vi.stubEnv('HTTPS_PROXY', `http://${userinfo}@127.0.0.1:${proxy.port}`);
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-cli-cloud-'));
  const certs = ensureCerts({ dir, domain: CLOUD_HOSTS.join(',') });
  // What NODE_EXTRA_CA_CERTS does at start-up.
  tls.setDefaultCACertificates([...defaultCAs, certs.caPem.toString()]);
  cases = cloudCases(dir);
  cloud = await startMockCloud({ key: certs.serverKey, cert: certs.serverCert });
  proxy = await startMockProxyServer({ connectTo: cloud.port });
}, 30_000);

afterAll(async () => {
  tls.setDefaultCACertificates(defaultCAs);
  await proxy.close();
  await cloud.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const name of ['HTTP_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
    vi.stubEnv(name, '');
  }
  proxy.reset();
  cloud.requests.length = 0;
});

afterEach(() => vi.unstubAllEnvs());

describe.each(STORES)('%s', (name) => {
  const read = (): Promise<string> => {
    const { profile, reference } = cases.find((c) => c.name === name)!;
    return createSdkExternalSecretResolver([profile]).resolve(reference);
  };

  it.each(['basic', 'ntlm'])('is read through a proxy with %s sign-in', async (scheme) => {
    vi.stubEnv('RESTURA_PROXY_AUTH', scheme);
    if (scheme === 'ntlm') {
      proxy.requireNtlm();
      const user = encodeURIComponent(`${NTLM_FIXTURE.domain}\\${NTLM_FIXTURE.username}`);
      useProxy(`${user}:${encodeURIComponent(NTLM_FIXTURE.password)}`);
    } else {
      proxy.setBasicAuth('corp', 'pw');
      useProxy('corp:pw');
    }
    const { value, hosts } = cases.find((c) => c.name === name)!;
    expect(await read()).toBe(value);
    expect(new Set(proxy.connectHosts())).toEqual(new Set(hosts.map((host) => `${host}:443`)));
  });

  it('names the proxy when it refuses the credentials', async () => {
    proxy.setBasicAuth('corp', 'pw');
    useProxy('corp:wrong');
    await expect(read()).rejects.toMatchObject({ code: 'proxy-refused' });
  }, 30_000);

  it('fails on a SOCKS proxy instead of going direct', async () => {
    vi.stubEnv('HTTPS_PROXY', `socks5://127.0.0.1:${proxy.port}`);
    await expect(read()).rejects.toMatchObject({ code: 'provider-error' });
    expect(cloud.requests).toEqual([]);
  }, 30_000);
});

describe('AWS sign-in outside the secret stores', () => {
  beforeEach(() => {
    vi.stubEnv('AWS_CONFIG_FILE', writeAwsProfile(dir));
    vi.stubEnv('AWS_REGION', 'eu-west-1');
    vi.stubEnv('AWS_ACCESS_KEY_ID', '');
    proxy.setBasicAuth('corp', 'pw');
    useProxy('corp:pw');
  });
  afterEach(() => expect(proxy.connectHosts()).toEqual([`${CLOUD_HOSTS[0]}:443`]));

  it('a Kafka MSK login uses the proxy', async () => {
    expect(await defaultAwsCredentials('corp')()).toMatchObject({ accessKeyId: 'ASIAMOCK' });
  });

  it('an s3:// collection uses the proxy', async () => {
    vi.stubEnv('AWS_PROFILE', 'corp');
    const fetcher = vi.fn().mockRejectedValue(new Error('stop here'));
    await expect(pullS3CollectionFiles('s3://bucket/team', { fetcher })).rejects.toThrow();
    expect(JSON.stringify(fetcher.mock.calls[0])).toContain('ASIAMOCK');
  });
});

describe('Langfuse', () => {
  const config = {
    enabled: true,
    target: 'langfuse' as const,
    baseUrl: `https://${LANGFUSE_HOST}`,
    environment: 'ci',
    sampleRate: 1,
    publicKey: { source: 'env' as const, name: 'PUBLIC' },
    secretKey: { source: 'env' as const, name: 'SECRET' },
  };
  const report = {
    results: [
      {
        trace: {
          id: 't',
          suiteId: 's',
          taskId: 'k',
          trial: 1,
          agentId: 'a',
          startedAt: 1,
          finishedAt: 2,
          events: [],
        },
      },
    ],
  } as unknown as Parameters<typeof exportCliAgentTelemetry>[0];

  it('receives the report through the proxy, which resolves its name', async () => {
    proxy.setBasicAuth('corp', 'pw');
    useProxy('corp:pw');
    await preflightCliTelemetry(config);
    await exportCliAgentTelemetry(report, config, { PUBLIC: 'pk', SECRET: 'sk' });
    expect(cloud.requests).toMatchObject([
      {
        host: LANGFUSE_HOST,
        path: '/api/public/otel/v1/traces',
        headers: { authorization: `Basic ${Buffer.from('pk:sk').toString('base64')}` },
      },
    ]);
  });

  it('never asks the proxy for a private address', async () => {
    useProxy('corp:pw');
    await expect(
      preflightCliTelemetry({ ...config, baseUrl: 'https://169.254.169.254' })
    ).rejects.toThrow(/refused/);
  });
});
