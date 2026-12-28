# Restura Echo Server

A small Cloudflare Worker (deployed at `echo.restura.dev`) that acts as a **controlled, protocol-correct upstream** for trying Restura and for manual cross-protocol checks. The app's default placeholder URLs for HTTP, gRPC, GraphQL, WebSocket, SSE, Socket.IO, and MCP point here (`src/lib/shared/echo-defaults.ts`; self-hosted builds can override them with the build-time `VITE_ECHO_*_URL` variables — see [`docs/SELF_HOSTING.md`](../docs/SELF_HOSTING.md)).

The automated suites do **not** depend on it: the `real-*` Playwright specs run against local, worker-scoped mock servers (`e2e/mocks/*`), and the desktop suite uses those mocks plus the native gRPC dev server. Handler behaviour is unit-tested in `echo/__tests__/`.

> **Not part of the production app.** This Worker is test infrastructure only. It is never bundled into the web app, the self-hosted server, or the desktop build.

## What it hosts

| Endpoint                    | Protocol              | Notes                                                       |
| --------------------------- | --------------------- | ----------------------------------------------------------- |
| `GET /ws`                   | WebSocket             | Plain WebSocket echo (`@hono/cloudflare-workers` upgrade).  |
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
- A session that sends no events for ten minutes is disconnected. A message can be 100 KB at most.

A session that opens on WebSocket runs in the Worker. Long-polling needs state between requests, so each of those sessions gets a [Durable Object](https://developers.cloudflare.com/durable-objects/) (`SOCKET_IO_SESSIONS`) that keeps it in memory and stores nothing.

## MCP

| Kind | Name |
| --- | --- |
| Tools | `echo`, `add` (structured content), `fail` (a tool error), `confirm-deploy` (asks you first; only for clients on the current protocol) |
| Resources | `echo://readme` and the template `echo://greeting/{name}` |
| Prompt | `greet`, whose `name` has completions |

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

Config lives in [`wrangler.jsonc`](./wrangler.jsonc) (`name: restura-echo`, custom domain `echo.restura.dev`, `nodejs_compat`). Requests are rate-limited via `middleware/rateLimiter.ts`.
