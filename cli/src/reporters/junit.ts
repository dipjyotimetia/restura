import { grpcDetailLines, grpcStreamNote } from './grpc-details.js';
import { type ReportedRunResult, redactRunResult } from './redact.js';
import type { Reporter, RunResult } from './types.js';
import { writeReportFile } from './writeReportFile.js';

/**
 * Writes a JUnit XML report compatible with most CI systems (Jenkins,
 * GitLab CI, CircleCI, GitHub Actions test reporting actions, etc.).
 *
 * Each request becomes a `<testcase>`. Non-2xx responses become `<failure>`,
 * fetcher / network errors become `<error>`, a request a pre-request script
 * skipped (`pm.execution.skipRequest()`) becomes `<skipped/>`, and the surrounding `<testsuite>`
 * carries the aggregate counts for at-a-glance CI dashboards.
 */
export class JUnitReporter implements Reporter {
  private readonly outputPath: string;

  constructor(outputPath: string) {
    this.outputPath = outputPath;
  }

  async onEnd(result: RunResult): Promise<void> {
    await writeReportFile(this.outputPath, renderJUnitXml(result));
  }
}

/**
 * Strip XML-1.0-illegal control chars (upstream error bodies can carry them and
 * make the document non-well-formed), then entity-escape.
 */
export function escapeXml(s: string): string {
  return s
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Every `pm.test` of the request was skipped (declared with no callback). */
function onlySkippedTests(r: { assertions?: ReadonlyArray<{ skipped?: boolean }> }): boolean {
  const assertions = r.assertions ?? [];
  return assertions.length > 0 && assertions.every((a) => a.skipped === true);
}

export function renderJUnitXml(result: RunResult): string {
  const ms = (n: number) => (n / 1000).toFixed(3);

  // Error and assertion text is a CI artifact too: render the redacted projection.
  const reported = redactRunResult(result);
  const failureDetail = (r: ReportedRunResult['requests'][number]): string => {
    const failed = (r.assertions ?? []).filter((a) => !a.passed);
    if (failed.length === 0) return '';
    return failed.map((a) => `${a.name}${a.error ? `: ${a.error}` : ''}`).join('\n');
  };
  // gRPC status details (#1100) and a stream-window note (#1099), one line each.
  const grpcDetail = (r: ReportedRunResult['requests'][number]): string => {
    const details = grpcDetailLines(r.grpcStatus?.details);
    const lines = details.length > 0 ? ['gRPC status details:', ...details] : [];
    const note = grpcStreamNote(r.grpcStream);
    return [...lines, ...(note ? [note] : [])].join('\n');
  };

  const cases = reported.requests
    .map((r) => {
      const cls = escapeXml(r.kind ?? r.request.type);
      // Disambiguate data-driven iterations — without this, N rows of the same
      // request collapse to identical classname.name and CI consumers drop all
      // but one.
      const suffix = r.iteration !== undefined ? ` [iter ${r.iteration}]` : '';
      const name = escapeXml(r.request.request.name + suffix);
      const time = ms(r.durationMs);
      const failed = (r.assertions ?? []).filter((a) => !a.passed);

      if (r.errorMessage) {
        const detail = escapeXml(
          [r.errorMessage, grpcDetail(r), failureDetail(r)].filter(Boolean).join('\n')
        );
        return `    <testcase classname="${cls}" name="${name}" time="${time}"><error message="${escapeXml(r.errorMessage)}">${detail}</error></testcase>`;
      }
      if (!r.passed) {
        const violations = r.contract?.status === 'fail' ? r.contract.violations.length : 0;
        const msg =
          violations > 0
            ? `${violations} contract violation(s)` +
              (failed.length > 1 ? `, ${failed.length - 1} assertion(s) failed` : '')
            : failed.length > 0
              ? `${failed.length} assertion(s) failed`
              : `HTTP ${r.status}`;
        const detail = escapeXml([grpcDetail(r), failureDetail(r)].filter(Boolean).join('\n'));
        return `    <testcase classname="${cls}" name="${name}" time="${time}"><failure message="${escapeXml(msg)}">${detail}</failure></testcase>`;
      }
      if (r.skipped) {
        return `    <testcase classname="${cls}" name="${name}" time="${time}"><skipped/></testcase>`;
      }
      if (onlySkippedTests(r)) {
        const count = (r.assertions ?? []).length;
        return `    <testcase classname="${cls}" name="${name}" time="${time}"><skipped message="${count} pm.test(s) skipped"/></testcase>`;
      }
      const note = r.recovered ? `recovered from: ${r.recovered}` : grpcStreamNote(r.grpcStream);
      return note
        ? `    <testcase classname="${cls}" name="${name}" time="${time}"><system-out>${escapeXml(note)}</system-out></testcase>`
        : `    <testcase classname="${cls}" name="${name}" time="${time}"/>`;
    })
    .join('\n');

  // Items the CLI could not run: one skipped testcase each, with the reason.
  const skippedCases = (result.skippedItems ?? [])
    .map(
      (i) =>
        `    <testcase classname="${escapeXml(i.type)}" name="${escapeXml(i.path)}" time="0.000"><skipped message="${escapeXml(i.reason)}"/></testcase>`
    )
    .join('\n');
  // An interrupted run (Ctrl-C, CI timeout) and a run where nothing ran (the
  // filters matched nothing) both exit 1; a CI job that gates on this file
  // alone must not read either as a pass.
  const runError = result.interrupted
    ? 'The run was interrupted before every request ran.'
    : result.summary.total === 0
      ? 'No requests ran (check the collection and --folder / --include / --exclude).'
      : undefined;
  const runErrorCase = runError
    ? `    <testcase classname="restura" name="${result.interrupted ? 'run interrupted' : 'no requests ran'}" time="0.000"><error message="${escapeXml(runError)}"/></testcase>`
    : '';
  const allCases = [cases, skippedCases, runErrorCase].filter(Boolean).join('\n');

  const timestamp = new Date(result.meta.startedAt).toISOString();
  // A skip whose pre-request script failed is reported as an error above, not a skip.
  const skipped =
    result.requests.filter((r) => !r.errorMessage && r.passed && (r.skipped || onlySkippedTests(r)))
      .length + (result.skippedItems?.length ?? 0);
  const extra = runError ? 1 : 0;
  const counts =
    `tests="${result.summary.total + (result.skippedItems?.length ?? 0) + extra}" failures="${result.summary.failed}" ` +
    `errors="${result.summary.errored + extra}" time="${ms(result.durationMs)}" skipped="${skipped}"`;

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<testsuites name="${escapeXml(result.meta.collectionName)}" ${counts}>`,
    `  <testsuite name="${escapeXml(result.meta.collectionName)}" ${counts} timestamp="${timestamp}">`,
    allCases,
    `  </testsuite>`,
    `</testsuites>`,
  ].join('\n');
}
