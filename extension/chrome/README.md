# Restura Capture (Chrome extension)

Capture real **multi-protocol** browser traffic — HTTP, GraphQL, WebSocket, SSE, and gRPC-web — and turn it into a [Restura](https://restura.dev) collection (or a plain HAR file). This is Restura's answer to Postman Interceptor, built to win on Restura's home turf: protocols beyond plain HTTP, secrets that never leak, and a clean path into the desktop app's collection/AI workbench.

See [ADR 0024 — Browser Capture Extension](../../docs/adr/0024-browser-capture-extension.md) for the design rationale.

> **Phase 1 status.** Targets are **Standalone export** + **Send to Desktop** only. Web-app messaging and a CORS bridge for the web SPA are deferred to later phases.

## Why `chrome.debugger`

MV3's `chrome.webRequest` cannot see response bodies, so rich capture uses the **Chrome DevTools Protocol** (`chrome.debugger`). One attachment, to the tab you pick and the workers and cross-origin frames it starts, streams CDP Network / WebSocket / EventSource events through Restura's shared capture pipeline. The yellow "is debugging this browser" banner is the visible cost of seeing response bodies.

## How it works

The entire capture pipeline lives in [`shared/capture/`](../../shared/capture) — the same backend-agnostic, Zod-typed core the desktop app uses, so the extension and Restura share exactly one audited redaction path (mirrors the `shared/protocol/` pattern).

```
chrome.debugger (CDP)  →  shared/capture/cdp-normalizer  →  CapturedExchange[]
                                                              │
                              shared/capture/secret-extractor (redact → {{name}})
                                                              │
                          ┌───────────────────────────────────┴─────────────────┐
                          ▼                                                       ▼
                shared/capture/to-opencollection                    bridge-client → 127.0.0.1
                shared/capture/to-har  (standalone file export)     (Send to Desktop)
```

- **Service worker** (`src/background/`) owns the single per-tab debugger attachment, feeds events through the shared normalizer, redacts secrets as exchanges complete, and persists the redacted session to `chrome.storage.session` so an MV3 worker restart mid-capture loses nothing (it re-seeds the normalizer and re-attaches on startup). That storage holds 10 MB, so [`session-budget`](../../shared/capture/session-budget.ts) keeps the session under 8 MB: response bodies are cut at 1 MB and larger request bodies left out, then the oldest response bodies are left out, then the oldest requests. The panel says when that happened.
- **UI** — side panel (`src/sidepanel/`, the request list + start/stop; a new capture adds to the list until **Clear**, export and send use the requests the filters show, and page assets are hidden by default), popup (`src/popup/`), and options page (`src/options/`, where you paste the desktop pairing code).
- **Sinks** (`src/lib/export-actions.ts`, `src/lib/bridge-client.ts`) — standalone OpenCollection/HAR download (no Restura required), or push to the running desktop app.

### Send to Desktop

The desktop app (Settings → Data → Browser capture bridge) starts a **127.0.0.1-only** receiver and shows a `<port>:<token>` pairing code, new each time the bridge starts. Paste it into this extension's options page (**Pair desktop** in the side panel); the requests of a session, without their responses, are then POSTed to `http://127.0.0.1:<port>/ingest` with the bearer token. The token never leaves the extension except over loopback, and the desktop app shows a **confirmation dialog** before importing — never a silent import.

## Security

- `chrome.debugger` attaches only to the **user-selected tab** and detaches on stop, tab close, or worker teardown.
- **Redaction precedes every persistence, export, and transmit.** `secret-extractor` works by name (headers, query, form, multipart and JSON fields that are named like a credential, using the app's own rule) and by shape (JWT / Bearer / `key=val` / prefixed provider tokens). Request secrets become `{{name}}` variables; the rest is masked. Completeness is enforced by a security regression test (`tests/security/capture-redaction.test.ts`).
- The desktop bridge is hardened with loopback bind, per-pairing bearer token, `Origin`/`Host` loopback validation (DNS-rebind / CSRF defence), Zod payload validation, and a body-size cap.

## Permissions

Declared in `public/manifest.json` (MV3, `minimum_chrome_version` 125, the first with debugger sessions for workers and frames):

| Permission                             | Why                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `debugger`                             | CDP capture of request/response bodies (the core capability). Needs no host permission to attach. |
| `sidePanel`                            | The capture UI                                                                                    |
| `storage`                              | Persist the in-progress session + the desktop pairing                                             |
| `host_permissions: http://127.0.0.1/*` | Loopback only — POST captured sessions to the Restura desktop bridge (Send to Desktop)            |

> **Least privilege.** Capture itself runs through `chrome.debugger`, which needs
> no host permission — so the extension does **not** request `<all_urls>`. The only
> host permission is loopback (`127.0.0.1`) for the optional Send-to-Desktop bridge.
> Cookie context is still captured via the CDP `Cookie`/`Set-Cookie` headers, so no
> `cookies` permission is needed, and reading the active tab's id needs no `tabs`
> permission.

## Development

This is an npm workspace (`@restura/extension`). Build is a plain Vite multi-entry MV3 build — [`@crxjs/vite-plugin`](https://github.com/crxjs/chrome-extension-tools) is avoided until it supports Vite 8, so there's no extension HMR but the build is version-proof.

```bash
# From the repo root
npm run build  --workspace @restura/extension      # one-shot build → extension/chrome/dist
npm run dev    --workspace @restura/extension       # vite build --watch
npm run type-check --workspace @restura/extension

# e2e (loads the real unpacked bundle in headless Chromium)
npm run test:e2e:extension
```

Then load the unpacked extension in Chrome: **chrome://extensions** → enable Developer mode → **Load unpacked** → select `extension/chrome/dist`.

> **Note on e2e.** `e2e/extension-capture.spec.ts` covers the UI → storage → shared-export path with an injected session, and records a live page through `chrome.debugger` (Chrome allows it next to Playwright's own CDP connection).

## License

MIT
