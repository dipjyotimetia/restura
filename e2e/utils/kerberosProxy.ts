import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { ensureCerts } from '../../echo-local/certs';
import { closeServer } from './serverHelpers';

/**
 * Real Kerberos sign-in, against the Squid and KDC of echo-local's
 * `kerberos-proxy` container, with a signed-in user's ticket and no password:
 *
 *   npm rebuild kerberos
 *   docker compose -f echo-local/docker-compose.yml up -d --build --wait kerberos-proxy
 *   docker cp restura-echo-kerberos-proxy:/tmp/client.ccache /tmp/client.ccache
 *   KERBEROS_E2E=1 KRB5CCNAME=FILE:/tmp/client.ccache \
 *     KRB5_CONFIG=$PWD/echo-local/kerberos-proxy/krb5.conf \
 *     npx vitest run kerberos-proxy.live
 */
export const KERBEROS_LIVE = process.env.KERBEROS_E2E === '1';
export const KERBEROS_PROXY = { host: 'localhost', port: 3128 };
/** This machine, by a name that only the proxy's container resolves. */
const HOST = 'target.corp.test';

/** An HTTPS server for the proxy to reach, signed by a CA that this process trusts. */
export async function startKerberosTarget() {
  const dir = mkdtempSync(join(tmpdir(), 'restura-kerberos-'));
  const certs = ensureCerts({ dir, domain: HOST });
  rmSync(dir, { recursive: true, force: true });
  const ca = certs.caPem.toString();
  const defaults = tls.getCACertificates('default');
  tls.setDefaultCACertificates([...defaults, ca]);
  const server = createServer({ key: certs.serverKey, cert: certs.serverCert }, (_req, res) =>
    res.end('reached')
  );
  // The container reaches the host over the Docker bridge, not over loopback.
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  return {
    url: `https://${HOST}:${(server.address() as { port: number }).port}/`,
    ca,
    close: async () => {
      tls.setDefaultCACertificates(defaults);
      await closeServer(server);
    },
  };
}

/** What a user behind the proxy sets for the CLI and the self-host server. */
export const KERBEROS_PROXY_ENV = {
  HTTPS_PROXY: `http://${KERBEROS_PROXY.host}:${KERBEROS_PROXY.port}`,
  https_proxy: '',
  NO_PROXY: '',
  no_proxy: '',
  RESTURA_PROXY_AUTH: 'negotiate',
};
