# F. Scripts and rendering sandboxes

- **QuickJS (ADR-0015):** every runtime uses the shared caps in `shared/scripts/sandbox-limits.ts` (5 s sync / 30 s async, 64 MB memory, 1 MB stack). The interrupt handler is skipped only during the trusted bootstrap.
  - Host bridges are limited to `pm.sendRequest`, `pm.cookies` / jar, `pm.vault` and the judge. A new bridge is high-scrutiny.
  - `pm.sendRequest` goes through `executeProxiedRequest` and `checkHttpMethod` (same SSRF guard, header policy and transport), never a raw fetch.
  - The agent-lab QuickJS provider has no host bridges at all.
  - No `eval`, `new Function` or `vm` outside QuickJS.
- **Iframes:** the visualizer is `sandbox="allow-scripts"` with a `default-src 'none'` srcDoc CSP and a 1 MB cap. The response preview and DocsViewer use `sandbox=""`.
  - No iframe may combine `allow-scripts` with `allow-same-origin`.
  - postMessage handlers check source and origin.
- **HTML:** there is no `dangerouslySetInnerHTML` in `src/` today. A new one rendering response, collection, markdown or AI text is a finding unless it is sanitised.
  - Never interpolate `JSON.stringify` output into a `<script>` outside the sandbox.
