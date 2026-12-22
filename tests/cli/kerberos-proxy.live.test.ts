// @vitest-environment node
// Real Kerberos proxy sign-in; see e2e/utils/kerberosProxy.ts for how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { envProxyDispatcher } from '../../cli/src/runner/envProxy';
import {
  KERBEROS_LIVE,
  KERBEROS_PROXY_ENV,
  startKerberosTarget,
} from '../../e2e/utils/kerberosProxy';

describe.skipIf(!KERBEROS_LIVE)('the CLI behind a Kerberos proxy', () => {
  let target: Awaited<ReturnType<typeof startKerberosTarget>>;
  beforeAll(async () => {
    target = await startKerberosTarget();
  });
  afterAll(() => target.close());
  afterEach(() => vi.unstubAllEnvs());

  it('signs in with the ticket', async () => {
    for (const [name, value] of Object.entries(KERBEROS_PROXY_ENV)) vi.stubEnv(name, value);
    const dispatcher = envProxyDispatcher({ ca: target.ca });
    const res = await dispatcher.request({ origin: target.url, path: '/', method: 'GET' });
    expect(await res.body.text()).toBe('reached');
    await dispatcher.close();
  });
});
