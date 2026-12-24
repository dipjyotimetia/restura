import { descriptorsFromProtoFiles } from '@shared/protocol/grpc-registry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrpcRequest } from '@/types';
import { GrpcStatusCode } from '@/types';
import { GrpcClientError } from '../../grpcClient';
import { clearReflectionCache } from '../protoParser';
import { GrpcReflectionClient, reflectionCredentialsFor } from '../reflectionClient';

const platform = vi.hoisted(() => ({ electron: false }));
vi.mock('@/lib/shared/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/shared/platform')>()),
  isElectron: () => platform.electron,
}));

const GREETER = `syntax = "proto3";
package acme.v1;
message HelloRequest { string name = 1; }
message HelloReply { string text = 1; }
service Greeter { rpc Hello(HelloRequest) returns (HelloReply); }
`;
const [GREETER_B64] = descriptorsFromProtoFiles([
  { path: 'acme/v1/greeter.proto', content: GREETER },
]);

const mockFetch = vi.fn();
const reflect = vi.fn();

const jsonResponse = (body: unknown, init: { ok?: boolean; status?: number } = {}) => ({
  ok: init.ok ?? true,
  status: init.status ?? 200,
  statusText: 'STATUS',
  json: async () => body,
});

const listResp = (...names: string[]) => ({
  listServicesResponse: { service: names.map((name) => ({ name })) },
});
const fdResp = (...fd: string[]) => ({ fileDescriptorResponse: { fileDescriptorProto: fd } });

beforeEach(() => {
  platform.electron = false;
  mockFetch.mockReset();
  reflect.mockReset();
  clearReflectionCache();
  vi.stubGlobal('fetch', mockFetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'electron');
});

describe('reflectionCredentialsFor', () => {
  const base = {
    id: 'g',
    name: 'g',
    type: 'grpc',
    url: 'grpc://x',
    methodType: 'unary',
    metadata: [{ id: 'm', key: 'X-Tenant', value: '{{tenant}}', enabled: true }],
    message: '{not json',
    auth: { type: 'none' },
  } as unknown as GrpcRequest;

  it('resolves metadata variables and ignores an unfinished message body', () => {
    const creds = reflectionCredentialsFor(base, (t) => t.replace('{{tenant}}', 'acme'));
    expect(creds.metadata['x-tenant']).toBe('acme');
    expect(creds.auth).toBeUndefined();
  });
});

describe('discoverServices fallback policy', () => {
  it('falls back to v1alpha when v1 reports UNIMPLEMENTED via an errorResponse', async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          errorResponse: { errorCode: GrpcStatusCode.UNIMPLEMENTED, errorMessage: 'no v1' },
        })
      )
      .mockResolvedValueOnce(jsonResponse(listResp('acme.v1.Greeter')))
      .mockResolvedValueOnce(jsonResponse(fdResp(GREETER_B64!)));
    const result = await new GrpcReflectionClient('http://h/').discoverServices();
    expect(result.success).toBe(true);
    expect(result.services[0]?.fullName).toBe('acme.v1.Greeter');
    expect(result.serverUrl).toBe('http://h');
    const bodies = mockFetch.mock.calls.map((c) => JSON.parse(String(c[1].body)));
    expect(bodies).toHaveLength(3);
    // Follow-up symbol lookups stay on the version that answered.
    expect(JSON.stringify(bodies[2].request)).toContain('fileContainingSymbol');
  });

  it('falls back when the v1 failure is a NOT_FOUND status code', async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({ errorResponse: { errorCode: GrpcStatusCode.NOT_FOUND, errorMessage: 'x' } })
      )
      .mockResolvedValueOnce(jsonResponse(listResp()));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.success).toBe(true);
    expect(result.services).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('falls back when only the message text looks like a 404/501', async () => {
    mockFetch
      .mockResolvedValueOnce(
        jsonResponse({
          errorResponse: { errorCode: GrpcStatusCode.INTERNAL, errorMessage: 'HTTP 501' },
        })
      )
      .mockResolvedValueOnce(jsonResponse(listResp()));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.success).toBe(true);
  });

  it('does not fall back on an auth failure and reports the v1 error', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        errorResponse: { errorCode: GrpcStatusCode.UNAUTHENTICATED, errorMessage: 'bad token' },
      })
    );
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result).toMatchObject({ success: false, error: 'bad token', services: [] });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not fall back on a non-Error network rejection', async () => {
    mockFetch.mockRejectedValueOnce('boom');
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.success).toBe(false);
    expect(result.error).toBe('Failed to connect to reflection service: Unknown error');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects a list response that has neither services nor an error', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('Invalid reflection response: missing listServicesResponse');
  });

  it('fails with the first cause when every listed service fails to load', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(listResp('a.A', 'b.B')))
      .mockResolvedValueOnce(
        jsonResponse({
          errorResponse: { errorCode: GrpcStatusCode.PERMISSION_DENIED, errorMessage: 'denied' },
        })
      )
      .mockResolvedValueOnce(jsonResponse({}));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.success).toBe(false);
    expect(result.error).toBe(
      'Reflection listed 2 service(s) but could not load any of them: denied'
    );
  });

  it('keeps the services that loaded when another one fails', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(listResp('missing.Svc', 'acme.v1.Greeter')))
      .mockResolvedValueOnce(jsonResponse(fdResp(GREETER_B64!)))
      .mockResolvedValueOnce(jsonResponse(fdResp(GREETER_B64!)));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.success).toBe(true);
    expect(result.services.map((s) => s.fullName)).toEqual(['acme.v1.Greeter']);
    expect(result.services[0]?.descriptors).toEqual([GREETER_B64]);
  });

  it('matches a service by bare name when the descriptor has a package', async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse(listResp('Greeter')))
      .mockResolvedValueOnce(jsonResponse(fdResp(GREETER_B64!)));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.services[0]?.fullName).toBe('acme.v1.Greeter');
  });

  it('rejects a symbol response that has no fileDescriptorResponse', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(listResp('x.Y')));
    mockFetch.mockResolvedValueOnce(jsonResponse({}));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toContain('missing fileDescriptorResponse');
  });
});

describe('web relay transport', () => {
  it('refuses a handle-backed credential instead of reflecting unauthenticated', async () => {
    const client = new GrpcReflectionClient('http://h', 1000, {
      metadata: {},
      auth: { type: 'bearer', bearer: { token: { $secret: 'ref' } } } as never,
    });
    const result = await client.discoverServices();
    expect(result.error).toContain('stored secret handle');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('sends inline WSSE for the relay to sign per call, not a handle refusal (#1098)', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(listResp()));
    const auth = { type: 'wsse', wsse: { username: 'alice', password: 'p' } } as never;
    const credentials = reflectionCredentialsFor(
      {
        id: 'r',
        name: 'r',
        type: 'grpc',
        url: 'http://h',
        service: '',
        method: '',
        methodType: 'unary',
        metadata: [],
        message: '',
        auth,
      } as never,
      (t) => t
    );
    expect(credentials.metadata['x-wsse']).toBeUndefined();
    expect(credentials.auth).toBe(auth);
    await new GrpcReflectionClient('http://h', 1234, credentials).discoverServices();
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1].body));
    expect(body.wsse).toEqual({ username: 'alice', password: 'p' });
    expect(body.auth).toBeUndefined();
  });

  it('sends credential metadata to the relay', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse(listResp()));
    await new GrpcReflectionClient('http://h', 1234, {
      metadata: { authorization: 'Bearer t' },
    }).discoverServices();
    const body = JSON.parse(String(mockFetch.mock.calls[0]?.[1].body));
    expect(body).toMatchObject({
      url: 'http://h',
      timeout: 1234,
      metadata: { authorization: 'Bearer t' },
    });
  });

  it('maps an HTTP error with a JSON body to its message and relay status', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ error: 'rate limited' }, { ok: false, status: 429 })
    );
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('rate limited');
  });

  it('falls back to the status text when the error body is not JSON', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      statusText: 'Bad Gateway',
      json: async () => {
        throw new Error('not json');
      },
    });
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('Reflection request failed: Bad Gateway');
  });

  it('surfaces an `error` field in a 200 response', async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: 'upstream exploded' }));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('upstream exploded');
  });

  it('reports an aborted request as a timeout', async () => {
    mockFetch.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('Reflection request timed out');
  });

  it('wraps a network failure as a connection error', async () => {
    mockFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('Failed to connect to reflection service: ECONNRESET');
  });

  it('wraps a non-Error network failure with Unknown error', async () => {
    mockFetch.mockRejectedValueOnce({ weird: true });
    const result = await new GrpcReflectionClient('http://h').discoverServices();
    expect(result.error).toBe('Failed to connect to reflection service: Unknown error');
  });
});

describe('Electron transport', () => {
  beforeEach(() => {
    platform.electron = true;
    (window as unknown as { electron: unknown }).electron = { grpc: { reflect } };
  });

  it('calls reflect over IPC with metadata and handle-backed auth, not fetch', async () => {
    reflect
      .mockResolvedValueOnce(listResp('acme.v1.Greeter'))
      .mockResolvedValueOnce(fdResp(GREETER_B64!));
    const auth = { type: 'bearer', bearer: { token: { $secret: 'ref' } } } as never;
    const result = await new GrpcReflectionClient('https://h:443/', 500, {
      metadata: { 'x-a': '1' },
      auth,
    }).discoverServices();
    expect(result.success).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(reflect).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        url: 'https://h:443',
        reflectionService: 'grpc.reflection.v1.ServerReflection',
        timeout: 500,
        metadata: { 'x-a': '1' },
        auth,
      })
    );
  });

  it('omits metadata and auth when there are no credentials', async () => {
    reflect.mockResolvedValueOnce(listResp());
    await new GrpcReflectionClient('https://h').discoverServices();
    const arg = reflect.mock.calls[0]?.[0];
    expect(arg).not.toHaveProperty('metadata');
    expect(arg).not.toHaveProperty('auth');
  });

  it('wraps an IPC failure as UNAVAILABLE and does not fall back', async () => {
    reflect.mockRejectedValueOnce(new Error('socket closed'));
    const result = await new GrpcReflectionClient('https://h').discoverServices();
    // The banner and the toast already say that discovery failed.
    expect(result.error).toBe('socket closed');
    expect(reflect).toHaveBeenCalledTimes(1);
  });

  it('drops the wrapper Electron puts around a main-process error', async () => {
    reflect.mockRejectedValueOnce(
      new Error("Error invoking remote method 'grpc:reflect': Error: connect ECONNREFUSED")
    );
    const result = await new GrpcReflectionClient('https://h').discoverServices();
    expect(result.error).toBe('connect ECONNREFUSED');
  });

  it('uses Unknown error for a non-Error IPC rejection', async () => {
    reflect.mockRejectedValueOnce('x');
    const result = await new GrpcReflectionClient('https://h').discoverServices();
    expect(result.error).toBe('Unknown error');
  });

  it('passes a GrpcClientError through untouched and falls back on UNIMPLEMENTED', async () => {
    reflect
      .mockRejectedValueOnce(new GrpcClientError('nope', GrpcStatusCode.UNIMPLEMENTED))
      .mockResolvedValueOnce(listResp());
    const result = await new GrpcReflectionClient('https://h').discoverServices();
    expect(result.success).toBe(true);
    expect(reflect.mock.calls[1]?.[0].reflectionService).toBe(
      'grpc.reflection.v1alpha.ServerReflection'
    );
  });
});
