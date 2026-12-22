// @vitest-environment node

import { consoleSink, noopSink, setLogSink } from '@shared/runtime/logger';
import { afterAll, beforeAll, vi } from 'vitest';
import { z } from 'zod';
import {
  BugReportScreenshotSchema,
  createValidatedHandler,
  FilePathSchema,
  GitMergeResolutionSchema,
  GitMergeStartSchema,
  GrpcRequestConfigSchema,
  GrpcSendMessageSchema,
  GrpcStreamRequestIdSchema,
  HttpRequestConfigSchema,
  MAX_HTTP_BODY_BYTES,
  MAX_PROTO_CONTENT_BYTES,
  ShellUrlSchema,
  setDevServerOriginTrusted,
  validateIpcInput,
} from '../ipc/ipc-validators';

// validateIpcInput logs at error level before throwing, which produces JSON
// lines on stderr. GitHub Actions issue-matcher regexes backtrack
// catastrophically on those lines and time out the runner. Use noopSink for
// this file since the log output is noise — the throw is what tests assert.
beforeAll(() => setLogSink(noopSink));
afterAll(() => setLogSink(consoleSink));

// Reusable trusted event for tests that need a valid sender frame (file://
// is what the packaged Electron renderer uses).
const trustedEvent = {
  sender: { id: 1 },
  senderFrame: { url: 'file:///path/to/dist/web/index.html' },
} as unknown as Electron.IpcMainInvokeEvent;

describe('validateIpcInput', () => {
  it('logs validation diagnostics without retaining the rejected payload', () => {
    const records: Array<{ fields: Record<string, unknown> }> = [];
    setLogSink((record) => records.push(record));
    const secret = 'must-not-reach-logs';
    try {
      expect(() =>
        validateIpcInput(
          HttpRequestConfigSchema,
          { method: 'POST', url: 'not-a-url', data: secret },
          'http:request'
        )
      ).toThrow();
    } finally {
      setLogSink(noopSink);
    }

    expect(records).toHaveLength(1);
    expect(records[0]!.fields).not.toHaveProperty('receivedData');
    expect(JSON.stringify(records)).not.toContain(secret);
    expect(records[0]!.fields).toHaveProperty('channel', 'http:request');
    expect(records[0]!.fields).toHaveProperty('issues');
  });

  it('accepts a bounded PNG data URL for the bug-report clipboard bridge', () => {
    expect(() =>
      validateIpcInput(
        BugReportScreenshotSchema,
        'data:image/png;base64,iVBORw0KGgo=',
        'bug-report:copyScreenshot'
      )
    ).not.toThrow();
  });

  it('rejects non-image data URLs for the bug-report clipboard bridge', () => {
    expect(() =>
      validateIpcInput(
        BugReportScreenshotSchema,
        'data:text/plain;base64,c2VjcmV0',
        'bug-report:copyScreenshot'
      )
    ).toThrow('bug-report:copyScreenshot');
  });

  describe('HttpRequestConfigSchema', () => {
    it('valid HTTP config passes', () => {
      const input = {
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).not.toThrow();
    });

    it('invalid URL in HTTP config throws with message containing the channel name', () => {
      const input = { method: 'GET', url: 'not-a-url' };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).toThrow(
        'http:request'
      );
    });

    it('HTTP body over 50MB throws', () => {
      const input = {
        method: 'POST',
        url: 'https://example.com',
        data: 'x'.repeat(MAX_HTTP_BODY_BYTES + 1),
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).toThrow();
    });

    it('accepts the new redirect / URL / TLS fields', () => {
      const input = {
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        followOriginalMethod: true,
        followAuthHeader: false,
        stripReferer: true,
        encodeUrlAutomatically: false,
        serverCipherOrder: true,
        minTlsVersion: 'TLSv1.2',
        cipherSuites: 'ECDHE-RSA-AES128-GCM-SHA256',
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).not.toThrow();
    });

    it('accepts timeout 0 (no deadline), as every cURL import saves and the Worker allows', () => {
      const parsed = HttpRequestConfigSchema.safeParse({
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        timeout: 0,
      });
      expect(parsed.success).toBe(true);
      expect(parsed.data?.timeout).toBe(0);
    });

    it.each([-1, 600_001, 1.5])('rejects timeout %s (Worker schema bounds)', (timeout) => {
      const parsed = HttpRequestConfigSchema.safeParse({
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        timeout,
      });
      expect(parsed.success).toBe(false);
    });

    it('carries a proxy bypass list so main can re-evaluate it on each redirect hop', () => {
      const parsed = HttpRequestConfigSchema.parse({
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        proxy: {
          enabled: true,
          type: 'http',
          host: 'proxy.test',
          port: 8080,
          bypassList: ['*.internal'],
        },
      });
      expect(parsed.proxy?.bypassList).toEqual(['*.internal']);
    });

    it('rejects an invalid minTlsVersion literal', () => {
      const input = {
        method: 'GET',
        url: 'https://example.com',
        minTlsVersion: 'SSLv2',
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).toThrow(
        'http:request'
      );
    });
    it.each(['auto', 'http1.1', 'http2', 'h2c-prior-knowledge'] as const)(
      'keeps httpVersion %s through validation',
      (httpVersion) => {
        const input = {
          requestId: '11111111-1111-4111-8111-111111111111',
          method: 'GET',
          url: 'https://example.com',
          httpVersion,
        };
        const parsed = validateIpcInput(HttpRequestConfigSchema, input, 'http:request');
        expect(parsed.httpVersion).toBe(httpVersion);
      }
    );

    it('rejects a PAC proxy on a request: only Settings can choose one', () => {
      const input = {
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        proxy: {
          enabled: true,
          type: 'pac',
          host: '',
          port: 8080,
          pacUrl: 'https://proxy.example.com/proxy.pac',
        },
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).toThrow(
        /proxy\.type: an automatic proxy is a Settings option/
      );
    });

    it.each(['http', 'https', 'socks4', 'socks5'] as const)('accepts a %s proxy', (type) => {
      const input = {
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        proxy: { enabled: true, type, host: 'proxy.example.com', port: 3128 },
      };
      expect(validateIpcInput(HttpRequestConfigSchema, input, 'http:request').proxy?.type).toBe(
        type
      );
    });

    it('rejects an unknown proxy type with the default enum message', () => {
      const input = {
        method: 'GET',
        url: 'https://example.com',
        proxy: { enabled: true, type: 'ftp', host: 'proxy.example.com', port: 3128 },
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).toThrow(
        /proxy\.type: Invalid option/
      );
    });

    it('rejects an unknown httpVersion literal', () => {
      const input = {
        requestId: '11111111-1111-4111-8111-111111111111',
        method: 'GET',
        url: 'https://example.com',
        httpVersion: 'http3',
      };
      expect(() => validateIpcInput(HttpRequestConfigSchema, input, 'http:request')).toThrow(
        /httpVersion/
      );
    });
  });

  describe('GrpcRequestConfigSchema', () => {
    const validGrpc = {
      url: 'https://grpc.example.com',
      service: 'MyService',
      method: 'MyMethod',
      methodType: 'unary' as const,
      metadata: {},
      message: {},
      protoContent: 'syntax = "proto3";',
      protoFileName: 'my.proto',
    };

    it('valid gRPC config passes', () => {
      expect(() =>
        validateIpcInput(GrpcRequestConfigSchema, validGrpc, 'grpc:invoke')
      ).not.toThrow();
    });

    it('gRPC with empty service name throws', () => {
      const input = { ...validGrpc, service: '' };
      expect(() => validateIpcInput(GrpcRequestConfigSchema, input, 'grpc:invoke')).toThrow();
    });

    it('proto content over 1MB throws', () => {
      const input = { ...validGrpc, protoContent: 'x'.repeat(MAX_PROTO_CONTENT_BYTES + 1) };
      expect(() => validateIpcInput(GrpcRequestConfigSchema, input, 'grpc:invoke')).toThrow();
    });

    // GRPC-3 (#879): timeoutMs 0 = "no deadline", allowed for streaming only.
    it.each(['server-streaming', 'client-streaming', 'bidirectional-streaming'] as const)(
      'accepts timeoutMs 0 (no deadline) for %s',
      (methodType) => {
        const result = GrpcRequestConfigSchema.safeParse({
          ...validGrpc,
          methodType,
          timeoutMs: 0,
        });
        expect(result.success).toBe(true);
      }
    );

    it('rejects timeoutMs 0 (no deadline) for unary', () => {
      const result = GrpcRequestConfigSchema.safeParse({ ...validGrpc, timeoutMs: 0 });
      expect(result.success).toBe(false);
    });

    it('still caps a finite deadline at 10 minutes and rejects negatives', () => {
      for (const timeoutMs of [600_001, -1]) {
        const result = GrpcRequestConfigSchema.safeParse({
          ...validGrpc,
          methodType: 'server-streaming',
          timeoutMs,
        });
        expect(result.success).toBe(false);
      }
    });
  });

  describe('FilePathSchema', () => {
    it('file path empty string throws', () => {
      expect(() => validateIpcInput(FilePathSchema, '', 'fs:readFile')).toThrow();
    });

    it('file path over 4096 chars throws', () => {
      const longPath = `/tmp/${'a'.repeat(4093)}`;
      expect(() => validateIpcInput(FilePathSchema, longPath, 'fs:readFile')).toThrow();
    });
  });

  describe('ShellUrlSchema', () => {
    it('shell URL with file:// protocol throws', () => {
      expect(() =>
        validateIpcInput(ShellUrlSchema, 'file:///etc/passwd', 'shell:openExternal')
      ).toThrow();
    });

    it('shell URL with http:// passes', () => {
      expect(() =>
        validateIpcInput(ShellUrlSchema, 'http://example.com', 'shell:openExternal')
      ).not.toThrow();
    });
  });
});

describe('Git merge IPC schemas', () => {
  it('accepts pinned refs and bounded manual resolutions', () => {
    expect(
      GitMergeStartSchema.safeParse({
        directoryPath: '/workspace',
        sourceRef: 'origin/feature/merge',
        expectedSha: 'a'.repeat(40),
      }).success
    ).toBe(true);
    expect(
      GitMergeResolutionSchema.safeParse({
        directoryPath: '/workspace',
        resolution: {
          conflictId: 'b'.repeat(64),
          kind: 'content',
          content: 'info:\n  type: http\n',
        },
      }).success
    ).toBe(true);
  });

  it('rejects option-like refs, malformed IDs, and resolutions above 2 MiB', () => {
    expect(
      GitMergeStartSchema.safeParse({
        directoryPath: '/workspace',
        sourceRef: '--upload-pack=evil',
        expectedSha: 'a'.repeat(40),
      }).success
    ).toBe(false);
    expect(
      GitMergeResolutionSchema.safeParse({
        directoryPath: '/workspace',
        resolution: {
          conflictId: '../stale',
          kind: 'content',
          content: 'x'.repeat(2 * 1024 * 1024 + 1),
        },
      }).success
    ).toBe(false);
  });
});

describe('GrpcRequestConfigSchema.id', () => {
  const base = {
    url: 'https://api.example.com',
    service: 'foo.Bar',
    method: 'Baz',
    methodType: 'unary' as const,
    metadata: {},
    message: {},
    protoContent:
      'syntax = "proto3"; service Bar { rpc Baz (Empty) returns (Empty); } message Empty {}',
    protoFileName: 'bar.proto',
  };

  it('rejects path-traversal id', () => {
    const result = GrpcRequestConfigSchema.safeParse({ ...base, id: '../../etc/passwd' });
    expect(result.success).toBe(false);
  });

  it('rejects id with slashes', () => {
    const result = GrpcRequestConfigSchema.safeParse({ ...base, id: 'foo/bar' });
    expect(result.success).toBe(false);
  });

  it('rejects id with backslashes', () => {
    const result = GrpcRequestConfigSchema.safeParse({ ...base, id: 'foo\\bar' });
    expect(result.success).toBe(false);
  });

  it('accepts UUID-shaped id', () => {
    const result = GrpcRequestConfigSchema.safeParse({
      ...base,
      id: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(result.success).toBe(true);
  });

  it('accepts alphanumeric id', () => {
    const result = GrpcRequestConfigSchema.safeParse({ ...base, id: 'req_123_abc' });
    expect(result.success).toBe(true);
  });

  it('accepts omitted id', () => {
    const result = GrpcRequestConfigSchema.safeParse(base);
    expect(result.success).toBe(true);
  });

  it('rejects id longer than 64 chars', () => {
    const result = GrpcRequestConfigSchema.safeParse({ ...base, id: 'a'.repeat(65) });
    expect(result.success).toBe(false);
  });
});

describe('GrpcRequestConfigSchema — streaming method types', () => {
  const validGrpc = {
    url: 'https://grpc.example.com',
    service: 'MyService',
    method: 'MyMethod',
    methodType: 'unary' as const,
    metadata: {},
    message: {},
    protoContent: 'syntax = "proto3";',
    protoFileName: 'my.proto',
  };

  it('accepts methodType client-streaming', () => {
    expect(() =>
      validateIpcInput(
        GrpcRequestConfigSchema,
        { ...validGrpc, methodType: 'client-streaming' },
        'grpc:start-stream'
      )
    ).not.toThrow();
  });

  it('accepts methodType bidirectional-streaming', () => {
    expect(() =>
      validateIpcInput(
        GrpcRequestConfigSchema,
        { ...validGrpc, methodType: 'bidirectional-streaming' },
        'grpc:start-stream'
      )
    ).not.toThrow();
  });
});

describe('GrpcSendMessageSchema', () => {
  it('accepts a plain object message', () => {
    expect(() =>
      validateIpcInput(GrpcSendMessageSchema, ['req-id-1', { field: 'value' }], 'grpc:send-message')
    ).not.toThrow();
  });

  it('accepts an array message', () => {
    expect(() =>
      validateIpcInput(GrpcSendMessageSchema, ['req-id-1', [1, 2, 3]], 'grpc:send-message')
    ).not.toThrow();
  });

  it('rejects empty request ID', () => {
    expect(() =>
      validateIpcInput(GrpcSendMessageSchema, ['', { field: 'value' }], 'grpc:send-message')
    ).toThrow();
  });
});

describe('GrpcStreamRequestIdSchema', () => {
  it('accepts a valid request ID', () => {
    expect(() =>
      validateIpcInput(GrpcStreamRequestIdSchema, 'req-abc-123', 'grpc:end-stream')
    ).not.toThrow();
  });

  it('rejects an empty string request ID', () => {
    expect(() => validateIpcInput(GrpcStreamRequestIdSchema, '', 'grpc:end-stream')).toThrow();
  });
});

describe('createValidatedHandler', () => {
  it('calls handler with validated input when valid', async () => {
    const handler = vi.fn().mockResolvedValue('result');
    const wrapped = createValidatedHandler('test:channel', ShellUrlSchema, handler);
    await wrapped(trustedEvent, 'https://example.com');
    expect(handler).toHaveBeenCalledWith('https://example.com');
  });

  it('throws and does not call handler when invalid', async () => {
    const handler = vi.fn();
    const wrapped = createValidatedHandler('test:channel', ShellUrlSchema, handler);
    await expect(wrapped(trustedEvent, 'file:///etc/passwd')).rejects.toThrow('test:channel');
    expect(handler).not.toHaveBeenCalled();
  });

  it('passes through the handler return value', async () => {
    const handler = vi.fn().mockResolvedValue(42);
    const wrapped = createValidatedHandler('test:channel', ShellUrlSchema, handler);
    const result = await wrapped(trustedEvent, 'https://example.com');
    expect(result).toBe(42);
  });
});

describe('createValidatedHandler frame validation', () => {
  it('rejects events from non-main frames', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: { url: 'https://attacker.example/' },
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).rejects.toThrow(/untrusted frame/i);
  });

  it('accepts events from the main file:// frame (Electron prod build)', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: { url: 'file:///path/to/dist/web/index.html' },
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).resolves.toBe('hello');
  });

  it('rejects a subframe even at the renderer path (has a parent frame)', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: {
        url: 'file:///path/to/dist/web/index.html',
        parent: { url: 'file:///path/to/dist/web/index.html' },
      },
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).rejects.toThrow('untrusted frame');
  });

  it('rejects a non-canonical file:// frame (not the renderer entry)', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    for (const url of ['file:///', 'file:///etc/passwd.html', 'file:///tmp/evil/index.html']) {
      const evt = {
        sender: { id: 1 },
        senderFrame: { url },
      } as unknown as Electron.IpcMainInvokeEvent;
      await expect(handler(evt, 'hello')).rejects.toThrow('untrusted frame');
    }
  });

  it('accepts events from localhost:5173 dev server only in dev mode', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: { url: 'http://localhost:5173/' },
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).rejects.toThrow(/untrusted frame/i);
    setDevServerOriginTrusted(true);
    try {
      await expect(handler(evt, 'hello')).resolves.toBe('hello');
    } finally {
      setDevServerOriginTrusted(false);
    }
  });

  it('accepts events from 127.0.0.1:5173 dev server only in dev mode', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: { url: 'http://127.0.0.1:5173/' },
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).rejects.toThrow(/untrusted frame/i);
    setDevServerOriginTrusted(true);
    try {
      await expect(handler(evt, 'hello')).resolves.toBe('hello');
    } finally {
      setDevServerOriginTrusted(false);
    }
  });

  it('rejects when senderFrame is undefined', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: undefined,
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).rejects.toThrow(/untrusted frame/i);
  });

  it('rejects http://localhost on a non-5173 port', async () => {
    const handler = createValidatedHandler('test:channel', z.string(), async (s) => s);
    const evt = {
      sender: { id: 1 },
      senderFrame: { url: 'http://localhost:8080/' },
    } as unknown as Electron.IpcMainInvokeEvent;
    await expect(handler(evt, 'hello')).rejects.toThrow(/untrusted frame/i);
  });
});
