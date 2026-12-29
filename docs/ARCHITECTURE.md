# Restura — Architecture

## Overview

For a guided tour with lifecycle diagrams and runnable Quint models, see the [state-machine learning guide](learning/README.md) and [executable models](learning/models/README.md).

Restura is a multi-protocol API testing client that ships to three targets from one codebase: a **web application** (Cloudflare Pages + Workers), a **self-hostable Node/Docker server**, and an **Electron desktop app**. The same Vite-built React SPA is the renderer for all three; only the transport layer differs (chosen at runtime by `isElectron()`). The two HTTP backends — the Cloudflare Worker and the Node/Docker server — share a single Hono app via the `createApp(deps)` factory (see ADR 0009).

---

## High-Level Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                          Browser / Desktop                       │
│                                                                  │
│   ┌─────────────────────────────────────────────────────────┐   │
│   │          React SPA (shared renderer)                    │   │
│   │  Vite 8 · React 19 · React Router v7 (hash) · Zustand  │   │
│   └───────────────┬────────────────────┬────────────────────┘   │
│                   │ Web                │ Electron                │
│         isElectron() = false   isElectron() = true              │
│                   │                    │                         │
│   ┌───────────────▼────┐   ┌──────────▼──────────────────────┐  │
│   │  Cloudflare Worker │   │  Electron main process (Node.js) │  │
│   │  (Hono framework)  │   │  Native IPC handlers            │  │
│   └───────────────┬────┘   └──────────┬──────────────────────┘  │
│                   │                    │                         │
└───────────────────┼────────────────────┼─────────────────────────┘
                    │                    │
                    ▼                    ▼
             Target API / Service (HTTP, gRPC, WS, SSE, MCP...)
```

### Web path

```
User → Vite SPA → https://api.restura.dev/api/* → Cloudflare Worker (Hono) → Target API
```

The hosted Worker is its own deploy (`dist/web/restura/`, custom domain `api.restura.dev`). The SPA is a separate Pages project. A relative `/api/*` is the dev and self-host shape. It handles:

- HTTP proxying (`/api/proxy`)
- gRPC unary (`/api/grpc`). Connect server-streaming is browser-direct; gRPC-Web server-streaming is `/api/grpc-web`
- gRPC reflection (`/api/grpc/reflection`)
- gRPC-Web unary + server streaming (`/api/grpc-web`)
- MCP server proxy (`/api/mcp`)

SSRF guards in `shared/protocol/url-validation.ts` block private/localhost URLs in production. See [Shared Protocol Layer](#shared-protocol-layer) below — the same guard runs on the desktop side.

### Electron path

```
User → Vite SPA → window.electron (preload IPC) → main process handlers → Target API
```

The Electron main process exposes native handlers via a secure context-isolated preload script. No Worker is bundled. HTTP uses undici; other native protocols use Node `net` / `tls`.

---

## Shared Protocol Layer

### Goal

Each protocol (HTTP, gRPC, MCP, WebSocket, SSE, AI) is implemented **once** in `shared/protocol/`, not per-backend. The Worker, the Node/Docker server, and the Electron main process each supply only the transport: they call into the same orchestrator with the same validation rules, the same body builders, the same header sanitisers, and the same response shape. Before this refactor each protocol was duplicated across the backends and the copies had already drifted (notably the SSRF guard). The browser-capture extension reuses the same pattern via `shared/capture/` (see ADR 0024).

### Layout

```
shared/protocol/
  ├── types.ts              ── RequestSpec, Fetcher, ExecuteResult discriminated union
  ├── url-validation.ts     ── SSRF guard (single source of truth)
  ├── header-policy.ts      ── Hop-by-hop deny lists + sanitisers
  ├── body-builder.ts       ── JSON / text / form-urlencoded / form-data / binary
  ├── request-spec.ts       ── sendable rows, stored body → proxy body, header/query credential (renderer + CLI)
  ├── http-request.ts       ── stored HTTP request → RequestSpec (CLI + VS Code .http files)
  ├── http-proxy.ts         ── executeHttpProxy(spec, fetcher, options)
  ├── grpc-proxy.ts         ── executeGrpcProxy(spec, fetcher, options)
  ├── grpc-status.ts        ── gRPC status code enum + reverse map
  ├── grpc-registry.ts      ── runtime protobuf descriptor registry (ADR 0022)
  ├── mcp-proxy.ts          ── validateMcpSpec(spec, allowLocalhost)
  ├── websocket-proxy.ts    ── executeWebSocketProxy(spec, fetcher, options)
  ├── sse-parser.ts         ── canonical W3C SSE event-frame parser
  ├── ndjson-parser.ts      ── line-delimited JSON parser
  ├── auth-signer.ts        ── wire-level auth signing (SigV4 etc.)
  ├── oauth1-signer.ts      ── OAuth 1.0 signing
  ├── wsse-header.ts        ── WSSE header construction
  ├── secret-value-schema.ts── SecretRef handle schema (ADR 0007)
  ├── crypto-utils.ts       ── shared crypto helpers
  └── ai/                   ── provider-agnostic AI chat orchestrator (ADR 0010)
```

Three sibling directories hold logic every harness shares but that is not a protocol:

- `shared/variables/` — `tokens.ts` is the one `{{name}}` grammar (a name is any text without `{`, `}` or a line break, trimmed), read by the resolvers, the highlighter and the secret matcher. `resolver.ts` holds the resolver core: `resolveVariableText` (single pass, used by the CLI and streaming sends) and `expandVariablesInOrder` (the app's definition-order walk). See ADR 0039.
- `shared/secrets/` — `secret-slot.ts` defines a `SecretSlot` (one place a saved request can hold a Secret, with both its blanking and its counting); `request-secret-slots.ts` lists them all in `REQUEST_SECRET_SLOTS`, which export blanking and the export warning both read.
- `shared/collection-run/sequencer.ts` — decides what a Collection run executes next: iterations, data rows, bail, delay and `pm.execution.setNextRequest` jumps (capped per iteration by `MAX_NEXT_REQUEST_JUMPS`). How one Request is sent stays with the host (the app's `collectionRunner.ts`, the CLI's `runner.ts`).
- `shared/collection-run/{flatten,scope,verdict}.ts` — the rest of a Collection run step, shared by the app and CLI runners: tree flatten with inheritance, Variable layering and script write-back, and the step verdict. Host differences are named policies and options.
- `shared/scripts/script-phase.ts` — runs one pre-request or test script phase given a host adapter (`src/features/scripts/lib/scriptPhaseHost.renderer.ts` in the app, none in the CLI).
- `shared/collections/tree-edit.ts` — Collection tree edits; decides which passthrough bags go stale and when Postman guard markers survive, so stores and factories don't.
- `src/lib/shared/connectSpec.ts` — resolves what a live connection sends (SSE, WebSocket, MCP, gRPC reflection): full Variable scope via `resolveRequestScopeText`, auth inheritance, and the send guard; returns values or an explicit refusal.
- `src/lib/shared/streaming/{coalescingBuffer,channelBinding}.ts` — inbound batching and per-connection IPC listener binding for the renderer's stream managers. Reconnect policy stays per Protocol.
- `src/lib/shared/streaming/sessionLifecycle.ts` — the renderer counterpart of `StreamRegistry` for the Session managers (Kafka, MQTT, Socket.IO): per-connection attempt tokens so a stale connect result never touches a newer attempt, the coalescing inbound buffer wired to the store's "log cleared" and "about to append" hooks, channel binders that drain it before detaching, and the Desktop connect / disconnect sequences. What is sent, how rows are logged and how a drop becomes "reconnecting" stay in each manager.
- `src/features/registry/modes.ts` — data-only descriptor per `RequestMode` (labels, chips, gating, run traits); a `Record` over the union, so a missing mode doesn't compile.
- `electron/main/ipc/validators/ipc-payload-parity.ts` — compile-time assertions that hand-written IPC payload types match their Zod schemas. Types stay hand-written; add an assertion for each new payload.

Collection sync and sharing (ADR 0047, opt-in) has two runtime-neutral modules every backend imports:

- `shared/sync/` — `prepare-collection.ts` (`prepareCollectionForSync`, the only entry point a sync or share path may upload or encrypt: always redacts, drops private variables and environments, emits the OpenCollection layout and bundled file), `structured-merge.ts` (keyed-array 3-way merge, also behind the desktop Git dialog), `crypto.ts` (WebCrypto AES-256-GCM envelope, PBKDF2), `conflict-copies.ts` (synced-folder provider conflict copies), `engine*.ts` (bucket sync: compare-and-swap manifest, content-addressed objects, reconcile without grafting local secrets onto remote changes) and `s3/` (SigV4 S3 client and transport over `signSigV4` in `shared/protocol/auth-signer.ts`).
- `shared/share/` — share-link URL format (`url.ts`), the wire contract and size caps (`contract.ts`), and bundle encryption / opening (`bundle.ts`, `api.ts`), used by the renderer, the Worker and the CLI's `restura import`.

The browser-capture extension's pipeline lives in a sibling module, `shared/capture/` (normalizer, classifier, secret-extractor, HAR / OpenCollection exporters — ADR 0024).

| Module                              | Responsibility                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `shared/protocol/url-validation.ts` | SSRF guard: blocks RFC 1918, RFC 6598 (CGNAT), link-local, loopback, and cloud-metadata endpoints; DNS-rebind check |
| `shared/protocol/header-policy.ts`  | Hop-by-hop deny lists + header sanitisers                                                                           |
| `shared/protocol/body-builder.ts`   | JSON / text / form-urlencoded / form-data / binary body construction                                                |
| `shared/protocol/request-spec.ts`   | Host-independent step before `executeHttpProxy`: which rows are sent, stored body → proxy body, and the bearer / basic / api-key / oauth2 credential. The renderer and the CLI both build their spec from it |
| `shared/protocol/http-request.ts`   | A stored HTTP request, its variables replaced, as a `RequestSpec`. The CLI and **Send** for `.http` files in VS Code use it; `protocol-auth.ts` next to it maps the stored auth |
| `shared/protocol/types.ts`          | `RequestSpec`, `Fetcher`, `ExecuteResult` discriminated union                                                       |
| `shared/protocol/http-proxy.ts`     | `executeHttpProxy(spec, fetcher, options)` — HTTP orchestrator + `MAX_RESPONSE_SIZE` cap                            |
| `shared/protocol/grpc-proxy.ts`     | `executeGrpcProxy(spec, fetcher, options)` — Connect-protocol orchestrator                                          |
| `shared/protocol/grpc-status.ts`    | gRPC status code enum + reverse map                                                                                 |
| `shared/protocol/mcp-proxy.ts`      | `validateMcpSpec(spec, allowLocalhost)` — JSON-RPC envelope + URL validation                                        |
| `shared/protocol/http-method.ts`    | Method policy: any RFC 9110 token sent verbatim; CONNECT/TRACE/TRACK denied in every casing                         |
| `shared/protocol/set-cookie.ts`     | `setCookies: string[]` helpers (split, parse, `x-restura-set-cookies` side channel) for every harness               |
| `shared/protocol/digest-auth.ts`    | Digest (RFC 7616) challenge parsing + one same-origin retry around the redirect follower (ADR 0029)                 |

### Backend adapters

Each backend supplies a `Fetcher` — `(req: FetcherRequest) => Promise<FetcherResponse>` — that performs the actual transport call given a normalised request, returning a normalised response. The shared core is invoked the same way in both places:

```
              ┌──────────────────────────────────────────┐
              │     shared/protocol/{http,grpc,mcp}      │
              │     (validation, body, headers, shape)   │
              └────────────────┬─────────────────────────┘
                               │ Fetcher
              ┌────────────────┴─────────────────┐
              ▼                                  ▼
   worker/handlers/*.ts                electron/main/handlers/http-handler.ts
   (globalThis.fetch)                  (Node http/https via undici)
```

- **Cloudflare Worker** — `worker/handlers/*.ts` wrap `globalThis.fetch`. The Hono app itself is built by `createApp(deps)` in `worker/app.ts`; `worker/index.ts` composes it with Cloudflare adapters. Worker-only feature: upstream-proxy via the Cloudflare Sockets API in `worker/shared/tcp-proxy.ts`.
- **Self-hosted Node/Docker server** — `worker/node-entry.ts` runs the same `createApp` in a single Node process that serves both the SPA and `/api/*`. Node-native adapters live in `worker/shared/tcp-proxy-node.ts`, `worker/shared/dns-guard-node.ts`, and `worker/handlers/websocket-node.ts` (see ADR 0009 and `docs/SELF_HOSTING.md`).
- **Electron main process** — `electron/main/handlers/http-handler.ts` wraps Node's `http`/`https` (via undici). Electron-only features (PAC resolution, SOCKS4/5 tunnel, mTLS, CA cert, manual redirect handling, connect-time DNS-rebind pinning for HTTP/gRPC/WebSocket/SSE via `Agent.connect.lookup` + `electron/main/security/safe-connect.ts`, and a pre-flight DNS guard via `electron/main/security/dns-guard.ts` for the remaining transports) live inside the Electron fetcher closures — **not** in shared. The shared core stays backend-agnostic. Long-lived streaming handlers (`grpc-handler.ts`, `mcp-handler.ts`, `sse-handler.ts`, `websocket-handler.ts`, `socketio-handler.ts`, `kafka-handler.ts`, `mqtt-handler.ts`) share connection bookkeeping via `electron/main/ipc/stream-registry.ts` and `electron/main/ipc/connection-cleanup.ts` (`bindRendererCleanup`, `disposeByOwner`) — see ADR-0006. `StreamRegistry` also owns the connect claim: reserved before the awaited dial, then committed or released after it. Whether an explicit disconnect cancels a claim stays handler policy.

### Adding a new protocol

1. Add a `shared/protocol/<name>-proxy.ts` module exposing an `execute<Name>Proxy(spec, fetcher, options)` orchestrator that returns `ExecuteResult`.
2. Add a Worker handler (~30 lines) that builds a `Fetcher` over `globalThis.fetch` and forwards the result.
3. Add an Electron handler (~30 lines) that builds a `Fetcher` over the transport the protocol needs and forwards the result. The Electron HTTP handler is the exception and is far larger: it uses undici (not `node:http`), and SOCKS, mTLS, ALPN capture and manual redirects live inside its fetcher closure (see ADR-0006). PAC is not wired end to end.

SSRF rules, header sanitisers, body construction, error mapping, and timeouts come for free.

---

## Technology Stack

| Concern          | Technology                                                                    |
| ---------------- | ----------------------------------------------------------------------------- |
| Build tool       | Vite 8 + `@cloudflare/vite-plugin`                                            |
| UI framework     | React 19                                                                      |
| Routing          | React Router v7 (`createHashRouter`)                                          |
| Styling          | TailwindCSS v4 via `@tailwindcss/vite`                                        |
| UI components    | shadcn/ui patterns on Radix UI primitives                                     |
| State management | Zustand v5 with `persist` middleware                                          |
| Validation       | Zod v4                                                                        |
| Code editor      | Monaco Editor (`@monaco-editor/react`)                                        |
| Script sandbox   | QuickJS WASM (`quickjs-emscripten`)                                           |
| gRPC (web)       | `@connectrpc/connect-web` + `@bufbuild/protobuf`                              |
| gRPC (desktop)   | `@connectrpc/connect-node` + `@bufbuild/protobuf` (ADR 0022; grpc-js removed) |
| Worker framework | Hono                                                                          |
| Desktop shell    | Electron 45 (`electron` ^45.3.0)                                              |
| Auto-updates     | `electron-updater`                                                            |
| Testing          | Vitest + React Testing Library                                                |
| Deployment       | Cloudflare Pages (SPA) + a separate Worker on `api.restura.dev`              |

---

## Project Structure

```
restura/
│
├── src/                          # Renderer source (shared by web and desktop)
│   ├── features/                 # Feature modules (co-located components, hooks, stores)
│   │   ├── http/                 # HTTP/REST: RequestBuilder, requestExecutor, useHttpRequestPage, useCookieStore
│   │   ├── grpc/                 # gRPC: GrpcRequestBuilder, grpcClient, grpcReflection
│   │   ├── graphql/              # GraphQL: GraphQLRequestBuilder, GraphQLBodyEditor, SchemaExplorer
│   │   ├── websocket/            # WebSocket: WebSocketClient
│   │   ├── socketio/             # Socket.IO client
│   │   ├── sse/                  # Server-Sent Events client
│   │   ├── kafka/                # Kafka producer/consumer (desktop only)
│   │   ├── mqtt/                 # MQTT client (desktop only)
│   │   ├── mcp/                  # Model Context Protocol client
│   │   ├── ai/                   # AI assistant (chat + request-context tooling)
│   │   ├── ai-lab/               # Electron-only LLM/prompt eval workbench
│   │   ├── mcp-server/           # Restura-as-MCP-server surface
│   │   ├── workflows/            # OWS documents, typed bindings, and safe execution adapter
│   │   ├── collections/          # Sidebar, CollectionRunner, importers, exporters
│   │   ├── environments/         # EnvironmentManager
│   │   ├── registry/             # Service/schema registry
│   │   ├── contracts/            # OpenAPI contract testing glue: spec loading, per-request spec lookup (cores live in shared/contracts/)
│   │   ├── auth/                 # AuthConfig (shared across protocols)
│   │   └── scripts/              # ScriptsEditor, scriptExecutor (QuickJS sandbox)
│   │
│   ├── components/
│   │   ├── ui/                   # Radix UI primitives (shadcn/ui patterns)
│   │   ├── shared/               # Header, ResponseViewer, KeyValueEditor, CodeEditor, etc.
│   │   └── providers/            # ThemeProvider, AccentProvider
│   │
│   ├── routes/                   # React Router route components (index, not-found)
│   ├── store/                    # Shared Zustand stores
│   └── lib/shared/               # utils, encryption, storage, platform, validations, lazyComponent
│
├── shared/                       # Backend-agnostic cores (used by Worker + Node + Electron)
│   ├── protocol/                 # Protocol orchestrators (see Layout above for the full module list)
│   │   ├── url-validation.ts     # SSRF guards (single source of truth)
│   │   ├── request-spec.ts       # sendable rows, body mapping, header/query credential (renderer + CLI)
│   │   ├── http-request.ts       # stored HTTP request → RequestSpec (CLI + VS Code .http files)
│   │   ├── protocol-auth.ts      # stored auth → the shape the wire signing takes
│   │   ├── http-proxy.ts         # executeHttpProxy(spec, fetcher, options)
│   │   ├── grpc-proxy.ts         # executeGrpcProxy + grpc-registry, grpc-status
│   │   ├── websocket-proxy.ts    # executeWebSocketProxy
│   │   ├── mcp-proxy.ts          # validateMcpSpec(spec, allowLocalhost)
│   │   ├── sse-parser.ts         # SSE / ndjson stream parsers
│   │   ├── auth-signer.ts        # wire-level auth (SigV4, OAuth1, WSSE)
│   │   └── ai/                   # provider-agnostic AI chat orchestrator
│   ├── contracts/                # OpenAPI contract check (check/spec/validator/operationMatcher): eval-free JSON Schema check, not Ajv; OpenAPI 3.0 nullable + boolean exclusive bounds normalised. Used by the renderer and the CLI
│   ├── variables/                # tokens.ts ({{name}} grammar) + resolver.ts (ADR 0039)
│   ├── secrets/                  # secret-slot.ts + request-secret-slots.ts (export blank/count)
│   ├── collection-run/           # sequencer.ts: run ordering + setNextRequest
│   └── capture/                  # Browser-capture pipeline (ADR 0024): normalizer, classifier,
│                                 #   secret-extractor, to-har, to-opencollection
│
├── worker/                       # Shared Hono app — Cloudflare Worker + self-hosted Node
│   ├── app.ts                    # createApp(deps) — the shared Hono app factory (ADR 0009)
│   ├── index.ts                  # Cloudflare entry — composes createApp with CF adapters
│   ├── node-entry.ts             # Self-hosted Node/Docker entry (SPA + /api/* on one port)
│   ├── handlers/                 # Thin Fetcher adapters → shared/protocol orchestrators
│   ├── middleware/               # rateLimiter, auth gate
│   ├── shared/                   # tcp-proxy (CF Sockets) + tcp-proxy-node / dns-guard-node
│   └── tsconfig.json
│
├── electron/
│   └── main/                     # Main process — organised into purpose-based subfolders
│       ├── main.ts               # Entry / orchestrator (starts lifecycle/ipc-features.ts)
│       ├── window-manager.ts     # Window creation; loads SPA (__dirname-sensitive — stays at root)
│       ├── preload.ts            # Secure IPC bridge (context-isolated)
│       ├── notifications.ts      # OS notifications
│       ├── handlers/             # One per protocol/concern: http, grpc, websocket, socketio,
│       │                         #   sse, mcp, kafka, mqtt, ai, ai-lab, mcp-server,
│       │                         #   git, capture-bridge
│       ├── ipc/                  # IPC boundary: ipc-validators, ipc-rate-limiter,
│       │                         #   stream-registry (connections + connect claims), connection-cleanup
│       ├── security/             # dns-guard, safe-connect, broker guards, secret-handle-store
│       ├── storage/              # store-handler, collection-manager, vault, file-operations
│       ├── lifecycle/            # request-logger, auto-updater, menu, system-tray, deep-link, sentry
│       └── util/                 # small shared helpers
│
├── tests/                        # Shared test fixtures and setup
│   └── setup.ts
│
├── scripts/                      # Build utilities
│   └── generate-icons.js
│
├── docs/                         # Project documentation
├── public/                       # Static assets
│
└── [root configs]
    ├── vite.config.mts           # Vite config (ESM, @cloudflare/vite-plugin)
    ├── wrangler.jsonc            # Cloudflare Worker config
    ├── electron-builder.json     # Electron packaging config
    ├── tsconfig.json             # Renderer TypeScript config
    ├── tsconfig.base.json        # Shared TS base
    ├── vitest.config.ts          # Test config
    └── biome.json               # Biome config (lint + format)
```

---

## Renderer Architecture

### Component Organization

```
┌─────────────────────────────────────────────────────────────┐
│                         App Layout                          │
├────────────┬────────────────────────────────────────────────┤
│  Sidebar   │               Main Content                     │
│            ├────────────────────────────────────────────────┤
│ Collections│            Header / Protocol Tabs              │
│ History    ├────────────────────────────────────────────────┤
│ Workflows  │           Request Builder                      │
│            │  ┌─────────────────────────────────────────┐  │
│            │  │  Method + URL bar                       │  │
│            │  ├─────────────────────────────────────────┤  │
│            │  │  Tabs: Params · Headers · Body · Auth   │  │
│            │  │         Scripts · Pre-request           │  │
│            │  └─────────────────────────────────────────┘  │
│            ├────────────────────────────────────────────────┤
│            │           Response Viewer                      │
│            │  ┌─────────────────────────────────────────┐  │
│            │  │  Status · Duration · Size               │  │
│            │  ├─────────────────────────────────────────┤  │
│            │  │  Body (Monaco Editor) · Headers ·       │  │
│            │  │  Cookies · Test Results                 │  │
│            │  └─────────────────────────────────────────┘  │
└────────────┴────────────────────────────────────────────────┘
```

### Routing

`createHashRouter` is used so that the same renderer HTML works under both `https://` (Cloudflare Pages) and `file://` (Electron). There is no server-side routing; React Router handles everything client-side.

### State Management

All global state lives in Zustand stores with `persist` middleware, wired through `createPersistedStore` (`src/lib/shared/persistence/`); the "hand-wired persist storage" architecture ratchet fails a store that sets up persist storage by hand. Stores are validated with Zod schemas in `src/lib/shared/store-validators.ts`; console entry schemas live in `src/lib/shared/console-store-schemas.ts`. Persistence goes through `src/lib/shared/dexie-storage.ts` (IndexedDB via Dexie) on both targets; on desktop the Dexie data is encrypted with a `safeStorage`-wrapped key, and `src/lib/shared/secure-storage.ts` (electron-store via IPC) holds only secret material.

```
┌───────────────────────────────────────────────────────────────┐
│                          Zustand Stores                       │
├──────────────┬──────────────┬──────────────┬──────────────────┤
│ useRequest   │ useCollection│ useEnviron-  │ useHistory       │
│ Store        │ Store        │ mentStore    │ Store            │
├──────────────┼──────────────┼──────────────┼──────────────────┤
│ tabs[]       │ collections  │ environments │ entries          │
│ activeTabId  │ folders      │ activeEnv    │ favorites        │
│ (tab-based,  │ CRUD ops     │ variables    │ limit            │
│ see below)   │              │ CRUD ops     │                  │
├──────────────┴──────────────┴──────────────┴──────────────────┤
│ useSettings  │ useWorkflow  │                                  │
│ Store        │ Store        │                                  │
├──────────────┼──────────────┤                                  │
│ theme        │ workflows    │                                  │
│ preferences  │ executions   │                                  │
└──────────────┴──────────────┴──────────────────────────────────┘
                          │
                          ▼
            Dexie (desktop: encrypted)
```

### Multi-tab request model

The renderer holds open requests as tabs in `useRequestStore`:

- `tabs: RequestTab[]` — each tab has `{ id, request, response?, scriptResult?, isDirty, savedRequestId? }`
- `activeTabId: string | null` — currently focused tab

The page-level request mode is derived from the active tab's `request.type` — there is no separate "current protocol" state. Tabs persist to Dexie (`requestTabs` table, schema v2) so refresh/restart preserves the open set, including the last response per tab.

Saved requests opened from the sidebar focus an existing matching tab (by `savedRequestId`) before opening a new one. The `TabStrip` component (`src/components/shared/TabBar.tsx`) renders the tab strip; tab actions go through `useRequestStore` (`openTab`, `closeTab`, `switchTab`, `duplicateTab`, `reorderTabs`, `closeOtherTabs`, `closeAllTabs`, `createNewRequest`).

Editor state (cursor, undo, fold) is preserved per tab via Monaco's `path` prop — each tab's editor uses `path="tab-<id>-<role>"` (where role ∈ `body | response | grpc-message | graphql-query | graphql-variables`), so Monaco automatically maintains a separate `ITextModel` per path.

Selectors at `src/store/selectors.ts` expose tab-aware hooks: `useActiveTab()`, `useActiveRequest('http' | 'grpc' | 'sse' | 'mcp')`, `useActiveResponse()`. Consumers should prefer these over destructuring the whole store, since they re-render only when the relevant tab subset changes.

### Streaming and HTTP/2

Restura streams `text/event-stream`, `application/x-ndjson`, and `application/jsonl` responses end-to-end instead of buffering. The shared protocol layer (the HTTP core that moved the protocol logic into `shared/protocol/`) was later extended with streaming support:

- `executeHttpProxyStreaming(spec, fetcher, options)` returns a `StreamingResponseHandle` whose `body: ReadableStream<Uint8Array>` is handed to the caller without buffering. Does NOT enforce `MAX_RESPONSE_SIZE` — streaming is unbounded by intent.
- `shared/protocol/sse-parser.ts` — canonical W3C SSE event-frame parser (consumed by worker MCP, Electron SSE, and renderer SSE)
- `shared/protocol/ndjson-parser.ts` — line-delimited JSON parser with `__parseError` sentinel for malformed lines. Fails closed: a line longer than `MAX_NDJSON_LINE_CHARS` (8 Mi chars) without a newline throws instead of buffering further
- `FetcherResponse.body?: ReadableStream<Uint8Array>` — optional streaming-mode field on the Fetcher contract; populated by Worker (native fetch) and Electron (undici)

**Worker path:** When the request has `Accept: text/event-stream | application/x-ndjson | application/jsonl` (or `streamingMode: true`), `worker/handlers/proxy.ts` routes through `executeHttpProxyStreaming` and pipes the upstream body via Hono's `stream(c, ...)` helper. Otherwise the buffered path runs unchanged. Upstream `Set-Cookie` is never forwarded as a real header on this path (the browser would store it for the Restura origin); every cookie travels as a JSON array in `x-restura-set-cookies`, which the renderer decodes into its cookie jar. Buffered responses carry the same list as `setCookies: string[]` (`shared/protocol/set-cookie.ts`).

**Renderer:** `src/features/http/lib/streamingResponseReader.ts` consumes a `Response` as an `AsyncIterable<StreamEvent>` (sse | ndjson | raw + terminating end/error). The new `StreamingResponseViewer` (`src/components/shared/StreamingResponseViewer.tsx`) renders events incrementally via a tiny windowed-list helper (no `react-window` dep) with auto-scroll, pause/resume, and a "Jump to latest" pill.

**Electron HTTP:** Migrated from `node:http`/`https` to `undici.request`. undici negotiates ALPN automatically, a connector wrapper records the result as `negotiatedAlpn` for HTTP/2 detection, and undici gives us streaming response bodies, made web streams by `shared/protocol/web-stream.ts` (not `Readable.toWeb`, which can end the process when a body is cancelled). All features of the shared protocol layer are preserved: PAC resolution, HTTP/HTTPS proxy via `ProxyAgent`, SOCKS4/5 via a custom dispatcher that opens a fresh tunnel for every fetcher call (so a Digest retry or redirect hop targets its own SSRF-validated URL instead of reusing a closed tunnel bound to the first host), mTLS / CA via `Agent.connect`, DNS-rebind guard via `Agent.connect.lookup`. Redirects are owned solely by the shared `followRedirects` (the fetcher sends with `redirect: 'manual'`); Electron no longer wraps it in an outer redirect loop, so the 3xx statuses the follower doesn't follow (300, 304, 305, 306) are returned as-is, matching web and self-host, and Digest credentials or cookies are never re-sent outside the follower's cross-origin stripping.

**Response decoding (desktop):** undici returns compressed bytes as-is, so `electron/main/handlers/http-response-stream.ts` removes `Content-Encoding` itself: `gzip`/`x-gzip`, `br`, `deflate` and `zstd`, including stacked codings decoded in reverse order of application. Limits against decompression amplification: at most 3 stacked codings (a longer list is left raw); zstd frames are refused above an 8 MB window (`ZSTD_d_windowLogMax` 23, per RFC 9659) instead of zstd's 128 MB default; and the response size cap (`maxResponseBytes`: the user's setting, else the 10 MB `MAX_RESPONSE_SIZE`; [ADR 0050](adr/0050-response-size-limit-and-send-and-download.md)) runs after **every** decode stage, so an intermediate layer that inflates past it fails the request even if the next layer would shrink it. When the body can't be decoded (unknown coding, or too many), the raw bytes are returned with `Content-Encoding` kept and a human-readable `bodyNotice` on the response, which the response viewer shows above the body. HEAD, 204 and 304 responses — and empty bodies — are never run through a decoder. The Worker and self-host paths rely on the runtime's `fetch`, which decodes on its own and never sets `bodyNotice`.

**gRPC streaming:** Desktop runs unary calls and server, client, and bidirectional streams over IPC (`startElectronInteractiveStream` in `src/features/grpc/lib/grpcStreamingClient.ts`, connect-node in the main process). On the web, unary Connect uses `/api/grpc` and gRPC-Web server-streaming uses `/api/grpc-web`. Connect server-streaming connects browser-direct (CORS required) after `assertBrowserGrpcStreamTarget` (the same private-network check as other browser sockets, plus a production-build refusal of cleartext `http://`). Client and bidirectional streaming throw a desktop-only error on web and the method picker disables them.

**ALPN indicator:** `Response.negotiatedAlpn` is populated by the Electron path (undici exposes it) and surfaces as a small "HTTP/2" / "HTTP/1.1" badge in the response metadata bar. Worker path leaves it undefined (CF runtime doesn't expose ALPN).

**HTTP version override (desktop):** each HTTP request carries an optional `settings.httpVersion` (`auto` | `http1.1` | `http2` | `h2c-prior-knowledge`, single list `HTTP_VERSION_PREFERENCES` in `shared/types/http.ts`), applied inside the Electron fetcher closure — not in `shared/protocol/`. `auto` offers h2 via ALPN over TLS; `http1.1` offers only `http/1.1`; `http2` requires h2 and fails otherwise; `h2c-prior-knowledge` speaks cleartext HTTP/2 without an Upgrade on `http://` (and behaves like `http2` on `https://`). The h2 requirement is enforced **before the request is written** only on connectors Restura owns — direct connections (`wrapConnectorRequireH2` in `http-connector-wrappers.ts`) and SOCKS (`http-socks-dispatcher.ts`); through an HTTP or environment proxy undici's `ProxyAgent` builds the upstream connector, so the requirement is checked after the response and the request may already have gone out over HTTP/1.1. h2c is not available through an HTTP proxy. The Worker and self-host server cannot choose the protocol (the runtime negotiates), so `capabilities.ts` marks `http.version` desktop-only and the web UI pins the control to *Auto*. The CLI does not apply the preference either; `restura run` prints one warning per run when requests set it. Imported OpenCollection files carry it in `extensions.x-restura-http`, which sets only `httpVersion` — `HttpRequest.settings` is a partial override, so every other setting keeps following the workspace defaults.

### Web vs Desktop feature parity

Some Restura features depend on capabilities the browser doesn't expose. They're available in the Electron desktop app but hidden / disabled in the web client:

- **mTLS** (client certificates): browsers don't allow JavaScript to present a client certificate. Electron uses Node TLS via undici.
- **Custom CA certificates**: same restriction — the browser uses the system trust store and doesn't let pages override it. Electron honours a user-supplied PEM via undici's `Agent.connect.ca`.
- **SOCKS proxies** (SOCKS4 / SOCKS5): browsers can't open raw TCP. Electron tunnels via Node `net` and a custom undici dispatcher.
- **Automatic proxy** (the computer's setting or a PAC file): `electron/main/security/auto-proxy.ts` asks a dedicated Chromium session which proxy applies to each address. Main downloads the PAC file itself, so a failed download stops the request instead of going direct.
- **One proxy policy for every desktop protocol** ([ADR 0049](adr/0049-proxy-and-trust-on-every-desktop-transport.md)): `electron/main/security/proxy-tunnel.ts` opens the tunnel, `policy-transport.ts` picks the proxy. NTLM and Kerberos sign-in live in `shared/protocol/proxy-connect.ts`, shared with the CLI and self-host.
- **Proxy environment variables**: when no proxy is configured, desktop falls back to `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`. Only `http://` / `https://` proxies are taken from those variables: a `socks4://` / `socks5://` one fails the request with an explicit error (configure SOCKS in Settings instead, where it works, or exclude the host with `NO_PROXY`).
- **"Verify SSL = off"**: browsers always validate TLS regardless of any app toggle. Only Electron can opt out (`rejectUnauthorized: false`) for self-signed dev certificates.
- **Hardware-backed encryption**: Electron uses `safeStorage` (macOS Keychain, Windows Credential Manager, Linux libsecret) to wrap the Dexie key. Web uses `PlaintextKeyProvider`: IndexedDB is plaintext. An opt-in web passphrase mode is planned; neither its key provider nor its UI exists yet.

The web client surfaces a "Desktop only" badge (`src/components/shared/DesktopOnlyBadge.tsx`) on UI fields that depend on these capabilities, with a tooltip explaining the difference. Inside Electron the badge renders nothing.

Feature code asks the capability registry, not the runtime: `hasCapability('kafka.basic')` (`src/lib/shared/capabilityHere.ts`) reads the current Target's column of the row in `src/lib/shared/capabilities/`, the same row that drives the generated `docs/CAPABILITY_MATRIX.md` (ADR 0012). `isElectron()` stays for picking a transport and for preload-bridge plumbing (below); the `isElectron() calls in the renderer` ratchet in `scripts/architecture.config.mts` caps its use in `src/` and may only go down.

### Protocol Transport Abstraction

The renderer detects its runtime environment via `isElectron()` (checks for `window.electron`):

```
requestExecutor.ts
  isElectron() → window.electron.http.request(...)         // IPC
              → fetch('/api/proxy', ...)                   // Worker

grpcClient.ts
  isElectron() → window.electron.grpc.request(...)         // IPC
              → fetch('/api/grpc', ...)                    // Worker
```

SSE and MCP follow the same split (web SSE is `fetch` through `/api/proxy`, not `EventSource`; web MCP streamable HTTP goes through the Worker). WebSocket does not: on web the renderer opens `new WebSocket` itself, and the Worker `/api/ws` relay is not on that path. Desktop WebSocket goes through IPC.

### Lazy Components

`next/dynamic` is not used. The project uses `src/lib/shared/lazyComponent.tsx` — a thin wrapper around `React.lazy` + `Suspense` that mirrors `next/dynamic` ergonomics. Monaco Editor and other heavy dependencies are lazy-loaded this way.

The protocol registry follows the same rule (`src/features/registry/bootstrap.ts`). HTTP, the default mode, registers whole. Every other protocol registers the light half of its module (`protocolMeta.ts`: metadata, defaults, variable injection, tab connection binding) through `lazyProtocol`, which loads the full `protocol.ts` as its own chunk on the first `runRequest` / `startStream`. The registry never imports a connection manager (WebSocket, Socket.IO, SSE, Kafka, MQTT): each manager calls `bindConnectionManager` when it loads, and the tab-close lifecycle reaches it through `withConnectionManager` (`src/lib/shared/connection-lifecycle.ts`). Desktop-only UI (the update and keychain banners, the MCP control bridge) loads only under Electron. `.size-limit.json` budgets the web entry chunk: lower it when the entry shrinks, and don't raise it to fit a new eager import.

---

## Cloudflare Worker (Web Only)

The Worker is a Hono application deployed on its own (`wrangler deploy --config dist/web/restura/wrangler.json`), not as a Pages Function next to the SPA.

### Key Facts

- `npm run build` writes the SPA to `dist/web/client/` and the Worker bundle plus `wrangler.json` to `dist/web/restura/`
- Excluded from the Electron build (`VITE_IS_ELECTRON_BUILD=true` skips the Cloudflare plugin; `electron-builder.json` also excludes `dist/web/restura/**` and `_worker.js`)
- Compatibility flag: `nodejs_compat`
- SSRF protection: `shared/protocol/url-validation.ts` blocks private/loopback IPs in production; the `ENVIRONMENT` var gates `allowLocalhost`. The same module runs on the Electron side — see [Shared Protocol Layer](#shared-protocol-layer)

### Share store port and bucket sync route

Share links (ADR 0047) store ciphertext behind a `ShareStore` port (`worker/adapters.ts`: `put`, `get`, `delete`, optional `sweepExpired`). On Cloudflare, `shareRoutesFor` builds an `R2ShareStore` (`worker/shared/share-store.ts`) per request from the optional `SHARE_BUCKET` binding, with metadata in R2 custom metadata. The self-hosted Node entry injects an `FsShareStore` (`worker/shared/share-store-fs.ts`, `<id>.json` + `<id>.meta.json` under `SHARE_DIR`, swept hourly) only when `SHARE_ENABLED=true`. With no store, or the `collections.sync` kill switch off, `/api/share` answers `501`. `GET /api/share/:id` is exempt from proxy auth (`isPublicShareRead`) because it serves ciphertext only.

`POST /api/sync/s3` (`worker/handlers/sync-s3.ts`) is the web and self-host transport for bucket sync. It is not the generic proxy: it signs one of five S3 operations with `createSigningTransport` from `shared/sync/s3`, sends it through `upstreamFetch` with the same SSRF / DNS guard options as `/api/proxy` (`ALLOW_PRIVATE_IPS` on self-host), never follows redirects, and returns the bucket's status, ETag and body as JSON. Desktop signs the same requests in Electron main (`electron/main/handlers/sync-handler.ts`); the CLI pulls read-only (`cli/src/runner/s3CollectionSource.ts`).

### Route Map

| Route                       | Handler              | Purpose                     |
| --------------------------- | -------------------- | --------------------------- |
| `POST /api/proxy`           | `proxy.ts`           | HTTP/HTTPS request proxying |
| `POST /api/grpc`            | `grpc.ts`            | gRPC unary + streaming      |
| `POST /api/grpc/reflection` | `grpc-reflection.ts` | gRPC server reflection      |
| `POST /api/grpc-web`        | `grpc-web.ts`        | gRPC-Web unary + streaming  |
| `POST /api/mcp`             | `mcp.ts`             | MCP server proxy            |
| `POST /api/mcp/terminate`   | `mcp-terminate.ts`   | MCP session DELETE          |
| `POST /api/share`, `GET`/`DELETE /api/share/:id` | `share.ts` | Opt-in encrypted share links (ciphertext only) |
| `POST /api/sync/s3`         | `sync-s3.ts`         | Opt-in bucket sync: signs one S3 operation |

---

## Electron Architecture

### Main Process Modules

Files that compute `__dirname`-relative paths at runtime (`main.ts`, `window-manager.ts`, `preload.ts`, `notifications.ts`) stay at the `electron/main/` root; everything else is grouped into purpose-based subfolders.

```
main.ts (entry — startFeatures(createDesktopFeatures(...)); quit disposes only features that started)
  ├── lifecycle/ipc-features.ts  # each register/dispose pair; start() require()s the handler
  ├── window-manager.ts          # Creates BrowserWindow
  │     ├── dev:  http://localhost:5173
  │     └── prod: dist/web/index.html (file://)
  ├── preload.ts                 # contextBridge entry; composes domain APIs from preload/
  ├── preload/                   # platform, protocol, and integration bridge modules
  ├── handlers/                  # One handler per protocol/concern
  │     ├── http-handler.ts      # IPC: native HTTP via undici
  │     ├── grpc-handler.ts      # IPC: native gRPC via @connectrpc/connect-node
  │     ├── grpc-reflection-handler.ts
  │     ├── websocket-handler.ts # IPC: native WebSocket via ws
  │     ├── socketio-handler.ts  # IPC: native Socket.IO
  │     ├── sse-handler.ts       # IPC: native SSE
  │     ├── mcp-handler.ts       # IPC: native MCP
  │     ├── kafka-handler.ts     # IPC: Kafka producer/consumer
  │     ├── mqtt-handler.ts      # IPC: MQTT pub/sub
  │     ├── ai-handler.ts        # IPC: AI chat streaming
  │     ├── ai-lab-handler.ts    # IPC: AI Lab eval/complete
  │     ├── mcp-server-handler.ts# `--mcp-server` stdio relay to the running app (ADR 0041)
  │     ├── mcp-control-*.ts     # 127.0.0.1 MCP control server + renderer tool bridge (ADR 0041)
  │     ├── git-handler.ts
  │     └── capture-bridge-handler.ts  # 127.0.0.1 capture receiver (ADR 0024)
  ├── ipc/                       # IPC boundary
  │     ├── ipc-validators.ts    # stable compatibility barrel
  │     ├── validators/          # domain-owned Zod schemas + trusted-sender boundary
  │     ├── ipc-rate-limiter.ts  # Rate limiting for IPC calls
  │     ├── stream-registry.ts   # Shared streaming-connection bookkeeping + connect claims
  │     └── connection-cleanup.ts# Idempotent renderer-destroyed cleanup
  ├── security/                  # dns-guard, safe-connect, broker guards, secret-handle-store
  ├── storage/                   # store-handler, collection-manager, vault, file-operations
  └── lifecycle/                 # request-logger, updater, menu, tray, deep-link, sentry,
                                 # process-guard, renderer-recovery
```

### IPC Security

- Context isolation is enabled; the renderer cannot access Node.js APIs directly
- All IPC inputs are validated with Zod schemas in `ipc/validators/` before processing; `ipc/ipc-validators.ts` preserves the existing handler import contract
- IPC calls are rate-limited in `ipc/ipc-rate-limiter.ts`
- `preload.ts` exposes only the explicitly declared `window.electron` surface via `contextBridge`

### Build Process

1. `electron:build:web` — `vite build` with `VITE_IS_ELECTRON_BUILD=true` → `dist/web/`
2. `electron:compile` — `tsc -p electron/tsconfig.json` → `dist/electron/`
3. `electron-builder` — packages `dist/web/` + `dist/electron/` into installable artifacts

---

## Supported Protocols

| Protocol            | Web (Worker)           | Desktop (IPC)                |
| ------------------- | ---------------------- | ---------------------------- |
| HTTP/HTTPS          | `/api/proxy`           | `http-handler.ts`            |
| gRPC unary          | `/api/grpc`            | `grpc-handler.ts`            |
| gRPC streaming      | Connect server-stream is browser-direct; gRPC-Web server-stream is `/api/grpc-web`; client/bidi are desktop-only | `grpc-handler.ts` |
| gRPC reflection     | `/api/grpc/reflection` | `grpc-reflection-handler.ts` |
| WebSocket           | Browser `WebSocket` (the Worker `/api/ws` relay is not used by the renderer) | `websocket-handler.ts` |
| Socket.IO           | Browser native         | `socketio-handler.ts`        |
| Server-Sent Events  | `fetch` via `/api/proxy` (not `EventSource`) | `sse-handler.ts` |
| GraphQL (over HTTP) | `/api/proxy`           | `http-handler.ts`            |
| Kafka               | ❌ (no browser TCP)    | `kafka-handler.ts`           |
| MQTT                | ❌ (no browser TCP)    | `mqtt-handler.ts`            |
| MCP                 | `/api/mcp`             | `mcp-handler.ts`             |
| AI assistant        | ❌ (no Worker route)   | `ai-handler.ts`              |
| AI Lab              | ❌ (desktop only)      | `ai-lab-handler.ts`          |

---

## Collection format

Restura speaks **OpenCollection v1.0.0** natively (the format Bruno 3.1+ uses). The runtime-neutral implementation lives at [`shared/opencollection/`](../shared/opencollection/) — vendored JSON Schema, generated TS types, Zod runtime validators, YAML serializer, Node fs adapters, and bidirectional bridges to the internal `Collection` model. SSE and MCP requests live under the spec's `extensions` field as `x-restura-sse` / `x-restura-mcp` (round-trip stable), as do Kafka / MQTT connection presets (`x-restura-kafka` / `x-restura-mqtt`, secret-free — credentials stay in the desktop secure store).

A legacy `.http.yaml`/`.grpc.yaml`/`.sse.yaml`/`.mcp.yaml` per-request format also exists at `shared/collections/legacy-file-schema.ts` and is still read by the CLI runner (`cli/src/runner/legacyCollection.ts`); it's marked `@deprecated` and migration to OpenCollection is tracked in the Phase 1/3 roadmap. See [`docs/opencollection.md`](./opencollection.md) for the user-facing format guide.

---

## Security model

Restura's security posture is asymmetric between the Electron desktop client and the Web/PWA client by virtue of platform capability gaps. See [Web vs Desktop feature parity](#web-vs-desktop-feature-parity) for the user-visible side; this section covers the implementation.

### Encryption keys

The `KeyProvider` interface (`src/lib/shared/keyProvider.ts`) abstracts where the encryption key for the renderer's Dexie store comes from:

- **Electron**: `ElectronSafeStorageKeyProvider` persists the key via the existing `electronAPI.store` IPC, which is `safeStorage`-protected at the Electron main level (`electron/main/storage/store-handler.ts`). The OS keychain holds the wrapping key — macOS Keychain, Windows Credential Manager, Linux libsecret.
- **Web**: `PlaintextKeyProvider` by default — IndexedDB is protected only by the browser's same-origin policy. An opt-in passphrase provider is planned but not built, and is not advertised as an available capability.

### Auth-at-the-wire

Auth that requires byte-for-byte signature fidelity (AWS SigV4, OAuth 1.0a, and WSSE) signs inside the shared protocol core (`shared/protocol/auth-signer.ts` `applyAuth`), after body construction and before the fetcher call. Digest and NTLM are challenge handshakes at the proxy, not renderer-applied headers. Inline Bearer, Basic, API-key, and OAuth 2.0 values are applied in the renderer (`src/features/auth/lib/applyAuthHeaders.ts`). A desktop secret handle, including Basic auth that references one, is not: the renderer sets `requiresMainSideApply` and Electron main builds the header (`electron/main/security/http-auth-materializer.ts`).

### Sandbox

User pre-request/test scripts run in a QuickJS WASM sandbox (`shared/scripts/script-executor.ts`) with a 64 MB memory limit and a 5 s execution-time limit for sync-only scripts (30 s when a host bridge — `pm.sendRequest`/`pm.vault`/`pm.cookies`/`rs.judge` — is in use, since a sub-request or keychain unwrap legitimately takes longer). No capability is ambient; each is an explicit, audited host bridge (no filesystem, no raw network). In the app it runs in a pool of Web Workers (`src/features/scripts/lib/worker/`), so a busy script cannot freeze the window and Cancel can terminate it; the CLI runs it in process ([ADR 0015](adr/0015-quickjs-script-sandbox.md)). The previous source-level regex blocklist (`dangerousPatterns`) was deleted when scripts moved to the sandbox-only model — it provided no security (the sandbox is the boundary) but broke legitimate user code.

### Network — SSRF prevention

SSRF guards on the Worker, the Node/Docker server (`shared/protocol/url-validation.ts`), and the Electron path block RFC 1918, CGNAT (100.64.0.0/10), link-local (169.254.0.0/16), cloud metadata endpoints, IPv6 unique-local + link-local, and IPv4-mapped IPv6 addresses. **HTTP, gRPC, WebSocket, and SSE additionally pin the connect to the validated address** (closing the DNS-rebind window): HTTP via undici's `Agent.connect.lookup` (`createSecureLookup`); WebSocket/SSE via `createPinnedLookup` / `createPinnedFetch` (`electron/main/security/safe-connect.ts`); gRPC via `connect-node`'s `nodeOptions.lookup` (ADR 0022 replaced the old grpc-js IP-literal dial). **MQTT** (all four transports — `mqtt`, `mqtts`, `ws`, `wss`) is pinned too: `broker-dns-guard.ts` resolves + checks every record and the dial uses the IP literal (TCP/TLS, SNI kept) or `createPinnedLookup` (WebSocket). Socket.IO (`createPinnedLookup` in `socketio-handler.ts`), MCP (`createPolicyPinnedFetch`), and gRPC reflection (`resolveGrpcDialAddress`) pin the dial as well. **Kafka** checks every broker connection at dial time, advertised brokers included: `buildClientOptions` gives every client `guardedKafkaSocketFactory` (`electron/main/security/kafka-socket-factory.ts`), whose `lookup` checks every A/AAAA answer before the socket dials it, after the bootstrap pre-flight (`connect-preflight.ts` → `assertKafkaBrokerHostsResolveSafe`). Kafka and MQTT broker addresses additionally go through the string-level `kafka-broker-guard.ts` / `mqtt-broker-guard.ts`.

The `ENVIRONMENT=development` var in `.dev.vars` enables localhost proxying for local development on the Worker; the Electron path receives the same `allowLocalhost` flag through the fetcher options.

### Validation

`useRequestStore.updateRequest` hard-fails on validator rejection. Invalid updates are not applied; the user sees a `toast.error` with the validation message.

Persisted state read from Dexie is Zod-validated on hydration only where the store wires a validator from `src/lib/shared/store-validators.ts` (for example settings — on every load, not only on a version change — environments, console entries and the AI chat / AI Lab stores; the AI chat store drops and quarantines only the invalid conversations). Workflows are checked record by record on every load: a record that is not a complete OWS artifact is set aside in a `workflow-storage__invalid-<hash>` side row and the rest still load. History is not schema-validated. Credentials are scrubbed when an entry is written and by the v5 migration; every load drops per-request client certificates and entries without a request, and rewrites the row once if anything was removed. Not every store does yet: collections, for instance, are validated when added or updated, not on hydration.

Stores built with `createPersistedStore` (`src/lib/shared/persistence/createPersistedStore.ts`: connection protocols, GraphQL/proto, console, collection runs, globals, workflows, cookies, AI chat, AI Lab eval runs and arena) check a row against the `schema` of their `MigrationDescriptor` on every hydration, including a same-version row: zustand only calls `migrate` on a version mismatch, so `merge` checks the schema too, and a rejected row is quarantined while the store keeps its current state. This merge-time check applies **only when the descriptor declares `schema`**; with no `schema`, `merge` overlays the row unchecked. No descriptor declares one today, so for these stores merge-time validation is currently a no-op. Collections, history, settings, request tabs, environments and the AI Lab store use the factory too, with a descriptor `merge` for their per-hydration repairs; `src/lib/shared/persistence/__tests__/storeUpgrades.test.ts` hydrates a fixture of every released version of those six through the real pipeline (ADR 0014, 2026-12-10 amendment).

### Electron hardening

- Hardened runtime enabled (macOS notarization)
- Context isolation prevents renderer from accessing Node.js
- IPC payloads validated with Zod before any processing (including the recursive `AuthConfigSchema` introduced with sign-at-wire auth)
- Rate limiting on all IPC handlers via per-handler keyed limiters (`createKeyedRateLimiter` in `electron/main/ipc/ipc-rate-limiter.ts`, buckets keyed on `webContents.id` and evicted eagerly on renderer destroy); the legacy single-bucket API has been removed
- `webSecurity` is not disabled
- Web permissions are default-deny: `session.defaultSession.setPermissionRequestHandler` / `setPermissionCheckHandler` reject every permission except `clipboard-sanitized-write` (used by copy buttons); any new permission requires an explicit allowlist change in `electron/main/main.ts` (see ADR-0026)
- Production CSP pins `object-src 'none'` and `worker-src 'self' file:` in addition to the script/style/connect policy; the header CSP in `electron/main/main.ts` and the `<meta>` fallback in `vite.config.mts` are kept identical, enforced by `electron/main/__tests__/security-hardening.test.ts`
- Removed unnecessary `com.apple.security.network.server` entitlement from `electron/resources/entitlements.mac.plist` (the app is a client only)
- Encryption key for persisted store fetched from OS keychain via `safeStorage`; if unavailable, a startup warning is surfaced and the user is told plaintext fallback is active. A plaintext fallback key is re-sealed (same key) once the keychain is available; a sealed key with no keychain fails closed (that store is unavailable for the session, never reset); Linux `basic_text` counts as plaintext in the keychain status (`electron/main/security/encrypted-key.ts`)
- Renderer-cleanup deduplication via `electron/main/ipc/connection-cleanup.ts` prevents `destroyed` listener stacking across reconnects in streaming handlers; `StreamRegistry` also holds the connect claim across the awaited dial (reserve, then commit or release), and a claim is dropped when its renderer is destroyed
- Connect-time DNS-rebind pinning for HTTP, gRPC (including reflection), WebSocket, SSE, Socket.IO, MCP, and MQTT (`Agent.connect.lookup`, `connect-node`'s `nodeOptions.lookup`, `createPinnedLookup` / `createPolicyPinnedFetch`). Kafka checks every broker connection, advertised brokers included, in the dial's `lookup` (`electron/main/security/kafka-socket-factory.ts`)

See `docs/adr/0004-security-hardening.md` and `docs/adr/0006-electron-connection-and-dns-hardening.md` for design rationale.

---

## CLI runner

The `restura-cli` package (`cli/` directory) is the third backend consuming `shared/protocol/`. Where the Worker uses `globalThis.fetch` and Electron uses `undici` via `http-handler.ts`, the CLI uses `undici` directly via `cli/src/runner/undiciFetcher.ts`.

Components:

- `cli/src/runner/legacyCollection.ts` — walks a directory and parses every `_collection.yaml` + `*.{http,grpc,sse,mcp}.yaml` using `shared/collections/legacy-file-schema.ts`
- `cli/src/runner/envLoader.ts` — loads env vars from JSON or YAML, with `${VAR}` expansion from `process.env`
- `cli/src/runner/runner.ts` — orchestrator: per-request, builds `RequestSpec` (resolving `{{KEY}}` through `shared/variables/resolver.ts`, taking the spec pieces from `shared/protocol/request-spec.ts` and the ordering and `setNextRequest` from `shared/collection-run/sequencer.ts`), calls `executeHttpProxy(spec, undiciFetcher, options)`, tallies results
- `cli/src/runner/httpFile*.ts` — `.http` files: loading, reading from disk, and values from earlier responses, over the parser in `shared/collections/http-file/` ([ADR 0052](adr/0052-http-files.md)). The VS Code extension uses the same parser and disk rules
- `cli/src/reporters/{json,junit,html,live}.ts` — implementations of the `Reporter` interface
- `cli/src/commands/run.ts` — Commander wire-up

Built with `tsup` into a single ESM bundle at `cli/dist/index.js` (`cli/tsup.config.ts`). Exit codes: 0 if all passed, 1 if any failed, 2 on internal error.

The CLI runs HTTP, GraphQL, gRPC (Connect), SSE, and MCP requests, and executes pre-request/test scripts in the same QuickJS sandbox the app uses (pass/fail comes from script assertions, not just HTTP 2xx). See `docs/cli/README.md` for the current capability list.

See `docs/cli/README.md` for usage and `docs/adr/0005-cli-runner.md` for design rationale.

---

## Testing

Tests are colocated with source files as `*.test.ts` / `*.test.tsx`. Vitest runs in jsdom environment with React Testing Library. Setup file: `tests/setup.ts`.

### Type-Check Coverage

CI type-checks several independent TypeScript projects — the root `tsconfig.json` covers renderer TypeScript only, so each runtime and tooling surface needs its own invocation:

1. Renderer — `tsc --noEmit` (uses `tsconfig.json`)
2. TypeScript tooling and checked legacy JS — `npm run type-check:tooling`
3. Electron main — `tsc --noEmit -p electron/tsconfig.json`
4. HTTP feature — `tsc --noEmit -p src/features/http/tsconfig.json`
5. Worker — `tsc --noEmit -p worker/tsconfig.json`
6. Echo — `tsc --noEmit -p echo/tsconfig.json`
7. Echo-local — `tsc --noEmit -p echo-local/tsconfig.json`
8. CLI — `npm run --workspace cli type-check`
9. Chrome extension — `npm run --workspace @restura/extension type-check`
10. VS Code extension — `npm run --workspace restura-vscode type-check`

Run them all at once with `npm run type-check:all` (which `npm run validate` calls). Plain `npm run type-check` covers only the renderer.

`npm run architecture:check` complements TypeScript with repository-level policy: runtime-neutral `shared/` cannot depend on an application, backend programs cannot depend on renderer-owned `src/`, runtime imports must be acyclic, new production files are capped at 600 lines (800 until 2026-12-11), and files that were already larger have exact non-growing caps in `grandfatheredFileLines`. It also fails on a `*_IPC` channel that is not both handled in Electron main and exposed by preload (`ipcTriplePolicy` holds reasoned exceptions), on `electron/main` or `cli` importing `worker/`, and on `DEV_BYPASS_AUTH` in `wrangler*.json*`. See ADR 0028.

---

## Deployment

### Web (Cloudflare Pages + Worker)

- CI builds with `npm run build` → `vite build`
- The Cloudflare plugin emits the SPA under `dist/web/client/` and the Worker bundle plus `wrangler.json` under `dist/web/restura/`
- Production is two deploys: `wrangler deploy --config dist/web/restura/wrangler.json` (the Worker on `api.restura.dev`) and `wrangler pages deploy dist/web/client --project-name=restura` (the SPA). `npm run deploy` runs both, with `VITE_WORKER_URL=https://api.restura.dev`. The hosted app calls that origin; a relative `/api/*` is the dev and self-host shape
- Previews: auto-deployed on each PR, URL commented on the PR

### Desktop

- `electron-builder` packages `dist/web/` (renderer) and `dist/electron/` (main process)
- Releases published to GitHub via `electron-updater`
- macOS: notarized DMG + ZIP (arm64 only; `electron-builder.json` `mac.target`)
- Windows: NSIS installer + portable (x64)
- Linux: AppImage + deb + rpm (x64)

---

## Development Principles

1. **Type safety**: Strict TypeScript across every runtime plus explicit tooling/legacy-JS ratchets
2. **Feature co-location**: Each feature owns its components, hooks, stores, and tests in `src/features/<name>/`
3. **No server-side rendering**: Pure SPA with hash routing for portability across `https://` and `file://`
4. **Zero Worker in desktop**: The Electron build excludes `_worker.js` entirely; no Cloudflare runtime in the desktop app
5. **Zod at boundaries**: IPC payloads are validated with Zod. Persisted-store hydration is validated only where a store wires a schema (see Validation above); `createPersistedStore` merge-time checks are a no-op until a descriptor declares `schema`
6. **Sandbox scripts**: User-provided scripts never run in the browser's JavaScript context
7. **Checked architecture**: Dependency direction, runtime cycles, and module-size debt are executable CI policy (ADR 0028)
