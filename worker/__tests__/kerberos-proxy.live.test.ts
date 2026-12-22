// @vitest-environment node
// Real Kerberos proxy sign-in; see e2e/utils/kerberosProxy.ts for how to run it.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  KERBEROS_LIVE,
  KERBEROS_PROXY_ENV,
  startKerberosTarget,
} from '../../e2e/utils/kerberosProxy';
import { createNodeGuardedFetch } from '../shared/guarded-fetch-node';

describe.skipIf(!KERBEROS_LIVE)('self-host behind a Kerberos proxy', () => {
  let target: Awaited<ReturnType<typeof startKerberosTarget>>;
  beforeAll(async () => {
    target = await startKerberosTarget();
  });
  afterAll(() => target.close());
  afterEach(() => vi.unstubAllEnvs());

  it('signs in with the ticket', async () => {
    for (const [name, value] of Object.entries(KERBEROS_PROXY_ENV)) vi.stubEnv(name, value);
    const res = await createNodeGuardedFetch({ envProxy: true })(target.url, {}, {});
    expect(await res.text()).toBe('reached');
  });
});
