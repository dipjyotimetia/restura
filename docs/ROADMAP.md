# Restura — Roadmap

This is an honest picture of what's done, what's being worked on, and what's next. It's not a commitment or a sprint board — things move around based on what surfaces as the most painful problem.

---

## What's shipped

### Protocol support

- HTTP/REST — all methods, body types, cookies, code gen (cURL, JS, Python, Go, Ruby, PHP)
- GraphQL — query builder, schema introspection, subscriptions (on web, subscriptions connect browser-direct rather than through the Worker)
- gRPC — unary calls, server streaming, server reflection, and desktop client/bidirectional streaming; web uses Connect transport. Rich error details (`google.rpc.Status`) are decoded on every harness, and `BadRequest` field violations are highlighted in the request editor. Per-request wire protocol (gRPC, Connect, gRPC-Web) on web and desktop; multi-file proto uploads with imports and descriptor sets; unknown-field warnings before send; schema drift flagged on re-reflection; streaming calls in the collection runner
- WebSocket — connect, send/receive, live message log for the session
- Socket.IO — emit/listen, acks, full transcript (web, desktop, and self-hosted)
- Server-Sent Events — live stream viewer; manual reconnect resumes with `Last-Event-ID`
- Kafka — typed produce/consume, batching, streams, transactions, guarded admin, SASL/OAuth + TLS (desktop)
- MQTT — publish/subscribe, QoS levels, TLS (desktop)
- MCP — proxy to any MCP server over streamable HTTP; the legacy HTTP+SSE transport and local stdio servers (started after a per-command-line consent prompt, [ADR 0030](adr/0030-mcp-stdio-transport.md)) are desktop-only
- Code snippets for every protocol — each protocol has a code panel, and gRPC also generates `grpcurl` and `buf curl` commands ([#916](https://github.com/dipjyotimetia/restura/issues/916), [#940](https://github.com/dipjyotimetia/restura/issues/940))

### Auth

Basic, Bearer, API Key, OAuth 2.0 (auth code with PKCE, client credentials, device, password), OAuth 1.0, AWS SigV4, WSSE, Digest, mTLS (desktop). Body- and URL-dependent schemes (SigV4, OAuth 1.0, WSSE) sign at the wire — in the Worker or Electron main process — not in the renderer. Digest (RFC 7616) is answered by one retry after a 401 challenge in the shared protocol core. NTLM (NTLMv2) is answered on desktop only, on one pinned HTTP/1.1 connection in the Electron fetcher ([ADR 0036](adr/0036-ntlm-desktop-fetcher-handshake.md)); the CLI refuses it.

Auth is not HTTP-only: gRPC, SSE and WebSocket requests send their own or inherited auth (WebSocket as handshake headers), and a scheme a protocol can't apply is refused with a notice instead of being sent anonymously ([#894](https://github.com/dipjyotimetia/restura/issues/894)).

### Collections and environments

Folder hierarchy, environment variables with `{{variable}}` substitution in every protocol's request fields ([#890](https://github.com/dipjyotimetia/restura/issues/890)), collection-level auth inheritance, multi-tab request model, request history with favorites. Every protocol saves to a collection: WebSocket and Socket.IO connections as collection items, and Kafka and MQTT connections as presets (desktop) ([#886](https://github.com/dipjyotimetia/restura/issues/886), [#984](https://github.com/dipjyotimetia/restura/issues/984), [#1209](https://github.com/dipjyotimetia/restura/issues/1209)).

### Collection sync and sharing

Opt-in and off by default ([ADR 0047](adr/0047-collection-sync-and-sharing.md)): one **Settings → General → Collection sync and sharing** toggle, with the `collections.sync` kill switch able to veto it. No Restura account, and Restura never holds a collection it can read. Inline secrets never leave the machine: share links and bucket sync upload only what the always-redact `prepareCollectionForSync` returns, folder-backed collections are saved through the same secret redaction, and git Sync refuses to commit or push inline secrets. Four channels:

- **Folder sync** (desktop) — a filesystem-backed collection in an iCloud Drive, Dropbox, OneDrive, Syncthing or Nextcloud folder; provider conflict copies are detected and resolved with the structured 3-way merge.
- **Git Sync** (desktop) — one button in the Git dialog: commit collection files, fetch, merge (structured), push, with an inline-secret scan of every outgoing commit.
- **Share links** (web, self-host, desktop; CLI import) — AES-256-GCM encrypted client-side, the key only in the URL fragment; ciphertext goes to `/api/share` (Worker + R2, or a filesystem store on self-host with `SHARE_ENABLED`) or to an encrypted share file. `restura import` and `restura run <share-link>` open them; desktop opens `restura://share` links.
- **S3 bucket sync** (web, self-host, desktop; CLI read-only pull) — a bucket you own, a compare-and-swap manifest, optional client-side encryption (on by default); `restura run s3://bucket/[prefix/]<collectionId>` pulls it in CI.

Environments are not synced in v1.

### Import / export

Postman (import v2.0 / v2.1 / v3 folder, zip or file, with an import report; export v3 folder / zip (default) or v2.1 single file with an export report; `restura run` runs the same Postman inputs), Insomnia (import + export), OpenAPI / Swagger (import, and [update](adr/0051-openapi-collection-updates.md) from a newer version of the spec), Bruno (import), Hoppscotch (import), OpenCollection (import + export), and one POSIX-shell cURL command (import). Environments and globals export on their own as Postman variable files that `restura run --env` / `--globals` read, with secrets redacted unless you include them. Public, credential-free HTTPS URLs can import the existing text collection/spec formats through a bounded backend fetch and mandatory preview. HAR import with mandatory review is also available, and the collection Export menu writes HAR and OpenAPI 3.0, reporting what those HTTP-only formats leave out ([#916](https://github.com/dipjyotimetia/restura/issues/916)). Planned Postman follow-ups: CLI export to Postman (`--format postman-v2.1|postman-v3`, #1204), a saved responses / examples model (today only the `_postman` sidecar keeps them, #1205), and opening Postman v3 folders as live git-native collections (#1206). Shipped: Postman v3 WebSocket / Socket.IO items import and export as native collection items, which the CLI skips like Kafka / MQTT presets (#1209); requests that inherit keychain-handle auth export as `inherit` (#1226); and secret variables in imported Postman, Hoppscotch and Bruno environments keep their value on desktop but are dropped with a re-enter warning on web and self-host (#1231).

### Scripting

Pre-request and test scripts in a QuickJS WASM sandbox — memory and time capped, no DOM or filesystem. `pm.sendRequest`, cookies, `pm.vault`, and `rs.judge` are explicit host bridges; there is no raw `fetch`. Native `rs.*` API with a Postman `pm.*` alias. Known gaps (Set-Cookie `get` returns every cookie joined, no `xml2Json`, `require` is a fixed library set) are in [postman-compat.md](./postman-compat.md). The CLI does not wire `pm.sendRequest`, `pm.cookies`, or `pm.vault`.

Response variables set a variable from an HTTP or GraphQL response with an expression (`res.body.token`) and no script, as Bruno's post-response variables do. They run on every target and in the CLI, and are saved as OpenCollection `set-variable` actions.

### Workflows

Expand the safe OWS workflow profile only when each control has a bounded, policy-enforced runtime. The current profile supports sequential, guarded, loop, and recovery controls with typed bindings, timeout/cancellation, and saved HTTP or GraphQL calls. Unsupported transports and inline transport configuration are rejected before execution.

Arazzo 1.0 / 1.1 workflows import, validate, run and export ([#1512](https://github.com/dipjyotimetia/restura/issues/1512), [ADR 0048](adr/0048-arazzo-workflows.md)). HTTP steps run on every target; Kafka and MQTT send / receive and SSE receive steps run on desktop and in the CLI (`restura workflow run <file>`), and web / self-host fail them explicitly. Broker logins: Kafka SASL PLAIN / SCRAM, OAUTHBEARER (static token) and AWS MSK IAM, MQTT user name / password, and client certificates with a custom CA for `kafkas:` / `mqtts:` (desktop secret store, CLI `--broker-auth` / `--broker-tls`). The desktop Kafka client checks every broker connection, advertised brokers included, against Settings → Security. Not yet: OAuth client-credentials in Arazzo logins, GSSAPI, XPath criteria, querystring parameters and cross-document workflows.

### CLI runner

`restura-cli` runs OpenCollection collections in CI with JUnit, HTML, and JSON reporters. It also runs `.http` / `.rest` files as they are, with `http-client.env.json` environments and values from earlier responses ([#1595](https://github.com/dipjyotimetia/restura/issues/1595)).

### AI

Chat panel with OpenAI, Anthropic, or OpenRouter. Sees the current request and response as context. Secrets and environment values are redacted before reaching the model; the request URL has userinfo, fragment, query values and secret-looking path segments masked, but the hostname and other path segments are still sent ([#977](https://github.com/dipjyotimetia/restura/issues/977)); response bodies and tool outputs are fenced as untrusted data. BYO API key, stored in OS keychain.

AI Lab (desktop) — multi-model playground, datasets, eval runner with LLM-as-judge (incl. pairwise/preference), OpenAPI-driven test generation, an `http-exec` target that executes AI-generated requests through the real request executor, and Arena — round-robin model-vs-model judging with an Elo leaderboard. Providers include OpenAI, Anthropic, OpenRouter, Hugging Face, Azure OpenAI, Gemini, Amazon Bedrock and local runtimes. Agent suites can call saved requests, MCP servers, remote A2A agents and a QuickJS code sandbox as tools ([ADR 0037](adr/0037-agent-lab-suites-runtime-telemetry.md)). In CI, `restura agent eval` runs agent suites and `restura eval run` runs exported dataset evals, judges included, gated on a pass threshold ([ADR 0038](adr/0038-cli-judges-and-dataset-evals.md)).

Restura as an MCP server (desktop) — Claude Code, Codex, Claude Desktop and other MCP agents can read, build and send collections, folders, requests and environments through a local server in the running app. Access is granted per collection and per environment, edits/deletes/sends wait for in-app approval, secrets are typed by the user and never reach the agent, and every change is logged with Undo ([ADR 0041](adr/0041-mcp-control-server.md)).

### Contract specs

Attach an OpenAPI spec to a collection to validate HTTP responses on send (response pane *Contract* tab), in app collection runs (a violation fails the row) and in the CLI (`contract` field in the JSON report, JUnit failure, `--no-contract` to opt out). The CLI reads inline and file specs only: it does not yet fetch URL-sourced specs or honour folder-level spec overrides.

### Platforms

Web app (Cloudflare Pages + Worker), desktop app (Electron — macOS, Windows, Linux), self-hosted Docker image. Same UI on all three — one React renderer.

### Editor & browser integrations

- **VS Code extension** (`extension/vscode`) — OpenCollection language support (schema diagnostics), a native Test Explorer backed by the `restura` CLI, and inline Send through the shared protocol core, for OpenCollection and `.http` files. See [ADR 0025](adr/0025-vscode-extension.md).
- **Browser capture extension** (`extension/chrome`, Phase 1) — captures multi-protocol browser traffic (HTTP, GraphQL, WebSocket, SSE, gRPC-web) via the Chrome DevTools Protocol, redacts secrets, and exports to OpenCollection/HAR or pushes to the desktop app over a loopback bridge. See [ADR 0024](adr/0024-browser-capture-extension.md).

---

## Actively being worked on

- **Test coverage** — currently patchy in places, working toward meaningful coverage on the protocol core and IPC layer.
- **Accessibility** — keyboard navigation and screen reader support needs work, particularly in the workflow builder and response viewer.
- **Contract testing in the CLI** — fetch URL-sourced specs and honour folder-level spec overrides (see Contract specs above).
- **Secret handle management** — migrate the remaining credential fields to desktop secret handles, offer conversion on import, and list handles in Settings ([ADR 0007](adr/0007-secret-ref-pattern.md)).

---

## What's next (no fixed dates)

These are things that are clearly needed and will happen, roughly in order of how much they're being asked for.

**WebSocket bidirectional scripting** — the scripting sandbox currently works for HTTP request/response. Extending it to WebSocket (run a script on each incoming message) is on the list.

**MCP server: full coverage** — agents can already build and send HTTP, GraphQL, gRPC, SSE and MCP requests, environments and imports. Next: WebSocket/Socket.IO/Kafka/MQTT connection presets, HAR import and collection export, workflows and more read tools, inline sends, MCP resources and prompts, and reverting a whole agent session at once ([ADR 0041](adr/0041-mcp-control-server.md), Scope).

**AI on web** — the AI assistant currently only works on the desktop app because there's no `/api/ai` route in the Worker. Adding web support requires some care around API key handling in the browser, but it's wanted.

**Passphrase-protected web storage** — not started: it needs a passphrase key provider (with a random salt stored per workspace) and a Settings screen to set and unlock it.

**WebSocket headers on web** — route browser WebSocket connections through the existing Worker relay so custom handshake headers aren't dropped.

**CLI protocol parity** — WebSocket requests in collection runs, per-domain client certificates, and protobuf bodies.

**AI Lab fixes and next steps** — the [AI Lab review](audits/ai-lab-review-2026-10-12.md) filed 23 bugs, now fixed, and the work below under [epic #1057](https://github.com/dipjyotimetia/restura/issues/1057). Shipped from it: Arena on the shared run engine ([#1046](https://github.com/dipjyotimetia/restura/issues/1046)), the QuickJS agent sandbox ([#1042](https://github.com/dipjyotimetia/restura/issues/1042)), A2A tool sources ([#1043](https://github.com/dipjyotimetia/restura/issues/1043)), Azure OpenAI, Bedrock and Gemini on desktop and CLI ([#1044](https://github.com/dipjyotimetia/restura/issues/1044)), and `restura eval run` with judges ([#1045](https://github.com/dipjyotimetia/restura/issues/1045)). Planned: decision models such as Cloudflare Clef and TypeSafe Jev as a provider kind and a fast eval scorer ([#1049](https://github.com/dipjyotimetia/restura/issues/1049), [#1050](https://github.com/dipjyotimetia/restura/issues/1050)). AI Lab stays desktop-only.

**Protocol gaps from the 2026-10-12 review** — the protocol gap review filed every confirmed spec, competitor, and product gap as an issue under one epic per area: [HTTP #843](https://github.com/dipjyotimetia/restura/issues/843), [GraphQL #844](https://github.com/dipjyotimetia/restura/issues/844), [gRPC #845](https://github.com/dipjyotimetia/restura/issues/845), [WebSocket #846](https://github.com/dipjyotimetia/restura/issues/846), [Socket.IO #847](https://github.com/dipjyotimetia/restura/issues/847), [SSE #848](https://github.com/dipjyotimetia/restura/issues/848), [Kafka #849](https://github.com/dipjyotimetia/restura/issues/849), [MQTT #850](https://github.com/dipjyotimetia/restura/issues/850), [MCP #851](https://github.com/dipjyotimetia/restura/issues/851), [cross-cutting #852](https://github.com/dipjyotimetia/restura/issues/852), and [docs #853](https://github.com/dipjyotimetia/restura/issues/853). P0s (silent data loss in collection export/save, desktop WebSocket binary frames, CLI MCP, gRPC in the desktop runner and web reflection) come first.

---

## What we're probably not doing

**Hosted accounts and shared cloud workspaces** — the whole point of Restura is that your data stays on your machine, so we are not building Restura accounts, a hosted team workspace, or a service that stores your collections for you. What *has shipped* instead is opt-in, bring-your-own-storage sync and sharing ([ADR 0047](adr/0047-collection-sync-and-sharing.md), see *Collection sync and sharing* above): sync a collection through a folder your OS already syncs, a git remote, or an S3-compatible bucket you own, and share it with an end-to-end-encrypted link whose key never reaches a server. It is off by default, inline secrets are always stripped, and environments stay local.

**Plugin marketplace** — a plugin system is interesting but a marketplace is a product in itself. Not something we're taking on.

**SSO and enterprise auth** — Restura doesn't have accounts, so SSO doesn't have anywhere to attach to. If this is something you need, the self-hosted Docker path with your own reverse proxy and auth layer in front is the right model.

---

## Longer term, no timeline

These are things that would be good to have but aren't being actively planned.

- JetBrains extension for in-editor request execution (the VS Code extension has shipped — see above)
- Natural-language to request builder (describe what you want, get a request)
- Scheduled test runs
- Audit logging for the self-hosted deployment
- Container sandboxes for evaluated agents — an opt-in Docker/Podman provider ([#1055](https://github.com/dipjyotimetia/restura/issues/1055)); the QuickJS script sandbox has shipped
- Self-hosted scale-out: Helm chart, shared rate-limit store, upstream mTLS

### Exploring — ideas from the 2026-10-12 protocol gap review

Illustrative, not committed. Each has a feature issue with a design sketch.

- Unified streaming timeline across WebSocket, Socket.IO, SSE, Kafka, and MQTT ([#971](https://github.com/dipjyotimetia/restura/issues/971))
- Stream assertions in the app, reusing the CLI's stream-event script context (`pm.response.messages` for SSE and WebSocket test scripts) ([#936](https://github.com/dipjyotimetia/restura/issues/936))
- Saved WebSocket / Socket.IO / MQTT message templates with variables ([#974](https://github.com/dipjyotimetia/restura/issues/974))
- GraphQL operation picker with automatic transport routing ([#903](https://github.com/dipjyotimetia/restura/issues/903))
- Click-through GraphQL errors to query and response locations ([#907](https://github.com/dipjyotimetia/restura/issues/907))
- MQTT 5 request/response mode with round-trip latency ([#978](https://github.com/dipjyotimetia/restura/issues/978))
- Read-only Kafka topic browser without a consumer group ([#980](https://github.com/dipjyotimetia/restura/issues/980))
- Schema Registry subject picker ([#982](https://github.com/dipjyotimetia/restura/issues/982))
- MCP server tests in collections and CI ([#901](https://github.com/dipjyotimetia/restura/issues/901))
- Import `mcp.json` from Claude Desktop, Cursor, and VS Code ([#906](https://github.com/dipjyotimetia/restura/issues/906))
- MCP conformance report across protocol versions ([#911](https://github.com/dipjyotimetia/restura/issues/911))
- One-click "try it" from the docs against the echo server ([#1013](https://github.com/dipjyotimetia/restura/issues/1013))
- Docs capability summary and port tables generated from source ([#1014](https://github.com/dipjyotimetia/restura/issues/1014))
- Docs link and claim checks in CI ([#1015](https://github.com/dipjyotimetia/restura/issues/1015))

### Exploring — ideas from the 2026-10-12 AI Lab review

- Regression datasets from recorded traffic, re-run when the model or prompt changes ([#1051](https://github.com/dipjyotimetia/restura/issues/1051))
- MCP server checks for tool-annotation honesty and agent task completion ([#1052](https://github.com/dipjyotimetia/restura/issues/1052))
- Model drift watch: scheduled evals with regression alerts ([#1053](https://github.com/dipjyotimetia/restura/issues/1053))
- API explorer agent that saves failures as requests and eval cases ([#1054](https://github.com/dipjyotimetia/restura/issues/1054))
- Risk-scored agent tool approvals using a decision model ([#1056](https://github.com/dipjyotimetia/restura/issues/1056))

---

## How to influence this

Open an issue or add a 👍 to an existing one. The things that get built fastest are the ones where it's clear someone actually needs them — a concrete use case is worth more than a vote count.

[Feature request template](https://github.com/dipjyotimetia/restura/issues/new?template=feature_request.yml) · [CONTRIBUTING.md](../CONTRIBUTING.md)

---

_Last reviewed: December 2026_

Explore the public [roadmap](https://docs.restura.dev/roadmap/) and [delivery plan](https://docs.restura.dev/overview/delivery-plan/). Its curated dataset lives in `docs-site/src/data/product-tree.ts`; keep public status changes aligned with this roadmap and current capabilities.
