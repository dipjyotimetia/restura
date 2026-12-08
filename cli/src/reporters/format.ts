import { redactDiagnosticText } from '@shared/collection-run/evidence';
import { stripControl, stripControlKeepLayout } from '@shared/protocol/mcp-conformance-text';
import type { LoadedRequest } from '../runner/collectionLoader.js';
import { color } from '../ui/colors.js';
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

/** One line for a request outcome: `  ✓ GET name — 200 (12ms)` (+ an error line). */
export function formatRequestLine(r: RequestRunResult): string {
  const icon = r.errorMessage ? color.yellow('✗') : r.passed ? color.green('✓') : color.red('✗');
  const status = r.errorMessage
    ? color.yellow('ERR')
    : r.passed
      ? color.green(String(r.status))
      : color.red(String(r.status));
  // Names and error messages are untrusted (collection files, servers): only our
  // own SGR codes may reach the terminal.
  const line = `  ${icon} ${stripControl(methodOf(r.request))} ${stripControl(r.request.request.name)} — ${status} ${color.dim(`(${r.durationMs}ms)`)}`;
  return r.errorMessage
    ? `${line}\n    ${color.yellow(stripControlKeepLayout(redactDiagnosticText(r.errorMessage)))}`
    : line;
}

/** The run totals line: `3/4 passed (1 failed, 0 errored) in 1.20s`. */
export function formatSummaryLine(result: RunResult): string {
  const { passed, failed, errored, total } = result.summary;
  const summary = `${passed}/${total} passed`;
  const notSent = result.summary.notSent ? `, ${result.summary.notSent} not sent` : '';
  return `${passed === total ? color.green(summary) : color.red(summary)} (${failed} failed, ${errored} errored${notSent}) in ${(result.durationMs / 1000).toFixed(2)}s`;
}
