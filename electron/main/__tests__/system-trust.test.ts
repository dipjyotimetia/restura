// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, get, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureCerts } from '../../../echo-local/certs';
import { withDefaultCAs } from '../security/proxy-tunnel';
import { trustSystemCertificates } from '../security/system-trust';

const original = tls.getCACertificates('default');
let dir: string;
let server: Server;
let companyCa: string;

const status = (): Promise<number | undefined> =>
  new Promise((resolve, reject) => {
    const { port } = server.address() as AddressInfo;
    get({ host: 'localhost', port, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'restura-trust-'));
  const certs = ensureCerts({ dir });
  companyCa = certs.caPem.toString();
  server = createServer({ key: certs.serverKey, cert: certs.serverCert }, (_req, res) => res.end());
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
});

afterAll(async () => {
  tls.setDefaultCACertificates(original);
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

describe('trustSystemCertificates', () => {
  it('keeps the bundled roots when the store cannot be read or is empty', async () => {
    await trustSystemCertificates(() => Promise.reject(new Error('no keychain')));
    await trustSystemCertificates(async () => []);
    expect(tls.getCACertificates('default')).toHaveLength(original.length);
    await expect(status()).rejects.toThrow(/self-signed|unable to verify|issuer/);
  });

  it('accepts a server signed by a root from the OS store, and keeps the bundled roots', async () => {
    await trustSystemCertificates(async () => [companyCa]);
    await expect(status()).resolves.toBe(200);
    expect(tls.getCACertificates('default').length).toBeGreaterThan(original.length);
    // A custom CA that extends the defaults extends the OS roots too.
    expect(withDefaultCAs('EXTRA').length).toBeGreaterThan(original.length + 1);
  });

  it('reads the real store without blocking or throwing', async () => {
    await expect(trustSystemCertificates()).resolves.toBeUndefined();
  });
});
