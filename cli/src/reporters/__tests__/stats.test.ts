import { describe, expect, it } from 'vitest';
import type { LoadedRequest } from '../../runner/collectionLoader';
import { formatLatencyStatsReport } from '../stats';
import type { RequestRunResult, RunResult } from '../types';

const fakeReq = (): LoadedRequest => ({
  filePath: '/x/y.http.yaml',
  relativePath: 'y.http.yaml',
  folderPath: [],
  type: 'http',
  request: {
    id: '1',
    name: 'req',
    type: 'http',
    method: 'GET',
    url: '/',
    headers: [],
    params: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  } as never,
});

function result(durations: number[], statuses: number[]): RunResult {
  return {
    meta: { collectionName: 'My', collectionDir: '/x', startedAt: 1 },
    durationMs: 1000,
    requests: durations.map(
      (d, i) =>
        ({
          request: fakeReq(),
          status: statuses[i] ?? 200,
          passed: true,
          durationMs: d,
          bodyBytes: 0,
        }) as RequestRunResult
    ),
    summary: { total: durations.length, passed: durations.length, failed: 0, errored: 0 },
  };
}

describe('formatLatencyStatsReport', () => {
  it('reports percentiles and request count', () => {
    const out = formatLatencyStatsReport(result([10, 20, 30, 40], [200, 200, 200, 200]));
    expect(out).toContain('Latency stats — My');
    expect(out).toContain('requests 4');
    expect(out).toContain('p95');
    expect(out).toContain('rps');
  });

  it('counts 4xx/5xx and transport errors as errors', () => {
    const out = formatLatencyStatsReport(result([10, 20, 30], [200, 404, 0]));
    expect(out).toContain('errors   2');
  });

  it('treats gRPC code 0 as success even when status is 0', () => {
    const grpcResult: RunResult = {
      meta: { collectionName: 'G', collectionDir: '/x', startedAt: 1 },
      durationMs: 1000,
      requests: [
        {
          request: fakeReq(),
          status: 0,
          passed: true,
          durationMs: 5,
          bodyBytes: 0,
          grpcStatus: { code: 0, message: 'OK' },
        } as RequestRunResult,
        {
          request: fakeReq(),
          status: 0,
          passed: false,
          durationMs: 5,
          bodyBytes: 0,
          grpcStatus: { code: 14, message: 'unavailable' },
        } as RequestRunResult,
      ],
      summary: { total: 2, passed: 1, failed: 1, errored: 0 },
    };
    const out = formatLatencyStatsReport(grpcResult);
    expect(out).toContain('errors   1'); // only the code-14 one
  });

  it('excludes skipped and not-sent requests from samples and errors', () => {
    const base = result([10, 20, 0, 0], [200, 200, 0, 0]);
    base.requests[2] = { ...base.requests[2]!, skipped: true };
    base.requests[3] = { ...base.requests[3]!, passed: false, notSent: true, errorMessage: 'x' };
    const out = formatLatencyStatsReport(base);
    expect(out).toContain('requests 2');
    expect(out).toContain('errors   0');
    expect(out).toContain('min      10.0 ms');
  });
});
