import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface SelfSignedCert {
  key: Buffer;
  cert: Buffer;
}

const HOUR_MS = 3_600_000;

/** Whether `certPath` holds a certificate that stays valid for at least another hour. */
export function certIsCurrent(certPath: string): boolean {
  try {
    const { validToDate } = new X509Certificate(readFileSync(certPath));
    return validToDate.getTime() > Date.now() + HOUR_MS;
  } catch {
    return false;
  }
}

/**
 * Generates (or reuses) a self-signed cert for 127.0.0.1 / localhost so the
 * mock HTTPS server has something to present. Cached under the OS temp dir
 * across test runs so we don't shell out every time, and replaced once it expires.
 *
 * Uses openssl, which is preinstalled on macOS and most Linux CI images.
 * If openssl is unavailable we throw with a clear message.
 */
export function getSelfSignedCert(): SelfSignedCert {
  const dir = join(tmpdir(), 'restura-e2e-tls');
  mkdirSync(dir, { recursive: true });
  const keyPath = join(dir, 'key.pem');
  const certPath = join(dir, 'cert.pem');

  if (!existsSync(keyPath) || !certIsCurrent(certPath)) {
    try {
      execFileSync(
        'openssl',
        [
          ...['req', '-x509', '-nodes', '-days', '365', '-newkey', 'rsa:2048'],
          ...['-keyout', keyPath, '-out', certPath, '-subj', '/CN=localhost'],
          ...['-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
        ],
        { stdio: 'pipe' }
      );
    } catch (err) {
      throw new Error(
        `Failed to generate self-signed cert via openssl: ${(err as Error).message}. ` +
          `Install openssl or pre-generate ${keyPath} / ${certPath}.`
      );
    }
  }

  return {
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  };
}
