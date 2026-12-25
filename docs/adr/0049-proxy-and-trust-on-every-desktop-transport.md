# ADR 0049: Proxy and Certificate Trust on Every Transport

**Status:** Accepted, 2026-12-22

## Context

Company networks have three things in common: outbound traffic goes through a proxy that asks for a sign-in, TLS is signed by a private root installed on each machine, and outside names resolve only at the proxy.

Before this change only desktop HTTP worked there. SSE, WebSocket, Socket.IO, MCP, gRPC, Kafka and MQTT over WebSocket refused to connect when a proxy applied ("cannot be honored"), and MQTT over TCP accepted SOCKS only. AI providers, S3 sync, link import and telemetry ignored the proxy and the custom CA. The CLI dropped the env proxy as soon as a TLS flag was given and never proxied WebSocket or HTTP/2. No transport read the operating system's certificate store.

## Decision

1. **One tunnel on desktop.** `electron/main/security/proxy-tunnel.ts` opens a CONNECT (HTTP or HTTPS proxy) or SOCKS4/5 tunnel and finishes TLS with the target. Each client library gets the shape it accepts: an `http(s).Agent`, a `createConnection`, an undici connector, or a plain duplex stream. HTTP/2 (gRPC) always gets the open socket itself: over a stand-in stream, Electron loses the end of an answer that arrives in one piece.
2. **One choice of proxy.** `policy-transport.ts` picks the proxy for a URL: Settings first, then `HTTP(S)_PROXY`, and a bypassed host is always dialled directly. Kafka, its Schema Registry and MQTT use the Settings proxy only: people who set the variables for web traffic reach their brokers directly today, and HTTP proxies seldom allow those ports. The variables never apply to loopback. Desktop HTTP keeps undici's `ProxyAgent` and shares the choice.
3. **The proxy resolves the target.** The local pre-flight DNS check does not run for a proxied target, because the name may be unknown here. The string policy still does (private literals, metadata names).
4. **The proxy hop is always verified**, whatever "Verify SSL certificates" says: that switch is about the target. A custom CA is added to the default roots for this hop.
5. **The app's own calls** (AI, S3 sync, link import, OTLP) go through `service-fetch.ts`: same proxy, certificates always verified, custom CA added rather than replacing, and a client certificate only when one is scoped to that host.
6. **OS trust store.** At startup the main process adds the operating system's roots to Node's defaults, read in a worker thread. A failure leaves Node's defaults.
7. **CLI and self-host** share `shared/protocol/env-proxy.ts` for `HTTP(S)_PROXY` and `NO_PROXY`, loopback and IPv4 ranges included, and tunnel WebSocket (and, in the CLI, HTTP/2) themselves. A `socks5://` variable still works for what undici sends; the tunnels refuse it by name.
8. **Automatic proxy.** Settings can follow the computer's proxy setting or a PAC file. Chromium already evaluates both on every OS, so `auto-proxy.ts` asks a session that sends nothing. Main downloads the PAC file and hands it over as text, because Chromium goes direct without a word when it cannot load one. The answer applies per address; when it names several proxies, the first that accepts a connection is used. Loopback is never proxied.
9. **NTLM and Kerberos sign-in** happen in the CONNECT exchange, on one connection, in `shared/protocol/proxy-connect.ts`. undici's `ProxyAgent` cannot do that, so those requests always use our tunnel, plain HTTP included. Kerberos uses the ticket of the signed-in user through the native `kerberos` module: an optional dependency that the desktop installers carry, and that CLI and self-host users add themselves. `RESTURA_PROXY_AUTH` names the method where the proxy comes from the environment.
10. **Vendor SDKs** (AWS, Azure, Google, Langfuse) keep their clients and get an `https.Agent` that picks the proxy for each host. Google Secret Manager is read over REST, because the gRPC client takes no agent.
11. **CLI workflow brokers** take an explicit `--broker-proxy`, for the reason in point 2.

## Consequences

- A refused proxy sign-in is reported as such. undici names it `AbortError`, which the shared core used to turn into "Request timeout"; `shared/protocol/abort-error.ts` tells them apart.
- Behind a proxy, DNS-rebinding protection is the proxy's job. An operator who sets a proxy already trusts it with name resolution.
- A root installed on the machine is now trusted by the desktop app, as it is by the browser on the same machine.

## Not covered

- An automatic proxy in the CLI and self-host, which read `HTTP(S)_PROXY`.
- The CLI agent tools and `restura mcp conformance`, which pin DNS and refuse a proxy.
- Programs Restura runs: the Azure CLI (`az`) of a named Azure profile and `git` for Git sync. They read `HTTPS_PROXY` or their own settings.
