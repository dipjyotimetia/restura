/**
 * #1100 — `restura run --fail-on-schema-drift`: each gRPC request's saved
 * schema snapshot is compared with what the server reflects now (Connect
 * reflection over h2c here), and a breaking change (or any, with `any`) fails
 * the request with the classified changes.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Http2Server, type ServerHttp2Stream } from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type FileRegistry, toBinary } from '@bufbuild/protobuf';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import { internalToOC } from '@shared/opencollection/from-internal';
import { serializeOpenCollectionYAML } from '@shared/opencollection/serializer';
import { registryFromSnapshot } from '@shared/protocol/grpc-schema-drift';
import type { Collection, GrpcRequest, GrpcSchemaSnapshot } from '@shared/types';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runExitCode } from '../../commands/run';
import { redactRunResult } from '../../reporters/redact';
import type { Reporter, RequestRunResult } from '../../reporters/types';
import type { LoadedRequest } from '../collectionLoader';
import { executeGrpc } from '../executors/grpc';
import type { GrpcDriftCache } from '../executors/grpc-drift';
import type { ExecuteOptions } from '../executors/types';
import { runCollection } from '../runner';

const SAVED = `syntax = "proto3";
package shop.v1;
message GetReq { string id = 1; }
message GetRes { string name = 1; int32 qty = 2; }
service Shop { rpc Get (GetReq) returns (GetRes); }
`;
/** `qty` removed: FIELD_NO_DELETE, breaking. */
const BREAKING = SAVED.replace(' int32 qty = 2;', '');
/** A new field: FIELD_ADDED, non-breaking. */
const ADDITIVE = SAVED.replace(' int32 qty = 2;', ' int32 qty = 2; string note = 3;');

function descriptorsOf(text: string): string[] {
  const reg = registryFromSnapshot({ kind: 'proto', fileName: 's.proto', text }) as FileRegistry;
  return [...reg.files].map((f) =>
    Buffer.from(toBinary(FileDescriptorProtoSchema, f.proto)).toString('base64')
  );
}

function envelope(json: unknown, flags = 0): Buffer {
  const payload = Buffer.from(JSON.stringify(json));
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

/** What the fake server reflects now; `null` = no reflection service (404). */
let serving: string | null = SAVED;
let reflections = 0;
const seenAuth: string[] = [];
const seenWsse: string[] = [];
let server: Http2Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer();
  server.on('stream', (stream: ServerHttp2Stream, headers) => {
    const path = String(headers[':path']);
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      if (path.endsWith('/ServerReflectionInfo')) {
        seenWsse.push(String(headers['x-wsse'] ?? ''));
        if (serving === null || !path.includes('.v1.')) {
          stream.respond({ ':status': 404 });
          stream.end();
          return;
        }
        reflections += 1;
        seenAuth.push(String(headers.authorization ?? ''));
        stream.respond({ ':status': 200, 'content-type': 'application/connect+json' });
        stream.end(
          Buffer.concat([
            envelope({ fileDescriptorResponse: { fileDescriptorProto: descriptorsOf(serving) } }),
            envelope({}, 0x02),
          ])
        );
        return;
      }
      // The call itself (Connect unary JSON).
      stream.respond({ ':status': 200, 'content-type': 'application/json' });
      stream.end(JSON.stringify({ name: 'kettle', qty: 1 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  serving = SAVED;
  reflections = 0;
  seenAuth.length = 0;
  seenWsse.length = 0;
});

/** A reflected snapshot, as the app saves one (an uploaded schema is not checked). */
const saved: GrpcSchemaSnapshot = { kind: 'descriptors', descriptors: descriptorsOf(SAVED) };

function grpcRequest(extra: Partial<GrpcRequest> = {}): GrpcRequest {
  return {
    id: 'get',
    name: 'Get',
    type: 'grpc',
    methodType: 'unary',
    url: baseUrl,
    service: 'shop.v1.Shop',
    method: 'Get',
    metadata: [],
    message: '{"id":"1"}',
    auth: { type: 'bearer', bearer: { token: 'tkn' } },
    schema: saved,
    ...extra,
  };
}

const item = (extra: Partial<GrpcRequest> = {}): LoadedRequest => ({
  relativePath: 'get.grpc',
  folderPath: [],
  type: 'grpc',
  request: grpcRequest(extra),
});

// The unary call itself goes over the HTTP/1.1 fetcher, which an h2-only
// server can't answer; the drift check is what these tests are about.
const opts = (extra: Partial<ExecuteOptions> = {}): ExecuteOptions => ({
  vars: {},
  timeoutMs: 5000,
  allowLocalhost: true,
  schemaDrift: 'breaking',
  ...extra,
});

describe('gRPC schema drift check (#1100)', () => {
  it('passes when the reflected schema matches, reflecting with the request auth', async () => {
    const outcome = await executeGrpc(item(), opts());
    expect(outcome.schemaDrift).toEqual({
      status: 'pass',
      breaking: 0,
      nonBreaking: 0,
      changes: [],
    });
    expect(seenAuth).toEqual(['Bearer tkn']);
  });

  it('fails on a breaking change and lists it', async () => {
    serving = BREAKING;
    const outcome = await executeGrpc(item(), opts());
    expect(outcome.schemaDrift?.status).toBe('fail');
    expect(outcome.schemaDrift?.breaking).toBe(1);
    expect(outcome.schemaDrift?.changes[0]).toMatchObject({
      rule: 'FIELD_NO_DELETE',
      path: 'shop.v1.GetRes.qty',
    });
  });

  it('a non-breaking change passes by default and fails with `any`', async () => {
    serving = ADDITIVE;
    const lenient = await executeGrpc(item(), opts());
    expect(lenient.schemaDrift).toMatchObject({ status: 'pass', nonBreaking: 1 });
    const strict = await executeGrpc(item(), opts({ schemaDrift: 'any' }));
    expect(strict.schemaDrift).toMatchObject({ status: 'fail', nonBreaking: 1 });
  });

  it('errors (not passes) when the server has no reflection', async () => {
    serving = null;
    const outcome = await executeGrpc(item(), opts());
    expect(outcome.schemaDrift?.status).toBe('error');
    expect(outcome.schemaDrift?.reason).toMatch(/Could not reflect shop\.v1\.Shop/);
  });

  it('skips a request with no saved snapshot, and runs nothing without the flag', async () => {
    expect((await executeGrpc(item({ schema: undefined }), opts())).schemaDrift).toBeUndefined();
    expect(
      (await executeGrpc(item(), opts({ schemaDrift: undefined }))).schemaDrift
    ).toBeUndefined();
    expect(reflections).toBe(0);
  });

  it('reflects through --proxy, and errors (not passes) when the proxy is down', async () => {
    const outcome = await executeGrpc(item(), opts({ proxy: 'http://127.0.0.1:1' }));
    expect(outcome.schemaDrift?.status).toBe('error');
    expect(outcome.schemaDrift?.reason).toMatch(/Could not reflect/);
    expect(reflections).toBe(0);
  });

  it('signs reflection with AWS SigV4 like the call (#1098)', async () => {
    const outcome = await executeGrpc(
      item({
        auth: {
          type: 'aws-signature',
          awsSignature: { accessKey: 'AK', secretKey: 'SK', region: 'us-west-2', service: 'svc' },
        },
      }),
      opts()
    );
    expect(outcome.schemaDrift?.status).toBe('pass');
    expect(seenAuth[0]).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-west-2\/svc\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=/
    );
  });

  it('mints a fresh WSSE token for each reflection round trip', async () => {
    serving = null; // v1, then the v1alpha retry: two round trips
    await executeGrpc(
      item({ auth: { type: 'wsse', wsse: { username: 'u', password: 'p' } } }),
      opts()
    );
    expect(seenWsse).toHaveLength(2);
    expect(seenWsse[0]).toMatch(/UsernameToken Username="u"/);
    expect(seenWsse[1]).toMatch(/UsernameToken Username="u"/);
    expect(seenWsse[0]).not.toBe(seenWsse[1]);
  });

  it('does not check an uploaded schema or a snapshot of another service, as the app', async () => {
    serving = BREAKING;
    const uploaded = await executeGrpc(
      item({ schema: { kind: 'proto', fileName: 'shop.proto', text: SAVED } }),
      opts()
    );
    expect(uploaded.schemaDrift).toBeUndefined();
    const other = await executeGrpc(
      item({
        schema: {
          kind: 'descriptors',
          descriptors: descriptorsOf(SAVED.replace('service Shop', 'service Till')),
        },
      }),
      opts()
    );
    expect(other.schemaDrift).toBeUndefined();
    expect(reflections).toBe(0);
  });

  it('reflects once per request per run (the cache is shared by iterations)', async () => {
    const grpcDriftCache: GrpcDriftCache = new Map();
    await executeGrpc(item(), opts({ grpcDriftCache }));
    await executeGrpc(item(), opts({ grpcDriftCache }));
    expect(reflections).toBe(1);
  });
});

class Recorder implements Reporter {
  results: RequestRunResult[] = [];
  onRequestComplete(r: RequestRunResult) {
    this.results.push(r);
  }
  onEnd() {}
}

describe('restura run --fail-on-schema-drift (#1100)', () => {
  let tmp: string;
  beforeAll(async () => {
    tmp = await mkdtemp(join(tmpdir(), 'restura-drift-'));
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
  });

  async function run(failOnSchemaDrift?: 'breaking' | 'any') {
    const collection = {
      id: 'c',
      name: 'Drift',
      items: [{ id: 'get', name: 'Get', type: 'request', request: grpcRequest() }],
    } as unknown as Collection;
    const file = join(tmp, 'collection.yml');
    await writeFile(file, serializeOpenCollectionYAML(internalToOC(collection)), 'utf-8');
    const reporter = new Recorder();
    const result = await runCollection(
      file,
      {
        envVars: {},
        bail: false,
        timeoutMs: 5000,
        allowLocalhost: true,
        ...(failOnSchemaDrift ? { failOnSchemaDrift } : {}),
      },
      reporter
    );
    return { result, reporter };
  }

  it('adds a failed "Schema drift" assertion and the check to the JSON report', async () => {
    serving = BREAKING;
    const { result } = await run('breaking');
    const [r] = result.requests;
    expect(r?.passed).toBe(false);
    const assertion = r?.assertions?.find((a) => a.name === 'Schema drift');
    expect(assertion?.passed).toBe(false);
    expect(assertion?.error).toMatch(/1 breaking and 0 non-breaking/);
    expect(assertion?.error).toMatch(/FIELD_NO_DELETE shop\.v1\.GetRes\.qty/);
    expect(runExitCode(result, {})).toBe(1);
    const reported = redactRunResult(result).requests[0];
    expect(reported?.schemaDrift).toMatchObject({ status: 'fail', breaking: 1 });
  });

  it('without the flag, drift is not checked', async () => {
    serving = BREAKING;
    const { result } = await run();
    expect(result.requests[0]?.schemaDrift).toBeUndefined();
    expect(reflections).toBe(0);
  });
});
