# Protocol tiers

Restura speaks nine protocols across four harnesses (hosted web on Cloudflare,
self-host Node, Electron desktop and the CLI). That is a lot of surface for one
maintainer, so this page says, per protocol, where it runs and how much new
work it takes. Read it before adding a protocol, a transport or a feature to an
existing protocol.

The per-feature detail lives in the generated
[capability matrix](./CAPABILITY_MATRIX.md) (`src/lib/shared/capabilities/`);
this page is the summary and the policy on top of it. When the two disagree,
the matrix is right about what ships today and this page should be fixed.

## Tiers

| Tier | Meaning | What a change needs |
| --- | --- | --- |
| **1. Everywhere** | Works on web, self-host, desktop and in `restura run`. | Parity across all four harnesses in the same PR (shared logic in `shared/protocol/`), a capability entry, and tests on each harness it touches. |
| **2. Desktop and CLI** | Needs raw sockets, a long-lived connection or the OS keychain, so it runs in Electron main (and the CLI where noted). Web shows it as desktop-only. | Electron main plus the renderer; the CLI where it already runs; a capability entry that marks web unsupported. No Worker route. |
| **3. Desktop only** | Runs in Electron main only; the CLI skips it and reports the skip. | Desktop only. A new feature here must not add a Worker route, a self-host route or CLI support without moving the protocol up a tier first. |
| **Frozen** | Keeps working and gets bug and security fixes, but takes no new features or transports. | Fixes only. Moving it out of Frozen is a decision recorded in this file. |

## Where each protocol sits today

| Protocol | Tier | Web / self-host | Desktop | CLI (`restura run`) |
| --- | --- | --- | --- | --- |
| HTTP / REST | 1 | ✅ (fixed method list on hosted web; no SOCKS, mTLS, custom CA or TLS control) | ✅ | ✅ |
| GraphQL (query, mutation, `@defer` / `@stream`) | 1 | ✅ | ✅ | ✅ |
| Server-Sent Events | 1 | ✅ (through the Worker proxy) | ✅ | ✅ (fixed window, no reconnect) |
| WebSocket | 1 | ✅ (browser socket: no handshake headers, no ping/pong) | ✅ | ✅ (no collection auth, heartbeat or reconnect) |
| gRPC unary and server streaming | 1 | ✅ (Connect and gRPC-Web; client and bidi streaming are desktop-only) | ✅ | ✅ (Connect and gRPC-Web) |
| MCP (streamable HTTP) | 1 | ✅ (request/response only: no server notifications, sampling, elicitation or OAuth sign-in) | ✅ | ✅ |
| gRPC client and bidi streaming | 2 | ❌ | ✅ | ✅ (Connect over HTTP/2, half-duplex) |
| MCP stdio, OAuth sign-in and server-to-client features | 3 | ❌ | ✅ | ❌ |
| Socket.IO | 3 | ✅ (browser client) | ✅ | ❌ skipped and reported |
| Kafka | 3 | ❌ | ✅ | ❌ skipped and reported |
| MQTT (3.1.1 and 5.0, TCP and WebSocket) | 3 | ❌ | ✅ | ❌ skipped and reported |

Socket.IO runs on web through the browser client but not in the CLI, so it sits
in tier 3 until `restura run` can drive it.

## Frozen

These are proposed for Frozen and wait for the maintainer's decision. Until then
they follow tier 3 rules.

| Feature | Why freeze it |
| --- | --- |
| Kafka SASL/GSSAPI (Kerberos) | The authenticator exists but the native module is not bundled; the option is disabled. Shipping it means a native build per platform. |
| PAC proxy scripts | Only handler scaffolding exists; marked unsupported on both targets. |
| WebSocket relay through the Worker (`/api/ws-ticket`, `/api/ws`) | The routes exist but the renderer connects directly. Either wire it (and move WebSocket handshake headers to web) or freeze and remove the routes. |
| MQTT 5 multi-step enhanced auth | Initial auth data is sent; further AUTH challenges are reported as errors. |

## Rules for new work

1. **A new protocol starts in tier 3.** It ships on desktop first, with the CLI
   skipping it and saying so. It moves up a tier only when the web and CLI paths
   exist and are tested, in the PR that adds them.
2. **A new feature on an existing protocol stays inside that protocol's tier.**
   A tier 1 feature that cannot work on web is fine if the capability matrix
   marks it desktop-only, as mTLS and SOCKS are today.
3. **Frozen means fixes only.** Bug, security and dependency fixes are welcome;
   a feature request on a frozen item is answered by pointing here.
4. **Change this file in the same PR as the tier change**, along with
   `src/lib/shared/capabilities/` (which regenerates the matrix).

## Related

- [Capability matrix](./CAPABILITY_MATRIX.md) and [ADR 0012](./adr/0012-capability-matrix-source-of-truth.md) for how
  capabilities are declared.
- [CLI README](./cli/README.md) for what `restura run` executes and skips.
