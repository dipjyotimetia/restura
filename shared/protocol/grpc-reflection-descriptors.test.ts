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
  seen: Record<string, string>[] = [],
  sent: FetcherRequest[] = []
): Fetcher {
  return async (req: FetcherRequest) => {
    sent.push(req);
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

  const one = (r: Record<string, string>, files: unknown) =>
    r.fileContainingSymbol ? { fileDescriptorResponse: { fileDescriptorProto: files } } : {};

  it('sends the metadata, timeout and a fresh WSSE token on every round trip', async () => {
    const sent: FetcherRequest[] = [];
    const fetcher = reflectionFetcher(
      (r) =>
        r.fileContainingSymbol
          ? { fileDescriptorResponse: { fileDescriptorProto: [file('svc.proto', ['dep.proto'])] } }
          : { fileDescriptorResponse: { fileDescriptorProto: [file('dep.proto')] } },
      [],
      sent
    );
    const result = await reflectServiceDescriptors(
      {
        url: URL_,
        symbol: 'pkg.Svc',
        metadata: { 'x-team': 'a' },
        timeout: 1234,
        wsse: { username: 'u', password: 'p' },
      },
      fetcher,
      OPTS
    );
    expect(result.ok).toBe(true);
    expect(sent).toHaveLength(2);
    const header = (r: FetcherRequest, k: string) => new Headers(r.headers).get(k);
    for (const r of sent) {
      expect(header(r, 'x-team')).toBe('a');
      expect(header(r, 'connect-timeout-ms')).toBe('1234');
      expect(header(r, 'x-wsse')).toMatch(/Username="u"/);
    }
    expect(header(sent[0]!, 'x-wsse')).not.toBe(header(sent[1]!, 'x-wsse'));
  });

  it('names a nameless file and keeps the first of two files with the same name', async () => {
    const fetcher = reflectionFetcher((r) =>
      one(r, [file(''), file('a.proto'), file('a.proto', ['x.proto'])])
    );
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result).toEqual({ ok: true, descriptors: [file(''), file('a.proto')] });
  });

  it.each([
    ['an empty list', []],
    ['a non-list', 'nope'],
  ])('reports no descriptors for %s', async (_l, files) => {
    const fetcher = reflectionFetcher((r) => one(r, files));
    expect(
      await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS)
    ).toEqual({ ok: false, error: 'Reflection returned no file descriptors for pkg.Svc' });
  });

  it('reports an undecodable descriptor', async () => {
    const fetcher = reflectionFetcher((r) => one(r, [btoa('\xff\xff\xff')]));
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/^Reflection returned an undecodable file descriptor/),
    });
  });

  it('reports an errorResponse with no message', async () => {
    const fetcher = reflectionFetcher(() => ({ errorResponse: { errorCode: 5 } }));
    expect(
      await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS)
    ).toEqual({ ok: false, error: 'Reflection could not find pkg.Svc: reflection error' });
  });

  it('looks up no imports once the caller has cancelled', async () => {
    const seen: Record<string, string>[] = [];
    const sent: FetcherRequest[] = [];
    const fetcher = reflectionFetcher(
      (r) => one(r, [file('svc.proto', ['dep.proto'])]),
      seen,
      sent
    );
    const controller = new AbortController();
    controller.abort();
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, {
      ...OPTS,
      signal: controller.signal,
    });
    // An already-cancelled caller sends nothing at all (not even the symbol query).
    expect(result).toEqual({ ok: false, error: 'Reflection cancelled' });
    expect(seen).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('stops looking up imports when the caller cancels mid-closure', async () => {
    const seen: Record<string, string>[] = [];
    const controller = new AbortController();
    const fetcher = reflectionFetcher((r) => {
      controller.abort();
      return one(r, [file('svc.proto', ['dep.proto'])]);
    }, seen);
    await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, {
      ...OPTS,
      signal: controller.signal,
    });
    expect(seen).toEqual([{ fileContainingSymbol: 'pkg.Svc' }]);
  });

  it('asks for a shared import once, even when the server lacks it', async () => {
    const seen: Record<string, string>[] = [];
    const fetcher = reflectionFetcher(
      (r) =>
        r.fileContainingSymbol
          ? {
              fileDescriptorResponse: {
                fileDescriptorProto: [
                  file('a.proto', ['gone.proto']),
                  file('b.proto', ['gone.proto']),
                ],
              },
            }
          : { errorResponse: { errorCode: 5 } },
      seen
    );
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result.ok).toBe(true);
    expect(seen.filter((r) => r.fileByFilename === 'gone.proto')).toHaveLength(1);
  });

  it('signs each round trip over its own method URL', async () => {
    const sent: FetcherRequest[] = [];
    const signed: string[] = [];
    const fetcher = reflectionFetcher((r) => one(r, [file('svc.proto')]), [], sent);
    await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, {
      ...OPTS,
      signRequest: async (methodUrl) => {
        signed.push(methodUrl);
        return { authorization: 'AWS4-HMAC-SHA256 test' };
      },
    });
    expect(signed).toEqual([`${URL_}/grpc.reflection.v1.ServerReflection/ServerReflectionInfo`]);
    expect(new Headers(sent[0]?.headers).get('authorization')).toBe('AWS4-HMAC-SHA256 test');
  });

  it('skips an import that an earlier reply already carried', async () => {
    const seen: Record<string, string>[] = [];
    const fetcher = reflectionFetcher(
      (r) =>
        r.fileContainingSymbol
          ? {
              fileDescriptorResponse: {
                fileDescriptorProto: [file('a.proto', ['b.proto', 'c.proto'])],
              },
            }
          : { fileDescriptorResponse: { fileDescriptorProto: [file('b.proto'), file('c.proto')] } },
      seen
    );
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result.ok && result.descriptors).toHaveLength(3);
    expect(seen).toEqual([{ fileContainingSymbol: 'pkg.Svc' }, { fileByFilename: 'b.proto' }]);
  });

  it('stops after 500 import lookups, so a server cannot loop it forever', async () => {
    let n = 0;
    const fetcher = reflectionFetcher((r) => {
      n += 1;
      const name = r.fileContainingSymbol ? 'f0.proto' : r.fileByFilename;
      const next = `f${Number(name?.slice(1, -6)) + 1}.proto`;
      return { fileDescriptorResponse: { fileDescriptorProto: [file(name as string, [next])] } };
    });
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result.ok).toBe(true);
    expect(n).toBe(501);
  });

  it.each([
    ['a Headers object', new Headers()],
    ['a plain header record', { 'x-other': 'a' }],
  ])('refuses a reply with no content type (%s)', async (_l, headers) => {
    const fetcher: Fetcher = async () => ({
      status: 200,
      statusText: 'OK',
      headers: headers as Record<string, string>,
      text: async () => '',
      contentLengthHeader: null,
      body: null,
    });
    const result = await reflectServiceDescriptors({ url: URL_, symbol: 'pkg.Svc' }, fetcher, OPTS);
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/content-type "none"/),
    });
  });
});
