import { passedCount, statusLabel } from './format.js';
import { grpcDetailLines, grpcStreamNote } from './grpc-details.js';
import { redactRunResult } from './redact.js';
import type { Reporter, RunResult } from './types.js';
import { writeReportFile } from './writeReportFile.js';

/**
 * Writes a self-contained HTML report — single file, inline CSS, no external
 * fetches. Designed to be uploaded as a CI artifact and opened directly in a
 * browser. The RunResult is also embedded as a `<script
 * type="application/json">` block so downstream tooling can re-parse without
 * needing the JSON reporter alongside — with requests redacted as in the JSON
 * report (`redact.ts`).
 */
export class HtmlReporter implements Reporter {
  private readonly outputPath: string;

  constructor(outputPath: string) {
    this.outputPath = outputPath;
  }

  async onEnd(result: RunResult): Promise<void> {
    await writeReportFile(this.outputPath, renderHtml(result));
  }
}

/**
 * Escape JSON that's about to be embedded inside `<script type="application/json">`.
 *
 * Without this, a request name like `</script><script>evil()</script>` would
 * pass through `JSON.stringify` unchanged, breaking out of the JSON island and
 * executing as JS in the browser. Escaping `<` and `>` to their unicode escapes
 * keeps the string a valid JSON literal while preventing parser breakout — it
 * survives `JSON.parse(...)` round-trip identically.
 */
function escapeJsonForHtml(json: string): string {
  return json.replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function renderHtml(result: RunResult): string {
  const escapeHtml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Every surface of the page — the table and the JSON island — renders the
  // redacted projection, so error text in the table is scrubbed too.
  const reported = redactRunResult(result);
  const rows = reported.requests
    .map((r) => {
      const skipped = r.skipped && r.passed;
      const statusClass = skipped ? 'skip' : r.passed ? 'pass' : r.errorMessage ? 'err' : 'fail';
      const statusText = r.errorMessage ? 'ERROR' : statusLabel(r).toUpperCase();
      const failedTests = (r.assertions ?? []).filter((test) => !test.passed);
      const reasons = failedTests.map(({ name, error }) => (error ? `${name}: ${error}` : name));
      // Nothing was asserted, so the answer itself is why the row is red.
      if (!r.passed && !r.errorMessage && reasons.length === 0 && r.status > 0) {
        reasons.push(`HTTP ${r.status}`);
      }
      const details = grpcDetailLines(r.grpcStatus?.details);
      const note = grpcStreamNote(r.grpcStream);
      const errorRow = [
        r.errorMessage ? `<div class="err-msg">${escapeHtml(r.errorMessage)}</div>` : '',
        ...reasons.map((reason) => `<div class="err-msg">${escapeHtml(reason)}</div>`),
        r.recovered ? `<div class="note">recovered from: ${escapeHtml(r.recovered)}</div>` : '',
        details.length > 0
          ? `<div class="grpc-details">gRPC status details<ul>${details.map((d) => `<li><code>${escapeHtml(d)}</code></li>`).join('')}</ul></div>`
          : '',
        note ? `<div class="note">${escapeHtml(note)}</div>` : '',
      ].join('');
      const method =
        r.kind?.toUpperCase() ?? r.request.request.method ?? r.request.type.toUpperCase();
      return `
    <tr class="${statusClass}">
      <td>${escapeHtml(r.request.request.name)}</td>
      <td>${escapeHtml(method)}</td>
      <td><code>${escapeHtml(r.request.relativePath)}</code></td>
      <td class="status">${statusText}</td>
      <td>${r.durationMs}ms</td>
    </tr>
    ${errorRow ? `<tr class="${statusClass}-detail"><td colspan="5">${errorRow}</td></tr>` : ''}`;
    })
    .join('');

  const skipped = (result.summary.skipped ?? 0) + (result.skippedItems?.length ?? 0);
  const skippedRows = (reported.skippedItems ?? [])
    .map(
      (i) => `
    <tr class="skip">
      <td>${escapeHtml(i.name)}</td>
      <td>${escapeHtml(i.type.toUpperCase())}</td>
      <td><code>${escapeHtml(i.path)}</code></td>
      <td class="status">SKIPPED</td>
      <td>${escapeHtml(i.reason)}</td>
    </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>${escapeHtml(result.meta.collectionName)} — Restura CLI Report</title>
<style>
:root { color-scheme: light dark; }
body { font: 14px/1.45 system-ui, -apple-system, sans-serif; max-width: 1100px; margin: 2rem auto; padding: 0 1rem; }
header { display: flex; align-items: baseline; justify-content: space-between; border-bottom: 1px solid #8884; padding-bottom: 1rem; margin-bottom: 1rem; }
h1 { margin: 0; font-size: 1.5rem; }
.summary { font-size: 0.9rem; color: #888; }
.summary .pass { color: #22c55e; font-weight: 600; }
.summary .fail { color: #ef4444; font-weight: 600; }
.summary .err { color: #f59e0b; font-weight: 600; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 0.5rem 0.75rem; text-align: left; border-bottom: 1px solid #8882; }
th { font-weight: 600; font-size: 0.85rem; text-transform: uppercase; color: #888; }
tr.pass .status { color: #22c55e; }
tr.fail .status { color: #ef4444; }
tr.err .status { color: #f59e0b; }
tr.skip .status { color: #888; }
.err-msg { background: #ef44441a; padding: 0.5rem; border-radius: 4px; font-family: ui-monospace, monospace; font-size: 0.85rem; }
.grpc-details { margin-top: 0.35rem; font-size: 0.85rem; color: #888; }
.grpc-details ul { margin: 0.25rem 0 0; padding-left: 1.25rem; }
.note { margin-top: 0.35rem; font-size: 0.85rem; color: #888; }
code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.85rem; }
</style></head>
<body>
<header>
  <h1>${escapeHtml(result.meta.collectionName)}</h1>
  <div class="summary">
    <span class="pass">${passedCount(result)} passed</span> ·
    <span class="fail">${result.summary.failed} failed</span> ·
    <span class="err">${result.summary.errored} errored</span>${
      result.interrupted
        ? ' · <span class="fail">run interrupted</span>'
        : result.summary.total === 0
          ? ' · <span class="fail">no requests ran</span>'
          : ''
    }
    ${skipped > 0 ? `· <span>${skipped} skipped</span>` : ''}
    · ${(result.durationMs / 1000).toFixed(2)}s total
  </div>
</header>
<table>
  <thead>
    <tr><th>Name</th><th>Method</th><th>Path</th><th>Status</th><th>Time</th></tr>
  </thead>
  <tbody>${rows}${skippedRows}</tbody>
</table>
<script type="application/json" id="results">${escapeJsonForHtml(JSON.stringify(reported))}</script>
</body></html>`;
}
