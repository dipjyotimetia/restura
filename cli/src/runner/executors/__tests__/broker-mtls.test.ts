/**
 * Hermetic mutual-TLS check for `--broker-tls`: a node:tls server that only
 * accepts client certificates signed by its CA. The CLI's MQTT path
 * (`sendMqttMessage`) and Kafka path (`@platformatic/kafka`'s Connection over
 * the guarded socketFactory with the `tls` options from `kafkaAuthOptions`)
 * are authorised with the certificate and refused without it, and the `ca`
 * file is what makes the server's private CA trusted.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server, type TLSSocket } from 'node:tls';
import type { ArazzoMessageTarget } from '@shared/arazzo/sources';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseBrokerTls } from '../../../commands/brokerAuthFlags';
import { sendMqttMessage } from '../arazzo-mqtt';
import { kafkaAuthOptions } from '../broker-auth';
import { type BrokerPolicy, guardedBrokerSocketFactory } from '../broker-guard';

const hasOpenssl = (() => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const KEY_PASS = 'mtls-test-pass';

function openssl(dir: string, args: string[]): void {
  execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
}

/** A private CA, a server cert for 127.0.0.1 and an encrypted client cert, all CA-signed. */
function makePki(dir: string): void {
  writeFileSync(join(dir, 'server.ext'), 'subjectAltName=IP:127.0.0.1\n');
  writeFileSync(join(dir, 'client.ext'), 'extendedKeyUsage=clientAuth\n');
  openssl(dir, [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-keyout',
    'ca.key',
    '-out',
    'ca.crt',
    '-subj',
    '/CN=Restura Test CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  ]);
  openssl(dir, [
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    'server.key',
    '-out',
    'server.csr',
    '-subj',
    '/CN=127.0.0.1',
  ]);
  openssl(dir, [
    'x509',
    '-req',
    '-in',
    'server.csr',
    '-CA',
    'ca.crt',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '1',
    '-out',
    'server.crt',
    '-extfile',
    'server.ext',
  ]);
  openssl(dir, [
    'genpkey',
    '-algorithm',
    'RSA',
    '-pkeyopt',
    'rsa_keygen_bits:2048',
    '-aes-256-cbc',
    '-pass',
    `pass:${KEY_PASS}`,
    '-out',
    'client.key',
  ]);
  openssl(dir, [
    'req',
    '-new',
    '-key',
    'client.key',
    '-passin',
    `pass:${KEY_PASS}`,
    '-out',
    'client.csr',
    '-subj',
    '/CN=restura-client',
  ]);
  openssl(dir, [
    'x509',
    '-req',
    '-in',
    'client.csr',
    '-CA',
    'ca.crt',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '1',
    '-out',
    'client.crt',
    '-extfile',
    'client.ext',
  ]);
}

interface Seen {
  authorized: string[];
  refused: number;
}

describe.skipIf(!hasOpenssl)('--broker-tls mutual TLS', () => {
  let dir = '';
  let server: Server;
  let port = 0;
  const seen: Seen = { authorized: [], refused: 0 };
  const env = { ARAZZO_MTLS_KEY_PASS: KEY_PASS };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'restura-broker-mtls-'));
    makePki(dir);
    server = createServer(
      {
        key: readFileSync(join(dir, 'server.key')),
        cert: readFileSync(join(dir, 'server.crt')),
        ca: readFileSync(join(dir, 'ca.crt')),
        requestCert: true,
        rejectUnauthorized: true,
      },
      (socket: TLSSocket) => {
        const peer = socket.getPeerCertificate();
        if (socket.authorized) seen.authorized.push(String(peer.subject?.CN));
        // Not a real broker: hang up once the handshake is proven.
        socket.destroy();
      }
    );
    server.on('tlsClientError', () => {
      seen.refused += 1;
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  }, 60_000);

  afterAll(
    () => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  );

  const policy = (files: string): BrokerPolicy => ({
    allowLocalhost: true,
    tls: parseBrokerTls([`events=${files}`]),
  });
  const withCert = () =>
    `ca=${join(dir, 'ca.crt')},cert=${join(dir, 'client.crt')},key=${join(dir, 'client.key')},passphrase-env=ARAZZO_MTLS_KEY_PASS`;
  const target = (scheme: string): ArazzoMessageTarget => ({
    kind: 'message',
    source: 'events',
    action: 'send',
    protocol: scheme.startsWith('mqtt') ? 'mqtt' : 'kafka',
    serverUrl: `${scheme}://127.0.0.1:${port}`,
    address: 'orders',
    requiresAuth: false,
  });

  async function mqttAttempt(files: string): Promise<Seen> {
    const before = { authorized: seen.authorized.length, refused: seen.refused };
    const previous = process.env.ARAZZO_MTLS_KEY_PASS;
    process.env.ARAZZO_MTLS_KEY_PASS = KEY_PASS;
    try {
      // The server hangs up after the handshake, so the send itself fails.
      await expect(
        sendMqttMessage(target('mqtts'), { headers: {}, payload: 'x' }, policy(files))
      ).rejects.toThrow();
    } finally {
      if (previous === undefined) delete process.env.ARAZZO_MTLS_KEY_PASS;
      else process.env.ARAZZO_MTLS_KEY_PASS = previous;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    return {
      authorized: seen.authorized.slice(before.authorized),
      refused: seen.refused - before.refused,
    };
  }

  it('MQTT: the client certificate is presented and authorised', async () => {
    expect(await mqttAttempt(withCert())).toEqual({ authorized: ['restura-client'], refused: 0 });
  });

  it('MQTT: without a client certificate the server refuses the handshake', async () => {
    const result = await mqttAttempt(`ca=${join(dir, 'ca.crt')}`);
    expect(result.authorized).toEqual([]);
    expect(result.refused).toBe(1);
  });

  async function kafkaConnect(files: string): Promise<void> {
    const kafka = await import('@platformatic/kafka');
    const t = target('kafkas');
    const p = policy(files);
    const options = await kafkaAuthOptions(t, new URL(t.serverUrl), p, { env });
    const connection = new kafka.Connection('restura-mtls-test', {
      ...options,
      connectTimeout: 5_000,
      socketFactory: guardedBrokerSocketFactory(p),
    });
    // With TLS 1.3 the server's refusal arrives after the client handshake completes.
    connection.on('error', () => {});
    try {
      await connection.connect('127.0.0.1', port);
      // Give the server a moment to record the handshake before the close.
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      await connection.close().catch(() => {});
    }
  }

  it('Kafka: the guarded socket with the tls options presents the certificate', async () => {
    const before = seen.authorized.length;
    await kafkaConnect(withCert());
    expect(seen.authorized.slice(before)).toEqual(['restura-client']);
  });

  it('Kafka: without a client certificate the server refuses the handshake', async () => {
    const before = { authorized: seen.authorized.length, refused: seen.refused };
    await kafkaConnect(`ca=${join(dir, 'ca.crt')}`).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.authorized.length).toBe(before.authorized);
    expect(seen.refused).toBe(before.refused + 1);
  });

  it('Kafka: without the ca file the private CA is not trusted', async () => {
    await expect(
      kafkaConnect(
        `cert=${join(dir, 'client.crt')},key=${join(dir, 'client.key')},passphrase-env=ARAZZO_MTLS_KEY_PASS`
      )
    ).rejects.toThrow();
  });
});
