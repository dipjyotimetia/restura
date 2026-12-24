import { describe, expect, it, vi } from 'vitest';
import type { AuthConfig, GrpcRequest } from '@/types';
import { GrpcStatusCode } from '@/types';
import {
  buildAuthMetadata,
  describeGrpcAuthMetadata,
  grpcAuthNeedsMainSideApply,
  grpcMainSideAuth,
  grpcUnsupportedAuthMessage,
  grpcWsseCredential,
  withWsse,
} from '../grpcAuth';
import {
  buildGrpcPath,
  createErrorResponse,
  createSuccessResponse,
  formatGrpcStatus,
  GrpcClientError,
  getMethodTypeDescription,
  getSuggestedAction,
  isGrpcError,
  MAX_GRPC_METADATA_BYTES,
  makeElectronGrpcRequest,
  makeProxyGrpcRequest,
  parseProtoFile,
  prepareGrpcRequest,
  relayErrorStatus,
} from '../grpcClient';
import { validateGrpcUrl, validateMethodName, validateServiceName } from '../grpcValidation';

const UNSUPPORTED_AUTHS: AuthConfig[] = [
  { type: 'digest', digest: { username: 'user', password: 'pass' } },
  {
    type: 'aws-signature',
    awsSignature: {
      accessKey: 'AKIAIOSFODNN7EXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      service: 'execute-api',
    },
  },
  { type: 'oauth1', oauth1: { consumerKey: 'ck', consumerSecret: 'cs' } } as AuthConfig,
  { type: 'ntlm', ntlm: { username: 'u', password: 'p' } } as AuthConfig,
];

describe('grpcClient', () => {
  describe('WSSE as gRPC metadata (#1098)', () => {
    const wsse = (password: unknown) =>
      ({ type: 'wsse', wsse: { username: 'alice', password } }) as AuthConfig;

    it('never builds the UsernameToken in the renderer (ADR-0016)', () => {
      expect(buildAuthMetadata(wsse('s3cret'))).toEqual({});
      expect(grpcUnsupportedAuthMessage(wsse('s3cret'))).toBeNull();
    });

    it('hands inline credentials to the relay and to main', () => {
      const auth = wsse('s3cret');
      expect(grpcWsseCredential(auth)).toEqual({ username: 'alice', password: 's3cret' });
      expect(withWsse(auth)).toEqual({ wsse: { username: 'alice', password: 's3cret' } });
      expect(grpcMainSideAuth(auth)).toBe(auth);
      expect(grpcAuthNeedsMainSideApply(auth)).toBe(false);
      expect(describeGrpcAuthMetadata(auth)).toContain('built fresh for each call');
    });

    it('keeps the password type', () => {
      const auth = {
        type: 'wsse',
        wsse: { username: 'alice', password: 'p', passwordType: 'PasswordText' },
      } as AuthConfig;
      expect(grpcWsseCredential(auth)).toEqual({
        username: 'alice',
        password: 'p',
        passwordType: 'PasswordText',
      });
    });

    it('sends nothing without a username', () => {
      const auth = { type: 'wsse', wsse: { username: '', password: 'p' } } as AuthConfig;
      expect(buildAuthMetadata(auth)).toEqual({});
      expect(grpcWsseCredential(auth)).toBeUndefined();
      expect(grpcMainSideAuth(auth)).toBeUndefined();
    });

    it('defers a keychain-handle password to the main process', () => {
      const auth = wsse({ kind: 'handle', id: 'h1' });
      expect(buildAuthMetadata(auth)).toEqual({});
      expect(grpcWsseCredential(auth)).toBeUndefined();
      expect(grpcAuthNeedsMainSideApply(auth)).toBe(true);
      expect(grpcMainSideAuth(auth)).toBe(auth);
    });

    it('prepareGrpcRequest leaves x-wsse out of the metadata', () => {
      const prepared = prepareGrpcRequest(
        {
          id: 'r',
          name: 'r',
          type: 'grpc',
          url: 'https://grpc.example.com',
          service: 'pkg.Svc',
          method: 'Do',
          methodType: 'unary',
          metadata: [],
          message: '{}',
          auth: wsse('p'),
        } as unknown as Parameters<typeof prepareGrpcRequest>[0],
        (t) => t
      );
      expect(prepared.metadata['x-wsse']).toBeUndefined();
    });
  });

  describe('buildAuthMetadata', () => {
    it('should return empty object for no auth', () => {
      const auth: AuthConfig = { type: 'none' };
      const result = buildAuthMetadata(auth);
      expect(result).toEqual({});
    });

    it('should build bearer token metadata', () => {
      const auth: AuthConfig = {
        type: 'bearer',
        bearer: { token: 'test-token-123' },
      };
      const result = buildAuthMetadata(auth);
      expect(result).toEqual({
        authorization: 'Bearer test-token-123',
      });
    });

    it('should build basic auth metadata', () => {
      const auth: AuthConfig = {
        type: 'basic',
        basic: { username: 'user', password: 'pass' },
      };
      const result = buildAuthMetadata(auth);
      const expectedCreds = btoa('user:pass');
      expect(result).toEqual({
        authorization: `Basic ${expectedCreds}`,
      });
    });

    it('should build api-key auth metadata for header', () => {
      const auth: AuthConfig = {
        type: 'api-key',
        apiKey: { key: 'x-api-key', value: 'secret-key', in: 'header' },
      };
      const result = buildAuthMetadata(auth);
      expect(result).toEqual({
        'x-api-key': 'secret-key',
      });
    });

    it('should not add api-key for query type', () => {
      const auth: AuthConfig = {
        type: 'api-key',
        apiKey: { key: 'api_key', value: 'secret-key', in: 'query' },
      };
      const result = buildAuthMetadata(auth);
      expect(result).toEqual({});
    });

    it('should build oauth2 metadata with custom token type', () => {
      const auth: AuthConfig = {
        type: 'oauth2',
        oauth2: { accessToken: 'oauth-token', tokenType: 'MAC' },
      };
      const result = buildAuthMetadata(auth);
      expect(result).toEqual({
        authorization: 'MAC oauth-token',
      });
    });

    it('should build oauth2 metadata with default Bearer type', () => {
      const auth: AuthConfig = {
        type: 'oauth2',
        oauth2: { accessToken: 'oauth-token' },
      };
      const result = buildAuthMetadata(auth);
      expect(result).toEqual({
        authorization: 'Bearer oauth-token',
      });
    });

    it.each(UNSUPPORTED_AUTHS)('returns no metadata for $type without logging', (auth) => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(buildAuthMetadata(auth)).toEqual({});
      expect(consoleSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  // #900: sign-at-wire / challenge auth has no gRPC binding yet. Sending would
  // silently go out unauthenticated, so the call is blocked with a clear error.
  describe('unsupported gRPC auth types (#900)', () => {
    const baseReq: GrpcRequest = {
      id: 'req-auth',
      name: 'Test',
      type: 'grpc',
      methodType: 'unary',
      url: 'https://api.example.com',
      service: 'svc.v1.Service',
      method: 'Call',
      metadata: [],
      message: '{}',
      auth: { type: 'none' },
    };

    it.each(UNSUPPORTED_AUTHS)('reports $type as unsupported', (auth) => {
      const message = grpcUnsupportedAuthMessage(auth);
      expect(message).toMatch(/not supported for gRPC/);
      expect(message).toMatch(/without credentials/i);
    });

    it.each<AuthConfig>([
      { type: 'none' },
      { type: 'bearer', bearer: { token: 't' } },
      { type: 'basic', basic: { username: 'u', password: 'p' } },
      { type: 'api-key', apiKey: { key: 'x-api-key', value: 'v', in: 'header' } },
      { type: 'oauth2', oauth2: { accessToken: 'a' } },
    ])('does not flag $type', (auth) => {
      expect(grpcUnsupportedAuthMessage(auth)).toBeNull();
    });

    it.each(UNSUPPORTED_AUTHS)('auth preview explains $type is not sent', (auth) => {
      expect(describeGrpcAuthMetadata(auth)).toBe(grpcUnsupportedAuthMessage(auth));
    });

    it('auth preview masks supported credentials', () => {
      expect(
        describeGrpcAuthMetadata({ type: 'bearer', bearer: { token: 'secret-token-value' } })
      ).toBe('authorization: Bearer sec...');
      expect(describeGrpcAuthMetadata({ type: 'none' })).toBe('No authentication configured');
    });

    it.each(UNSUPPORTED_AUTHS)('prepareGrpcRequest blocks the send for $type', (auth) => {
      let caught: unknown;
      try {
        prepareGrpcRequest({ ...baseReq, auth }, (s) => s);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(GrpcClientError);
      expect((caught as GrpcClientError).statusCode).toBe(GrpcStatusCode.FAILED_PRECONDITION);
      expect((caught as GrpcClientError).message).toBe(grpcUnsupportedAuthMessage(auth));
    });

    it.each(UNSUPPORTED_AUTHS)('web proxy never sends a $type request', async (auth) => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);
      await expect(makeProxyGrpcRequest({ ...baseReq, auth }, (s) => s)).rejects.toThrow(
        /not supported for gRPC/
      );
      expect(fetchSpy).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
    });
  });

  describe('validateGrpcUrl', () => {
    it('should validate https URL', () => {
      const result = validateGrpcUrl('https://api.example.com');
      expect(result.valid).toBe(true);
    });

    it('should validate http URL', () => {
      const result = validateGrpcUrl('http://localhost:8080');
      expect(result.valid).toBe(true);
    });

    it('should reject empty URL', () => {
      const result = validateGrpcUrl('');
      expect(result.valid).toBe(false);
      expect(result.error).toBe('URL is required');
    });

    it('should reject non-http URL', () => {
      const result = validateGrpcUrl('grpc://api.example.com');
      expect(result.valid).toBe(false);
      expect(result.error).toContain('http://');
    });

    it('should reject invalid URL format', () => {
      const result = validateGrpcUrl('not a valid url');
      expect(result.valid).toBe(false);
    });

    it('defers a {{variable}} URL to send time instead of blocking Send', () => {
      expect(validateGrpcUrl('{{baseUrl}}').valid).toBe(true);
      expect(validateGrpcUrl('{{scheme}}://{{host}}:50051').valid).toBe(true);
    });

    it('accepts grpc:// and grpcs:// on desktop', () => {
      Object.defineProperty(window, 'electron', {
        value: { isElectron: true },
        writable: true,
        configurable: true,
      });
      try {
        expect(validateGrpcUrl('grpc://localhost:50051').valid).toBe(true);
        expect(validateGrpcUrl('grpcs://api.example.com').valid).toBe(true);
        expect(validateGrpcUrl('ftp://x').valid).toBe(false);
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });
  });

  describe('validateServiceName', () => {
    it('should validate correct service name', () => {
      const result = validateServiceName('greet.v1.GreetService');
      expect(result.valid).toBe(true);
    });

    it('should validate simple service name', () => {
      const result = validateServiceName('package.Service');
      expect(result.valid).toBe(true);
    });

    it('should reject empty service name', () => {
      const result = validateServiceName('');
      expect(result.valid).toBe(false);
    });

    // protobuf allows package-less services and any-case package segments
    // (C# protos use `Company.Orders`); the shared relays accept them too.
    it.each(['GreetService', 'Company.Orders.OrderService', 'acme.v1.Order_Service'])(
      'should accept valid protobuf service name %s',
      (name) => {
        expect(validateServiceName(name).valid).toBe(true);
      }
    );

    it.each(['a..B', '.Svc', 'a/B', 'a.B.'])('should reject malformed service name %j', (name) => {
      expect(validateServiceName(name).valid).toBe(false);
    });

    it('defers a {{variable}} service name to send time', () => {
      expect(validateServiceName('{{svc}}').valid).toBe(true);
    });

    it('should reject service with invalid characters', () => {
      const result = validateServiceName('greet-v1.GreetService');
      expect(result.valid).toBe(false);
    });
  });

  describe('validateMethodName', () => {
    it('should validate PascalCase method name', () => {
      const result = validateMethodName('SayHello');
      expect(result.valid).toBe(true);
    });

    it('should validate simple method name', () => {
      const result = validateMethodName('Greet');
      expect(result.valid).toBe(true);
    });

    it('should reject empty method name', () => {
      const result = validateMethodName('');
      expect(result.valid).toBe(false);
    });

    it.each(['sayHello', 'Say_Hello', 'get_item'])('should accept method name %s', (name) => {
      expect(validateMethodName(name).valid).toBe(true);
    });

    it.each(['Say.Hello', 'Say-Hello', '9Lives', 'a/b'])('should reject method name %j', (name) => {
      expect(validateMethodName(name).valid).toBe(false);
    });
  });

  describe('parseProtoFile', () => {
    it('lists top-level messages for the default and custom .proto file names', () => {
      const proto = 'syntax = "proto3"; package p.v1; message Foo { string a = 1; }';
      expect(Object.keys(parseProtoFile(proto).messages)).toEqual(['Foo']);
      expect(Object.keys(parseProtoFile(proto, 'dir\\my.proto').messages)).toEqual(['Foo']);
    });

    it('should parse simple proto file', () => {
      const protoContent = `
syntax = "proto3";
package greet.v1;

service GreetService {
  rpc SayHello (HelloRequest) returns (HelloResponse);
}

message HelloRequest {
  string name = 1;
}

message HelloResponse {
  string message = 1;
}
`;
      const result = parseProtoFile(protoContent);
      expect(result.package).toBe('greet.v1');
      expect(result.services).toHaveLength(1);
      expect(result.services[0]!.name).toBe('GreetService');
      expect(result.services[0]!.fullName).toBe('greet.v1.GreetService');
      expect(result.services[0]!.methods).toHaveLength(1);
      expect(result.services[0]!.methods[0]!.name).toBe('SayHello');
      expect(result.services[0]!.methods[0]!.inputType).toBe('greet.v1.HelloRequest');
      expect(result.services[0]!.methods[0]!.outputType).toBe('greet.v1.HelloResponse');
      expect(result.services[0]!.methods[0]!.clientStreaming).toBe(false);
      expect(result.services[0]!.methods[0]!.serverStreaming).toBe(false);
    });

    it('should parse streaming methods', () => {
      const protoContent = `
syntax = "proto3";
package stream.v1;
message Request {}
message Response {}

service StreamService {
  rpc ServerStream (Request) returns (stream Response);
  rpc ClientStream (stream Request) returns (Response);
  rpc BidiStream (stream Request) returns (stream Response);
}
`;
      const result = parseProtoFile(protoContent);
      expect(result.services[0]!.methods).toHaveLength(3);

      const serverStream = result.services[0]!.methods[0]!;
      expect(serverStream.name).toBe('ServerStream');
      expect(serverStream.clientStreaming).toBe(false);
      expect(serverStream.serverStreaming).toBe(true);

      const clientStream = result.services[0]!.methods[1]!;
      expect(clientStream.name).toBe('ClientStream');
      expect(clientStream.clientStreaming).toBe(true);
      expect(clientStream.serverStreaming).toBe(false);

      const bidiStream = result.services[0]!.methods[2]!;
      expect(bidiStream.name).toBe('BidiStream');
      expect(bidiStream.clientStreaming).toBe(true);
      expect(bidiStream.serverStreaming).toBe(true);
    });

    // #905: the old regex only matched bare `\w+` type names, so these RPCs
    // vanished from the list without an error.
    it('lists RPCs with package-qualified, nested and leading-dot types', () => {
      const protoContent = `
syntax = "proto3";
package foo.v1;
import "google/protobuf/empty.proto";

message Outer { message Inner { string id = 1; } }
message Pong { string msg = 1; }

service PingService {
  rpc Ping(google.protobuf.Empty) returns (foo.v1.Pong);
  rpc Nested(Outer.Inner) returns (.foo.v1.Pong);
  rpc Watch(stream .google.protobuf.Empty) returns (stream foo.v1.Outer.Inner);
}
`;
      const methods = parseProtoFile(protoContent).services[0]!.methods;
      expect(methods.map((m) => [m.name, m.inputType, m.outputType])).toEqual([
        ['Ping', 'google.protobuf.Empty', 'foo.v1.Pong'],
        ['Nested', 'foo.v1.Outer.Inner', 'foo.v1.Pong'],
        ['Watch', 'google.protobuf.Empty', 'foo.v1.Outer.Inner'],
      ]);
      expect(methods[2]).toMatchObject({ clientStreaming: true, serverStreaming: true });
      expect(methods[0]).toMatchObject({ clientStreaming: false, serverStreaming: false });
    });

    it('lists every service in the file', () => {
      const result = parseProtoFile(`
syntax = "proto3";
package multi.v1;
message M {}
service A { rpc One(M) returns (M); }
service B { rpc Two(M) returns (M); }
`);
      expect(result.services.map((s) => s.fullName)).toEqual(['multi.v1.A', 'multi.v1.B']);
    });

    it('throws a clear error for an unresolvable import instead of dropping RPCs', () => {
      expect(() =>
        parseProtoFile(
          'syntax = "proto3"; package x; import "other.proto"; service S { rpc A(O) returns (O); }'
        )
      ).toThrow(/"other\.proto"/);
    });

    it('should parse message fields', () => {
      const protoContent = `
syntax = "proto3";
package test.v1;

message TestMessage {
  string name = 1;
  int32 age = 2;
  repeated string tags = 3;
  optional bool active = 4;
}
`;
      const result = parseProtoFile(protoContent);
      expect(result.messages['TestMessage']).toBeDefined();
      expect(result.messages['TestMessage']!.fields).toHaveLength(4);

      const nameField = result.messages['TestMessage']!.fields[0]!;
      expect(nameField.name).toBe('name');
      expect(nameField.type).toBe('string');
      expect(nameField.number).toBe(1);
      expect(nameField.repeated).toBe(false);

      const tagsField = result.messages['TestMessage']!.fields[2]!;
      expect(tagsField.repeated).toBe(true);

      const activeField = result.messages['TestMessage']!.fields[3]!;
      expect(activeField.optional).toBe(true);
    });

    it('should handle empty proto file', () => {
      const result = parseProtoFile('');
      expect(result.package).toBe('');
      expect(result.services).toHaveLength(0);
      expect(result.messages).toEqual({});
    });

    it('should ignore comments', () => {
      const protoContent = `
/* file-level comment */
syntax = "proto3";
package comments.v1;

/*
 * Multi-line block comment
 */
service CommentService {
  /* inline */ rpc GetData (DataRequest) returns (DataResponse); // trailing
}

message DataRequest {
  /* comment */ string id = 1;
  int32 count = 2;
}
message DataResponse {}
`;
      const result = parseProtoFile(protoContent);
      expect(result.package).toBe('comments.v1');
      expect(result.services).toHaveLength(1);
      expect(result.services[0]!.name).toBe('CommentService');
      expect(result.services[0]!.methods).toHaveLength(1);
      expect(result.services[0]!.methods[0]!.name).toBe('GetData');
      expect(result.messages['DataRequest']).toBeDefined();
      expect(result.messages['DataRequest']!.fields).toHaveLength(2);
      expect(result.messages['DataRequest']!.fields[0]!.name).toBe('id');
      expect(result.messages['DataRequest']!.fields[1]!.name).toBe('count');
    });

    it('should parse rpc definitions that span multiple lines', () => {
      const protoContent = `
syntax = "proto3";
package multiline.v1;
message UnaryRequest {}
message UnaryResponse {}
message StreamRequest {}
message StreamResponse {}

service MultilineService {
  rpc UnaryCall (
    UnaryRequest
  ) returns (
    UnaryResponse
  );
  rpc StreamCall (stream
    StreamRequest) returns (stream
    StreamResponse);
}
`;
      const result = parseProtoFile(protoContent);
      expect(result.services).toHaveLength(1);
      expect(result.services[0]!.methods).toHaveLength(2);
      const unary = result.services[0]!.methods[0]!;
      expect(unary.name).toBe('UnaryCall');
      expect(unary.inputType).toBe('multiline.v1.UnaryRequest');
      expect(unary.outputType).toBe('multiline.v1.UnaryResponse');
      expect(unary.clientStreaming).toBe(false);
      expect(unary.serverStreaming).toBe(false);
      const streaming = result.services[0]!.methods[1]!;
      expect(streaming.name).toBe('StreamCall');
      expect(streaming.clientStreaming).toBe(true);
      expect(streaming.serverStreaming).toBe(true);
    });

    it('should parse service and message with opening brace on next line', () => {
      const protoContent = `
syntax = "proto3";
package nextline.v1;

service NextLineService
{
  rpc Ping (PingRequest) returns (PingRequest);
}

message PingRequest
{
  string payload = 1;
}
`;
      const result = parseProtoFile(protoContent);
      expect(result.package).toBe('nextline.v1');
      expect(result.services).toHaveLength(1);
      expect(result.services[0]!.name).toBe('NextLineService');
      expect(result.services[0]!.methods[0]!.name).toBe('Ping');
      expect(result.messages['PingRequest']).toBeDefined();
      expect(result.messages['PingRequest']!.fields[0]!.name).toBe('payload');
    });
  });

  describe('prepareGrpcRequest', () => {
    const mockResolveVariables = (text: string) =>
      text.replace('{{BASE_URL}}', 'https://api.example.com');

    it('should prepare a basic request', () => {
      const request: GrpcRequest = {
        id: 'test-id',
        name: 'Test Request',
        type: 'grpc',
        methodType: 'unary',
        url: '{{BASE_URL}}',
        service: 'greet.v1.GreetService',
        method: 'SayHello',
        metadata: [],
        message: '{"name": "World"}',
        auth: { type: 'none' },
      };

      const result = prepareGrpcRequest(request, mockResolveVariables);

      expect(result.url).toBe('https://api.example.com');
      expect(result.path).toBe('/greet.v1.GreetService/SayHello');
      expect(result.metadata).toEqual({ traceparent: expect.any(String) });
      expect(result.message).toEqual({ name: 'World' });
      expect(result.methodType).toBe('unary');
    });

    it('should include enabled metadata', () => {
      const request: GrpcRequest = {
        id: 'test-id',
        name: 'Test Request',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 'greet.v1.GreetService',
        method: 'SayHello',
        metadata: [
          { id: '1', key: 'custom-header', value: 'custom-value', enabled: true },
          { id: '2', key: 'disabled-header', value: 'disabled-value', enabled: false },
        ],
        message: '{}',
        auth: { type: 'none' },
      };

      const result = prepareGrpcRequest(request, (t) => t);

      expect(result.metadata['custom-header']).toBe('custom-value');
      expect(result.metadata['disabled-header']).toBeUndefined();
    });

    it('should merge auth metadata', () => {
      const request: GrpcRequest = {
        id: 'test-id',
        name: 'Test Request',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 'greet.v1.GreetService',
        method: 'SayHello',
        metadata: [{ id: '1', key: 'custom', value: 'value', enabled: true }],
        message: '{}',
        auth: { type: 'bearer', bearer: { token: 'token123' } },
      };

      const result = prepareGrpcRequest(request, (t) => t);

      expect(result.metadata['custom']).toBe('value');
      expect(result.metadata['authorization']).toBe('Bearer token123');
    });

    it('should throw error for invalid JSON message', () => {
      const request: GrpcRequest = {
        id: 'test-id',
        name: 'Test Request',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 'greet.v1.GreetService',
        method: 'SayHello',
        metadata: [],
        message: 'invalid json',
        auth: { type: 'none' },
      };

      expect(() => prepareGrpcRequest(request, (t) => t)).toThrow(GrpcClientError);
    });

    describe('unsafe integers with a known schema', () => {
      const PROTO = `syntax = "proto3";
package t;
import "google/protobuf/struct.proto";
message R { google.protobuf.Struct st = 1; int64 big = 2; }
service S { rpc M(R) returns (R); }`;
      const request = (overrides: Partial<GrpcRequest> = {}): GrpcRequest => ({
        id: 'big',
        name: 'Big',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 't.S',
        method: 'M',
        metadata: [],
        message: '{"st":{"n":12345678901234567890},"big":9007199254740993}',
        auth: { type: 'none' },
        ...overrides,
      });

      it('keeps Struct numbers numeric and int64 exact using the saved schema snapshot', () => {
        const result = prepareGrpcRequest(
          request({ schema: { kind: 'proto', fileName: 't.proto', text: PROTO } }),
          (t) => t
        );
        expect(result.message).toEqual({
          st: { n: Number('12345678901234567890') },
          big: '9007199254740993',
        });
      });

      it('uses an explicitly supplied schema source', () => {
        const result = prepareGrpcRequest(request(), (t) => t, { protoContent: PROTO });
        expect(result.message).toEqual({
          st: { n: Number('12345678901234567890') },
          big: '9007199254740993',
        });
      });

      it('falls back to quoting every unsafe integer without a usable schema', () => {
        const result = prepareGrpcRequest(request(), (t) => t);
        expect(result.message).toEqual({
          st: { n: '12345678901234567890' },
          big: '9007199254740993',
        });
      });
    });
  });

  describe('createErrorResponse', () => {
    it('should create error response from GrpcClientError', () => {
      const error = new GrpcClientError(
        'Test error',
        GrpcStatusCode.INVALID_ARGUMENT,
        'Invalid field',
        { key: 'value' }
      );
      const result = createErrorResponse('req-id', error, Date.now() - 100);

      expect(result.status).toBe(GrpcStatusCode.INVALID_ARGUMENT);
      expect(result.statusText).toBe('INVALID_ARGUMENT');
      expect(result.grpcStatus).toBe(GrpcStatusCode.INVALID_ARGUMENT);
      const body = JSON.parse(result.body);
      expect(body.error).toBe('Test error');
      expect(body.details).toBe('Invalid field');
    });

    it('should create error response from generic error', () => {
      const error = new Error('Generic error');
      const result = createErrorResponse('req-id', error, Date.now() - 100);

      expect(result.status).toBe(GrpcStatusCode.UNKNOWN);
      expect(result.grpcStatus).toBe(GrpcStatusCode.UNKNOWN);
      const body = JSON.parse(result.body);
      expect(body.error).toBe('Generic error');
    });
  });

  describe('createSuccessResponse', () => {
    it('should create unary success response', () => {
      const result = createSuccessResponse(
        'req-id',
        { message: 'Hello' },
        { 'content-type': 'application/json' },
        { 'grpc-status': '0' },
        Date.now() - 50
      );

      expect(result.status).toBe(GrpcStatusCode.OK);
      expect(result.grpcStatus).toBe(GrpcStatusCode.OK);
      expect(result.isStreaming).toBe(false);
      const body = JSON.parse(result.body);
      expect(body.message).toBe('Hello');
    });

    it('should create streaming success response', () => {
      const messages = ['{"data":1}', '{"data":2}'];
      const result = createSuccessResponse(
        'req-id',
        { complete: true },
        {},
        {},
        Date.now() - 100,
        messages
      );

      expect(result.isStreaming).toBe(true);
      expect(result.messages).toEqual(messages);
    });
  });

  // The relay's own rejections describe our request to it, not an upstream reply.
  describe('relayErrorStatus', () => {
    it.each([
      [400, GrpcStatusCode.INVALID_ARGUMENT],
      [401, GrpcStatusCode.UNAUTHENTICATED],
      [403, GrpcStatusCode.PERMISSION_DENIED],
      [413, GrpcStatusCode.RESOURCE_EXHAUSTED],
      [429, GrpcStatusCode.RESOURCE_EXHAUSTED],
      [499, GrpcStatusCode.CANCELLED],
      [503, GrpcStatusCode.UNAVAILABLE],
      [504, GrpcStatusCode.DEADLINE_EXCEEDED],
      [500, GrpcStatusCode.UNKNOWN],
    ])('maps relay HTTP %i to gRPC %i', (http, code) => {
      expect(relayErrorStatus(http)).toBe(code);
    });
  });

  describe('buildGrpcPath', () => {
    it('should build correct path', () => {
      const path = buildGrpcPath('greet.v1.GreetService', 'SayHello');
      expect(path).toBe('/greet.v1.GreetService/SayHello');
    });
  });

  describe('formatGrpcStatus', () => {
    it('should format OK status', () => {
      expect(formatGrpcStatus(GrpcStatusCode.OK)).toBe('0 OK');
    });

    it('should format error status', () => {
      expect(formatGrpcStatus(GrpcStatusCode.NOT_FOUND)).toBe('5 NOT_FOUND');
    });
  });

  describe('isGrpcError', () => {
    it('should return false for OK', () => {
      expect(isGrpcError(GrpcStatusCode.OK)).toBe(false);
    });

    it('should return true for error codes', () => {
      expect(isGrpcError(GrpcStatusCode.INTERNAL)).toBe(true);
      expect(isGrpcError(GrpcStatusCode.NOT_FOUND)).toBe(true);
    });
  });

  describe('getSuggestedAction', () => {
    it('should suggest action for UNAUTHENTICATED', () => {
      const action = getSuggestedAction(GrpcStatusCode.UNAUTHENTICATED);
      expect(action).toContain('authentication');
    });

    it('should suggest action for NOT_FOUND', () => {
      const action = getSuggestedAction(GrpcStatusCode.NOT_FOUND);
      expect(action).toContain('service');
    });

    it('should suggest action for UNAVAILABLE', () => {
      const action = getSuggestedAction(GrpcStatusCode.UNAVAILABLE);
      expect(action).toContain('server');
    });

    it('covers all remaining status code branches', () => {
      expect(getSuggestedAction(GrpcStatusCode.PERMISSION_DENIED)).toContain('permissions');
      expect(getSuggestedAction(GrpcStatusCode.INVALID_ARGUMENT)).toContain('message format');
      expect(getSuggestedAction(GrpcStatusCode.DEADLINE_EXCEEDED)).toContain('timeout');
      expect(getSuggestedAction(GrpcStatusCode.UNIMPLEMENTED)).toContain('supported');
      expect(getSuggestedAction(GrpcStatusCode.INTERNAL)).toContain('internal error');
      expect(getSuggestedAction(GrpcStatusCode.RESOURCE_EXHAUSTED)).toContain('Rate limit');
      expect(getSuggestedAction(GrpcStatusCode.CANCELLED)).toContain('error details');
    });
  });

  describe('getMethodTypeDescription default branch', () => {
    it('returns unknown for unknown method type', () => {
      expect(getMethodTypeDescription('unknown-type')).toContain('Unknown');
    });
  });

  describe('prepareGrpcRequest metadata size validation', () => {
    const baseGrpcReq: GrpcRequest = {
      id: 'req-meta',
      name: 'Test',
      type: 'grpc',
      methodType: 'unary',
      url: 'https://api.example.com',
      service: 'svc.v1.Service',
      method: 'Call',
      metadata: [],
      message: '{}',
      auth: { type: 'none' },
    };

    // #895: ordinary bearer JWTs (Azure AD, Auth0, GCP ID tokens) are 1.2–2 KB.
    it('accepts a 2 KB bearer token (no per-header cap)', () => {
      const token = 'eyJ'.padEnd(2048, 'a');
      const req: GrpcRequest = {
        ...baseGrpcReq,
        auth: { type: 'bearer', bearer: { token } },
      };
      const result = prepareGrpcRequest(req, (s) => s);
      expect(result.metadata.authorization).toBe(`Bearer ${token}`);
    });

    it('accepts a single large user metadata value under the aggregate cap', () => {
      const req: GrpcRequest = {
        ...baseGrpcReq,
        metadata: [{ id: '1', key: 'x-big', value: 'x'.repeat(4096), enabled: true }],
      };
      expect(prepareGrpcRequest(req, (s) => s).metadata['x-big']).toHaveLength(4096);
    });

    it('throws a clear error when total metadata exceeds the aggregate cap', () => {
      const entries = Array.from({ length: 20 }, (_, i) => ({
        id: String(i),
        key: `x-key-${i}`,
        value: 'x'.repeat(1024),
        enabled: true,
      }));
      const req: GrpcRequest = { ...baseGrpcReq, metadata: entries };
      expect(() => prepareGrpcRequest(req, (s) => s)).toThrow(
        new RegExp(`exceeds maximum of ${MAX_GRPC_METADATA_BYTES} bytes`)
      );
      try {
        prepareGrpcRequest(req, (s) => s);
      } catch (err) {
        expect(err).toBeInstanceOf(GrpcClientError);
        expect((err as GrpcClientError).statusCode).toBe(GrpcStatusCode.INVALID_ARGUMENT);
      }
    });

    it('measures the aggregate cap in UTF-8 bytes, not UTF-16 code units', () => {
      // 6000 × '€' = 6000 UTF-16 units but 18000 UTF-8 bytes.
      const req: GrpcRequest = {
        ...baseGrpcReq,
        metadata: [{ id: '1', key: 'x-euro', value: '€'.repeat(6000), enabled: true }],
      };
      expect(() => prepareGrpcRequest(req, (s) => s)).toThrow(GrpcClientError);
    });

    it('caps total metadata at 16 KiB', () => {
      expect(MAX_GRPC_METADATA_BYTES).toBe(16 * 1024);
    });
  });

  describe('getMethodTypeDescription', () => {
    it('should describe unary', () => {
      const desc = getMethodTypeDescription('unary');
      expect(desc).toContain('Single request');
      expect(desc).toContain('single response');
    });

    it('should describe server-streaming', () => {
      const desc = getMethodTypeDescription('server-streaming');
      expect(desc).toContain('stream of responses');
    });

    it('should describe client-streaming', () => {
      const desc = getMethodTypeDescription('client-streaming');
      expect(desc).toContain('Stream of requests');
    });

    it('should describe bidirectional-streaming', () => {
      const desc = getMethodTypeDescription('bidirectional-streaming');
      expect(desc).toContain('Bidirectional');
    });
  });

  describe('GrpcClientError', () => {
    it('should create error with all properties', () => {
      const error = new GrpcClientError(
        'Test message',
        GrpcStatusCode.PERMISSION_DENIED,
        'Access denied',
        { user: 'test' }
      );

      expect(error.message).toBe('Test message');
      expect(error.statusCode).toBe(GrpcStatusCode.PERMISSION_DENIED);
      expect(error.details).toBe('Access denied');
      expect(error.metadata).toEqual({ user: 'test' });
      expect(error.name).toBe('GrpcClientError');
    });

    it('should create error with defaults', () => {
      const error = new GrpcClientError('Test');

      expect(error.statusCode).toBe(GrpcStatusCode.UNKNOWN);
      expect(error.details).toBe('');
      expect(error.metadata).toEqual({});
    });
  });

  describe('makeElectronGrpcRequest (Electron mocked)', () => {
    const grpcReq: GrpcRequest = {
      id: 'req-el-1',
      name: 'Test',
      type: 'grpc',
      methodType: 'unary',
      url: 'https://api.example.com',
      service: 'pkg.TestService',
      method: 'GetItem',
      metadata: [],
      message: '{"id": 1}',
      auth: { type: 'none' },
    };

    it('makes request and returns response in Electron mode', async () => {
      const mockGrpcResponse = {
        status: 0,
        statusText: 'OK',
        headers: {},
        trailers: {},
        message: { result: 'ok' },
        messages: undefined,
        size: 50,
      };

      const mockElectron = {
        isElectron: true,
        grpc: {
          request: vi.fn().mockResolvedValue(mockGrpcResponse),
          reflect: vi.fn(),
          startStream: vi.fn(),
          sendMessage: vi.fn(),
          endStream: vi.fn(),
          cancelStream: vi.fn(),
          on: vi.fn(() => () => undefined),
        },
      };

      Object.defineProperty(window, 'electron', {
        value: mockElectron,
        writable: true,
        configurable: true,
      });

      try {
        const result = await makeElectronGrpcRequest(
          grpcReq,
          'syntax = "proto3";',
          'test.proto',
          (s) => s
        );
        expect(result.status).toBe(0);
        expect(result.grpcStatus).toBe(0);
        expect(mockElectron.grpc.request).toHaveBeenCalledOnce();
        expect(result.statusDetails).toBeUndefined();

        const statusDetails = [{ type: 'google.rpc.RetryInfo', value: { retryDelay: '2s' } }];
        mockElectron.grpc.request.mockResolvedValueOnce({
          status: 8,
          statusText: 'RESOURCE_EXHAUSTED',
          headers: {},
          trailers: {},
          error: 'slow down',
          statusDetails,
        });
        const failed = await makeElectronGrpcRequest(
          grpcReq,
          'syntax = "proto3";',
          't.proto',
          (s) => s
        );
        expect(failed.statusDetails).toEqual(statusDetails);
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });

    it('handles streaming messages array in response', async () => {
      const mockGrpcResponseWithMessages = {
        status: 0,
        statusText: 'OK',
        headers: {},
        trailers: {},
        message: undefined,
        messages: [{ item: 1 }, { item: 2 }],
        size: 200,
      };

      const mockElectron2 = {
        isElectron: true,
        grpc: {
          request: vi.fn().mockResolvedValue(mockGrpcResponseWithMessages),
          reflect: vi.fn(),
          startStream: vi.fn(),
          sendMessage: vi.fn(),
          endStream: vi.fn(),
          cancelStream: vi.fn(),
          on: vi.fn(() => () => undefined),
        },
      };

      Object.defineProperty(window, 'electron', {
        value: mockElectron2,
        writable: true,
        configurable: true,
      });

      try {
        const result = await makeElectronGrpcRequest(
          grpcReq,
          'syntax = "proto3";',
          'test.proto',
          (s) => s
        );
        expect(result.isStreaming).toBe(true);
        expect(result.messages).toHaveLength(2);
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });

    it('returns error response when Electron API throws', async () => {
      const mockElectron = {
        isElectron: true,
        grpc: {
          request: vi.fn().mockRejectedValue(new Error('IPC error')),
          reflect: vi.fn(),
          startStream: vi.fn(),
          sendMessage: vi.fn(),
          endStream: vi.fn(),
          cancelStream: vi.fn(),
          on: vi.fn(() => () => undefined),
        },
      };

      Object.defineProperty(window, 'electron', {
        value: mockElectron,
        writable: true,
        configurable: true,
      });

      try {
        const result = await makeElectronGrpcRequest(
          grpcReq,
          'syntax = "proto3";',
          'test.proto',
          (s) => s
        );
        expect(result.status).toBeGreaterThanOrEqual(0);
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });

    it('abort sends grpc:cancel-request with the same call id the request carried', async () => {
      let settle!: (v: unknown) => void;
      const mockElectron = {
        isElectron: true,
        grpc: {
          request: vi.fn(
            () =>
              new Promise((resolve) => {
                settle = resolve;
              })
          ),
          cancelRequest: vi.fn().mockResolvedValue({ ok: true }),
          reflect: vi.fn(),
          startStream: vi.fn(),
          sendMessage: vi.fn(),
          endStream: vi.fn(),
          cancelStream: vi.fn(),
          on: vi.fn(() => () => undefined),
        },
      };
      Object.defineProperty(window, 'electron', {
        value: mockElectron,
        writable: true,
        configurable: true,
      });

      try {
        const controller = new AbortController();
        const pending = makeElectronGrpcRequest(
          grpcReq,
          'syntax = "proto3";',
          'test.proto',
          (s) => s,
          30000,
          false,
          undefined,
          controller.signal
        );
        await vi.waitFor(() => expect(mockElectron.grpc.request).toHaveBeenCalledOnce());
        const sent = (mockElectron.grpc.request.mock.calls[0] as unknown[])[0] as { id?: string };
        expect(sent.id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
        expect(mockElectron.grpc.cancelRequest).not.toHaveBeenCalled();

        controller.abort();
        expect(mockElectron.grpc.cancelRequest).toHaveBeenCalledExactlyOnceWith({
          requestId: sent.id,
        });

        settle({ status: 1, statusText: 'CANCELLED', headers: {}, trailers: {} });
        await pending;
        // Abort after settle must not fire a second cancel.
        expect(mockElectron.grpc.cancelRequest).toHaveBeenCalledOnce();

        // Each call gets its own id; no abort → no cancel.
        mockElectron.grpc.request.mockResolvedValueOnce({
          status: 0,
          statusText: 'OK',
          headers: {},
          trailers: {},
        } as never);
        const second = new AbortController();
        await makeElectronGrpcRequest(
          grpcReq,
          'syntax = "proto3";',
          'test.proto',
          (s) => s,
          30000,
          false,
          undefined,
          second.signal
        );
        second.abort();
        const secondId = (
          (mockElectron.grpc.request.mock.calls[1] as unknown[])[0] as {
            id?: string;
          }
        ).id;
        expect(secondId).not.toBe(sent.id);
        expect(mockElectron.grpc.cancelRequest).toHaveBeenCalledOnce();
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });
  });

  describe('makeElectronGrpcRequest (non-Electron)', () => {
    it('should throw when not in Electron environment', async () => {
      const request: GrpcRequest = {
        id: 'req-1',
        name: 'Test',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 'pkg.TestService',
        method: 'GetItem',
        metadata: [],
        message: '{}',
        auth: { type: 'none' },
      };

      await expect(makeElectronGrpcRequest(request, '', 'test.proto', (t) => t)).rejects.toThrow(
        'Electron environment required'
      );
    });
  });

  // gRPC streaming is now driven by startGrpcStream() — covered in
  // grpcStreamingClient.test.ts (web connect-fetch + the Electron IPC handle).

  describe('makeProxyGrpcRequest', () => {
    const relayRequest = {
      id: 'req-relay',
      name: 'Test',
      type: 'grpc' as const,
      methodType: 'unary' as const,
      url: 'https://grpc.example.com',
      service: 'svc.TestService',
      method: 'GetUser',
      metadata: [],
      message: '',
      auth: { type: 'none' as const },
    };

    it('makes proxy gRPC request and returns response', async () => {
      const mockResponse = {
        grpcStatus: 0,
        grpcStatusText: 'OK',
        data: { id: 1 },
        headers: { 'content-type': 'application/grpc' },
        size: 100,
        trailers: {},
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify(mockResponse), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
        )
      );

      const { makeProxyGrpcRequest } = await import('../grpcClient');

      const grpcReq = {
        id: 'req-proxy-1',
        name: 'Test',
        type: 'grpc' as const,
        methodType: 'unary' as const,
        url: 'https://grpc.example.com',
        service: 'svc.TestService',
        method: 'GetUser',
        metadata: [],
        message: '{"id": 1}',
        auth: { type: 'none' as const },
      };

      const result = await makeProxyGrpcRequest(grpcReq, (s) => s);
      expect(result.status).toBe(0);
      expect(result.grpcStatus).toBe(0);
    });

    it.each([
      [{ error: 'Too many requests' }, 429, GrpcStatusCode.RESOURCE_EXHAUSTED, 'Too many requests'],
      [{ error: '' }, 500, GrpcStatusCode.UNKNOWN, 'gRPC proxy returned HTTP 500'],
      [{}, 400, GrpcStatusCode.INVALID_ARGUMENT, 'gRPC proxy returned HTTP 400'],
    ])(
      'shows why the relay itself refused a call: %j, HTTP %i',
      async (reply, http, code, text) => {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => Response.json(reply, { status: http }))
        );
        const { makeProxyGrpcRequest } = await import('../grpcClient');
        const result = await makeProxyGrpcRequest(relayRequest, (s) => s);
        expect(result.grpcStatus).not.toBe(0);
        if (code !== undefined) expect(result.grpcStatus).toBe(code);
        expect(result.body).toContain(text);
      }
    );

    it('names a status the relay left out, and an empty answer', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ grpcStatus: 5 }))
      );
      const { makeProxyGrpcRequest } = await import('../grpcClient');
      const result = await makeProxyGrpcRequest(relayRequest, (s) => s);
      expect(result).toMatchObject({
        grpcStatus: 5,
        grpcStatusText: 'NOT_FOUND',
        headers: {},
        trailers: {},
        body: '{}',
        size: 2,
      });
    });

    it('carries decoded statusDetails from the proxy error response (#883)', async () => {
      const statusDetails = [{ type: 'google.rpc.ErrorInfo', value: { reason: 'R' } }];
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                grpcStatus: 3,
                grpcStatusText: 'INVALID_ARGUMENT',
                data: { error: 'bad' },
                headers: {},
                trailers: {},
                size: 10,
                statusDetails,
              }),
              { status: 200 }
            )
        )
      );
      const { makeProxyGrpcRequest } = await import('../grpcClient');
      const result = await makeProxyGrpcRequest(
        {
          id: 'req-proxy-details',
          name: 'Test',
          type: 'grpc',
          methodType: 'unary',
          url: 'https://grpc.example.com',
          service: 'svc.TestService',
          method: 'GetUser',
          metadata: [],
          message: '{}',
          auth: { type: 'none' },
        },
        (s) => s
      );
      expect(result.grpcStatus).toBe(3);
      expect(result.statusDetails).toEqual(statusDetails);
    });

    it('decodes raw proxy details the request schema defines, keeps others raw (#883)', async () => {
      const raw = 'CAcSAmhp'; // acme.v1.Custom { code: 7, note: "hi" }
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                grpcStatus: 3,
                grpcStatusText: 'INVALID_ARGUMENT',
                data: { error: 'bad' },
                headers: {},
                trailers: {},
                size: 10,
                statusDetails: [
                  { type: 'acme.v1.Custom', raw },
                  { type: 'other.Unknown', raw },
                ],
              }),
              { status: 200 }
            )
        )
      );
      const { makeProxyGrpcRequest } = await import('../grpcClient');
      const result = await makeProxyGrpcRequest(
        {
          id: 'req-proxy-schema',
          name: 'Test',
          type: 'grpc',
          methodType: 'unary',
          url: 'https://grpc.example.com',
          service: 'svc.TestService',
          method: 'GetUser',
          metadata: [],
          message: '{}',
          auth: { type: 'none' },
          schema: {
            kind: 'proto',
            fileName: 'c.proto',
            text: 'syntax = "proto3"; package acme.v1; message Custom { int32 code = 1; string note = 2; }',
          },
        },
        (s) => s
      );
      expect(result.statusDetails).toEqual([
        { type: 'acme.v1.Custom', value: { code: 7, note: 'hi' } },
        { type: 'other.Unknown', raw },
      ]);
    });

    it('keeps raw details when the schema snapshot does not build', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                grpcStatus: 3,
                grpcStatusText: 'INVALID_ARGUMENT',
                data: {},
                headers: {},
                trailers: {},
                size: 1,
                statusDetails: [{ type: 'acme.v1.Custom', raw: 'CAcSAmhp' }],
              }),
              { status: 200 }
            )
        )
      );
      const { makeProxyGrpcRequest } = await import('../grpcClient');
      const result = await makeProxyGrpcRequest(
        {
          id: 'req-proxy-badschema',
          name: 'Test',
          type: 'grpc',
          methodType: 'unary',
          url: 'https://grpc.example.com',
          service: 'svc.TestService',
          method: 'GetUser',
          metadata: [],
          message: '{}',
          auth: { type: 'none' },
          schema: { kind: 'proto', fileName: 'c.proto', text: 'not a proto' },
        },
        (s) => s
      );
      expect(result.statusDetails).toEqual([{ type: 'acme.v1.Custom', raw: 'CAcSAmhp' }]);
    });

    it('returns error response when fetch throws', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('Network error');
        })
      );

      const { makeProxyGrpcRequest } = await import('../grpcClient');

      const grpcReq = {
        id: 'req-proxy-2',
        name: 'Test',
        type: 'grpc' as const,
        methodType: 'unary' as const,
        url: 'https://grpc.example.com',
        service: 'svc.TestService',
        method: 'GetUser',
        metadata: [],
        message: '{"id": 1}',
        auth: { type: 'none' as const },
      };

      const result = await makeProxyGrpcRequest(grpcReq, (s) => s);
      expect(result.status).toBeGreaterThanOrEqual(0);
    });
  });

  describe('SecretRef handle auth (ADR-0007)', () => {
    const handleAuth: AuthConfig = {
      type: 'bearer',
      bearer: { token: { kind: 'handle', id: 'h-grpc-1' } },
    };
    const inlineAuth: AuthConfig = {
      type: 'bearer',
      bearer: { token: { kind: 'inline', value: 'tok-123' } },
    };

    it('grpcAuthNeedsMainSideApply is true for a handle, false for inline/none', () => {
      expect(grpcAuthNeedsMainSideApply(handleAuth)).toBe(true);
      expect(grpcAuthNeedsMainSideApply(inlineAuth)).toBe(false);
      expect(grpcAuthNeedsMainSideApply({ type: 'none' })).toBe(false);
    });

    it('buildAuthMetadata drops the handle (renderer cannot read plaintext)', () => {
      expect(buildAuthMetadata(handleAuth)).toEqual({});
      // Inline is applied in-renderer as usual.
      expect(buildAuthMetadata(inlineAuth)).toEqual({ authorization: 'Bearer tok-123' });
    });

    it('makeElectronGrpcRequest threads the auth descriptor through IPC for a handle', async () => {
      const requestMock = vi.fn().mockResolvedValue({
        status: 0,
        statusText: 'OK',
        headers: {},
        trailers: {},
        message: {},
        size: 0,
      });
      Object.defineProperty(window, 'electron', {
        value: { isElectron: true, grpc: { request: requestMock } },
        writable: true,
        configurable: true,
      });
      try {
        const req: GrpcRequest = {
          id: 'req-handle-1',
          name: 'T',
          type: 'grpc',
          methodType: 'unary',
          url: 'https://api.example.com',
          service: 'pkg.Svc',
          method: 'Get',
          metadata: [],
          message: '{}',
          auth: handleAuth,
        };
        await makeElectronGrpcRequest(req, 'syntax = "proto3";', 'test.proto', (s) => s);
        const payload = requestMock.mock.calls[0]![0] as {
          auth?: AuthConfig;
          metadata: Record<string, string>;
        };
        expect(payload.auth).toEqual(handleAuth);
        // The handle is NOT pre-applied into metadata on the renderer side.
        expect(payload.metadata['authorization']).toBeUndefined();
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });

    it('makeElectronGrpcRequest omits the auth descriptor for inline creds', async () => {
      const requestMock = vi.fn().mockResolvedValue({
        status: 0,
        statusText: 'OK',
        headers: {},
        trailers: {},
        message: {},
        size: 0,
      });
      Object.defineProperty(window, 'electron', {
        value: { isElectron: true, grpc: { request: requestMock } },
        writable: true,
        configurable: true,
      });
      try {
        const req: GrpcRequest = {
          id: 'req-inline-1',
          name: 'T',
          type: 'grpc',
          methodType: 'unary',
          url: 'https://api.example.com',
          service: 'pkg.Svc',
          method: 'Get',
          metadata: [],
          message: '{}',
          auth: inlineAuth,
        };
        await makeElectronGrpcRequest(req, 'syntax = "proto3";', 'test.proto', (s) => s);
        const payload = requestMock.mock.calls[0]![0] as {
          auth?: AuthConfig;
          metadata: Record<string, string>;
        };
        expect(payload.auth).toBeUndefined();
        expect(payload.metadata['authorization']).toBe('Bearer tok-123');
      } finally {
        Object.defineProperty(window, 'electron', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }
    });

    it('makeProxyGrpcRequest (web) rejects a handle with UNAUTHENTICATED instead of sending it', async () => {
      const req: GrpcRequest = {
        id: 'req-web-handle',
        name: 'T',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 'pkg.Svc',
        method: 'Get',
        metadata: [],
        message: '{}',
        auth: handleAuth,
      };
      // A synthesized UNAUTHENTICATED GrpcClientError is produced only by the
      // pre-fetch guard; the network path derives its status from the upstream
      // response. So this result proves no request was sent.
      const result = await makeProxyGrpcRequest(req, (s) => s);
      expect(result.grpcStatus).toBe(GrpcStatusCode.UNAUTHENTICATED);
    });
  });
});

describe('prepareGrpcRequest — 64-bit integer precision', () => {
  it('keeps an int64 entered as a JSON number beyond 2^53 exact', () => {
    const prepared = prepareGrpcRequest(
      {
        id: 'r',
        name: 'Big',
        type: 'grpc',
        methodType: 'unary',
        url: 'https://api.example.com',
        service: 'svc.v1.Service',
        method: 'Call',
        metadata: [],
        message: '{"big": 9007199254740993}',
        auth: { type: 'none' },
      },
      (s) => s
    );
    expect(prepared.message).toEqual({ big: '9007199254740993' });
  });
});
