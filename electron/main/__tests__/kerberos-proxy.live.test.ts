// @vitest-environment node
// Real Kerberos proxy sign-in; see e2e/utils/kerberosProxy.ts for how to run it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ session: { fromPartition: vi.fn() } }));

import {
  KERBEROS_LIVE,
  KERBEROS_PROXY,
  startKerberosTarget,
} from '../../../e2e/utils/kerberosProxy';
import { setExecutionPolicy } from '../security/execution-policy';
import { createServiceFetch } from '../security/service-fetch';

describe.skipIf(!KERBEROS_LIVE)('the desktop app behind a Kerberos proxy', () => {
  let target: Awaited<ReturnType<typeof startKerberosTarget>>;
  beforeAll(async () => {
    target = await startKerberosTarget();
  });
  afterAll(() => target.close());

  async function get(scheme: 'negotiate' | 'ntlm' | 'basic'): Promise<string> {
    setExecutionPolicy({
      security: { allowLocalhost: false, allowPrivateIPs: false },
      proxy: {
        enabled: true,
        type: 'http',
        ...KERBEROS_PROXY,
        bypassList: [],
        auth: { username: 'x', password: { kind: 'inline', value: 'x' }, scheme },
      },
      timeout: 10_000,
      tls: { verifySsl: true, serverCipherOrder: false, minTlsVersion: 'TLSv1.2' },
      certificates: { clientCertificates: [], caCertificates: [] },
    });
    const service = await createServiceFetch(target.url, { allowLocalhost: false });
    try {
      return await (await service.fetch(target.url)).text();
    } finally {
      await service.close();
    }
  }

  it('signs in with the ticket', async () => {
    expect(await get('negotiate')).toBe('reached');
  });

  it.each(['ntlm', 'basic'] as const)('says %s is the wrong method', async (scheme) => {
    await expect(get(scheme)).rejects.toThrow(/407/);
  });
});
