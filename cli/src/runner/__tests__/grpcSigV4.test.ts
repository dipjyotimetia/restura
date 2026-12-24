/**
 * #1098 — `restura run` signs gRPC calls with AWS SigV4 (unsigned payload,
 * over the method URL) on every wire it speaks, as the desktop app does; the
 * server here checks each signature with @smithy/signature-v4.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Sha256 } from '@aws-crypto/sha256-js';
import type { GrpcRequest } from '@shared/types';
import { HttpRequest } from '@smithy/protocol-http';
import { SignatureV4 } from '@smithy/signature-v4';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../collectionLoader';
import { executeGrpc } from '../executors/grpc';
import type { ExecuteOptions } from '../executors/types';

const AWS = {
  accessKey: 'AKIDEXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  region: 'us-west-2',
  service: 'vpc-lattice-svcs',
};

let server: Server;
let baseUrl: string;
const seen: IncomingMessage[] = [];

function connectEnvelope(json: unknown, flags = 0): Buffer {
  const payload = Buffer.from(JSON.stringify(json));
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(req);
    req.resume();
    req.on('end', () => {
      if (String(req.headers['content-type']).startsWith('application/connect+json')) {
        res.setHeader('content-type', 'application/connect+json');
        res.end(Buffer.concat([connectEnvelope({ n: 1 }), connectEnvelope({}, 0x02)]));
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rpc`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(() => {
  seen.length = 0;
});

async function verify(req: IncomingMessage): Promise<void> {
  const amzDate = String(req.headers['x-amz-date']);
  const signingDate = new Date(
    `${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`
  );
  const host = String(req.headers.host);
  const [hostname, port] = host.split(':');
  const signed = await new SignatureV4({
    credentials: { accessKeyId: AWS.accessKey, secretAccessKey: AWS.secretKey },
    region: AWS.region,
    service: AWS.service,
    sha256: Sha256,
  }).sign(
    new HttpRequest({
      method: 'POST',
      protocol: 'http:',
      hostname: hostname as string,
      port: Number(port),
      path: String(req.url),
      headers: { host, 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
    }),
    { signingDate }
  );
  expect(req.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
  expect(req.headers.authorization).toBe(signed.headers.authorization);
}

const opts: ExecuteOptions = {
  vars: { secret: AWS.secretKey },
  timeoutMs: 5000,
  allowLocalhost: true,
};

function item(extra: Partial<GrpcRequest> = {}): LoadedRequest {
  const request: GrpcRequest = {
    id: 's',
    name: 'Signed',
    type: 'grpc',
    methodType: 'unary',
    url: baseUrl,
    service: 'lattice.v1.Edge',
    method: 'Echo',
    metadata: [],
    message: '{}',
    // The secret comes from a variable, as a collection would keep it.
    auth: { type: 'aws-signature', awsSignature: { ...AWS, secretKey: '{{secret}}' } },
    ...extra,
  };
  return { relativePath: 's.grpc', folderPath: [], type: 'grpc', request };
}

describe('CLI gRPC AWS SigV4 (#1098)', () => {
  it('signs a Connect unary call over the method path, behind the URL prefix', async () => {
    const outcome = await executeGrpc(item(), opts);
    expect(outcome.passed).toBe(true);
    expect(seen.map((r) => r.url)).toEqual(['/rpc/lattice.v1.Edge/Echo']);
    await verify(seen[0] as IncomingMessage);
  });

  it('signs a Connect server stream', async () => {
    const outcome = await executeGrpc(item({ methodType: 'server-streaming' }), opts);
    expect(outcome.passed).toBe(true);
    await verify(seen[0] as IncomingMessage);
  });

  it('sends the session token of temporary credentials from a variable', async () => {
    const auth = {
      type: 'aws-signature' as const,
      awsSignature: { ...AWS, sessionToken: '{{token}}' },
    };
    const outcome = await executeGrpc(item({ auth }), { ...opts, vars: { token: 'SESSION' } });
    expect(outcome.passed).toBe(true);
    expect(seen[0]?.headers['x-amz-security-token']).toBe('SESSION');
    expect(seen[0]?.headers.authorization).toContain('x-amz-security-token');
  });

  it('refuses, without sending, when a credential field is missing', async () => {
    const outcome = await executeGrpc(
      item({ auth: { type: 'aws-signature', awsSignature: { ...AWS, region: '' } } }),
      opts
    );
    expect(outcome.passed).toBe(false);
    expect(outcome.errorMessage).toMatch(/requires accessKey, secretKey, region, and service/);
    expect(seen).toEqual([]);
  });
});
