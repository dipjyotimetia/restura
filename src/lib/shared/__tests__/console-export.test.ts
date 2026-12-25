import { describe, expect, it, vi } from 'vitest';
import type { ConsoleEntry } from '@/store/useConsoleStore';
import {
  buildExportFile,
  downloadExportFile,
  entriesToCurlBatch,
  entriesToHar,
  entriesToNdjson,
} from '../console-export';

const makeEntry = (overrides: Partial<ConsoleEntry> = {}): ConsoleEntry => ({
  id: 'e1',
  timestamp: 1_700_000_000_000,
  protocol: 'http',
  request: {
    method: 'GET',
    url: 'https://api.example.com/users?page=2&limit=10',
    headers: { 'Content-Type': 'application/json', 'X-Token': 'abc' },
  },
  response: {
    id: 'r1',
    requestId: 'req-1',
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    body: '{"ok":true}',
    size: 11,
    time: 42,
    timestamp: 1_700_000_000_010,
  },
  ...overrides,
});

describe('entriesToHar', () => {
  it('emits HAR 1.2 envelope with required top-level fields', () => {
    const har = entriesToHar([makeEntry()]);
    expect(har.log.version).toBe('1.2');
    expect(har.log.creator.name).toBe('Restura');
    expect(har.log.entries).toHaveLength(1);
  });

  it('omits credential-bearing request headers from HAR', () => {
    const har = entriesToHar([makeEntry()]);
    const reqHeaders = har.log.entries[0]!.request.headers;
    expect(reqHeaders).toContainEqual({ name: 'Content-Type', value: 'application/json' });
    expect(reqHeaders).not.toContainEqual({ name: 'X-Token', value: 'abc' });
  });

  it('omits Set-Cookie response headers from HAR', () => {
    const har = entriesToHar([
      makeEntry({
        response: {
          ...makeEntry().response,
          headers: { 'set-cookie': ['a=1; Path=/', 'b=2; Path=/'] },
        },
      }),
    ]);
    const respHeaders = har.log.entries[0]!.response.headers;
    expect(respHeaders.filter((h) => h.name === 'set-cookie')).toEqual([]);
  });

  it('excludes gRPC entries from HAR', () => {
    const har = entriesToHar([
      makeEntry({ protocol: 'grpc', response: { ...makeEntry().response, status: 0 } }),
    ]);
    expect(har.log.entries).toEqual([]);
  });

  it('excludes gRPC errors from HAR', () => {
    const har = entriesToHar([
      makeEntry({ protocol: 'grpc', response: { ...makeEntry().response, status: 5 } }),
    ]);
    expect(har.log.entries).toEqual([]);
  });

  it('parses URL query parameters into queryString', () => {
    const har = entriesToHar([makeEntry()]);
    expect(har.log.entries[0]!.request.queryString).toEqual([
      { name: 'page', value: '2' },
      { name: 'limit', value: '10' },
    ]);
  });

  it('falls back to empty queryString when the URL is unparseable', () => {
    const har = entriesToHar([
      makeEntry({ request: { ...makeEntry().request, url: 'not-a-real-url' } }),
    ]);
    expect(har.log.entries[0]!.request.queryString).toEqual([]);
  });

  it('omits postData when the request has no body', () => {
    const har = entriesToHar([makeEntry()]);
    expect(har.log.entries[0]!.request.postData).toBeUndefined();
  });

  it('includes postData when the request has a body, using request content-type', () => {
    const har = entriesToHar([
      makeEntry({
        request: {
          ...makeEntry().request,
          method: 'POST',
          body: '{"name":"x"}',
        },
      }),
    ]);
    const postData = har.log.entries[0]!.request.postData;
    expect(postData).toEqual({ mimeType: 'application/json', text: '{"name":"x"}' });
  });

  it('falls back to text/plain for a body without a request content-type', () => {
    const har = entriesToHar([
      makeEntry({
        request: {
          method: 'POST',
          url: 'https://api.example.com/users',
          headers: {},
          body: 'plain text',
        },
      }),
    ]);

    expect(har.log.entries[0]!.request.postData).toEqual({
      mimeType: 'text/plain',
      text: 'plain text',
    });
  });

  it('uses response content-type for response.content.mimeType (case-insensitive)', () => {
    const har = entriesToHar([
      makeEntry({
        response: {
          ...makeEntry().response,
          headers: { 'Content-Type': 'application/xml' },
        },
      }),
    ]);
    expect(har.log.entries[0]!.response.content.mimeType).toBe('application/xml');
  });

  it('preserves safe repeated headers and falls back for an empty content-type array', () => {
    const har = entriesToHar([
      makeEntry({
        response: {
          ...makeEntry().response,
          headers: { 'content-type': [], 'x-trace': ['first', 'second'] },
        },
      }),
    ]);

    expect(har.log.entries[0]!.response.content.mimeType).toBe('text/plain');
    expect(har.log.entries[0]!.response.headers).toContainEqual({
      name: 'x-trace',
      value: 'first',
    });
    expect(har.log.entries[0]!.response.headers).toContainEqual({
      name: 'x-trace',
      value: 'second',
    });
  });

  it('uses text/plain when content-type is missing', () => {
    const har = entriesToHar([
      makeEntry({
        response: { ...makeEntry().response, headers: {} },
      }),
    ]);
    expect(har.log.entries[0]!.response.content.mimeType).toBe('text/plain');
  });

  it('records timing.wait = response.time so HAR viewers show duration', () => {
    const har = entriesToHar([makeEntry()]);
    expect(har.log.entries[0]!.timings.wait).toBe(42);
    expect(har.log.entries[0]!.time).toBe(42);
  });
});

describe('entriesToNdjson', () => {
  it('emits one JSON line per entry, separated by newline', () => {
    const text = entriesToNdjson([makeEntry({ id: 'a' }), makeEntry({ id: 'b' })]);
    const lines = text.split('\n');
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!).id).toBe('a');
    expect(JSON.parse(lines[1]!).id).toBe('b');
  });

  it('defaults protocol to "http" when entry has none', () => {
    const entry = makeEntry();
    delete entry.protocol;
    const text = entriesToNdjson([entry]);
    expect(JSON.parse(text).protocol).toBe('http');
  });

  it('omits scriptLogs / tests keys when absent', () => {
    const text = entriesToNdjson([makeEntry()]);
    const parsed = JSON.parse(text);
    expect(parsed).not.toHaveProperty('scriptLogs');
    expect(parsed).not.toHaveProperty('tests');
  });

  it('includes scriptLogs and tests when present', () => {
    const entry = makeEntry({
      scriptLogs: [{ type: 'log', message: 'hi', timestamp: 1 }],
      tests: [{ name: 'status is 200', passed: true }],
    });
    const parsed = JSON.parse(entriesToNdjson([entry]));
    expect(parsed.scriptLogs).toHaveLength(1);
    expect(parsed.tests[0].name).toBe('status is 200');
  });

  it('includes complete safe evidence metadata and frame records', () => {
    const entry = makeEntry({
      resolvedUrl: 'https://api.example.com/users?token=%5BREDACTED%5D',
      source: { protocol: 'http', connectionId: 'connection-1' },
      nativeDraft: {
        kind: 'http',
        credentialsOmitted: true,
        method: 'GET',
        url: 'https://api.example.com/users?token=%5BREDACTED%5D',
        headers: {},
      },
      scriptLogs: [{ type: 'info', message: 'safe', timestamp: 1 }],
      tests: [{ name: 'safe', passed: true }],
      bodyTruncated: true,
      requestSize: 42,
      runId: 'run-1',
      runLabel: 'Smoke',
      iteration: 2,
    });

    const [entryLine, frameLine] = entriesToNdjson(
      [entry],
      [
        {
          id: 'frame-1',
          timestamp: 1,
          protocol: 'websocket',
          direction: 'in',
          payload: 'safe frame',
        },
      ]
    ).split('\n');
    const parsed = JSON.parse(entryLine!);

    expect(parsed).toMatchObject({
      recordType: 'entry',
      resolvedUrl: 'https://api.example.com/users?token=%5BREDACTED%5D',
      source: { protocol: 'http', connectionId: 'connection-1' },
      bodyTruncated: true,
      requestSize: 42,
      runId: 'run-1',
      runLabel: 'Smoke',
      iteration: 2,
    });
    expect(JSON.parse(frameLine!)).toMatchObject({ recordType: 'frame', id: 'frame-1' });
  });

  it('returns empty string for empty input', () => {
    expect(entriesToNdjson([])).toBe('');
  });
});

describe('entriesToCurlBatch', () => {
  it('emits oldest-first regardless of input order', () => {
    const newest = makeEntry({
      id: 'newest',
      request: { method: 'GET', url: 'https://example.com/newest', headers: {} },
    });
    const oldest = makeEntry({
      id: 'oldest',
      request: { method: 'GET', url: 'https://example.com/oldest', headers: {} },
    });
    // Console stores newest at index 0; batch must reverse to chronological.
    const batch = entriesToCurlBatch([newest, oldest]);
    const oldestIdx = batch.indexOf('oldest');
    const newestIdx = batch.indexOf('newest');
    expect(oldestIdx).toBeGreaterThan(-1);
    expect(newestIdx).toBeGreaterThan(-1);
    expect(oldestIdx).toBeLessThan(newestIdx);
  });

  it('separates each curl block with a blank line', () => {
    const batch = entriesToCurlBatch([makeEntry({ id: 'a' }), makeEntry({ id: 'b' })]);
    expect(batch).toContain('\n\n');
  });
});

describe('safe export protocol compatibility', () => {
  it('excludes non-HTTP entries from HAR and cURL while retaining them in NDJSON', () => {
    const http = makeEntry({ protocol: 'http' });
    const grpc = makeEntry({ id: 'grpc', protocol: 'grpc' });

    expect(entriesToHar([http, grpc]).log.entries).toHaveLength(1);
    expect(entriesToCurlBatch([http, grpc])).toContain('curl -X GET');
    expect(entriesToCurlBatch([http, grpc])).not.toContain('grpc');
    expect(entriesToNdjson([http, grpc])).toContain('"protocol":"grpc"');
  });

  it('uses the sanitized resolved URL and never emits credential headers', () => {
    const entry = makeEntry({
      resolvedUrl: 'https://api.example.com/users?api_key=%5BREDACTED%5D',
      request: {
        method: 'GET',
        url: 'https://api.example.com/users?api_key=plaintext-secret',
        headers: { Authorization: '[REDACTED]', Cookie: '[REDACTED]', Accept: 'application/json' },
      },
    });
    const har = JSON.stringify(entriesToHar([entry]));
    const curl = entriesToCurlBatch([entry]);
    const ndjson = entriesToNdjson([entry]);

    expect(har).not.toContain('plaintext-secret');
    expect(har).not.toContain('Authorization');
    expect(har).not.toContain('Cookie');
    expect(curl).toContain('api_key=%5BREDACTED%5D');
    expect(curl).not.toContain('Authorization');
    expect(ndjson).toContain(
      '"resolvedUrl":"https://api.example.com/users?api_key=%5BREDACTED%5D"'
    );
    expect(ndjson).not.toContain('plaintext-secret');
  });
});

describe('buildExportFile', () => {
  it('builds a .har with application/json mime type and stringified HAR', () => {
    const file = buildExportFile('har', [makeEntry()]);
    expect(file.filename).toMatch(/\.har$/);
    expect(file.mimeType).toBe('application/json');
    expect(JSON.parse(file.contents).log.version).toBe('1.2');
  });

  it('builds a .ndjson with application/x-ndjson mime type', () => {
    const file = buildExportFile('ndjson', [makeEntry()]);
    expect(file.filename).toMatch(/\.ndjson$/);
    expect(file.mimeType).toBe('application/x-ndjson');
    expect(() => JSON.parse(file.contents)).not.toThrow();
  });

  it('builds a .sh batch with shebang, and goes on after a failed request', () => {
    const file = buildExportFile('curl', [makeEntry()]);
    expect(file.filename).toMatch(/\.sh$/);
    expect(file.mimeType).toBe('text/x-shellscript');
    expect(file.contents.startsWith('#!/usr/bin/env bash\nset -uo pipefail\n')).toBe(true);
    expect(file.contents).toContain('curl -X GET');
  });

  it('encodes the timestamp in the filename so concurrent exports differ', () => {
    const file = buildExportFile('har', [makeEntry()]);
    // ISO timestamp with `:` and `.` replaced by `-`.
    expect(file.filename).toMatch(
      /^restura-console-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.har$/
    );
  });
});

describe('multipart requests', () => {
  const form = (headers: Record<string, string>) =>
    makeEntry({
      request: {
        method: 'POST',
        url: 'https://api.example.com/upload',
        headers,
        bodyType: 'form-data',
        formData: [
          { name: 'note', value: 'hello' },
          { name: 'doc', value: '', fileName: 'a.pdf' },
        ],
      },
    });

  it('exports the fields and file names to HAR', () => {
    const postData = (headers: Record<string, string>) =>
      entriesToHar([form(headers)]).log.entries[0]?.request.postData;
    expect(postData({})).toEqual({
      mimeType: 'multipart/form-data',
      text: '',
      params: [
        { name: 'note', value: 'hello' },
        { name: 'doc', fileName: 'a.pdf' },
      ],
    });
    expect(postData({ 'Content-Type': 'multipart/mixed' })?.mimeType).toBe('multipart/mixed');
  });
});

it('downloads the file under its own name and lets go of the blob', () => {
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    clicked.push(this.download);
  });
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  downloadExportFile(buildExportFile('ndjson', [makeEntry()]));
  expect(clicked).toEqual([expect.stringMatching(/\.ndjson$/)]);
  expect(document.querySelector('a[download]')).toBeNull();
  vi.restoreAllMocks();
});

it('counts the entries a cURL batch cannot hold', () => {
  const file = buildExportFile('curl', [makeEntry(), makeEntry({ id: 'e2', protocol: 'grpc' })]);
  expect(file.excludedEntries).toBe(1);
  expect(file.filename).toMatch(/\.sh$/);
});
