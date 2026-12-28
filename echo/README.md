# Restura Echo Server

A small Cloudflare Worker (deployed at `echo.restura.dev`) that acts as a **controlled, protocol-correct upstream** for trying Restura and for manual cross-protocol checks. The app's default placeholder URLs for HTTP, gRPC, GraphQL, WebSocket, SSE, Socket.IO, and MCP point here (`src/lib/shared/echo-defaults.ts`; self-hosted builds can override them with the build-time `VITE_ECHO_*_URL` variables — see [`docs/SELF_HOSTING.md`](../docs/SELF_HOSTING.md)).

The automated suites do **not** depend on it: the `real-*` Playwright specs run against local, worker-scoped mock servers (`e2e/mocks/*`), and the desktop suite uses those mocks plus the native gRPC dev server. Handler behaviour is unit-tested in `echo/__tests__/`.

> **Not part of the production app.** This Worker is test infrastructure only. It is never bundled into the web app, the self-hosted server, or the desktop build.

## What it hosts

| Endpoint                    | Protocol              | Notes                                                       |
| --------------------------- | --------------------- | ----------------------------------------------------------- |
| `GET /ws`                   | WebSocket             | Plain WebSocket echo.  |
| `GET /sse`                  | Server-Sent Events    | Streams a sequence of SSE events.                           |
| `ALL /graphql`              | GraphQL               | Executable echo schema over [GraphQL over HTTP](https://http-spec.graphql.org/draft/): GET or POST, `application/graphql-response+json` unless the client accepts only `application/json`, and a 4xx for a request error. |
| `/socket.io/`               | Socket.IO v4 (EIO 4)  | Connect to `https://echo.restura.dev`. Long-polling, WebSocket and the upgrade between them. See below. |
| `/mcp`                      | MCP                   | Streamable HTTP, stateless, for current and 2025-era clients. See below. |
| `/echo.v1.EchoService/*`    | gRPC, gRPC-Web, Connect | All four call types, with v1 reflection. See below. |
| `POST /v1/chat/completions` | AI (OpenAI-shaped)    | For AI assistant / AI Lab tests. Streams with `"stream": true`, else one JSON reply. |
| `POST /v1/messages`         | AI (Anthropic-shaped) | The same.                                                   |
| `ALL *`                     | HTTP                  | Catch-all echo: reflects method, headers, query, and body.  |

For mTLS, Kafka/MQTT brokers and native gRPC without a deploy, see the developer-facing [`echo-local/`](../echo-local/) stack instead.

## gRPC

The Worker's code speaks gRPC-Web and Connect. Native gRPC clients can call it too, because [Cloudflare converts native gRPC to gRPC-Web](https://developers.cloudflare.com/workers/runtime-apis/grpc/) before the request reaches the Worker, and converts the response back.

- **It needs gRPC enabled on the zone**, under Network in the Cloudflare dashboard. Until then native calls get a 403 from Cloudflare, and the desktop app's **Auto** protocol falls back to Connect.
- **`wrangler dev` does not convert.** Test the handlers locally over gRPC-Web, and test native gRPC on the deployed Worker with `node scripts/check-echo-grpc.mjs`. The release runs that check after it deploys and reports a failure without stopping.
- **Turn off gzip in native clients.** Cloudflare asks for uncompressed messages.

The echo service has the same testing aids as the local gRPC servers:

| Send | Get |
| --- | --- |
| `message: "FAIL_NOT_FOUND"` (or another `FAIL_*` status name) | That gRPC status |
| `message: "FAIL_WITH_DETAILS"` | `FAILED_PRECONDITION` with rich error details |
| `message: "SLOW_500:hello"` on `ServerStreamingEcho` | 500 ms before each reply (5 s at most) |
| `x-echo-*` metadata | The same metadata in the response headers |

A successful call ends with an `x-echo-count` trailer. An unknown method returns `UNIMPLEMENTED`.

## Socket.IO

| Namespace | What it does |
| --- | --- |
| `/` | Sends each event back as `<event>:echo` with the same arguments, binary included |
| `/admin` | The same with `:admin-ack`. It needs the handshake auth `{ "token": "admin-token" }` |

- An event sent with an acknowledgement gets `{ "ack": true, "original": … }` for each argument instead.
- `request-ack` makes the server send a `question` event that asks *you* for an acknowledgement. Your answer comes back as `question:answered`.
- There is no `/chat` namespace as in the local mock: visitors of a public server must not see each other's events.
- See [Limits](#limits) for how long a session lasts.

A session that opens on WebSocket runs in the Worker. Long-polling needs state between requests, so each of those sessions gets a [Durable Object](https://developers.cloudflare.com/durable-objects/) (`SOCKET_IO_SESSIONS`) that keeps it in memory and stores nothing.

## MCP

| Kind | Name |
| --- | --- |
| Tools | `echo`, `add` (structured content), `fail` (a tool error), `confirm-deploy` (asks you first; only for clients on the current protocol) |
| Resources | `echo://readme` and the template `echo://greeting/{name}` |
| Prompt | `greet`, whose `name` has completions |

## Limits

**Don't send real credentials.** The server returns what it receives and is open to anyone.

It needs no sign-in, so each visitor gets a fair share. The limits protect the Worker's 128 MB of memory and the [free plan's daily allowances](https://developers.cloudflare.com/workers/platform/pricing/).

| What | Limit | Over it |
| --- | --- | --- |
| Requests | 100 a minute for each visitor. Requests of a long-polling session have their own 600 | `429` |
| New long-polling sessions | 10 a minute for each visitor | `429` |
| HTTP body | 1 MB | The echo is cut, with `bodyTruncated: true` |
| AI body | 1 MB | `413` |
| GraphQL | 64 KB body, 1,000 tokens, 1 million characters of reply, no aliases in introspection | `413`, `400` or `422` |
| MCP | 1 MB body, no change subscriptions | `413` or an error |
| gRPC call | 1 MB and 1,000 messages from the client | `RESOURCE_EXHAUSTED` |
| WebSocket | 256 KB a message, 1,000 messages a minute, 10 minutes without a message | Closed with 1009, 1008 or 1000 |
| Socket.IO | 100 KB a message, 1,000 packets a minute, 10 minutes without an event, 15 minutes in total | Disconnected by the server |

- **A visitor is an IPv4 address or an IPv6 /64 network.** Cloudflare's [rate limiting binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) counts for each of its locations, and approximately.
- **The limits make the daily allowance harder to use up, not impossible.** A refused request still counts towards it, because the Worker is what refuses it. The allowance is shared with the account's other Workers.
- **Requests are not logged.** `invocation_logs` is off, because a visitor's URL and headers may hold a real credential. The Worker's own errors are still logged.

## Develop & deploy

```bash
# Type-check (also run by `npm run type-check:all`)
npx tsc --noEmit -p echo/tsconfig.json

# Unit tests for the handlers
npx vitest run echo/__tests__

# Deploy to echo.restura.dev (from the repo root)
npm run deploy:echo

# Upload a preview version without promoting it
npm run deploy:echo:preview
```

Cloudflare applies a new Durable Object migration only in a full deploy, so the preview command fails until the first `npm run deploy:echo` (or stable release) after one was added.

Config lives in [`wrangler.jsonc`](./wrangler.jsonc) (`name: restura-echo`, custom domain `echo.restura.dev`, `nodejs_compat`).
