// @vitest-environment node
import { createServer, type Http2Server } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { Sha256 } from '@aws-crypto/sha256-js';
import { create, type DescService } from '@bufbuild/protobuf';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { registryFromProtoText } from '@shared/protocol/grpc-registry';
import { HttpRequest } from '@smithy/protocol-http';
import { SignatureV4 } from '@smithy/signature-v4';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../security/secret-handle-store', () => ({
  // A handle `{ kind: 'handle', id: 'gone' }` is unavailable on this device.
  unwrapSecretValueMain: (v: unknown) => (typeof v === 'string' ? v : undefined),
}));

import { executeConnectUnary, runConnectStream } from '../handlers/grpc-connect';
import { grpcSigV4Interceptors } from '../handlers/grpc-sigv4-interceptor';
import {
  buildNodeTransportBase,
  resetProtocolFallbackStateForTests,
} from '../handlers/grpc-transport';

/**
 * #1098 — desktop gRPC calls with AWS SigV4 auth are signed in main, per
 * transport attempt, with an unsigned payload, on every call kind. The server
 * here verifies each signature with @smithy/signature-v4.
 */

const PROTO = `syntax = "proto3";
package lattice.v1;
message Ping { string note = 1; }
service Edge {
  rpc Echo(Ping) returns (Ping);
  rpc Collect(stream Ping) returns (Ping);
}`;
const registry = registryFromProtoText(PROTO);
const EDGE = registry.getService('lattice.v1.Edge') as DescService;
const PING = registry.getMessage('lattice.v1.Ping')!;

const AWS = {
  accessKey: 'AKIDEXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'us-west-2',
  service: 'vpc-lattice-svcs',
};
const auth = (secretKey: unknown = AWS.secretKey) =>
  ({ type: 'aws-signature', awsSignature: { ...AWS, secretKey } }) as never;

interface Seen {
  path: string;
  authority: string;
  headers: Record<string, string>;
}
const seen: Seen[] = [];
let server: Http2Server;
let port: number;

beforeAll(async () => {
  const handler = connectNodeAdapter({
    routes(router) {
      router.service(EDGE, {
        echo: (req: { note: string }) => create(PING, { note: `echo ${req.note}` }),
        async collect(reqs: AsyncIterable<{ note: string }>) {
          const notes: string[] = [];
          for await (const r of reqs) notes.push(r.note);
          return create(PING, { note: notes.join(',') });
        },
      } as never);
    },
  });
  server = createServer((req, res) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!k.startsWith(':') && typeof v === 'string') headers[k] = v;
    }
    seen.push({ path: String(req.url), authority: String(req.headers[':authority']), headers });
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  seen.length = 0;
  resetProtocolFallbackStateForTests();
});

/** The signature @smithy/signature-v4 computes for what the server received. */
async function expectedAuthorization(s: Seen, protocol = 'http:'): Promise<string | undefined> {
  const amzDate = s.headers['x-amz-date'] ?? '';
  const signingDate = new Date(
    `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`
  );
  const signer = new SignatureV4({
    credentials: { accessKeyId: AWS.accessKey, secretAccessKey: AWS.secretKey },
    region: AWS.region,
    service: AWS.service,
    sha256: Sha256,
  });
  const [hostname, hostPort] = s.authority.split(':');
  const signed = await signer.sign(
    new HttpRequest({
      method: 'POST',
      protocol,
      hostname: hostname as string,
      ...(hostPort ? { port: Number(hostPort) } : {}),
      path: s.path,
      headers: { host: s.authority, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
    }),
    { signingDate }
  );
  return signed.headers.authorization;
}

function args(wireProtocol?: 'grpc' | 'connect') {
  return {
    url: `http://127.0.0.1:${port}`,
    dial: { ip: '127.0.0.1', port, family: 4 as const },
    service: 'lattice.v1.Edge',
    method: 'Echo',
    protoContent: PROTO,
    message: { note: 'hi' },
    metadata: {} as Record<string, string>,
    timeoutMs: 5000,
    interceptors: grpcSigV4Interceptors(auth()),
    ...(wireProtocol ? { wireProtocol } : {}),
  };
}

describe('desktop gRPC AWS SigV4 (#1098)', () => {
  it.each([
    ['native gRPC', 'grpc'],
    ['Connect', 'connect'],
  ] as const)('signs a unary call over %s with an unsigned payload', async (_label, wire) => {
    const r = await executeConnectUnary(args(wire));
    expect(r.status).toBe(0);
    expect(seen).toHaveLength(1);
    const call = seen[0] as Seen;
    expect(call.path).toBe('/lattice.v1.Edge/Echo');
    expect(call.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
    expect(call.headers.authorization).toBe(await expectedAuthorization(call));
  });

  it('sends the session token of temporary credentials, resolved in main', async () => {
    const withToken = (sessionToken: unknown) =>
      grpcSigV4Interceptors({
        type: 'aws-signature',
        awsSignature: { ...AWS, sessionToken },
      } as never);
    const r = await executeConnectUnary({ ...args('grpc'), interceptors: withToken('SESSION') });
    expect(r.status).toBe(0);
    expect(seen[0]?.headers['x-amz-security-token']).toBe('SESSION');
    expect(seen[0]?.headers.authorization).toContain('x-amz-security-token');

    const gone = await executeConnectUnary({
      ...args('grpc'),
      interceptors: withToken({ kind: 'handle', id: 'gone' }),
    });
    expect(gone.error).toMatch(/unavailable on this device/);
    expect(seen).toHaveLength(1);
  });

  it('signs a client stream before its body is known', async () => {
    const result = await new Promise<{ code: number; message?: unknown }>((resolve) => {
      let message: unknown;
      const controls = runConnectStream(
        { ...args('grpc'), method: 'Collect', message: undefined },
        {
          onHeaders: () => {},
          onTrailers: () => {},
          onMessage: (m: unknown) => {
            message = m;
          },
          onClose: (code: number) => resolve({ code, message }),
        } as never
      );
      controls.write({ note: 'a' });
      controls.write({ note: 'b' });
      controls.end();
    });
    expect(result).toEqual({ code: 0, message: { note: 'a,b' } });
    const call = seen[0] as Seen;
    expect(call.headers.authorization).toBe(await expectedAuthorization(call));
  });

  it('fails the call, unsigned and unsent, when the keychain secret is unavailable', async () => {
    const r = await executeConnectUnary({
      ...args('connect'),
      interceptors: grpcSigV4Interceptors(auth({ kind: 'handle', id: 'gone' })),
    });
    expect(r.status).not.toBe(0);
    expect(r.error ?? r.details ?? '').toMatch(/unavailable on this device/);
    expect(seen).toHaveLength(0);
  });

  it('fails the call, unsent, when AWS Signature has no settings', async () => {
    const r = await executeConnectUnary({
      ...args('connect'),
      interceptors: grpcSigV4Interceptors({ type: 'aws-signature' } as never),
    });
    expect(r.status).not.toBe(0);
    expect(r.error ?? r.details ?? '').toMatch(/awsSignature config missing/);
    expect(seen).toHaveLength(0);
  });

  // Node's HTTP/2 client sends `:authority` as host:port even on 443, which
  // URL.host drops; an HTTP/1.1 attempt states its Host, and that one is signed.
  it.each([
    ['2', 'svc.example.com:443'],
    ['1.1', 'svc.example.com'],
  ] as const)(
    'signs the host the wire carries on a default port: HTTP/%s',
    async (version, host) => {
      const url = 'https://svc.example.com:443/lattice.v1.Edge/Echo';
      const dial = { ip: '127.0.0.1', port: 443, family: 4 as const };
      const signing = grpcSigV4Interceptors(auth());
      const base = buildNodeTransportBase(url, dial, undefined, signing, undefined, version);
      const header = new Headers();
      let send = async (req: unknown) => req as never;
      for (const interceptor of [...(base.interceptors ?? [])].reverse()) {
        send = interceptor(send as never) as never;
      }
      await send({ url, header });
      expect(header.get('host')).toBe(version === '1.1' ? host : null);
      const authority = header.get('authorization');
      expect(
        await expectedAuthorization(
          {
            path: '/lattice.v1.Edge/Echo',
            authority: host,
            headers: Object.fromEntries(header),
          },
          'https:'
        )
      ).toBe(authority);
    }
  );

  it('adds nothing for other auth types', () => {
    expect(
      grpcSigV4Interceptors({ type: 'bearer', bearer: { token: 't' } } as never)
    ).toBeUndefined();
    expect(grpcSigV4Interceptors(undefined)).toBeUndefined();
  });
});
