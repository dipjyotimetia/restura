/**
 * Sandboxed iframe that renders a Postman-style `pm.visualizer.set` payload.
 *
 * Security model:
 *  - The iframe uses `sandbox="allow-scripts"` ONLY. Combining
 *    `allow-scripts` with `allow-same-origin` is forbidden by the HTML5
 *    spec for sandbox boundaries — together they defeat the isolation —
 *    so we never set both.
 *  - The frame loads `public/visualizer-sandbox.html`, not a `srcdoc`: a
 *    srcdoc document inherits the app's CSP, which blocks inline scripts.
 *    That page has its own strict CSP — no outbound network
 *    (`default-src 'none'`), inline scripts/styles and `data:` images only —
 *    and writes the composed HTML it receives by postMessage into itself, so
 *    the policy stays in force. A template that injects
 *    `<img src=x onerror=fetch(...)>` cannot reach attacker-controlled hosts.
 *  - The app's own CSP (`frame-src`) stops a template from navigating the
 *    frame to another origin.
 *  - The composed HTML is capped at 1MB; oversized payloads render an
 *    explanatory placeholder instead of refusing silently.
 *
 * Postman-compatibility:
 *  - Inside the iframe we synthesise a tiny `pm` object exposing
 *    `getData() → JSON-parsed data`. That mirrors what Postman's
 *    visualizer harness provides to template authors.
 */
import { useMemo, useRef } from 'react';

interface VisualizerFrameProps {
  template: string;
  data: unknown;
  /** Optional class for sizing — the iframe inherits height from its parent. */
  className?: string;
}

const MAX_HTML_BYTES = 1024 * 1024;

/** Same policy as `public/visualizer-sandbox.html` (checked by a test). */
export const VISUALIZER_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; " +
  'img-src data:; ' +
  'font-src data:; ' +
  "form-action 'none'; " +
  "base-uri 'none'";

/** Relative on desktop (file://), root-absolute on web, like every built asset. */
const SANDBOX_URL = `${import.meta.env.BASE_URL}visualizer-sandbox.html`;

/**
 * Build the document the frame shows. The pm-shim runs BEFORE the user's template
 * so any inline `<script>` in the template can already call `pm.getData()`.
 * `data` is JSON-stringified and embedded as a JS literal, so the shim
 * hands the template back the original value (a string stays a string,
 * not a quoted-string).
 */
export function composeVisualizerHtml(template: string, data: unknown): string {
  let dataJson: string;
  try {
    // JSON.stringify(undefined) is undefined; keep the literal `undefined`.
    dataJson = JSON.stringify(data) ?? 'undefined';
  } catch {
    dataJson = 'null';
  }
  // Inline <script>: stop `</script>`, `<!--` and friends in the data from
  // ending the block. The escapes are valid JS string/JSON escapes, so the
  // literal still evaluates to the original value.
  dataJson = dataJson
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${VISUALIZER_CSP}">
<style>
  html, body { margin: 0; padding: 12px; font-family: system-ui, sans-serif; color: var(--vis-fg, #111); background: var(--vis-bg, #fff); }
</style>
<script>
  // Postman-shape pm.visualizer harness — exposes getData() / __data__.
  (function () {
    var __raw = ${dataJson};
    window.pm = window.pm || {};
    window.pm.getData = function () { return __raw; };
  })();
</script>
</head><body>
${template}
</body></html>`;
}

function SandboxFrame({ html, className }: { html: string; className: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const sentRef = useRef(false);
  // Only the first load is the sandbox page asking for its content. Writing the
  // template fires `load` again, and so would a template that reloads itself.
  const handleLoad = () => {
    if (sentRef.current) return;
    sentRef.current = true;
    // The sandboxed page has an opaque origin, so there is no origin to name.
    frameRef.current?.contentWindow?.postMessage({ type: 'restura:visualize', html }, '*');
  };
  return (
    <iframe
      ref={frameRef}
      // NEVER add `allow-same-origin` — combining it with `allow-scripts`
      // defeats the sandbox. This is the load-bearing security boundary.
      sandbox="allow-scripts"
      title="Visualization"
      src={SANDBOX_URL}
      onLoad={handleLoad}
      className={className}
    />
  );
}

export function VisualizerFrame({ template, data, className }: VisualizerFrameProps) {
  const html = useMemo(() => composeVisualizerHtml(template ?? '', data), [template, data]);

  if (html.length > MAX_HTML_BYTES) {
    return (
      <div className={`p-4 text-sm text-muted-foreground ${className ?? ''}`}>
        Visualization payload exceeds the 1 MB safety cap; rendering skipped.
      </div>
    );
  }

  // Keyed by content: a new visualization gets a new, empty sandbox page.
  return (
    <SandboxFrame key={html} html={html} className={`w-full h-full border-0 ${className ?? ''}`} />
  );
}
