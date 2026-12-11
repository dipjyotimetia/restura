/**
 * #1100 — every CLI reporter shows a gRPC error's google.rpc status details,
 * scrubbed and bounded; #1099 — a server stream's dropped-message note.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../../runner/collectionLoader';
import { formatRequestLine } from '../format';
import { grpcDetailLines, MAX_DETAIL_LINE_CHARS, MAX_RENDERED_DETAILS } from '../grpc-details';
import { renderHtml } from '../html';
import { JsonReporter } from '../json';
import { renderJUnitXml } from '../junit';
import type { RequestRunResult, RunResult } from '../types';

const ESC = String.fromCharCode(27);
const stripAnsi = (s: string): string => s.replace(new RegExp(`${ESC}\\[[0-9;]*m`, 'g'), '');

const TOKEN = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl';

const grpcReq: LoadedRequest = {
  relativePath: 'users/get.grpc.yaml',
  folderPath: ['users'],
  type: 'grpc',
  request: {
    id: 'g',
    name: 'GetUser',
    type: 'grpc',
    methodType: 'unary',
    url: 'https://api.example.com',
    service: 'users.v1.UserService',
    method: 'GetUser',
    metadata: [],
    message: '{}',
    auth: { type: 'none' },
  },
};

const details = [
  {
    type: 'google.rpc.BadRequest',
    value: { fieldViolations: [{ field: 'id', description: 'must be set' }] },
  },
  { type: 'google.rpc.DebugInfo', value: { detail: `upstream said ${TOKEN}` } },
  { type: 'acme.v1.Custom', raw: 'AAECAw==' },
];

function failed(over: Partial<RequestRunResult> = {}): RequestRunResult {
  return {
    request: grpcReq,
    status: 500,
    passed: false,
    durationMs: 12,
    bodyBytes: 0,
    errorMessage: 'gRPC INVALID_ARGUMENT: bad id',
    grpcStatus: { code: 3, message: 'INVALID_ARGUMENT', details },
    ...over,
  };
}

function run(requests: RequestRunResult[]): RunResult {
  return {
    meta: { collectionName: 'Users', collectionDir: '/x', startedAt: 1 },
    durationMs: 20,
    requests,
    summary: { total: requests.length, passed: 0, failed: 0, errored: requests.length },
  };
}

describe('grpcDetailLines', () => {
  it('renders type + decoded fields, a byte count for undecoded ones, and scrubs tokens', () => {
    const lines = grpcDetailLines(details);
    expect(lines[0]).toBe(
      'google.rpc.BadRequest: {"fieldViolations":[{"field":"id","description":"must be set"}]}'
    );
    expect(lines[1]).toMatch(/^google\.rpc\.DebugInfo: /);
    expect(lines[1]).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(lines[2]).toBe('acme.v1.Custom: (not decoded, 4 bytes)');
  });

  it('is bounded: a few lines, each capped, with a count of the rest', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      type: `t${i}`,
      value: { s: 'x'.repeat(1000) },
    }));
    const lines = grpcDetailLines(many);
    expect(lines).toHaveLength(MAX_RENDERED_DETAILS + 1);
    expect(lines.at(-1)).toBe(`… ${9 - MAX_RENDERED_DETAILS} more detail(s)`);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(MAX_DETAIL_LINE_CHARS);
  });
});

describe('status details in every reporter (#1100)', () => {
  it('console / tui: one indented line per detail under the error', () => {
    const text = stripAnsi(formatRequestLine(failed()));
    expect(text).toContain('gRPC INVALID_ARGUMENT: bad id');
    expect(text).toContain('google.rpc.BadRequest: {"fieldViolations"');
    expect(text).toContain('acme.v1.Custom: (not decoded, 4 bytes)');
    expect(text).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('JSON: structured details, token-scrubbed, valid against the run-result schema', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'restura-grpc-json-'));
    const out = join(dir, 'r.json');
    const stream = { received: 1500, retained: 1000, dropped: 500 };
    await new JsonReporter(out).onEnd(run([failed({ grpcStream: stream })]));
    const json = JSON.parse(readFileSync(out, 'utf8'));
    const reported = json.requests[0];
    expect(reported.grpcStatus.code).toBe(3);
    expect(reported.grpcStatus.details[0]).toEqual(details[0]);
    expect(reported.grpcStatus.details[2]).toEqual(details[2]);
    expect(JSON.stringify(reported)).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(reported.grpcStream).toEqual(stream);

    const schema = JSON.parse(
      await readFile(join(__dirname, '../../../../docs/cli/run-result.schema.json'), 'utf8')
    );
    const validate = new Ajv2020({ strict: true }).compile(schema);
    expect(validate(json)).toBe(true);
    expect(validate.errors ?? []).toEqual([]);
  });

  it('JUnit: details in the <error> body', () => {
    const xml = renderJUnitXml(run([failed()]));
    expect(xml).toContain('gRPC status details:');
    expect(xml).toContain('google.rpc.BadRequest: {&quot;fieldViolations&quot;');
    expect(xml).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  it('JUnit: details in the <failure> body when a script asserted instead', () => {
    const xml = renderJUnitXml(
      run([
        failed({
          errorMessage: undefined,
          assertions: [{ name: 'is OK', passed: false, error: 'expected 3 to equal 0' }],
        }),
      ])
    );
    expect(xml).toMatch(/<failure message="1 assertion\(s\) failed">gRPC status details:/);
  });

  it('HTML: a details list under the error, escaped and scrubbed', () => {
    const html = renderHtml(
      run([failed({ grpcStatus: { code: 3, message: 'X', details: [{ type: '<b>t</b>' }] } })])
    );
    expect(html).toContain('gRPC status details');
    expect(html).toContain('<li><code>&lt;b&gt;t&lt;/b&gt;</code></li>');
    const withToken = renderHtml(run([failed()]));
    expect(withToken).toContain('google.rpc.BadRequest');
    expect(withToken).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });
});

describe('server-stream window note (#1099)', () => {
  const streamed = (dropped: number): RequestRunResult => ({
    request: { ...grpcReq, request: { ...grpcReq.request, methodType: 'server-streaming' } },
    status: 200,
    passed: true,
    durationMs: 30,
    bodyBytes: 100,
    grpcStatus: { code: 0, message: 'OK' },
    grpcStream: { received: 1200, retained: 1200 - dropped, dropped },
  });

  it('says how many messages the window dropped, in the console, JUnit and HTML', () => {
    expect(stripAnsi(formatRequestLine(streamed(200)))).toContain(
      '200 of 1200 messages dropped past the retention window; the 1000 most recent are kept'
    );
    expect(renderJUnitXml(run([streamed(200)]))).toContain('<system-out>gRPC stream: 200 of 1200');
    expect(renderHtml(run([streamed(200)]))).toContain('200 of 1200 messages dropped');
  });

  it('adds nothing when no message was dropped', () => {
    expect(stripAnsi(formatRequestLine(streamed(0)))).not.toContain('gRPC stream');
    expect(renderJUnitXml(run([streamed(0)]))).not.toContain('system-out');
  });
});
