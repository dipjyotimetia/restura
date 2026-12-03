import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as tls from 'node:tls';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Regression gate for the CLI's post-quantum posture. The CLI sets no
 * `ecdhCurve`; it relies on Node 24 / OpenSSL >= 3.5 defaults offering
 * X25519MLKEM768. A server that accepts ONLY that group must complete a
 * handshake with a default-options client; if a runtime or option change ever
 * drops the hybrid from the defaults, this fails.
 */
const GROUP = 'X25519MLKEM768';

function runtimeHasGroup(): boolean {
  try {
    tls.createSecureContext({ ecdhCurve: GROUP });
    return true;
  } catch {
    return false;
  }
}

function hasOpenssl(): boolean {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const canRun = runtimeHasGroup() && hasOpenssl();
const dir = canRun ? mkdtempSync(path.join(tmpdir(), 'pq-tls-')) : '';
afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function selfSigned(): { key: string; cert: string } {
  const keyPath = path.join(dir, 'k.pem');
  const certPath = path.join(dir, 'c.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost',
    ],
    { stdio: 'ignore' }
  );
  return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8') };
}

describe('CLI default TLS client offers hybrid PQ key exchange', () => {
  it.skipIf(!canRun)('completes a TLS 1.3 handshake against an ML-KEM-only server', async () => {
    const { key, cert } = selfSigned();
    const server = tls.createServer({ key, cert, minVersion: 'TLSv1.3', ecdhCurve: GROUP });
    server.on('secureConnection', (s) => s.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const protocol = await new Promise<string | null>((resolve, reject) => {
        // Default options: no ecdhCurve, like cli/src/runner/undiciFetcher.ts.
        const client = tls.connect(
          { host: '127.0.0.1', port, servername: 'localhost', ca: cert },
          () => {
            const v = client.getProtocol();
            client.destroy();
            resolve(v);
          }
        );
        client.on('error', reject);
      });
      expect(protocol).toBe('TLSv1.3');
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});
