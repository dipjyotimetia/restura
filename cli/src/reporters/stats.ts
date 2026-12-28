import { computeLatencyStats } from '@shared/latencyStats';
import { stripControl } from '@shared/protocol/mcp-conformance-text';
import type { Reporter, RunResult } from './types.js';

/**
 * Count failures. gRPC carries its outcome in `grpcStatus.code` (0 = OK), where
 * `status` semantics differ — use that when present; otherwise treat HTTP
 * transport errors (0) and 4xx/5xx as failures.
 */
function errorCount(requests: RunResult['requests']): number {
  return requests.filter((r) =>
    r.grpcStatus ? r.grpcStatus.code !== 0 : r.status === 0 || r.status >= 400
  ).length;
}

/**
 * Requests that never went on the wire (skipped by a script, refused or
 * blocked before sending) carry status 0 and 0ms; counting them would add fake
 * zero-latency samples and phantom errors.
 */
function sentRequests(result: RunResult): RunResult['requests'] {
  return result.requests.filter((r) => !r.skipped && !r.notSent);
}

/**
 * Format a latency/throughput summary from a completed run. Pure (no I/O) so it
 * can be unit-tested; the reporter just prints it.
 */
export function formatLatencyStatsReport(result: RunResult): string {
  const sent = sentRequests(result);
  const durations = sent.map((r) => r.durationMs);
  const stats = computeLatencyStats(durations, result.durationMs, errorCount(sent));
  const row = (k: string, v: string) => `  ${k.padEnd(8)} ${v}`;
  const lines = [
    '',
    `Latency stats — ${stripControl(result.meta.collectionName)}`,
    row('requests', String(stats.count)),
    row('errors', String(stats.errors)),
    row('rps', stats.rps.toFixed(2)),
    row('min', `${stats.min.toFixed(1)} ms`),
    row('mean', `${stats.mean.toFixed(1)} ms`),
    row('p50', `${stats.p50.toFixed(1)} ms`),
    row('p90', `${stats.p90.toFixed(1)} ms`),
    row('p95', `${stats.p95.toFixed(1)} ms`),
    row('p99', `${stats.p99.toFixed(1)} ms`),
    row('max', `${stats.max.toFixed(1)} ms`),
  ];
  return lines.join('\n');
}

/** Prints latency percentiles + throughput at the end of a run. */
export class StatsReporter implements Reporter {
  onEnd(result: RunResult): void {
    console.log(formatLatencyStatsReport(result));
  }
}
