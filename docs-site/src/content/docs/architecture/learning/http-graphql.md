---
title: HTTP and GraphQL lifecycles
description: Trace HTTP request ownership, scripts, streaming, and GraphQL execution.
---

**Source baseline:** Restura [main at `278b480`](https://github.com/dipjyotimetia/restura/commit/278b480b421ff06d586c42433f4b1a759f29619d), checked 15 December 2026. This chapter describes the code at that commit. In particular, draft enterprise HTTP PKCE, offline regression, managed live verification and other draft PRs are not evidence of shipped behavior.

The quickest way to understand this area is to follow a saved request from the originating tab to the actual sender, and then ask a separate question: **who still owns the result when it returns?** The first question explains why a browser relay and desktop do not have identical behavior. The second explains why sending, displaying, cancelling, and recording history are related but distinct operations.

## 1. Follow a buffered HTTP send

```text
HTTP tab
  → capture origin tab, collection/environment scope, AbortController
  → shared renderer request executor
      import guard → pre-request script → resolved wire specification
  → platform transport
      hosted web: /api/proxy → Cloudflare Worker fetch
      self-host: /api/proxy → Hono Node adapter
      Desktop: validated IPC → Electron main
  → normalized response → test script
  → originating tab, history/console, and asynchronous contract badge
```

Interactive send begins in [`useHttpRequestPage.ts`][http-hook]. It saves the **originating tab ID**, captures the collection-scoped resolver and snapshots the script-write target before any awaited phase. This matters even if visually nothing changed: the user can switch from tab A to B while a pre-request script is suspended. Resolving variables from the *currently selected tab* after that await risks sending A’s request with B’s credential. [The send-scope regression test][scope-test] forces this interleaving and verifies the executor still resolves against A’s collection. Basic precedence in this send is globals < environment < collection, with pre-request mutations layered on top. It also chooses explicit request auth or the nearest configured ancestor at send time, without rewriting the saved request with inherited auth.

[`executeRequest()`][executor] owns the renderer pipeline. It refuses imported auth types it cannot sign before scripts or wire work; "No Auth" (`{ type: 'none', inherit: false }`) must not silently become ancestor auth. The bounded [request script phases][script-phases] allow a pre-request script to adjust request headers and variable state. A supported `pm.execution.skipRequest()` records pre-request output but sends no primary request, runs no test script and adds no exchange to history. This is not a blanket promise that a pre-request script cannot invoke an allowed host bridge; skip is a decision about the primary request. The builder resolves query/path substitutions, effective settings, auth and body before the selected transport sends. To explain a discrepancy, inspect the resolved wire specification as well as the URL shown in the editor.

Some authentication belongs close to the socket. [The HTTP proxy core][http-core] and its platform fetchers own wire-sensitive behavior such as authentication, request headers, redirect handling and response limits. [The renderer transport][transport] sends hosted/self-hosted requests to the relay and sends Desktop requests via IPC. [Electron’s HTTP handler][desktop-http] validates the IPC boundary and builds the main-process fetcher; keychain-backed `SecretRef` material is resolved where needed, not loaded into a renderer merely to sign a request. Front-end validation is helpful feedback, not the only security boundary. The relay and native adapters enforce their own target policy. Avoid assuming a browser-direct WebSocket or a hosted Worker has Desktop DNS/connect controls.

A response can be HTTP 404 with a completed transport, a status-0 transport error represented by the app, a script assertion failure, or a cancellation. Those are not interchangeable. Buffered result construction and cookie handling occur before the test-script await. A blocking validation failure can retain pre-request script output; a cancelled action is not displayed as a new error exchange or recorded as completed. **Abort is not rollback**: the upstream might have processed its request, and cookies already stored before cancellation are not guaranteed to be reverted. Follow [the executor][executor] and its [send path tests][send-test], rather than assuming one cancel rule covers every side effect.

The HTTP tab displays the buffered response first. Attached OpenAPI response validation starts asynchronously in [the HTTP page hook][http-hook] using [contract dispatch][contract-check] and the [shared exchange validator][contract-validator]. When it finishes the page confirms the origin tab still shows the exact response ID before annotating it. This distinguishes checking a received response against a contract from comparing two spec revisions or asserting that a deployment was verified.

## 2. A browser stream can continue after loading clears

Interactive web HTTP can display streaming SSE, NDJSON or JSON Lines when the relevant `Accept` is selected. See the selection in [the HTTP hook][http-hook], streaming path in [the executor][executor], and raw pass-through handling in [the proxy][worker-proxy]. The Worker/Node proxy and renderer exchange raw chunks and side-channel response metadata rather than waiting for the ordinary buffered response envelope. The [response reader][stream-reader] consumes chunks, and the hook wraps the single-use sequence in a replayable iterable so the viewer can remount without losing earlier events. Capture for tests/history is bounded separately from the fact that a stream is live.

Ownership is deliberately split:

| Phase | What owns the tab action | What a second send or cancellation does |
| --- | --- | --- |
| Buffered request or initial stream connection | Module-scoped `inFlightSends[tabId]` with an `AbortController` | Same-tab duplicate send returns immediately. Other tabs can send. Cancel targets the focused tab's controller. |
| Stream established | Tab-keyed active stream cancellation callback | The connection releases the loading latch. Starting a new send stops the old stream, even if it had reached terminal bytes and was still running tests. |
| Late cleanup | Captured owner identity | Pending cleanup can clear only its own controller. Active stream `end(tabId, callback)` clears only that exact callback, not a replacement. |
| Tab removed | Tab lifecycle observers and disposal | An outstanding send is aborted even if the HTTP builder is not mounted; active streams are stopped as well. No completion should be painted on a closed tab. |

[`inFlightSends.ts`][latch] is a synchronous latch, not a React rendering flag. [`useActiveStreamStore.ts`][active-stream] keeps the later stream owner. After consuming terminal events the hook checks abort, calls `finish` (which can await a test script), then checks abort again before applying refreshed auth, script outcomes and the completed history entry. This second check matters: bytes can already be displayed when an intervening send invalidates the old test outcome. The [streaming hook tests][stream-test] cover replay, release of the loading indicator, mid-stream cancel, a replacement during the old test phase and tab closure.

Desktop general HTTP IPC remains **buffered** at this baseline. This does not mean Desktop has no native SSE or subscriptions; those are separate transports, described below.

## 3. GraphQL shares HTTP, except when it opens a subscription

A useful distinction is *operation semantics* versus *wire framing*. [The GraphQL builder][gql-builder] captures the selected operation (including name), handles invalid variables before sending, and chooses between finite request execution and a subscription client. An operation under the cursor can select and run that operation explicitly. The selected operation also matters for choosing GET eligibility and incremental delivery; do not classify the whole document by its first keyword.

### Queries and mutations

- [`shared/graphql/wire.ts`][gql-wire] is pure wire shaping used across renderer and CLI. The POST body is a JSON envelope with query, variables and operation name when present. With an opted-in GET, a query is represented as encoded URL parameters with no body; mutation/subscription GET is refused. Do not attach secrets to GET variables: encoding is not encryption, and URLs can surface in infrastructure logs.
- [The renderer GraphQL protocol adapter][gql-protocol] dispatches finite operations through `executeRequest`, passing response transforms and progress callbacks. [The CLI HTTP executor][cli-http] shapes its GraphQL requests using the same pure helper rather than launching the app. The [CLI GraphQL parity tests][gql-parity] cover escaping variable substitutions, invalid variable JSON refusal, preserved embedded variables and a buffered multipart merge.
- An HTTP success status does not imply GraphQL execution success. GraphQL may return both `data` and `errors`; [the builder][gql-builder] parses errors separately, attaches editor markers when it can locate them, and distinguishes non-2xx transport status from GraphQL errors.

### Incremental query results are not subscriptions

`@defer` and `@stream` can add multipart preferences to the default `Accept`. [GraphQL HTTP and progress code][gql-http] parses `multipart/mixed` and coalesces interim merged snapshots on web. It also calls the shared buffered merge, so Desktop and CLI can present a final combined JSON response without the general HTTP Desktop IPC becoming a live stream. Do not confuse the optional progress view with a separate durable job or with a second request. [The capability matrix][capabilities] distinguishes live web progress from Desktop final rendering.

### Subscriptions

[`GraphQLSubscriptionClient`][gql-subscription] negotiates modern `graphql-transport-ws` or legacy `graphql-ws` framing via its protocol options. In auto mode it offers both WebSocket subprotocols; code also contains a targeted legacy fallback. Explicit SSE uses a different transport, not another WebSocket frame type. The [subscription handshake builder][gql-auth] resolves inherited authorization and variables, determines what belongs in the transport headers or init payload, and carries main-side secret references where appropriate. The GraphQL builder checks the still-current client identity before recording a message or error: disposed clients can report late events. This identity pattern is similar to HTTP but implemented separately.

- **Browser WebSocket:** browser WS API connects directly and cannot attach arbitrary handshake request headers. Connection-init payloads, when supported by the selected protocol/server, are distinct from HTTP Upgrade headers. A server requiring a header on Upgrade may therefore need the native desktop path. Desktop uses the [Electron GraphQL socket adapter][gql-desktop] for its main-side route. The builder runs its cleartext credential guard before connection.
- **GraphQL SSE (distinct connections):** [the SSE adapter][gql-sse] sends the operation as a POST and consumes `next` / `complete` stream events. Web uses the proxy stream rather than native `EventSource`, which lets the relay carry supported custom headers. Desktop runs through the native SSE IPC handler, not general HTTP IPC. End-of-stream also settles the subscription.
- **CLI:** the headless GraphQL case here is GraphQL-over-HTTP; the renderer subscription client is not imported into the CLI, and the explicit HTTP GET refusal is not a CLI subscription support claim. Treat a generic saved WebSocket item or arbitrary HTTP behavior as a different feature, not equivalent to the builder's GraphQL subscription lifecycle.

## 4. Which runtime owns the last mile?

| Runtime | Real send path | Useful difference to check |
| --- | --- | --- |
| Hosted web | Renderer → Hono `/api/proxy` → Worker fetch | Browser HTTP streaming and multipart progress; hosted method/size restrictions; not Desktop per-request certificates or SOCKS. Browser WS subscriptions direct, not this relay. |
| Self-hosted | Same renderer and Hono app, [Node entry][node] supplies Node adapters | Route/auth/network settings are operator-owned. Envelope and method support differ from the hosted Worker. Do not infer that a setting in the Desktop UI controls this process. |
| Desktop | Renderer → validated Electron HTTP IPC → main shared HTTP core/native fetcher | Normal HTTP response is buffered; native WebSocket/SSE own their own lifecycles. Main handles applicable credentials/TLS/proxy options. For an OAuth 2.0 authorization code, main opens the system browser and receives the redirect on 127.0.0.1; the renderer exchanges the code through this same path. |
| CLI | Collection loader → dedicated HTTP executor → [Node HTTP transport][cli-transport] | Headless, sends directly, shares protocol core and GraphQL wire rules but has its own script context and reporting. It does not import tab UI, history or subscription client. |

For actual versioned limits, private-network defaults, proxy and mTLS caveats, use [the capability matrix][capabilities]. For relay route controls, read [the Hono app registration][worker-app] before the handler. For the Desktop architecture, read the [HTTP IPC registration][desktop-http] before assuming equivalent support on the other three runtimes.

## 5. Check tab ownership with Quint

[HttpSend.qnt](https://github.com/dipjyotimetia/restura/tree/main/docs/learning/models) is an executable learning artifact in [Quint](https://github.com/quint-co/quint), not generated from TypeScript. Follow [the model-checking setup](/architecture/learning/model-checking/) to install the pinned Quint CLI and Java. Then, from `docs/learning/models`:

```sh
quint verify HttpSend.qnt --main HttpSendSafe --backend tlc \
  --invariants TypeOK SlotOwnership HistoryRespectsAbort NoStaleView
quint test HttpSend.qnt --main HttpSendSafe --backend typescript
```

The `HttpSendSafe` instance checks two tabs and three unique send identities. `pending.get(t)` models the controller latch; `live.get(t)` models the stream callback; `owner.get(s)` is the originating tab captured at start; `view.get(t)` stores the currently displayed **buffered** response identity, not stream rendering. A pending cancel marks a send aborted and keeps its slot until cleanup. Stream cancellation removes the active callback immediately, leaving old async work to unwind. A new stream can open before that old cleanup. `AbortCleanup` changes a slot only when it still points to the old send. `ContractDone` attaches only to the response still displayed, so a new response can make a late contract reply stale. In the model a stale attempt is never enabled, so no explicit “late error” bookkeeping is needed. The `quint test` scenarios replay three of these cases: a late contract reply after a newer response, an old stream's cleanup after a new stream opened, and a result arriving after its tab closed.

| Checked property | Why it matters |
| --- | --- |
| `TypeOK` | Open/focused tabs and send identifiers inhabit their intended sets. |
| `SlotOwnership` | One pending/live owner per tab, no moved ownership, and a cancelled old cleanup cannot erase a replacement stream's slot. |
| `HistoryRespectsAbort` | An aborted send cannot appear as finished history. |
| `NoStaleView` | Buffered results belong to the originating open tab; a contract annotation can belong only to the response still displayed there. |

The model deliberately allows all tabs to close, with no more sends; deadlock checking is off for this finite teaching scenario. No liveness or fairness is claimed. There is no socket, timer, real wire auth, interceptor, cookie jar, script evaluator, URL selector, or GraphQL state machine. Stream setup and actual response/error transitions are abstracted. A cancelled request may already have affected the server; only the modeled UI/history commit is forbidden. Working within this bound does not prove the product implements the model. Keep the TypeScript regression cases alongside it.

**Exercise:** in a temporary copy only, change the `live'` update in `AbortCleanup` to clear the tab unconditionally (`live' = live.set(t, None)`). Run `quint verify` again with `--invariant SlotOwnership`. Look for an interleaving in which A's old stream releases its loading latch, a new stream takes the tab, and A's cleanup removes the new stream's slot. Explain why checking only the tab ID is not enough. Then read the owner check in [the active stream store][active-stream].

### What to read next

1. [Send ownership and variables test][scope-test], followed by the matching [HTTP hook][http-hook].
2. [Streaming hook tests][stream-test], especially “a new send while the ended stream is still running its test script drops that run.”
3. [GraphQL CLI wire/parity tests][gql-parity] and [the GraphQL wire builder][gql-wire] together.
4. [Subscription auth tests][gql-auth-test] to see why header support, init params and secret materialization are separate.
5. [HTTP proxy streaming contract tests][stream-contract-test] and the [capability matrix][capabilities] before changing a shared transport.

[http-hook]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/hooks/useHttpRequestPage.ts
[scope-test]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/hooks/__tests__/useHttpRequestPage.sendScope.test.ts
[executor]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/lib/requestExecutor.ts
[script-phases]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/lib/requestScriptPhases.ts
[http-core]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/protocol/http-proxy.ts
[transport]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/lib/shared/transport.ts
[desktop-http]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/electron/main/handlers/http-handler.ts#L769
[send-test]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/lib/__tests__/requestExecutor.sendPath.test.ts
[contract-check]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/contracts/lib/contractCheck.ts
[contract-validator]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/contracts/check.ts
[worker-proxy]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/worker/handlers/proxy.ts
[stream-reader]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/lib/streamingResponseReader.ts
[latch]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/hooks/inFlightSends.ts
[active-stream]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/store/useActiveStreamStore.ts
[stream-test]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/http/hooks/__tests__/useHttpRequestPage.streaming.test.ts
[gql-builder]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/components/GraphQLRequestBuilder.tsx
[gql-wire]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/shared/graphql/wire.ts
[gql-protocol]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/protocol.ts
[cli-http]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/runner/executors/http.ts
[gql-parity]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/runner/__tests__/graphqlRunParity.test.ts
[gql-http]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/lib/graphqlHttp.ts
[capabilities]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/docs/CAPABILITY_MATRIX.md
[gql-subscription]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/lib/subscriptionClient.ts
[gql-auth]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/lib/subscriptionAuth.ts
[gql-desktop]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/lib/electronGraphQLSocket.ts
[gql-sse]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/lib/graphqlSseSubscription.ts
[node]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/worker/node-entry.ts
[cli-transport]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/cli/src/runner/executors/http-transport.ts
[worker-app]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/worker/app.ts
[gql-auth-test]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/src/features/graphql/lib/__tests__/subscriptionAuth.test.ts
[stream-contract-test]: https://github.com/dipjyotimetia/restura/blob/278b480b421ff06d586c42433f4b1a759f29619d/tests/contract/http-proxy-streaming.contract.test.ts
