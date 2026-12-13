import { create, toBinary } from '@bufbuild/protobuf';
import { FileDescriptorProtoSchema } from '@bufbuild/protobuf/wkt';
import { describe, expect, it } from 'vitest';
import { reflectServiceDescriptors } from './grpc-reflection-descriptors';
import type { Fetcher, FetcherRequest } from './types';

function file(name: string, dependency: string[] = []): string {
  const bytes = toBinary(
    FileDescriptorProtoSchema,
    create(FileDescriptorProtoSchema, { name, dependency })
  );
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function envelope(json: unknown, flags = 0): Uint8Array {
  const payload = new TextEncoder().encode(JSON.stringify(json));
  const out = new Uint8Array(5 + payload.length);
  out[0] = flags;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

/** A reflection server answering from `files` (by symbol or filename). */
function reflectionFetcher(
  answer: (request: Record<string, string>) => unknown,
  seen: Record<string, string>[] = []
): Fetcher {
  return async (req: FetcherRequest) => {
    const body = req.body as Uint8Array;
    const request = JSON.parse(new TextDecoder().decode(body.subarray(5))) as Record<
      string,
      string
    >;
    seen.push(request);
    const bytes = new Uint8Array([...envelope(answer(request)), ...envelope({}, 0x02)]);
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/connect+json' },
      text: async () => '',
      contentLengthHeader: null,
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(bytes);
          c.close();
        },
      }),
    };
  };
}

const OPTS = { allowLocalhost: false };
const URL_ = 'https://api.example.com';

describe('reflectServiceDescriptors (#1100)', () => {
  it('closes the import graph with fileByFilename, skipping a dependency the server lacks', async () => {
    const seen: Record<string, string>[] = [];
    const fetcher = reflectionFetcher((r) => {
      if (r.fileContainingSymbol)
        return {
          fileDescriptorResponse: {
            fileDescriptorProto: [file('svc.proto', ['types.proto', 'missing.proto'])],
          },
        };
      if (r.fileByFilename === 'types.proto')
        return {
          fileDescriptorResponse: { fileDescriptorProto: [file('types.proto', ['svc.proto'])] },
        };
      return { errorResponse: { errorCode: 5, errorMessage: 'not found' } };
    }, seen);
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result).toEqual({
      ok: true,
      descriptors: [
        file('svc.proto', ['types.proto', 'missing.proto']),
        file('types.proto', ['svc.proto']),
      ],
    });
    expect(seen).toEqual([
      { fileContainingSymbol: 'pkg.Svc' },
      { fileByFilename: 'types.proto' },
      { fileByFilename: 'missing.proto' },
    ]);
  });

  it('reports an errorResponse for the symbol', async () => {
    const fetcher = reflectionFetcher(() => ({
      errorResponse: { errorCode: 5, errorMessage: 'no such symbol' },
    }));
    const result = await reflectServiceDescriptors(
      { url: URL_, symbol: 'pkg.Nope' },
      fetcher,
      OPTS
    );
    expect(result).toEqual({
      ok: false,
      error: 'Reflection could not find pkg.Nope: no such symbol',
    });
  });

  it('refuses an SSRF-blocked URL before any request', async () => {
    const seen: Record<string, string>[] = [];
    const result = await reflectServiceDescriptors(
      { url: 'http://169.254.169.254', symbol: 'pkg.Svc' },
      reflectionFetcher(() => ({}), seen),
      OPTS
    );
    expect(result.ok).toBe(false);
    expect(seen).toEqual([]);
  });
});
