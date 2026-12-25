import { describe, expect, it } from 'vitest';
import { isValidGrpcMethodName, isValidGrpcServiceName } from '../grpc-names';
import { CONNECT_RESERVED_REQUEST_HEADERS } from '../grpc-proxy';
import {
  addGrpcMetadata,
  GRPC_TRANSPORT_RESERVED_HEADERS,
  grpcMetadataBytes,
  grpcMetadataSizeError,
  grpcUnsupportedAuthMessage,
  isBase64MetadataValue,
  normalizeBinaryMetadata,
  sanitizeGrpcCallMetadata,
  unsentGrpcMetadataReason,
} from '../grpc-request-policy';
import { GRPC_WEB_RESERVED_REQUEST_HEADERS } from '../grpc-web-proxy';
import { MAX_GRPC_METADATA_BYTES } from '../header-policy';

describe('grpcUnsupportedAuthMessage (#900)', () => {
  it.each(['oauth1', 'digest', 'ntlm'])('blocks %s', (type) => {
    expect(grpcUnsupportedAuthMessage({ type })).toMatch(/not supported for gRPC/);
    expect(grpcUnsupportedAuthMessage({ type }, { signsSigV4: true })).toMatch(
      /not supported for gRPC/
    );
  });

  it('allows AWS SigV4 only where the dialing backend signs it (#1098)', () => {
    expect(grpcUnsupportedAuthMessage({ type: 'aws-signature' })).toMatch(
      /not supported for gRPC in the web app \(the desktop app and the CLI sign it\)/
    );
    expect(
      grpcUnsupportedAuthMessage(
        { type: 'aws-signature', awsSignature: { region: 'r' } },
        { signsSigV4: true }
      )
    ).toBeNull();
  });

  it.each(['none', 'basic', 'bearer', 'api-key', 'oauth2', 'wsse'])('allows %s', (type) => {
    expect(grpcUnsupportedAuthMessage({ type })).toBeNull();
  });

  it('refuses an API key sent as a query parameter, not one sent as a header (#894)', () => {
    const apiKey = (where: 'header' | 'query') => ({
      type: 'api-key',
      apiKey: { key: 'k', value: 'v', in: where },
    });
    expect(grpcUnsupportedAuthMessage(apiKey('query'))).toMatch(/query parameter/);
    expect(grpcUnsupportedAuthMessage(apiKey('header'))).toBeNull();
  });

  it('ignores prototype keys and missing auth', () => {
    expect(grpcUnsupportedAuthMessage({ type: 'toString' })).toBeNull();
    expect(grpcUnsupportedAuthMessage(undefined)).toBeNull();
  });
});

describe('grpcMetadataSizeError (#895)', () => {
  it('measures keys + values in UTF-8 bytes', () => {
    expect(grpcMetadataBytes({ ab: 'é' })).toBe(4);
  });

  it('allows exactly the cap and rejects one byte over', () => {
    const atCap = { k: 'a'.repeat(MAX_GRPC_METADATA_BYTES - 1) };
    expect(grpcMetadataSizeError(atCap)).toBeNull();
    const over = { k: 'a'.repeat(MAX_GRPC_METADATA_BYTES) };
    expect(grpcMetadataSizeError(over)).toBe(
      `Total metadata size (${MAX_GRPC_METADATA_BYTES + 1} bytes) exceeds maximum of ${MAX_GRPC_METADATA_BYTES} bytes`
    );
  });
});

describe('binary metadata (-bin keys)', () => {
  it.each(['aGVsbG8=', 'aGVsbG8', 'AAEC', '_-8', ''])('treats %j as already base64', (v) => {
    expect(isBase64MetadataValue(v)).toBe(true);
  });

  it.each(['hello world', 'a', 'abcde', 'x=y', 'ü'])('treats %j as text', (v) => {
    expect(isBase64MetadataValue(v)).toBe(false);
  });

  it('encodes non-base64 -bin values as UTF-8 base64 and leaves others alone', () => {
    const out = normalizeBinaryMetadata({
      'trace-bin': 'hello world',
      'Raw-Bin': 'AAEC',
      'x-plain': 'hello world',
    });
    expect(out).toEqual({
      'trace-bin': btoa('hello world'),
      'Raw-Bin': 'AAEC',
      'x-plain': 'hello world',
    });
  });

  it('returns the same object when nothing needs encoding', () => {
    const md = { 'a-bin': 'AAEC', b: 'c' };
    expect(normalizeBinaryMetadata(md)).toBe(md);
  });
});

describe('gRPC identifier rules', () => {
  it.each([
    'helloworld.Greeter',
    'Greeter',
    'Company.Orders.OrderService',
    'acme.v1.Order_Service',
    '_internal.Svc',
  ])('accepts service %s', (name) => {
    expect(isValidGrpcServiceName(name)).toBe(true);
  });

  it.each(['', '.Svc', 'a..B', 'a/B', 'a.B.', '1pkg.Svc', 'a.B/../C', 'a B'])(
    'rejects service %j',
    (name) => {
      expect(isValidGrpcServiceName(name)).toBe(false);
    }
  );

  it.each(['SayHello', 'sayHello', 'Get_Item', '_x'])('accepts method %s', (name) => {
    expect(isValidGrpcMethodName(name)).toBe(true);
  });

  it.each(['', 'a.b', 'a/b', '9x', 'a-b'])('rejects method %j', (name) => {
    expect(isValidGrpcMethodName(name)).toBe(false);
  });

  it('refuses AWS Signature with empty settings where SigV4 is signed (never sends unsigned)', () => {
    expect(grpcUnsupportedAuthMessage({ type: 'aws-signature' }, { signsSigV4: true })).toMatch(
      /settings are empty/
    );
    expect(
      grpcUnsupportedAuthMessage(
        { type: 'aws-signature', awsSignature: { accessKey: 'a' } },
        { signsSigV4: true }
      )
    ).toBeNull();
  });
});

describe('addGrpcMetadata', () => {
  it('keeps every value of a repeated key, whatever its case', () => {
    const metadata: Record<string, string> = {};
    addGrpcMetadata(metadata, 'X-Tag', 'a');
    addGrpcMetadata(metadata, 'x-tag', 'b');
    expect(metadata).toEqual({ 'x-tag': 'a,b' });
  });

  it('encodes repeated -bin values one by one and does not encode them again', () => {
    const metadata: Record<string, string> = {};
    addGrpcMetadata(metadata, 'trace-bin', 'hello world');
    addGrpcMetadata(metadata, 'trace-bin', 'AAEC');
    expect(metadata).toEqual({ 'trace-bin': `${btoa('hello world')},AAEC` });
    expect(normalizeBinaryMetadata(metadata)).toBe(metadata);
  });

  it('encodes one typed -bin value that has a comma as text', () => {
    const metadata: Record<string, string> = {};
    addGrpcMetadata(metadata, 'tag-bin', 'John,Mary');
    expect(metadata).toEqual({ 'tag-bin': btoa('John,Mary') });
  });
});

describe('sanitizeGrpcCallMetadata (desktop parity with the relays)', () => {
  it('covers every header the Connect and gRPC-Web relays reserve', () => {
    for (const h of [...CONNECT_RESERVED_REQUEST_HEADERS, ...GRPC_WEB_RESERVED_REQUEST_HEADERS]) {
      expect(GRPC_TRANSPORT_RESERVED_HEADERS.has(h)).toBe(true);
    }
  });

  it('drops hop-by-hop, proxy and transport-owned headers case-insensitively', () => {
    expect(
      sanitizeGrpcCallMetadata({
        Connection: 'keep-alive',
        Host: 'evil',
        'Proxy-Authorization': 'Basic x',
        'GRPC-Timeout': '1S',
        'Content-Type': 'application/json',
        'connect-timeout-ms': '5',
        'x-grpc-web': '1',
        authorization: 'Bearer kept',
        'x-trace-bin': 'AAE=',
      })
    ).toEqual({ authorization: 'Bearer kept', 'x-trace-bin': 'AAE=' });
    expect(sanitizeGrpcCallMetadata(undefined)).toEqual({});
  });
});

describe('unsentGrpcMetadataReason', () => {
  it('says why a row is left out, for exactly the keys the send drops', () => {
    for (const key of [...GRPC_TRANSPORT_RESERVED_HEADERS, 'Host', ' TE ']) {
      expect(unsentGrpcMetadataReason(key), key).toBeTruthy();
    }
    expect(unsentGrpcMetadataReason('grpc-timeout')).toContain('Timeout field');
    for (const key of ['', 'authorization', 'x-id', 'trace-bin']) {
      expect(unsentGrpcMetadataReason(key), key).toBeUndefined();
    }
  });
});
