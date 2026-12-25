import { redactDiagnosticText } from '@shared/collection-run/evidence';
import type { CollectionRunResult } from './collectionRunner';

function escapeXml(value: string): string {
  return value.replace(
    /[<>&"']/g,
    (char) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char]!
  );
}

/** Sanitized, portable report shape. It intentionally contains no request or variable values. */
export function collectionRunReport(run: CollectionRunResult) {
  return {
    schemaVersion: 1,
    kind: 'restura.collection-run',
    id: run.id,
    collection: { id: run.collectionId, name: run.collectionName, scope: run.scopeName },
    startedAt: new Date(run.startedAt).toISOString(),
    durationMs: run.durationMs,
    outcome: run.outcome,
    summary: run.summary,
    configuration: run.configuration,
    requests: run.requests.map((request) => ({
      itemId: request.itemId,
      itemName: request.itemName,
      protocol: request.protocol,
      iteration: request.iteration,
      status: request.status,
      httpStatus: request.httpStatus,
      durationMs: request.durationMs,
      sizeBytes: request.sizeBytes,
      skippedReason: request.skippedReason
        ? redactDiagnosticText(request.skippedReason)
        : undefined,
      error: request.error ? redactDiagnosticText(request.error) : undefined,
      assertions: request.assertions.map((assertion) => ({
        name: assertion.name,
        passed: assertion.passed,
        error: assertion.error ? redactDiagnosticText(assertion.error) : undefined,
        ...(assertion.skipped ? { skipped: true } : {}),
      })),
      evidence: request.evidence,
    })),
  };
}

export function renderCollectionRunJson(run: CollectionRunResult): string {
  return `${JSON.stringify(collectionRunReport(run), null, 2)}\n`;
}

/**
 * A passed row whose every `pm.test` was skipped (no callback): reported as a
 * skip, as the CLI's JUnit does. Only a passed row — a failed one stays a failure.
 */
function onlySkippedTests(request: {
  status: string;
  assertions: ReadonlyArray<{ skipped?: boolean }>;
}): boolean {
  return (
    request.status === 'success' &&
    request.assertions.length > 0 &&
    request.assertions.every((a) => a.skipped === true)
  );
}

type ReportedRequest = ReturnType<typeof collectionRunReport>['requests'][number];

/** Why a row failed: its own error, each test and contract check that failed, or the answer. */
function failureText(request: ReportedRequest): string {
  if (request.error) return request.error;
  const failed = request.assertions.filter((a) => !a.passed && !a.skipped);
  if (failed.length > 0) return failed.map((a) => `${a.name}: ${a.error ?? 'failed'}`).join('; ');
  if (request.status !== 'failed') return '';
  return request.httpStatus ? `HTTP ${request.httpStatus}` : 'Request failed';
}

export function renderCollectionRunJUnit(run: CollectionRunResult): string {
  const report = collectionRunReport(run);
  const failures = report.requests.filter((request) => request.status === 'failed').length;
  const skipped = report.requests.filter(
    (request) => request.status === 'skipped' || onlySkippedTests(request)
  ).length;
  const cases = report.requests
    .map((request) => {
      // CI tools drop a second test case of the same name.
      const name =
        run.iterations > 1 ? `${request.itemName} [iter ${request.iteration}]` : request.itemName;
      const attrs = `name="${escapeXml(name)}" classname="${escapeXml(request.protocol)}" time="${(
        (request.durationMs ?? 0) / 1000
      ).toFixed(3)}"`;
      if (request.status === 'skipped') return `<testcase ${attrs}><skipped/></testcase>`;
      if (request.status === 'failed') {
        return `<testcase ${attrs}><failure message="${escapeXml(failureText(request))}"/></testcase>`;
      }
      if (onlySkippedTests(request)) {
        return `<testcase ${attrs}><skipped message="${request.assertions.length} pm.test(s) skipped"/></testcase>`;
      }
      return `<testcase ${attrs}/>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${escapeXml(report.collection.scope)}" tests="${report.requests.length}" failures="${failures}" skipped="${skipped}" time="${(
    report.durationMs / 1000
  ).toFixed(3)}">${cases}</testsuite>\n`;
}

export function renderCollectionRunHtml(run: CollectionRunResult): string {
  const report = collectionRunReport(run);
  const byIteration = run.iterations > 1;
  const rows = report.requests
    .map(
      (request) =>
        `<tr>${byIteration ? `<td>${request.iteration + 1}</td>` : ''}<td>${escapeXml(request.itemName)}</td><td>${escapeXml(request.protocol)}</td><td>${escapeXml(request.status)}</td><td>${request.httpStatus ?? ''}</td><td>${request.durationMs ?? ''}</td><td>${escapeXml(failureText(request))}</td></tr>`
    )
    .join('');
  return `<!doctype html><meta charset="utf-8"><title>${escapeXml(report.collection.scope)} — Restura run</title><style>body{font:14px system-ui;margin:2rem}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:.4rem;text-align:left}</style><h1>${escapeXml(report.collection.scope)}</h1><p>${report.summary.passed} passed · ${report.summary.failed} failed · ${report.durationMs}ms</p><table><thead><tr>${byIteration ? '<th>Iteration</th>' : ''}<th>Request</th><th>Protocol</th><th>Outcome</th><th>Status</th><th>ms</th><th>Error</th></tr></thead><tbody>${rows}</tbody></table>`;
}
