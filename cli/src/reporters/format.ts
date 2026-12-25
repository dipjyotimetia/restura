import { redactDiagnosticText } from '@shared/collection-run/evidence';
import { stripControl, stripControlKeepLayout } from '@shared/protocol/mcp-conformance-text';
import type { LoadedRequest } from '../runner/collectionLoader.js';
import { color } from '../ui/colors.js';
import { grpcDetailLines, grpcStreamNote } from './grpc-details.js';
import type { RequestRunResult, RunResult } from './types.js';

/**
 * Shared, pure formatters for the terminal reporters. `LiveReporter` and
 * `TuiReporter` both render request lines and the run summary; keeping the
 * format here means the two can't drift.
 */

/** A request's HTTP method, falling back to the protocol name for non-HTTP. */
export function methodOf(req: LoadedRequest): string {
  return ('method' in req.request ? req.request.method : undefined) ?? req.type.toUpperCase();
}

/** {@link methodOf}, or what the row is when it is not a request. */
export function rowLabel(r: RequestRunResult): string {
  return r.kind ? r.kind.toUpperCase() : methodOf(r.request);
}

/** The outcome in one word or number; `status` 0 says nothing about a row without a response. */
export function statusLabel(
  r: Pick<RequestRunResult, 'errorMessage' | 'skipped' | 'kind' | 'passed' | 'status'>
): string {
  if (r.errorMessage) return 'ERR';
  if (r.skipped) return 'skipped';
  return r.kind && r.status === 0 ? (r.passed ? 'ok' : 'failed') : String(r.status);
}

/** Requests that ran and passed; one a script skipped is counted as skipped. */
export function passedCount({ summary }: RunResult): number {
  return summary.passed - (summary.skipped ?? 0);
}

/**
 * One line for a request outcome: `  ✓ GET name — 200 (12ms)`, plus an error
 * line, the tests that failed, a gRPC error's status details and a stream-window note when present.
 */
export function formatRequestLine(r: RequestRunResult): string {
  const paint = r.errorMessage || r.recovered ? color.yellow : r.passed ? color.green : color.red;
  const skipped = r.skipped && r.passed;
  const icon = skipped ? color.dim('○') : paint(r.recovered ? '↻' : r.passed ? '✓' : '✗');
  const status = skipped ? color.dim(statusLabel(r)) : paint(statusLabel(r));
  // Names and error messages are untrusted (collection files, servers): only our
  // own SGR codes may reach the terminal.
  const line = `  ${icon} ${stripControl(rowLabel(r))} ${stripControl(r.request.request.name)} — ${status} ${color.dim(`(${r.durationMs}ms)`)}`;
  const extra: string[] = [];
  if (r.errorMessage) {
    extra.push(color.yellow(stripControlKeepLayout(redactDiagnosticText(r.errorMessage))));
  }
  if (r.recovered) {
    extra.push(color.yellow(stripControl(redactDiagnosticText(`recovered from: ${r.recovered}`))));
  }
  for (const test of r.assertions ?? []) {
    if (test.passed) continue;
    const reason = test.error ? `${test.name}: ${test.error}` : test.name;
    extra.push(color.red(`✗ ${stripControlKeepLayout(redactDiagnosticText(reason))}`));
  }
  // gRPC error details (#1100), already scrubbed and capped, one line each.
  for (const detail of grpcDetailLines(r.grpcStatus?.details)) {
    extra.push(color.dim(`  ${stripControl(detail)}`));
  }
  const note = grpcStreamNote(r.grpcStream);
  if (note) extra.push(color.dim(note));
  return [line, ...extra.map((text) => `    ${text}`)].join('\n');
}

/** The run totals line: `3/4 passed (1 failed, 0 errored) in 1.20s`. */
export function formatSummaryLine(result: RunResult): string {
  const { passed, failed, errored, total } = result.summary;
  const summary = `${passedCount(result)}/${total} passed`;
  const skipped = result.summary.skipped ? `, ${result.summary.skipped} skipped` : '';
  const notSent = result.summary.notSent ? `, ${result.summary.notSent} not sent` : '';
  // Green only for a run that passed: an empty run (nothing matched the
  // filters) and an interrupted one both exit 1.
  const ok = passed === total && total > 0 && !result.interrupted;
  const tail = result.interrupted
    ? ` — ${color.red('run interrupted')}`
    : total === 0
      ? ` — ${color.red('no requests ran')} (check the collection and --folder / --include / --exclude)`
      : '';
  return `${ok ? color.green(summary) : color.red(summary)} (${failed} failed, ${errored} errored${notSent}${skipped}) in ${(result.durationMs / 1000).toFixed(2)}s${tail}`;
}
