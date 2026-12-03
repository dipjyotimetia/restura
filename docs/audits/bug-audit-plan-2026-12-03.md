# Whole-app bug audit and fix plan — 2026-12-03

Scope: all of `main` @ `b459034` — renderer (`src/`), Electron main (`electron/`),
shared protocol core (`shared/`), Worker / self-host (`worker/`) and the CLI (`cli/`).
Goal: find bugs a user or operator would hit (data loss, crashes, broken flows,
silent parity gaps, UI/UX and accessibility defects) and order them into a fix plan.
Docs drift, style and refactors are out of scope.

Method: ten parallel read-only audits, one per area (Electron core, Electron
transport handlers, renderer shell + stores, HTTP/auth/scripts, collections/import/
workflows, streaming protocols, gRPC + GraphQL, MCP + AI + AI Lab, cross-harness
parity + CLI, UI/UX + accessibility). The orchestrator then re-read the cited code
for the top findings of every audit, ran the baseline gates, and drove the web app
in Chromium (`npm run dev`) to reproduce what can be reproduced without a desktop
build.

Verification column:

- **Live** — reproduced in the running web app.
- **Code** — orchestrator re-read the cited lines and the scenario follows.
- **Audit** — traced by the area audit only; re-trace before fixing.
- **Runtime?** — plausible from code, needs a runtime check to confirm (start with a red test).

Security-sensitive findings are listed by title and status only (same convention as
`post-merge-review-2026-10-25.md`); details are in a separate private note.

## Baseline (main @ b459034, Node 24.18.0, npm 12.1.0, `npm ci`)

| Gate | Result |
|---|---|
| `type-check:all` | ✅ |
| `lint` | ✅ |
| `architecture:check` | ✅ |
| `test:run` | ✅ 1206 files passed, 2 skipped; 15418 tests passed, 2 expected-fail, 10 skipped, 1 todo |
| Web app smoke (welcome, send, palette, new tab, settings, reload; 4 viewports, light + dark) | No page errors. One console error on every load (U-10). |

Not run: `npm run validate` in full, web Playwright e2e, desktop e2e, any Electron
launch. Every Electron-only finding below is therefore **Code** or **Audit** at best.

## Summary

112 entries (a few merge the same bug class reported by two audits): **1 P0, 11 P1, 56 P2, 44 P3**.

The pattern: the wire code (SSRF guard, Worker auth, gRPC-Web framing, SSE parser,
cookie jar, script sandbox, importers) is solid. Bugs cluster in three places:

1. **Persistence and key handling** — the one P0 and four of the P1s. Several
   independent paths end in "the app comes back empty and nothing told the user".
2. **Component-local or module-global state that should be per tab / per connection**
   — GraphQL builder, streaming viewer, gRPC Web Stream, reflection caches,
   Socket.IO/MQTT/Kafka connect attempts.
3. **The CLI quietly differing from the app** — private-network targets, compressed
   responses, OAuth2 refresh, variable resolution in names.

## Wave 0 — P0, fix first

| ID | Finding | Where | Fix (red test first) | Verified |
|---|---|---|---|---|
| K-1 | **A store key that fails to decrypt is overwritten with a fresh key.** One failed keychain decrypt (Deny on the macOS prompt, re-signed app, Linux keyring backend switch) replaces the sealed key file. All four encrypted main-process stores are then reset, the Dexie key they held is gone, and every encrypted Dexie row (collections, environments, history) is unreadable for good — the `*.corrupt-*` backups cannot be opened either. Also: if writing a newly generated key fails, the unsaved key is still returned and used for the session. | `electron/main/security/encrypted-key.ts:139-155,175-192`; `storage/resilient-store.ts:112-131`; `src/lib/shared/keyProvider.ts:195-223` | Fail closed on decrypt failure exactly like the existing "sealed but keychain unavailable" branch: throw, never overwrite the key file, leave the store unopened. Throw on key-write failure. Test: `decryptStringAsync` rejects → key file bytes unchanged and no store reset. Needs an ADR (changes a documented trade-off) and `restura-security-auditor`. | Code |

## Wave 1 — P1, core flows broken or data lost

| ID | Finding | Where | Fix (red test first) | Verified |
|---|---|---|---|---|
| S-4 | **Locked keychain: the app silently runs empty and discards every edit.** `store:has` swallows the "sealed, keychain unavailable" error and returns `false`; the renderer then fails with a generic error, so the purpose-built "Saved data is locked" notice never fires. All stores hydrate empty and all writes are refused with only `console.error`. The keychain banner shows the wrong reason and its "Re-check" button does nothing. | `electron/main/storage/store-handler.ts:126-138`; `src/lib/shared/keyProvider.ts:213-223`; `dexie-storage.ts:84-88,271-286`; `KeychainStatusBanner.tsx:35-87` | Propagate the error from `store:has` (or return a tri-state); map any has/set failure in `ElectronSafeStorageKeyProvider.load` to `StorageKeyUnavailableError`. Test: `has` rejects → `isStorageKeyUnavailable()` true. | Code |
| S-1 | **Desktop backup cannot be restored after "Clear all data", a reinstall, or on another machine — and the toast says it worked.** Export contains ciphertext under the per-install key; Clear deletes that key; Import then quarantines every row and the app reloads empty. | `src/lib/shared/database.ts:304-`; `dexie-storage.ts:244-266,513-532`; `features/settings/sections/DataSection.tsx:113-138` | Export decrypted (or passphrase-wrapped) data; on import, decrypt-check a row and refuse with a clear error. Test: encrypt under key A, switch to key B, import → explicit failure, no reset. | Code |
| S-3 | **Two browser tabs silently overwrite each other's data.** Each store is one row written whole; there is no cross-tab sync, lock, or `versionchange` handler. Reproduced: tab A creates `COLL_A`, tab B creates `COLL_B`, a fresh tab shows only `COLL_B`. | `src/lib/shared/dexie-storage.ts:191-311`; every persisted store | `BroadcastChannel` → `persist.rehydrate()` on peers after each write, or a single-tab lock via `navigator.locks` with a visible notice; add `db.on('versionchange')`. Test: two store instances on fake-indexeddb, neither loses the other's record. | **Live** |
| S-2 | **Per-request client certificate / CA override cannot be enabled.** `requestSettingsSchema` has no `clientCert`/`caCert`, and `validateRequestUpdate` returns the Zod-stripped object, so every request update drops them. | `shared/schemas/app.ts:62-82`; `src/lib/shared/store-validators.ts:164-166`; `RequestSettingsEditor.tsx:92-104` | Add both fields to the schema. Test: `updateRequest({settings:{caCert}})` keeps `caCert`. Check the same strip does not hit other typed-but-unschema'd fields. | Code |
| H-1 | **Scheme-less URLs are accepted by the URL bar, then refused on Send.** `echo.restura.dev/anything` shows no warning, Send is enabled, result is "Invalid URL: Invalid URL format". `localhost:3000/x` fails as "Invalid URL scheme". The URL-bar helper's own comment says the send defaults to `https://`; nothing does. | `src/features/http/lib/urlProblem.ts:9-22`; `requestExecutor.ts:~233`; `urlValidator.ts:57-84` | Default the scheme in the executor (`http://` for localhost/loopback, else `https://`), same rule in the CLI. Test in `requestExecutor.sendPath.test.ts`. | **Live** |
| H-2 | **OAuth2 "Get Token" never resolves `{{vars}}`.** Token URL, client id, secret, scope are sent literally, so the usual templated setup cannot fetch a first token. | `src/features/auth/components/editors/OAuth2AuthEditor.tsx:96-190` | Resolve the auth with the active request scope before building the flow config (keep secret-token rules). | Audit |
| G-1 | **GraphQL builder state leaks across GraphQL tabs.** Variables text, subscription log and the live subscription client are component `useState`/`useRef` on a builder mounted without a key. Sending tab B posts tab A's variables; typing in B writes A's text into B. | `src/features/graphql/components/GraphQLRequestBuilder.tsx:120-126,255-266,408-411`; `routes/components/RequestWorkspace.tsx:84-88` | Derive variables from the request; move subscription state per tab (or `key={activeTabId}`). Test: two GraphQL tabs, assert wire body. | Code (state + missing key); Runtime? for the wire effect |
| M-1 | **AI assistant: an empty assistant turn breaks the rest of the conversation.** Prior turns are replayed with no filter, so a tool-only, errored or cancelled reply (`text: ''`) is sent as an empty assistant message and Anthropic (the default provider) rejects the request. Agent Mode fails after step 1. | `src/features/ai/components/ChatPanel.tsx:172-177`; `shared/protocol/ai/provider-routes.ts:156` | Drop errored/streaming/empty prior turns in `ChatPanel`; make the provider mappers skip empty assistant turns. | Code |
| T-1 | **Stale connect result clobbers a newer connection (Socket.IO, MQTT, Kafka).** Connect → Disconnect → Connect during DNS/lazy-load: the first call's late failure marks the new attempt disconnected and unbinds its listeners. Socket.IO then leaks the live connection in main. WebSocket and SSE already guard with attempt tokens. | `src/features/socketio/lib/socketioManager.ts:672-694`; `mqtt/lib/mqttManager.ts:296-325`; `kafka/lib/kafkaManager.ts:327-350` | Per-id attempt token; ignore results from non-current attempts. | Audit |
| E-1 | **MQTT: disconnecting while connecting raises an uncaught error and the main-process error dialog.** `endClient` calls `removeAllListeners()`, which also strips mqtt.js's own close listener that clears the connack timer; the timer later emits `error` with no listener. | `electron/main/handlers/mqtt-handler.ts:253-263` | Remove only our listeners, or re-attach a no-op `error` listener before `end()`. | Code |
| P-1 | **CLI refuses every private-network target with no opt-in.** `restura run` against a docker-compose / CI service hostname (resolves to 172.x/10.x) fails every request; `--allow-localhost` does not cover it. Desktop and self-host both have an opt-in. | `cli/src/runner/undiciFetcher.ts:31-49`; `executors/http.ts:200-203`, `sse.ts`, `websocket.ts`, `auth.ts`; `commands/run.ts:111` | Add `--allow-private-ips`, threaded to URL validation and the DNS guard; cloud-metadata stays blocked. Declare in capabilities + `cli/README.md`. | Code |

## Wave 2 — P2

### Persistence, stores, shell

| ID | Finding | Where | Verified |
|---|---|---|---|
| S-5 | Undecryptable rows are reset with no UI, and a second key loss overwrites the only `__undecryptable` backup. | `dexie-storage.ts:244-266` | Audit |
| S-8 | Desktop writes are neither serialized nor flushed on quit: each write runs its own PBKDF2 + encrypt, so an older snapshot can land last; Cmd+Q right after an edit loses it. Derive the AES key once per session. | `dexie-storage.ts:280-311`; `encryption.ts:96-106`; `debouncedStorage.ts:24-38` | Runtime? |
| S-9 | The workspace accepts edits before stores hydrate; the edit is lost and its write can replace the persisted tabs on disk. | `routes/index.tsx:98`; `hooks/useStoreHydration.ts:19-36` | Runtime? |
| S-10 | Deep links are delivered when the first of two stores hydrates, so a cold-start `restura://request/…` is acknowledged and dropped. | `DeepLinkCoordinator.tsx:24-87` | Audit |
| S-6 | Console store re-serializes (and on desktop re-encrypts) its whole persisted blob on every streamed frame. | `useConsoleStore.ts:359-432` | Audit |
| S-7 / C-11 | History stores full response bodies in one blob rewritten on every send (cap is by count, up to 5000); favorites are evicted by the cap. | `useHistoryStore.ts:69-115` | Code |
| K-6 | Vault keys containing dots overwrite each other (electron-store dot-notation): `set('aws.key')` then `set('aws')` deletes the first. | `electron/main/storage/vault-handler.ts:56,91,99` | Code |

### Electron shell and transports

| ID | Finding | Where | Verified |
|---|---|---|---|
| K-2 | Deep links stick or land in the wrong window once a second window has been opened and closed (single `readySender`). | `lifecycle/deep-link-handler.ts:35-83` | Audit |
| K-3 | No window open (macOS) or app relaunched (Win/Linux): deep links, tray actions, Cmd+N and `second-instance` do nothing. | `deep-link-handler.ts:76-95`; `system-tray.ts:84-147`; `menu.ts:10-25`; `main.ts:336-340` | Audit |
| K-4 | The 6-hourly update re-check discards a downloaded update: the "Restart to update" banner disappears and restart throws. | `lifecycle/auto-updater.ts:158-166,248-262` | Code |
| K-5 | Update "Cancel" does nothing during the default auto-download. | `auto-updater.ts:150,329-331,366` | Audit |
| K-7 | Saved window bounds are not validated against current displays (window opens off-screen after unplugging a monitor) and store the maximised size. | `window-manager.ts:94-104,255-287` | Audit |
| K-8 | Generic `on`/`removeListener` relies on callback identity across `contextBridge`; if that does not hold, listeners stack (duplicate gRPC data, MCP handlers). | `handlers/channel-event-bridge.ts:24-56`; `preload/platform-api.ts:117-122` | Runtime? |
| E-2 | WebSocket and Socket.IO ignore Settings custom CA, client certs, min TLS and ciphers; HTTP, SSE and gRPC honour them. | `websocket-handler.ts:253-268`; `socketio-handler.ts:203-235` | Code |
| E-3 | *Security-sensitive — gRPC and a configured proxy.* Title and status only. | `grpc-credentials.ts`, `grpc-handler.ts` | Code |
| E-4 | Every gRPC call leaves an HTTP/2 session open for 15 minutes (new session manager per call, never closed). | `grpc-transport.ts:102-131,216-235` | Runtime? |
| E-5 | A SOCKS proxy given by hostname that resolves to a private IP is always refused; the same proxy as an IP literal works. | `http-secure-connection.ts:53` | Code |

### HTTP, auth, scripts

| ID | Finding | Where | Verified |
|---|---|---|---|
| H-3 | Code generator emits the raw query text as the body for the HTTP tab's GraphQL body type (real send is the JSON envelope). | `codeGenerators/prepare.ts:130-160`; `http/lib/requestCode.ts:17-45` | Audit |
| H-4 | Code generators drop repeated query keys and re-encode values differently from the real send. | `codeGenerators/prepare.ts:48-49`; `types.ts` `urlWithParams` | Audit |
| H-5 / T-5 / G-6 | **Lossy JSON round-trips (one bug class).** Pretty view, Tree, Copy body, JSONPath, WS/MQTT inspectors and GraphQL variables go through `JSON.parse`/`stringify`: 64-bit ids are rounded, `1.0` → `1`, keys reordered. "Copy body" copies the altered text; GraphQL sends altered variables. | `ResponseViewer.tsx:~86-92,~233,~330`; `JsonBodyView.tsx:56`; `JsonPathQuery.tsx:34`; `WebSocketClient.tsx:90-96`; `MqttMessagesPanel.tsx:25-31`; `shared/graphql/wire.ts`, `inject.ts:43-47` | Code |
| H-6 | Refreshed OAuth2 tokens from inherited (folder/collection) auth are discarded — rotating refresh tokens then fail with `invalid_grant`; a failed refresh blocks the send. | `http/hooks/useHttpRequestPage.ts:440,482`; `requestExecutor.ts:~301-307` | Audit |
| H-7 | `{{vars}}` in header names, param names and form-field names are not substituted, yet highlighted as resolved; the CLI resolves multipart names, the app does not. | `requestExecutor.ts:~245-280`; `unresolvedVariables.ts:~38-40`; `cli/.../http.ts:95` | Audit |
| H-8 | Pre-request script logs, errors and variable writes are lost when the send fails before the wire. | `requestExecutor.ts:~461-480`; `useHttpRequestPage.ts:499-540` | Audit |
| H-9 | OAuth2 authorization URL is built by string concat: breaks when the URL already has a query (Azure AD B2C). | `shared/auth/oauth2.ts:~213` | Audit |

### Collections, workflows, contracts

| ID | Finding | Where | Verified |
|---|---|---|---|
| C-1 | Sidebar rename only changes `item.name`; saving the open tab writes `request.name` back and reverts the rename. | `collections/hooks/useCollectionSidebarCommands.ts:115`; `lib/saveBack.ts:35-38,89` | Code |
| C-2 | Opening a history entry creates a tab "linked" to a saved item that does not exist; older entries of the same request cannot be opened at all. | `collections/components/Sidebar.tsx:234-249` | Code |
| C-3 | Workflow runs never apply folder-scoped variables or folder secret names (path passed where an item id is expected). | `workflows/hooks/useOwsWorkflowExecution.ts:171-192` | Audit |
| C-4 | Contract spec loader lacks the `Buffer` polyfill the OpenAPI importer loads; fails in a fresh browser session. | `contracts/lib/specLoader.ts:22,71-76` | Runtime? |
| C-5 | Workflow HTTP steps returning 4xx/5xx count as success. Confirm intent before fixing. | `useOwsWorkflowExecution.ts:196-212`; `shared/ows/executor.ts` | Audit |
| C-6 | Workflow request bindings are built by splitting the display breadcrumb on `" / "`; names containing it never resolve, and renames/moves leave bindings dangling. | `workflows/components/WorkflowCanvas.tsx:286-295`; `lib/collectionHelpers.ts:36-78` | Audit |
| C-7 | Stop during the runner's inter-request delay still runs the next step (pre-request script executes; run ends `failed`, not `aborted`). | `shared/collection-run/sequencer.ts:150-158` | Code |
| C-8 | Git merge resolver cannot choose "delete" for a key one side removed; "Resolve file" stays disabled. | `GitMergeResolver.tsx:177-205` | Audit |
| C-9 | A file-collection reload can overwrite an edit made while the reload is in flight. | `useFileCollectionStore.ts:455-480,740-790` | Runtime? |

### Streaming protocols

| ID | Finding | Where | Verified |
|---|---|---|---|
| T-2 | MQTT/Kafka publish, subscribe and produce IPC rejections are unhandled: no feedback, rows stuck "subscribing". No client-side topic-filter validation. | `mqttManager.ts:350,401,~456`; `kafkaManager.ts:389,509` | Audit |
| T-3 | SSE log search does not filter until a new event arrives (`searchQuery` missing from memo deps). | `sse/components/SseClient.tsx:91-94` | Code |
| T-4 | Streaming response viewer keeps rows/counters/status across streams and tabs (no key); paused buffer is uncapped; "Stream ended" lands mid-list on resume. | `ResponseViewer.tsx:360`; `StreamingResponseViewer.tsx:30-85` | Code (no key); Runtime? |
| T-6 | *Security-sensitive — broker credential lifetime.* Title and status only. | `useMqttStore.ts`, `useKafkaStore.ts` | Audit |
| T-8 | No inbound coalescing for WebSocket, Socket.IO, SSE; a flood re-renders per frame (MQTT/Kafka already batch). | `useWebSocketStore.ts:348-390`; `useSocketIOStore.ts`; `useSseStore.ts` | Runtime? |

### gRPC and GraphQL

| ID | Finding | Where | Verified |
|---|---|---|---|
| G-2 | GraphQL subscription is never torn down on unmount / tab close. | `GraphQLRequestBuilder.tsx:126,245` | Code |
| G-3 | Monaco GraphQL completion provider is frozen to the first editor instance's schema ref. | `GraphQLBodyEditor.tsx:28,104-158` | Audit |
| G-4 | `{{vars}}` in a subscription's query or variables are not substituted (queries are). | `GraphQLRequestBuilder.tsx:180-217` | Audit |
| G-5 | A failed "Refresh schema" replaces the cached good schema (and persists the failure). | `useGraphQLSchemaStore.ts:55-78` | Code |
| G-7 | gRPC Web Stream: Cancel ends as red "Error — CANCELLED". | `GrpcStreamingPanel.tsx:150-172,212-215` | Audit |
| G-8 | gRPC Web Stream has no schema for an uploaded `.proto` until Send was clicked once; schema is also shared across tabs. | `GrpcRequestBuilder.tsx:431,779-785` | Audit |
| G-9 | Request templates emit wrong JSON for wrapper types and `FieldMask`. | `grpc/lib/reflection/serviceDiscovery.ts:~122-153` | Audit |
| G-10 | Reflection schema caches are global, keyed by type name, and evict at ~250 messages: templates silently lose nested structure; same-named types from two servers collide. | `reflection/protoParser.ts:13-26,133-134` | Audit |
| G-11 | Prettify deletes `#` comments; clicking a field in the explorer appends it after the closing brace. | `graphql/lib/formatter.ts:4-14`; `GraphQLRequestBuilder.tsx:427-432` | Audit |

### MCP, AI, AI Lab

| ID | Finding | Where | Verified |
|---|---|---|---|
| M-2 | MCP `tools/call` is cut at 60 s with no reset on progress; elicitation/sampling prompts (5 min window) answer a dead call. | `mcp/lib/mcpClient.ts:536`; `mcp-sdk-client.ts:216-235` | Audit |
| M-3 | MCP tool form sends numbers/objects as strings for nullable, union, untyped-enum and `anyOf` schemas. | `McpInvokeForm.tsx:132-164`; `mcpArgumentValidation.ts:40` | Code |
| M-4 | Playground marks errored streams "done" and offers truncated outputs as dataset references. | `ai-lab/components/Playground.tsx:152-160,243-253` | Audit |
| M-5 | Stopping an eval records in-flight judge cells as failures; late cells are added after the report is saved. Shared with CLI `eval run`. | `shared/ai-lab/scorers.ts:145-168`; `evalCore.ts:337-345`; `useEvalRun.ts` | Audit |

### Parity and CLI

| ID | Finding | Where | Verified |
|---|---|---|---|
| P-2 | Content-Encoding handled four ways: the CLI never decompresses (gzip bytes decoded as text, `pm.response.json()` throws); Worker/self-host decode but keep `content-encoding`/`content-length`; Electron decodes and drops them. | `cli/src/runner/undiciFetcher.ts:247-263`; `http-handler.ts:610-619`; `shared/protocol/http-proxy.ts:308` | Code (CLI) |
| P-3 | CLI never refreshes an expired OAuth2 token; sends the stale one. | `cli/src/runner/executors/auth.ts:234` | Code |

### UI and accessibility

| ID | Finding | Where | Verified |
|---|---|---|---|
| U-1 | Code editors ignore the "System" theme: `theme` (raw choice) is used instead of `resolvedTheme`, so System + dark OS shows white Monaco editors in a dark app. One-line fix; do it in Wave 1. | `CodeEditor.tsx:74,326` | Code |
| U-2 | Light theme: method chips, status counts, `{{var}}` highlights and amber warnings are ~1.7–2.7:1 against white (AA needs 4.5:1); success/warning badges are white-on-colour. | `ui/spatial/MethodChip.tsx:78-83`; `ui/badge.tsx:19-21`; `styles/globals.css:68-78,476-478`; ~150 `text-(emerald\|amber\|green)-(300\|400\|500)` sites without a `dark:` pair | Audit |
| U-3 | White label on the accent fill is ~2.6–3.2:1 in dark mode and on raw `bg-sp-accent text-white` buttons (incl. Send). | `globals.css:351,469-472`; `ImportDialog.tsx:624,666`; `EnvironmentManager.tsx:214,764`; others | Audit |

## Wave 3 — P3

| ID | Finding | Where |
|---|---|---|
| K-9 | Update check reports "available" for any different version, including older ones (use `isUpdateAvailable`). | `auto-updater.ts:281-287` |
| K-10 | Window controls and native dialogs target the focused window, not the sender. | `lifecycle/window-controls.ts:6-31`; `storage/file-operations.ts:498,515` |
| K-11 | After one renderer crash, auto-reload stays disabled for the session. | `window-manager.ts:208-217` |
| E-6 | Socket.IO entries are never removed after a terminal disconnect and count against the 50-connection cap. | `socketio-handler.ts:254-290` |
| E-7 | Two overlapping mock-server starts orphan a listener that Stop cannot close. | `mock-server-handler.ts:106-185` |
| E-8 | Cancelling a gRPC stream during auth setup reports "already exists"; disconnecting a connecting WebSocket reports a spurious error. | `grpc-handler.ts:580-594,702-736`; `websocket-handler.ts:464-474` |
| S-11 | Clear / Import leave a 900 ms window in which live stores re-persist stale data. | `DataSection.tsx:96-137` |
| S-12 | Palette "Send request" is a no-op on WebSocket, Socket.IO, Kafka, MQTT tabs. | `routes/index.tsx:375-382` |
| S-13 | On macOS `mod` also matches Ctrl: Ctrl+B / Ctrl+K text keys and Monaco ⌘K chords trigger app actions. | `hooks/useKeybindings.ts:37-41`; `routes/index.tsx:106-115` |
| S-14 | `onRehydrate` mutates state in place (blank tab invisible until next update); reopened closed tabs keep links to deleted saved requests. | `useRequestStore.ts:390-402,585-597,675-688` |
| H-10 | OAuth popup: a wrong-`state` redirect polls silently for 5 minutes; hash-routed callbacks are never matched. | `auth/lib/oauth2-popup.ts:17-26` |
| H-11 | Response "Time" includes pre-request script, `pm.sendRequest` and token-refresh time. | `requestExecutor.ts:~441` |
| H-12 | `{{$valueOf}}`, `{{$constructor}}` etc. hit inherited properties of the helper table (throw or `[object Object]`). | `shared/variables/dynamic.ts:~165` |
| H-13 | Form-data / binary file pickers: stale-closure overwrite, no size cap, unhandled read failure. | `FormDataEditor.tsx:42-48`; `BinaryBodyPicker.tsx:29` |
| H-14 | Bulk edit splits on the first `:`; keys containing a colon are mangled. | `lib/shared/bulkEdit.ts:20-35` |
| H-15 | Closing a tab does not abort its in-flight send (scripts, cookies, history still run). | `useHttpRequestPage.ts:119` |
| C-10 | "Export workflow" cannot be re-imported when the workflow has call steps. | `workflows/lib/workflowIO.ts:15-37` |
| C-12 | Runner data file: empty / ragged / non-object rows behave differently from the CLI. | `collections/lib/dataLoader.ts:22-51` |
| C-13 | Windows cmd "Copy as cURL" (caret escapes) fails with a misleading "invalid URL". | `importers/curl.ts:661-666` |
| C-14 | YAML/JSON imports have no size or alias-expansion cap. | `ImportDialog.tsx:106-126,200-207` |
| T-7 | Socket.IO (web): pending acks stay pending forever after Disconnect. | `socketioManager.ts:382-384` |
| T-9 | Stick-to-bottom / "Jump to latest" key off row count, which is constant at the 1000-row cap. | `hooks/useStickToBottom.ts:30-45` |
| T-10 | Kafka: dropped records not counted; `disconnect()` has no `finally`; typed SASL/TLS drafts lost on tab switch. | `kafkaManager.ts:~246,~560`; `useKafkaConnection.ts:63-100` |
| G-12 | Reflection falls back to v1alpha on any v1 error and surfaces the wrong one; all-services-failed still reports success. | `reflection/reflectionClient.ts:~87-107` |
| G-13 | `.proto` without a `syntax` line is compiled as proto3 (protoc: proto2). | `shared/protocol/grpc-proto-compiler.ts:555-557` |
| G-14 | gRPC `{{var}}` substitution into the JSON message is plain text, not JSON-safe. | `grpc/protocol.ts:98-105` |
| G-15 | gRPC/GraphQL small items: `Math.max(...spread)` on huge arrays; depth cap 20 blocks legitimate messages; variables cannot be set back to `{}`; GraphQL schema cache keyed by raw (unresolved) URL. One further item is security-sensitive (title only: *reflection auto-discovery and request credentials*). | `grpcValidation.ts:156-173`; `GraphQLBodyEditor.tsx:116-122`; `useGraphQLSchemaStore.ts:42` |
| M-6 | Assistant "Conversation cost" understates spend when any message's cost is unknown. | `ChatPanel.tsx:463-470` |
| M-7 | Worker MCP SSE branch drops null-id JSON-RPC errors the JSON branch accepts. | `worker/handlers/mcp.ts:157-159` |
| P-4 | Cloudflare `/api/ws` relay cannot upgrade: the header policy strips the `Upgrade` header it just set. Route is not wired into the renderer yet. | `worker/handlers/websocket.ts`; `shared/protocol/header-policy.ts:1-10` |
| P-5 | CLI fetches OAuth2 tokens through the run transport, not the request's own TLS/proxy settings. | `cli/src/runner/executors/http.ts:101-145` |
| P-6 | *Security-sensitive — CLI terminal reporter output.* Title and status only. | `cli/src/reporters/format.ts` |
| P-7 | `Keep-Alive` / `Expect` request headers fail opaquely on the undici-based harnesses (not in `REQUEST_DENY`). | `shared/protocol/header-policy.ts:1-10` |
| P-8 | CLI SSE re-encodes the whole query and collapses repeated params. | `cli/src/runner/executors/sse.ts:56-60,221-227` |
| P-9 | Caller abort (Ctrl-C) is reported as 504 "Request timeout" on the buffered path. | `shared/protocol/http-proxy.ts:385-393` |
| P-10 | Windows: legacy-layout `relativePath` uses `\`, so `--include`/`--exclude` globs miss. | `cli/src/runner/collectionLoader.ts:460-466` |
| P-11 | Private-IPv4 regexes also reject public DNS names that start like a private range (`10.api.example.com`). | `shared/protocol/url-validation.ts:1-9,216-231` |
| U-4 | Hard-coded `⌘↵` hint in `RequestLine` (possibly dead code — delete or use `modLabel`). | `http/components/RequestLine.tsx:141-143` |
| U-5 | Native `window.confirm()` for the Postman v3 export overwrite. | `collections/lib/postmanV3Export.tsx:62-65` |
| U-6 | `aria-label` on bare `<span>` (console counts, secret mask, 404). | `ConsoleDrawer.tsx:131-150`; `ScopeInspector.tsx:60`; `routes/not-found.tsx:13` |
| U-7 | KeyValueEditor "private" toggle flips both its label and `aria-pressed`. | `KeyValueEditor.tsx:112-124` |
| U-8 | Ghost "add row" in the params/headers table sits at 40 % opacity with 50 % placeholders. | `ParamHeaderTable.tsx:153,222` |
| U-9 | At phone width the environment picker overlaps the Search button and the status bar wraps (seen at 390 px; not a primary target). | `TopBar.tsx`, `StatusBar.tsx` — **Live** |
| U-10 | Console error on every load: "Encountered a script tag while rendering React component" (next-themes injecting its script under React 19). Harmless, but it is noise in every bug report. | `App.tsx:123-124` — **Live** |

## Delivery plan

Rules from `docs/agents/delivery.md` apply: ≤5 PRs per batch, two PRs touching the
same non-registry file are one PR, stack only real dependencies (≤3 layers), red
test first, `npm run integration-check` + `/ship-check` on each batch.

**Batch 1 — stop losing data** (Wave 0 + persistence P1s). Most of this lives in
`dexie-storage.ts` / `keyProvider.ts`, so it is a stack, not parallel PRs:

1. `fix/key-fail-closed` — K-1, S-4, S-5. ADR required. Security auditor. `verify-desktop-change`.
2. ↳ `fix/persist-write-path` — S-3, S-8, S-9, S-10, S-11 (cross-tab sync or lock, per-name write serialisation, hydration gate, freeze flag).
3. ↳ `fix/portable-backup` — S-1.
4. `fix/request-settings-schema` — S-2 (independent).
5. `fix/url-default-scheme` — H-1 (independent; mirror in CLI).

**Batch 2 — broken core flows** (remaining P1s, independent files):

1. `fix/oauth2-flow` — H-2, H-6, H-9, H-10.
2. `fix/graphql-builder-state` — G-1, G-2, G-4, G-11 (field click), G-15 (`{}` variables).
3. `fix/ai-prior-turns` — M-1, M-6.
4. `fix/broker-connect-attempts` — T-1, T-2, T-7, T-10 (managers) + E-1, E-6 (main side).
5. `fix/cli-private-network` — P-1 (+ capabilities row, `cli/README.md`).

**Batch 3 — Electron shell and transports:**

1. `fix/updater-lifecycle` — K-4, K-5, K-9.
2. `fix/deep-link-windows` — K-2, K-3, K-10 (+ `second-instance` focus).
3. `fix/ws-socketio-tls-policy` — E-2, E-8 (WS half).
4. `fix/grpc-transport-policy` — E-3, E-4, E-8 (gRPC half). Security auditor.
5. `fix/desktop-small` — K-6 (vault keys; needs a migration), K-7, K-11, E-5, E-7.

K-8 first needs a desktop e2e that subscribes, unsubscribes and asserts zero
deliveries; fix only if it goes red.

**Batch 4 — CLI and shared-protocol parity:**

1. `fix/response-decoding-parity` — P-2.
2. `fix/cli-oauth2` — P-3, P-5.
3. `fix/shared-http-policy` — P-7, P-9, P-11, H-12 (all `shared/`, Deep review).
4. `fix/cli-small` — P-6, P-8, P-10, C-12.
5. `fix/variable-names-parity` — H-7 (decide: resolve keys everywhere, or stop highlighting them).

**Batch 5 — collections, workflows, history:**

1. `fix/tab-item-linkage` — C-1, C-2, S-14.
2. `fix/workflow-bindings` — C-3, C-5 (confirm intent), C-6, C-10.
3. `fix/history-store` — S-7 / C-11.
4. `fix/runner-and-file-sync` — C-7, C-9.
5. `fix/import-contracts-merge` — C-4, C-8, C-13, C-14.

**Batch 6 — data shown and sent correctly:**

1. `fix/lossless-json` — H-5 / T-5 / G-6 via one shared lossless pretty-printer.
2. `fix/codegen-fidelity` — H-3, H-4.
3. `fix/streaming-viewers` — T-3, T-4, T-8, T-9, S-6.
4. `fix/grpc-renderer` — G-7, G-8, G-9, G-10, G-12, G-13, G-14.
5. `fix/mcp-ai-lab` — M-2, M-3, M-4, M-5, M-7.

**Batch 7 — UI and accessibility** (every PR through `verify-ui-change`, both themes):

1. `fix/editor-theme` — U-1 (pull forward; trivial).
2. `fix/contrast-tokens` — U-2, U-3 (token-level, then sweep the Tailwind sites).
3. `fix/a11y-small` — U-4 … U-8, U-10, S-12, S-13.
4. `fix/graphql-schema-ux` — G-3, G-5.
5. `fix/http-small` — H-8, H-11, H-13, H-14, H-15, P-4, U-9.

Encode upward (per the playbook): after Batch 1 add a persistence checklist row to
`REVIEW.md` ("a decrypt or hydration failure must surface, never reset"); after
Batch 2 add "per-tab state must not live in component `useState` on an unkeyed
builder" to the `restura-feature-dev` references; after Batch 4 add CLI rows for
private-network policy and response decoding to `capabilities.ts`.

## Checked and found sound

Worth knowing so nobody re-audits them: Worker auth gate (constant-time token
compare, CF Access JWT, `DEV_BYPASS_AUTH` gating, closed CORS allowlist, `c.env`
merged with `Object.assign`); SSRF guard (IPv6, IPv4-mapped, numeric forms, per-hop
redirect re-validation, DNS pinning on self-host/CLI); IPC channel ↔ preload ↔ type
cross-check (no orphans; `preload.ts` uses `satisfies ElectronAPI`); feature
register/dispose pairs; lazy optional natives; CSP / navigation / permission guards;
SSE parser; shared redirect follower; cookie jar; QuickJS sandbox limits; visualizer
and HTML-preview sandboxes; history/console redaction; URL bar ↔ params round trip;
gRPC-Web framing, int64 JSON handling, status mapping; collection tree, tab bar and
splitter keyboard support; confirmations on destructive actions; Electron Edit menu
and external-link routing. AI Lab issues #1020–#1031 from the October audit are
fixed in code.

## Not covered

Each audit listed what it did not reach. The larger gaps: Kafka internals beyond
connect (consumer flow, offset commits, serde, SASL modules, admin handlers); MCP
OAuth and `mcp-subscriptions`; `shared/agent-lab` runner/sandbox; Digest/NTLM/SigV4/
OAuth1 signer internals; Insomnia/Bruno/Hoppscotch importers and OpenCollection
round-trip fidelity; `collection-manager.ts` save/self-write suppression; git IPC
handlers and `GitDialog`; Environment manager UI; Settings drawer focus handling;
command palette ARIA; tablet-width layout; z-index between drawer/toast/Monaco;
the browser and VS Code extensions (`extension/`); self-host static serving and
shutdown. No Electron build was launched, and the Playwright e2e suites were not run.
