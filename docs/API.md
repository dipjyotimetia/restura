# Restura - API Reference

The HTTP API served by the Restura backend. One Hono app (`createApp` in `worker/app.ts`) runs in both the Cloudflare Worker (`api.restura.dev`, `worker/index.ts`) and the self-hosted Node/Docker server (`worker/node-entry.ts`), so everything below applies to both unless noted. The desktop app does not use this API — it talks to the Electron main process over IPC.

The Zod schemas named below are the source of truth for request shapes; this page summarises them.

## Table of Contents

- [Endpoints](#endpoints)
- [Authentication](#authentication)
- [CORS, request IDs, and rate limiting](#cors-request-ids-and-rate-limiting)
- [`POST /api/proxy`](#post-apiproxy)
- [`POST /api/import/fetch`](#post-apiimportfetch)
- [gRPC and MCP](#grpc-and-mcp)
- [WebSocket: `/api/ws-ticket` + `/api/ws`](#websocket-apiws-ticket--apiws)
- [Share links: `/api/share`](#share-links-apishare)
- [Bucket sync: `POST /api/sync/s3`](#bucket-sync-post-apisyncs3)
- [Health, feature flags, and telemetry](#health-feature-flags-and-telemetry)
- [Where the internal APIs are documented](#where-the-internal-apis-are-documented)

## Endpoints

| Method | Path                   | Auth   | Purpose                                                                    | Handler                                                             |
| ------ | ---------------------- | ------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET`  | `/health`              | none   | Liveness: `{ status: 'ok', version }`                                      | `worker/app.ts`                                                     |
| `GET`  | `/ready`               | none   | Readiness: `{ status: 'ready', version }`                                  | `worker/app.ts`                                                     |
| `POST` | `/api/proxy`           | yes    | HTTP/GraphQL upstream proxy (SSRF guard, body building, wire auth signing) | `worker/handlers/proxy.ts`                                          |
| `POST` | `/api/import/fetch`    | yes    | Fetch a public import artifact (OpenAPI, collection) by URL                | `worker/handlers/remote-import.ts`                                  |
| `POST` | `/api/grpc`            | yes    | gRPC unary + server streaming over Connect                                 | `worker/handlers/grpc.ts`                                           |
| `POST` | `/api/grpc/reflection` | yes    | gRPC server reflection                                                     | `worker/handlers/grpc-reflection.ts`                                |
| `POST` | `/api/grpc-web`        | yes    | gRPC-Web unary + server streaming (NDJSON event stream)                    | `worker/handlers/grpc-web.ts`                                       |
| `POST` | `/api/mcp`             | yes    | MCP client proxy (streamable HTTP)                                         | `worker/handlers/mcp.ts`                                            |
| `POST` | `/api/mcp/terminate`   | yes    | End an MCP session (upstream `DELETE` with `Mcp-Session-Id`)               | `worker/handlers/mcp-terminate.ts`                                  |
| `POST` | `/api/ws-ticket`       | yes    | Mint a one-shot ticket for the WebSocket proxy                             | `worker/handlers/ws-ticket.ts`                                      |
| `GET`  | `/api/ws?ticket=<id>`  | ticket | WebSocket upgrade to the upstream named by the ticket                      | `worker/handlers/websocket.ts` (Worker), `websocket-node.ts` (Node) |
| `POST` | `/api/share`           | yes    | Store an encrypted share-link envelope (opt-in; `501` when off)            | `worker/handlers/share.ts`                                          |
| `GET`  | `/api/share/:id`       | public | Read a share's ciphertext envelope (the key is never sent)                 | `worker/handlers/share.ts`                                          |
| `DELETE` | `/api/share/:id`     | yes + delete token | Revoke a share                                                 | `worker/handlers/share.ts`                                          |
| `POST` | `/api/sync/s3`         | yes    | Sign and send one S3 operation for bucket sync (opt-in; `501` when off)    | `worker/handlers/sync-s3.ts`                                        |
| `GET`  | `/api/feature-flags`   | public | Protocol kill-switch flags                                                 | `worker/handlers/feature-flags.ts`                                  |
| `POST` | `/api/telemetry/error` | public | Scrubbed renderer error reports (opt-out)                                  | `worker/handlers/telemetry.ts`                                      |

The self-hosted server also serves the SPA from `RESTURA_STATIC_ROOT` on the same port.

## Authentication

`/api/*` routes (except the two public ones above, `GET`/`HEAD /api/share/:id`, and CORS preflights) go through `proxyAuthMiddleware` in `worker/app.ts`:

1. If `WORKER_PROXY_TOKEN` is set, the request must carry it as `X-Restura-Proxy-Token: <token>` or `Authorization: Bearer <token>` (constant-time compare). Otherwise `401`. When `ALLOWED_ORIGIN` is set or `REQUIRE_BROWSER_ORIGIN=true`, a request with the right token is still refused with `403` if its `Origin` is neither the server's own host nor on `ALLOWED_ORIGIN`, or if it has no `Origin` and a `Sec-Fetch-Site` other than `same-origin`. With `REQUIRE_BROWSER_ORIGIN=true` (set on the hosted Worker) a request with neither header (curl, scripts) is refused too. These `403`s are not counted as failed logins. The hosted SPA's token is public and both headers are forgeable outside a browser, so this is a guard rail, not authentication ([security.md](security.md#the-hosted-proxy-token-is-public)).
2. Else, if `REQUIRE_CF_ACCESS=true`, a valid signed `Cf-Access-Jwt-Assertion` is required (`401` otherwise). `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` must be set (`503` otherwise). If the Access signing keys cannot be fetched, the answer is `503` ("Cloudflare Access signing keys are unavailable; try again") and is not counted as a failed login.
3. Else the API fails closed with `503` ("Worker proxy authentication is not configured").

Local development bypasses the gate only under Miniflare (auto-detected) or with `DEV_BYPASS_AUTH=true` in `.dev.vars`. Never set `DEV_BYPASS_AUTH` in a deployed config. In bypass mode no credential stands between a browser and the proxy, so a request whose `Origin` is neither the server's own origin nor allowed by `ALLOWED_ORIGIN` is refused with `403 {"error":"Origin not allowed"}`. See [Self-hosting](SELF_HOSTING.md#auth-modes) for the reverse-proxy mode.

**JSON-only POSTs.** Before auth runs, `requireJsonContentTypeMiddleware` (`worker/app.ts`) refuses every `POST /api/*` — the public ones included — whose `Content-Type` media type is not `application/json` with `415 {"error":"Content-Type must be application/json"}`. A cross-site page can therefore not drive the proxy with a preflight-free `text/plain` or form POST, even when auth is bypassed.

## CORS, request IDs, and rate limiting

- **CORS** — `ALLOWED_ORIGIN` is a comma-separated allow-list (supports `*` wildcards). In production with no `ALLOWED_ORIGIN`, no cross-origin access is granted (same-origin SPA requests still work); local dev allows the Vite/localhost origins. `exposeHeaders` is `*` plus the explicit `x-restura-*` side-channel names (for browsers without the wildcard), so a cross-origin SPA can read the upstream headers the streaming proxy forwards (ETag, `X-RateLimit-*`, custom `X-*`); the CORS is never credentialed.
- **Unknown routes** — any unmatched `/api/*` path answers `404 {"error":"Not Found"}` on both the Worker and the Node entry (the Node SPA fallback serves only non-API paths).
- **Request IDs** — every `/api/*` request gets an `x-restura-request-id` (a valid incoming one is kept, otherwise one is minted) that is propagated across redirects and echoed on the response (`worker/middleware/requestId.ts`).
- **Rate limiting** — `worker/middleware/rateLimiter.ts`, keyed by client IP (an IPv6 address counts as its /64 network) plus the authenticated principal (`shared/protocol/rate-limiter.ts`) — `proxy-token` or `access:<sub|email>`, set by the auth middleware from a verified credential, never from a client header. Self-hosted Node uses the socket peer as the IP unless `TRUST_PROXY=true`. Cloudflare uses the Workers rate-limiting binding; self-hosted uses a per-process in-memory limiter (`RATE_LIMITER=map`), so put a shared limiter in your reverse proxy when running multiple replicas. Exception: `POST /api/sync/s3` has its own budget of 600 requests a minute per client, separate from the proxy's 100/min: on Cloudflare the `SYNC_RATE_LIMITER_BINDING` (falling back to a per-isolate count), per process on self-host. See [Bucket sync](#bucket-sync-post-apisyncs3). On Cloudflare, the routes that make outbound requests (`/api/proxy`, `/api/grpc*`, `/api/mcp*`, `/api/sync/s3`, `/api/import/fetch`, `/api/ws-ticket`, `/api/ws`) also share one global budget (`GLOBAL_RATE_LIMITER_BINDING`, 3000 a minute per Cloudflare location), checked after the caller's own limit; over it they answer `429` with `Retry-After: 60`. See [Self-hosting § Rate limiting](SELF_HOSTING.md#rate-limiting) and [ADR 0018](adr/0018-rate-limiting-strategy.md).

## `POST /api/proxy`

Request body — `ProxyRequestBodySchema` in `shared/protocol/proxy-schema.ts`:

| Field                                                | Type                                                                         | Notes                                                                                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`                                             | `string`                                                                     | Any RFC 9110 method token (≤ 64 chars); `CONNECT`, `TRACE` and `TRACK` are refused in any casing. See [Methods](#methods).                                    |
| `url`                                                | `string` (≤ 64 KiB)                                                          | Absolute URL, query included: the renderer and CLI fold the ordered query rows in, so repeated keys survive and values go out as typed. The SSRF guard (`shared/protocol/url-validation.ts`) validates the part before the query (≤ 2048). |
| `headers`                                            | `Record<string, string>`                                                     | Sanitised by `shared/protocol/header-policy.ts` (hop-by-hop and forbidden headers dropped).                                                                     |
| `params`                                             | `Record<string, string>`                                                     | Appended to the query string, fully escaped. Clients use it only for opaque values (auth-added query params); user query rows travel in `url`.                  |
| `bodyType`                                           | body type enum                                                               | JSON / text / form-urlencoded / form-data / binary — built by `shared/protocol/body-builder.ts`.                                                                |
| `data`                                               | `string` (≤ 50 MB)                                                           | Raw body. The hosted Cloudflare Worker caps the whole JSON request at 20 MB (`413`, isolate memory); self-host caps it at 64 MB. A body on `GET` is sent where the transport allows it (desktop, CLI); this fetch()-based server returns `400` "This proxy cannot send a request body with GET" instead of stripping it. An empty body on `GET` sends none; `HEAD` always drops the body. |
| `formData`                                           | `{ name, value, filename?, contentType? }[]`                                 | Multipart fields.                                                                                                                                               |
| `timeout`                                            | `number` ms (0–600 000)                                                      |                                                                                                                                                                 |
| `auth`                                               | `ProtocolAuthConfig`                                                         | AWS SigV4, OAuth 1.0a, and WSSE are signed here against the final bytes (`shared/protocol/auth-signer.ts`). Digest is not signed up front: the first request goes out without credentials and a same-origin `401` Digest challenge gets one retry (`shared/protocol/digest-auth.ts`, [ADR 0029](adr/0029-digest-auth-challenge-retry.md)). `SecretRef` handles are desktop-only — a body containing one is rejected with `400`. |
| `upstreamProxy`                                      | `{ host, port, … }`                                                          | Explicit upstream HTTP proxy: Cloudflare Sockets API on the Worker (`worker/shared/tcp-proxy.ts`), `node:net` on self-host (`worker/shared/tcp-proxy-node.ts`). The reply is handled as fetch() would: a chunked body is joined and gzip / deflate / br codings are decoded (br on Cloudflare only where the runtime's `DecompressionStream` supports it; otherwise the body stays raw with its `Content-Encoding`). |
| `redirectPolicy`                                     | `{ followOriginalMethod?, followAuthHeader?, stripReferer?, maxRedirects?, stripOnOriginChange? }` | `maxRedirects: 0` disables following; cap 50. On a redirect to another origin, credential-named headers, auth-added headers and `stripOnOriginChange` names are removed; other headers follow. Only 301/302/303/307/308 are followed. A Digest retry continues the same hop budget. `Set-Cookie` is collected per hop and sent on later hops of the chain; when a redirect was followed the response adds `finalUrl` and `cookieHops` (each hop's URL and cookies) so the client jar stores each cookie against the URL that set it. |
| `encodeUrl`                                          | `boolean`                                                                    |                                                                                                                                                                 |
| `streamingMode`                                      | `boolean`                                                                    | Forces the streaming pass-through (also chosen automatically for SSE/NDJSON `Accept` types).                                                                    |
| `serverCipherOrder`, `minTlsVersion`, `cipherSuites` | —                                                                            | Desktop-only TLS fields; the server rejects requests that set them with `400`.                                                                                  |

Buffered success response (`200`):

```json
{
  "status": 200,
  "statusText": "OK",
  "headers": { "content-type": "application/json", "set-cookie": "a=1; Path=/, b=2; Path=/" },
  "setCookies": ["a=1; Path=/", "b=2; Path=/"],
  "data": "{\"id\":1}",
  "size": 8,
  "bodyEncoding": "base64",
  "timings": { "ttfb": 120, "download": 4 }
}
```

`bodyEncoding: "base64"` appears only for binary content types (`data` is then base64); `timings` only when measured. The body is `data`, not `body` — the renderer's `src/features/http/lib/requestExecutor.ts` reads `proxyResponse.data`. The buffered response is capped at 10 MB (`413`); self-host can raise it with `MAX_RESPONSE_MB`. Streaming requests return the upstream bytes as a stream instead, with no cap of their own: `x-restura-max-response-bytes` states the server's limit, and the app applies it when it collects such a body into one response.

The response may also carry `bodyNotice` (string): a human-readable note that the body was left undecoded — for example an unsupported or over-stacked `Content-Encoding` — and is shown above the body. Only the desktop (Electron) fetcher decodes bodies itself and sets it; the runtime `fetch` behind this API decodes on its own, so in practice this endpoint omits it.

`setCookies` (`string[]`, optional) lists every upstream `Set-Cookie` field, one entry each. The flat `headers` map holds one string per name, so it can't represent several cookies (RFC 6265 forbids comma-folding them for processing); treat `setCookies` as authoritative and `headers["set-cookie"]` as display-only. It is omitted when the upstream set no cookies.

Streaming responses (SSE / NDJSON, or `streamingMode: true`) are passed through with the upstream headers, **except** `Set-Cookie`. A real `Set-Cookie` header would make the browser store upstream cookies on the Restura origin, so it is never forwarded. Every upstream cookie travels in the `x-restura-set-cookies` response header instead: a JSON array of the raw `Set-Cookie` strings, with non-ASCII characters `\u`-escaped. An `x-restura-set-cookies` header sent by the upstream itself is dropped, so it can't forge cookies into the client's jar. CORS exposes this header (`exposeHeaders`), so a cross-origin SPA can read it.

Errors are `{ "error": "<message>" }` with `400` (validation / SSRF block / GET body refused), `413` (too large), `500`, `502` (upstream failure), or `504` (timeout).

### Methods

`shared/protocol/http-method.ts` is the method policy for every harness. Any RFC 9110 `token` is accepted. The seven standard methods are sent upper-cased; extension methods (`PROPFIND`, `QUERY`, `PURGE`, …) are sent exactly as given, case included. `CONNECT` (would turn the proxy into a tunnel) and `TRACE` / `TRACK` (reflect request headers, credentials included) are refused with `400` in any casing, as is anything that isn't a token.

The hosted Cloudflare Worker has one extra limit: workerd only sends methods from a fixed list — the standard methods, `PURGE`, the WebDAV/DeltaV set (`COPY`, `LOCK`, `MKCOL`, `MOVE`, `PROPFIND`, `PROPPATCH`, `UNLOCK`, `ACL`, `REPORT`, `MKACTIVITY`, `CHECKOUT`, `MERGE`), `SEARCH`, `QUERY`, `NOTIFY`, `SUBSCRIBE`, `UNSUBSCRIBE`, `MSEARCH` and `BAN` — and upper-cases them on the wire. Any other token gets `400` with an error that names the method and points to the desktop app or a self-hosted server (`worker/handlers/proxy.ts`). The self-hosted Node server, the desktop app, and the CLI send any token verbatim. Wire signers see the method as sent: SigV4 signs it as-is, and OAuth 1.0a upper-cases and percent-encodes it in the signature base string (RFC 5849).

## `POST /api/import/fetch`

Body `{ "url": string }` (≤ 2048 chars, 4 KB body cap). Fetches a public import artifact through `shared/import/remote-fetch.ts`. Deliberately narrower than `/api/proxy`: callers cannot set headers, auth, proxies, timeouts, or private-network access — localhost and private IPs are always refused.

## gRPC and MCP

- `/api/grpc` runs `shared/protocol/grpc-proxy.ts` (Connect protocol over HTTP/1.1). `/api/grpc/reflection` runs `shared/protocol/grpc-reflection-proxy.ts`: `ServerReflectionInfo` is bidi-streaming, so it is sent with Connect streaming framing (`application/connect+json`, enveloped messages; v1, falling back to v1alpha only when the server has no v1 service — 404 / 501 / `UNIMPLEMENTED` / `NOT_FOUND`; a v1 deadline is `504` and a caller cancel `499`, neither retried) and needs an HTTP/2 upstream hop — Connect servers answer 505 over HTTP/1.1. The Node/Docker entry negotiates h2 over TLS (undici `allowH2`); cleartext h2c upstreams are desktop-only. The body accepts optional `metadata` (the request's resolved metadata + inline auth headers; token-validated, CR/LF rejected, 16 KiB total with no per-entry cap — the same limit as calls, hop-by-hop and proxy headers dropped). Upstream bodies are read with a 10 MB streaming cap (413 / `RESOURCE_EXHAUSTED`). Web supports unary and server streaming; client and bidirectional streaming are desktop-only. Status mapping and Connect envelope framing live in the shared core — see [ADR 0022](adr/0022-grpc-connectrpc-transport.md).
- `/api/grpc-web` runs `shared/protocol/grpc-web-proxy.ts` — a schema-less gRPC-Web relay for endpoints such as Envoy's `grpc_web` filter. Body `{ url, service, method, metadata?, message, timeout?, format?, serverStreaming? }` where `message` is the base64 protobuf-encoded request (the renderer encodes it from reflection descriptors or a `.proto`) and `format` is `binary` (`application/grpc-web+proto`, default) or `text` (`application/grpc-web-text`). Validation failures are a JSON `400`; otherwise the response is `application/x-ndjson` events — `{type:'headers'}`, one `{type:'message', data:<base64>}` per response message as it arrives, then `{type:'end', grpcStatus, grpcStatusText, grpcMessage?, trailers, size, statusDetails?}` — `statusDetails` is the schema-less decode of a `grpc-status-details-bin` trailer on a non-OK status (well-known `google.rpc` types as JSON, others as raw base64; the renderer re-decodes the raw trailer with the request's schema). Upstream failures, deadline, oversize (10 MB per message; a unary body is capped at 10 MB in total, a `serverStreaming` call at 256 MB in total) and missing trailers are reported in-band on `end`. Redirects are never followed.
- `/api/mcp` runs `shared/protocol/mcp-proxy.ts` for streamable-HTTP MCP servers; the HTTP-SSE transport is desktop-only. Body `{ url, transport, headers?, sessionId?, protocolVersion?, jsonRpc: { method, params?, id? }, timeout? }`. `timeout` is in ms, capped at 120 s; omitted, `0` or negative means the 60 s default. `id` may be omitted only for `notifications/*` methods: the message goes upstream as a JSON-RPC notification and the reply is `{ ok: true, accepted: true }`. `protocolVersion` (the version negotiated by `initialize`) is sent upstream as `MCP-Protocol-Version` on every method except `initialize`. A successful reply is `{ ok: true, jsonRpc, sessionId?, serverMessages? }`. `serverMessages` holds the JSON-RPC notifications and requests the server sent on the SSE stream before the matching reply (capped at 100). An upstream non-2xx reply becomes a `502` with `upstreamStatus`. The web client treats `upstreamStatus: 404` on a request that carried a session as session expiry: it re-initializes once and retries.
- `/api/mcp/terminate` takes `{ url, transport: 'streamable-http', sessionId, protocolVersion?, headers?, timeout? }` and sends `DELETE` to the MCP endpoint with `Mcp-Session-Id`. It goes through the same `validateMcpSpec` SSRF guard and header policy (`shared/protocol/mcp-session.ts`) and the Node DNS guard. It doesn't follow redirects, and the timeout is capped at 10 s. Upstream `404` and `405` are reported as `{ ok: true, terminated: false }`. The web client calls it on disconnect. There is no standalone `GET` listening stream and no `Last-Event-ID` resumption on web.

Both apply the same SSRF guard as `/api/proxy`. The [capability matrix](CAPABILITY_MATRIX.md) is the authoritative web-vs-desktop breakdown.

## WebSocket: `/api/ws-ticket` + `/api/ws`

Browsers can't set headers on a WebSocket handshake, so the web client uses a ticket exchange:

1. `POST /api/ws-ticket` with `{ target, headers?, protocols? }` (≤ 64 headers, ≤ 8 subprotocols). The target passes the SSRF guard and the spec is stored server-side.
2. The response is `{ ticket, expiresAt }`. Tickets are single-use and expire after 30 seconds.
3. Open `GET /api/ws?ticket=<id>`; the server consumes the ticket and bridges to the upstream WebSocket.

On self-host the Node relay dials the upstream at the IP address the DNS guard validated (Host and SNI keep the original name), so a DNS rebind between check and connect cannot redirect it; the desktop app pins the same way.

Tickets live in process memory, so a ticket minted on one Worker isolate or self-hosted replica is unknown to another — run a single replica or use sticky sessions. See [Self-hosting § WebSocket tickets](SELF_HOSTING.md#websocket-tickets--single-replica-only).

## Share links: `/api/share`

Opt-in, end-to-end-encrypted share links ([ADR 0047](adr/0047-collection-sync-and-sharing.md), `worker/handlers/share.ts`, wire contract in `shared/share/contract.ts`). The client compresses and encrypts the collection with AES-256-GCM before upload; the key lives only in the link's URL fragment and never reaches the server. The store is a `ShareStore` port (`worker/adapters.ts`): R2 on Cloudflare when the `SHARE_BUCKET` binding is set (`worker/shared/share-store.ts`), a filesystem store on self-host when `SHARE_ENABLED=true` (`SHARE_DIR`, `worker/shared/share-store-fs.ts`). With no store, or with the `collections.sync` kill switch off, all three routes answer `501 {"error":"sharing not enabled","code":"not-enabled"}`. The server stores the ciphertext plus `size`, `createdAt`, `expiresAt` and the SHA-256 of the delete token: never a key, never the delete token itself, never an IP address.

- **`POST /api/share`** (proxy auth). Body `{ "envelope": {v, alg, iv, ct}, "ttl": "1d" | "7d" | "30d" }`, strict, ≤ 1.5 MB. The envelope is parsed strictly as an encrypted envelope, so a plaintext collection cannot be stored. Answers `201 { id, deleteToken, expiresAt }` with `Cache-Control: no-store`; the delete token is shown once. Errors: `400` (invalid body or not an envelope), `413` (body over 1.5 MB, or ciphertext over 1 MB), `429` with `Retry-After` (more than 10 valid creates per hour per client, keyed like the rate limiter; or the optional `SHARE_MAX_CREATES_PER_DAY` global daily cap). A create that fails to store, or that the daily cap refuses, does not use up the client's hourly budget. The hourly budget is in memory, per process on self-host and per isolate on Cloudflare.
- **`GET /api/share/:id`** (**public on purpose**: no proxy credential, because the ciphertext is useless without the key in the link; the shared rate limiter still applies). Answers `200` with the envelope JSON (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`), `404 {"code":"not-found"}` for an unknown or malformed id, or `410 {"code":"expired"}` for an expired or operator-blocked share. An expired share keeps answering `410` for 7 days before it is deleted.
- **`DELETE /api/share/:id`** (proxy auth plus `X-Restura-Delete-Token: <token>`). Answers `204`; `401` without the header, `403` for a wrong token (constant-time compare of its SHA-256), `404` for an unknown id.

Error bodies carry a machine-readable `code` (`not-found`, `expired`, `not-enabled`) so a client opening a share on another server reports the same error.

## Bucket sync: `POST /api/sync/s3`

The web and self-host transport for bring-your-own S3 bucket sync ([ADR 0047](adr/0047-collection-sync-and-sharing.md), `worker/handlers/sync-s3.ts`). Desktop signs in Electron main and the CLI signs locally, so neither uses this route. It is deliberately narrower than `/api/proxy`: one of five S3 operations on one object key, signed here with SigV4 (`shared/sync/s3`).

Body (strict): `{ op: "get" | "head" | "put" | "delete" | "list", location: { endpoint, region, bucket, addressing: "path" | "virtual" }, credentials: { accessKeyId, secretAccessKey, sessionToken? }, key, ifMatch?, ifNoneMatch?: "*", contentType?, body?, prefix?, continuationToken? }`. `body` is base64url and only allowed on `put` (an 8 MiB object at most); `key` must be empty for `list` and non-empty otherwise. Credentials arrive per request, are used once, and are never stored, logged or echoed.

The endpoint (and, for virtual-hosted addressing, the bucket host) passes the same SSRF guard as `/api/proxy`: the hosted Worker refuses private networks, and self-host follows `ALLOW_PRIVATE_IPS`. Public endpoints must use `https`. Redirects are never followed.

Answers `200` with the upstream result as JSON, `{ status, etag?, retryAfter?, body? }` (`status` is the bucket's HTTP status, a 3xx included; `body` is base64url), so the client sees S3 errors such as `412` on a failed compare-and-swap. Route errors: `400` (invalid body, or an endpoint, bucket or key the S3 client refuses), `413` (body over the route's cap), `415` (not JSON), `429` with `Retry-After: 60` (rate limit, below), `501` (the `collections.sync` kill switch is off), `502` (the bucket request itself failed).

**Rate limit.** One sync makes a few dozen small signed calls, so this route has its own limit of 600 requests a minute per client (keyed like the shared limiter: client IP plus authenticated principal), separate from the 100/min budget of the other `/api/*` routes. On Cloudflare it is counted by its own `SYNC_RATE_LIMITER_BINDING` under the `RATE_LIMITER` mode (per isolate when the binding is missing or fails); on self-host it is in memory, per process. Over the limit it answers `429 {"error":"Rate limit exceeded. Maximum 600 requests per minute."}` with `Retry-After: 60`; the web client waits out the full `Retry-After` (capped at 60 s) before retrying.

## Health, feature flags, and telemetry

- `/health` and `/ready` sit outside `/api/*`, so they bypass auth, CORS, and rate limiting — safe for load-balancer and container probes.
- `/api/feature-flags` returns `{ version, asOf, flags: { 'protocol.http': true, … } }` with a 5-minute cache. The renderer fails open if it's unreachable.
- `/api/telemetry/error` accepts scrubbed renderer error reports; free text is redacted and no request URLs, headers, bodies, or identities are kept. See [ADR 0027](adr/0027-telemetry-and-privacy-preserving-usage-analytics.md).

## Where the internal APIs are documented

This file covers the network API only. For in-process APIs, read the source of truth directly:

| Area                                  | Source                                                                                                       |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Shared protocol orchestrators + types | `shared/protocol/` (`types.ts`: `RequestSpec`, `Fetcher`, `ExecuteResult`) — [Architecture](ARCHITECTURE.md) |
| Auth configuration                    | `shared/types/auth.ts` (`AuthConfig`, `SecretValue`) — [ADR 0007](adr/0007-secret-ref-pattern.md)            |
| Zustand stores                        | `src/store/` and `src/features/*/store/` — see `src/store/README.md`                                         |
| Store persistence validation          | `src/lib/shared/store-validators.ts`                                                                         |
| Electron IPC surface                  | `electron/types/api/` (renderer typings) and `electron/main/ipc/validators/`                                 |
| Script sandbox (`rs.*` / `pm.*`)      | `shared/scripts/script-executor.ts` — [Postman compatibility](postman-compat.md)                             |
| Collection formats                    | `shared/opencollection/` — [OpenCollection](opencollection.md)                                               |
| CLI                                   | [`cli/README.md`](../cli/README.md)                                                                          |
