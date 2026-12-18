<div align="center">

<img src=".github/assets/banner.svg" alt="Restura — a private, multi-protocol API client" width="100%">

# Restura

**One local-first API client for HTTP, GraphQL, gRPC, WebSocket, Kafka, MQTT, MCP, and more.**

[![CI](https://img.shields.io/github/actions/workflow/status/dipjyotimetia/restura/ci.yml?style=flat-square&label=CI&labelColor=14121F&color=2E91FF)](https://github.com/dipjyotimetia/restura/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/dipjyotimetia/restura/badge?style=flat-square)](https://securityscorecards.dev/viewer/?uri=github.com/dipjyotimetia/restura)
[![Release](https://img.shields.io/github/v/release/dipjyotimetia/restura?style=flat-square&label=release&labelColor=14121F&color=2E91FF)](https://github.com/dipjyotimetia/restura/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-2E91FF?style=flat-square&labelColor=14121F)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A524-2E91FF?style=flat-square&labelColor=14121F)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-2E91FF?style=flat-square&labelColor=14121F)](https://www.typescriptlang.org)

[![Try the web app](https://img.shields.io/badge/Try_the_web_app-2E91FF?style=for-the-badge&logo=cloudflare&logoColor=white)](https://restura.dev/app/)
&nbsp;
[![Download desktop](https://img.shields.io/badge/Download_desktop-14121F?style=for-the-badge&logo=electron&logoColor=white)](https://github.com/dipjyotimetia/restura/releases/latest)
&nbsp;
<a href="https://docs.restura.dev/" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/Read_the_docs-14121F?style=for-the-badge&logo=readthedocs&logoColor=white" alt="Documentation"></a>

</div>

<!-- TODO: add a product screenshot or short GIF here.
     No app screenshot is in the repo yet (.github/assets has the banner only;
     docs/assets does not exist). Commit one under .github/assets/ — see
     .github/assets/ASSETS.md — and reference it above this comment. -->

Restura lets you debug an HTTP API, inspect a gRPC service, keep a WebSocket transcript, and work with Kafka or MQTT without switching tools—or surrendering your collections to a hosted account. Run it in your browser, as a native desktop app for macOS, Windows, and Linux, or self-host it in Docker behind your firewall.

No account and no Restura-hosted sync. Your collections, history, and environments stay on your machine, in browser storage or encrypted desktop storage. Optional, off-by-default sync and sharing go through storage you own (a synced folder, git, end-to-end-encrypted share links, your own S3 bucket); Restura never holds a collection it can read. Crash reporting is scrubbed and can be turned off. Native networking and AI features are deliberately desktop-only where browser security boundaries make them impossible.

> **Try it your way:** [open the web app](https://restura.dev/app/) for HTTP-first workflows, [download desktop](https://github.com/dipjyotimetia/restura/releases/latest) for native protocols and OS-backed secrets, or [self-host with Docker](docs/SELF_HOSTING.md) for a controlled deployment.

## Install

No account on any of these. The [CLI package](https://www.npmjs.com/package/restura-cli) is `restura-cli` (the binary is `restura`, Node.js 24+). The self-hosted image is [`ghcr.io/dipjyotimetia/restura`](https://github.com/dipjyotimetia/restura/pkgs/container/restura).

```bash
npm install -g restura-cli
docker pull ghcr.io/dipjyotimetia/restura:latest
```

Desktop installers for macOS, Windows, and Linux are on the [latest release](https://github.com/dipjyotimetia/restura/releases/latest). The hosted app is [restura.dev/app](https://restura.dev/app/). How to run each target, including the image, is in [Start in the right place](#start-in-the-right-place).

## Why Restura vs Postman / Insomnia

| | Restura | Postman / Insomnia |
| --- | --- | --- |
| **Account** | None. The web app, desktop app, and Docker image run without a sign-up. | A signed-in workspace is the default way to keep your work. |
| **Where data lives** | Local-first. Collections, history, and environments stay in browser storage or in encrypted desktop storage. No Restura-hosted sync; optional, off-by-default sync through storage you own (folder, git, encrypted share links, your S3 bucket). | Hosted sync is the path those products are built around. |
| **Protocols** | One client for HTTP, GraphQL, gRPC, WebSocket, Socket.IO, SSE, and MCP. Desktop adds Kafka, MQTT, native gRPC streaming, and Restura as an MCP server. | HTTP-first clients, with a narrower set of protocols around that. |

Platform limits for the protocol row are in the [table below](#everything-your-api-stack-speaks) and the [capability matrix](docs/CAPABILITY_MATRIX.md).

## Everything your API stack speaks

| Protocol | What works today | Platform |
| --- | --- | --- |
| **REST / HTTP** | Params, headers, body types, cookies, code generation. The hosted Worker sends workerd's fixed method list (standard methods, WebDAV, `PURGE`, `QUERY`, and a few more), upper-cased; other extension methods need desktop or self-host | Web · Desktop |
| **GraphQL** | Query builder, schema introspection, subscriptions | Web · Desktop |
| **gRPC** | Unary calls, server streaming, reflection; native client/bidi streaming | Web · Desktop¹ |
| **WebSocket** | Connect, send/receive, full message history | Web · Desktop |
| **Socket.IO** | Connect, emit/listen events, acknowledgements | Web · Desktop |
| **SSE** | Live event-stream viewer with reconnection | Web · Desktop |
| **Kafka** | Produce, consume, transactions, admin, SASL/OAuth, TLS, Schema Registry (Avro, Protobuf, JSON Schema) | Desktop |
| **MQTT** | Publish/subscribe, QoS, TLS | Desktop |
| **MCP** | Connect to MCP servers—or expose Restura as one | Web · Desktop² |

¹ Web supports unary and server-streaming gRPC; client and bidirectional streaming require desktop. ² Web supports streamable HTTP; HTTP-SSE transport requires desktop. See the [capability matrix](docs/CAPABILITY_MATRIX.md) for the complete, generated platform breakdown.

## Why developers choose Restura

| | |
| --- | --- |
| **Bring your existing work** | Import Postman (v2.x and v3), Insomnia (v4 and v5), OpenAPI 3.x / Swagger 2.0, OpenCollection, Hoppscotch, Bruno, `.http` files, HAR captures, and cURL commands. Export when you need to move on. |
| **Reuse requests safely** | Organise collections and environments; inherit auth; switch `{{base_url}}` between staging and production without copying requests. |
| **Automate without a fragile script runner** | Run pre-request and test scripts in a bounded QuickJS WASM sandbox with no DOM or filesystem. `pm.sendRequest` is an explicit host bridge through the same SSRF-guarded proxy as a normal send. Build portable workflows from saved HTTP and GraphQL requests. |
| **Keep authentication close to the wire** | Send with Basic, Bearer, API Key, OAuth 2.0 (with PKCE and token refresh), OAuth 1.0a, WSSE, Digest, and AWS SigV4. Desktop adds NTLM, mTLS, custom CAs, and SOCKS proxies. |
| **Work with AI on sensitive requests** | Desktop AI chat and AI Lab send request context to the provider you configure. Secret-shaped header and body values are redacted; the request URL is sent with userinfo and fragment removed, query values replaced by `[REDACTED]` (keys kept) and JWT-, long-hex- or token-shaped path segments masked, while the host and other path segments are sent as written. Response bodies, headers and tool outputs are fenced as untrusted data. Evaluate prompts, models, and bounded agent suites locally. |
| **Use MCP in both directions** | Inspect MCP server traffic as a client, or let Claude Code, Codex and other agents build and run your collections through Restura’s MCP server — only what you share, with your approval. |

## Start in the right place

### Web app

Open [restura.dev](https://restura.dev/app/) to send HTTP, GraphQL, WebSocket, SSE, and supported gRPC/MCP requests immediately. Browser capabilities are intentionally constrained; consult the [capability matrix](docs/CAPABILITY_MATRIX.md) before relying on native networking features.

### Develop locally

**Prerequisites:** Node.js **24.18.0** (`.nvmrc`) and npm **12.1.0**. `npm ci` runs `scripts/verify-toolchain.mjs` and refuses any other version, including a newer Node 24. The published CLI's own `engines` field is `>=24`.

```bash
git clone https://github.com/dipjyotimetia/restura.git
cd restura
npm ci
cp .dev.vars.example .dev.vars # local Worker settings; without it every send fails with 503
npm run dev # http://localhost:5173
```

This starts the Vite app and its local Cloudflare Worker proxy through Miniflare.

### Desktop app

Get prebuilt installers from the [latest release](https://github.com/dipjyotimetia/restura/releases/latest), or build from source. To check a download is genuine, see [Verifying downloads](SECURITY.md#verifying-downloads).

```bash
npm run electron:dev              # development with live reload
npm run electron:dist:mac         # macOS: DMG + ZIP
npm run electron:dist:win         # Windows: NSIS + portable
npm run electron:dist:linux       # Linux: AppImage + deb + rpm
```

Desktop is the right target for Kafka, MQTT, native gRPC streaming, filesystem/Git collections, OS-keychain secret handles, mTLS, custom CAs, SOCKS, and all AI surfaces.

### Run collections in CI

The [`restura-cli`](cli/README.md) package runs exported collections and workflows headlessly, with script assertions and JUnit, HTML, or JSON reports.

```bash
npx restura-cli run ./my-collection --reporter junit --reporter-output junit=results.xml
```

### Self-host with Docker

Run the web application in one Node container; no Cloudflare account is required.

```bash
cp .env.example .env # set WORKER_PROXY_TOKEN and ALLOWED_ORIGIN
docker compose up -d --build
curl -fs http://localhost:3000/health
```

Read [Self-hosting](docs/SELF_HOSTING.md) before deploying: it covers authentication modes, reverse-proxy configuration, internal-network access, rate limits, and health checks. Note that the stock image's web UI does not send `WORKER_PROXY_TOKEN`, so browser use needs reverse-proxy auth — see [Auth modes](docs/SELF_HOSTING.md#auth-modes).

## Built to keep request data under your control

- **Local persistence with clear boundaries.** Browser data lives in local IndexedDB and is not encrypted. On desktop, storage is encrypted with Electron `safeStorage` and the OS keychain, and secret handles keep plaintext out of the renderer where supported.
- **Outbound-request protection.** Shared SSRF validation blocks private, link-local, and cloud-metadata targets by default. Desktop adds DNS-rebind protection; self-hosted deployments can explicitly enable private-network access when needed.
- **Wire-accurate signing.** AWS SigV4 is signed in the Worker or Electron handler, not the renderer, so the upstream receives the exact signed bytes.
- **Sandboxed user code.** Pre-request and test scripts run with time and memory limits (64 MB; 5 s, or 30 s when a host bridge is in use). There is no DOM, filesystem, or raw `fetch`. `pm.sendRequest`, `pm.cookies`, `pm.vault`, and `rs.judge` are explicit host bridges.
- **Transparent telemetry.** Error reporting is opt-out and can be disabled in **Settings → General → Privacy**. It excludes request URLs, headers, bodies, secrets, and identity. On desktop, the same setting controls session health with a random install ID, used to count active installs. Self-hosted deployments collect no usage analytics.

Read the [security architecture](docs/adr/0004-security-hardening.md), [privacy and telemetry decision](docs/adr/0027-telemetry-and-privacy-preserving-usage-analytics.md), and [capability matrix](docs/CAPABILITY_MATRIX.md) for the full model and platform caveats.

## One renderer, three targets

The React SPA runs as a web app, a self-hosted Node/Docker service, and an Electron desktop application. Its transport changes by target; its protocol core does not.

```text
React SPA
  ├─ Web: Cloudflare Worker (Hono) → target API or service
  ├─ Self-hosted: Node/Hono server → target API or service
  └─ Desktop: Electron IPC → native protocol handlers → target API or service
```

`shared/protocol/` owns request construction, header policy, response shaping, and SSRF validation. Worker and Electron handlers supply the transport-specific adapters. See [Architecture](docs/ARCHITECTURE.md) for the details.

<details>
<summary><strong>Project layout</strong></summary>

```text
src/features/          # protocol UI, collections, scripts, workflows, AI
shared/protocol/       # backend-agnostic protocol orchestrators
worker/                # Cloudflare Worker and self-hosted Node/Hono app
electron/main/         # desktop IPC, native handlers, secure storage
extension/             # Chrome capture and VS Code extensions
cli/                   # collection and workflow automation for CI
docs/                  # architecture, operations, security, and guides
```

</details>

## Development and contributing

```bash
npm run dev              # web development server
npm run validate         # static checks, tests, and builds
npm run test:run         # Vitest once
npm run test:coverage    # coverage report
npm run type-check:all   # renderer, Worker, Electron, CLI, extensions
npm run lint             # Biome lint
npm run format:check     # formatting check
```

Contributions to protocol support, bug fixes, docs, and UX are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup and conventions, start from a [good first issue](https://github.com/dipjyotimetia/restura/labels/good%20first%20issue), and see what's shipped and what's next on the [roadmap](docs/ROADMAP.md). For a new protocol or a larger change, [open an issue](https://github.com/dipjyotimetia/restura/issues/new/choose) first so the design can be discussed.

Please report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in public issues. Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Explore further

- [Documentation](https://docs.restura.dev/) — installation, protocol guides, and references
- [Capability matrix](docs/CAPABILITY_MATRIX.md) — precise web-versus-desktop support
- [Protocol tiers](docs/PROTOCOL_TIERS.md) — which protocols run where, and which take no new features
- [AI Lab](https://docs.restura.dev/guides/ai-lab/) — desktop model evaluation and agent-suite testing
- [Architecture](docs/ARCHITECTURE.md) — shared protocol core, transport boundaries, and security model
- [Operations runbook](docs/RUNBOOK.md) — local setup, CI gates, release, signing, rollback, checklists
- [Self-hosting](docs/SELF_HOSTING.md) — Docker, auth, reverse proxies, and operations
- [Roadmap](docs/ROADMAP.md) and [changelog](docs/CHANGELOG.md) — planned and shipped work
- [CLI](cli/README.md) — run collections and workflows in CI
- [Browser extension](extension/chrome/README.md) — capture browser traffic into a collection
- [VS Code extension](extension/vscode/README.md) — OpenCollection validation, Test Explorer, and inline send

<div align="center">

Released under the [MIT License](LICENSE) · Made by [dipjyotimetia](https://github.com/dipjyotimetia)

<sub>If Restura saves you a context-switch, a ⭐ helps other developers find it.</sub>

</div>
