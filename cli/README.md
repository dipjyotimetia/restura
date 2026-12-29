# restura-cli

Run Restura API collections in CI — assert with scripts, get JUnit / HTML / JSON reports.

![Live dashboard — restura run](./assets/dashboard.png)

## Install

```bash
npm install -g restura-cli
# or, no install:
npx restura-cli run ./my-collection
```

Requires Node.js 24+.

## Quick start

Save the collection to disk from the Restura desktop app (collection menu → **Save to Files**, which writes the OpenCollection directory layout), or export a single OpenCollection `.yml` from the collection menu → **Export → OpenCollection (YAML)** (web or desktop), then:

```bash
restura run ./my-collection --reporter junit --reporter-output junit=results.xml
```

Exit code is `0` when every request passed, `1` if any failed, `2` on internal errors (missing collection, bad flags).

## OWS workflows

Run a portable Open Workflow Specification artifact from an OpenCollection workspace:

```bash
restura workflow run ./my-workspace billing --env ./ci.env
```

| Flag                | Default | Description                                                    |
| ------------------- | ------- | -------------------------------------------------------------- |
| `--env <file>`      |         | JSON or YAML env file: a flat `{ "key": "value" }` object (strings; numbers and booleans are read as their string form, numbers in YAML exactly as written (so `zip: 01234` stays `01234`); `null`, objects and arrays are skipped) or a Postman environment export. Hoppscotch environment exports are not read; import those in the app. |
| `--timeout <ms>`    | `30000` | Workflow timeout cap.                                          |
| `--allow-localhost` | `false` | Permit `localhost` / `127.0.0.1` targets (SSRF guard).         |
| `--allow-private-ips` | `false` | Permit private-network targets (RFC 1918 / CGNAT / link-local); cloud metadata stays blocked. |
| `--allow-mutations` | `false` | Permit saved GraphQL mutation calls.                           |

Ctrl-C / SIGTERM stops the workflow cooperatively (status `stopped`, exit `1`).

The workspace must contain `opencollection.yml` and `workflows/billing/` with
`workflow.ows.json`, `bindings.restura.json`, and `layout.restura.json`. The
CLI accepts only the safe OWS profile: sequential `do`, `set`, `wait`, timeout
/ cancellation, and binding-only HTTP calls to saved requests. Inline endpoints,
credentials, non-HTTP calls, and controls without a bounded runtime are rejected
before any network request is made.

Variables follow the app's workflow runner: the workflow starts from the
`--env` values with the collection's enabled variables over them (collection
wins, as in `restura run`), so `if:` conditions and `set` tasks see collection
values. Each saved-request call then layers the request's folder variables
(outer → inner) over that, and values earlier workflow steps produced or
changed win over both.

## Arazzo workflows

Run an [Arazzo](https://spec.openapis.org/arazzo/latest.html) 1.0 / 1.1 file, including Kafka and MQTT send / receive and SSE receive steps from AsyncAPI 3 sources:

```bash
restura workflow run order.arazzo.yaml orderToShipment --input inputs.json --allow-localhost
restura workflow run order.arazzo.yaml \
  --server shopEvents.kafka=kafkas://kafka.internal:9095 --allow-private-ips \
  --broker-auth shopEvents.kafka=scram-sha-512:svc:KAFKA_PASS \
  --broker-tls shopEvents.kafka=ca=./certs/ca.pem
```

| Flag | Description |
| --- | --- |
| `--input <file>` | Workflow inputs (JSON or YAML object). |
| `--server <name=url>` | Base or broker URL for a source, or one server of it (`shopEvents.kafka=kafka://localhost:9092`). Repeatable. |
| `--source <name=location>` | Replace a source description's file or URL (may point outside the document's folder). Repeatable. |
| `--broker-auth <name=login>` | Broker login for a source or `source.server`. Kafka: `plain:<user>:<ENV>`, `scram-sha-256:<user>:<ENV>`, `scram-sha-512:<user>:<ENV>`, `oauthbearer:<TOKEN_ENV>` (static token) or `aws-msk-iam:<region>[:<profile>]` (AWS SDK default credential chain, or the named profile; `kafkas:` MSK endpoints in that region only). MQTT: `basic:<user>:<ENV>`. Passwords and tokens are read from the named environment variable when the broker is dialled. Repeatable. |
| `--broker-tls <name=files>` | TLS files for a `kafkas:` / `mqtts:` source or `source.server`: `ca=<file>,cert=<file>,key=<file>,passphrase-env=<ENV>`, any subset, `cert` with `key`. `ca` replaces the default trust store for that broker (use it for a self-signed broker). Paths can't contain commas; files are read at dial time, up to 256 KiB each. Works with or without `--broker-auth`. Repeatable. |
| `--broker-proxy <url>` | `http://` proxy for the Kafka and MQTT steps. `HTTP(S)_PROXY` does not apply to brokers, because HTTP proxies seldom allow their ports; `NO_PROXY` hosts still connect directly. |
| `-r, --reporter <names>` | `tui`, `live`, `json`, `junit`, `html` (comma-separated). |
| `-o, --output <path>` / `--reporter-output <name=path>` | Report paths. |
| `--outputs <file>` | Write the workflow outputs as JSON. |
| `--timeout`, `--allow-localhost`, `--allow-private-ips` | As for OWS workflows; the broker guard uses the same allow flags. |

The workflow id is optional when the file has one workflow. Exit `0` on success, `1` when a step fails, `2` when the document has blocking validation issues (printed) or a flag is wrong. Kafka receives use a fresh consumer group that never commits, and every Kafka connection (advertised brokers included) passes the broker guard. Source files the document names must be inside its folder. `{{…}}` in step values is sent as written.

## Interactive mode

Run `restura` (or `restura run`) with **no collection** in a terminal to launch a guided wizard — pick the collection, reporters, output paths, an optional env file, and whether to allow localhost, then it runs:

```bash
restura            # bare → wizard
restura run        # also → wizard when no <collection> is given
```

![Interactive wizard](./assets/wizard.png)

The wizard is **terminal-only**: piped output and CI never prompt. Only the TTY decides; `NO_COLOR` turns colour off but keeps the wizard. There, a missing collection is an error (exit 2) and bare `restura` prints help — so existing scripts and pipelines are unaffected. Cancelling (Ctrl-C / Esc) exits `130`.

By default, an interactive run shows a live dashboard (the `tui` reporter); piped/CI runs fall back to plain line output (the `live` reporter). See [Reporters](#reporters).

## Supported collection formats

The loader auto-detects these layouts:

| Layout                                   | Detected when…                                                                                          |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **OpenCollection directory** (preferred) | the target directory contains `opencollection.yml` (or `.yaml`)                                         |
| **OpenCollection bundled file**          | the target path ends in `.yaml`/`.yml` (and is not a Postman v3 document)                               |
| **Legacy file-collection** (deprecated)  | the target directory contains `_collection.yaml`                                                        |
| **Postman v2.0 / v2.1**                  | a `.json` file whose `info.schema` is a Postman schema URL, or that has `info._postman_id`             |
| **Postman v3 single file**               | a `.json` / `.yaml` / `.yml` file whose root has `$kind: "collection"`                                  |
| **Postman v3 folder**                    | a directory (without the markers above) containing `*.request.yaml` or `.resources/definition.yaml`    |
| **Postman v3 archive**                   | a `.zip` file                                                                                           |
| **Encrypted share link** | the argument is a Restura share link: `https://<host>/#/s/<id>?k=<key>`, or `https://<host>/s/<id>#k=<key>`; with the key in `RESTURA_SHARE_KEY` the link can omit `k=` (see [Remote sources](#remote-sources-share-links-and-s3-buckets)) |
| **S3 bucket collection** | the argument starts with `s3://`: `s3://<bucket>/[prefix/]<collectionId>`, a collection synced with the app's bucket sync (read-only pull) |

The legacy format prints a stderr deprecation warning the first time it's loaded.

In an OpenCollection directory every request file and `_folder.yaml` must be readable. If one has Git conflict markers, a YAML mistake or a missing field, the run fails before it sends anything, and the error names each file, the line and the reason. The desktop app opens such a folder and lists the file; the CLI does not, because a pipeline must not pass without its requests. YAML files that are not requests are ignored.

### Postman collections

Postman input is parsed by the **same shared importer the Restura app uses** (`shared/collections/postman/`, [ADR 0034](../docs/adr/0034-postman-shared-parser-and-sidecar.md)), so a collection runs in CI the way it imports in the app. `pm.*` scripts are migrated to `rs.*` as on import.

- **Caps.** Untrusted input is bounded before it is read: at most 5,000 files, 10 MiB per file, 50 MiB in total and 50 MiB for a `.zip` (checked from the file size before reading, then inflated as a stream with a running byte count). A single `.json` / `.yaml` file may be up to 50 MiB.
- **Folders.** The CLI walks a v3 folder with `lstat` and **never follows symlinks**: a symlinked file or directory is skipped and listed in the import report. Each file is re-opened with `O_NOFOLLOW` and must still be the same regular file (device and inode) that the walk saw. A file swapped for a symlink, a FIFO or another file in between is refused. Only YAML / JSON files are read; other files under `.resources/` (external scripts, binaries) are listed as unread.
- **Import report.** Everything the importer dropped or approximated (unsupported auth, unsendable methods, saved responses, secret variables, MCP stdio items, item kinds with no Restura equivalent, …) is printed to **stderr**, grouped by kind with a count and the affected item names. The `json` reporter includes it as `importReport` (`{ sourceVersion, warnings[], skippedSymlinks? }`). Entries carry only names and fixed notes, never credentials.
- **`--strict-import`** refuses the run (exit `2`, nothing is sent) when the import report has any entry. It counts exactly the import report's entries plus skipped symlinks. The CLI's own platform skips (Kafka / MQTT / Socket.IO presets, the `[restura] skipping …` notices below) are not import loss and do not trip it.
- **Inherited auth.** When a folder (or the collection) uses a Postman auth type Restura cannot sign, the importer gives the requests that inherit from it an explicit "no auth" and a report entry each. They never inherit a credential from further up (for example the collection's bearer token).

What the CLI does with constructs it cannot run — it never runs them silently:

| Construct                                                                                     | CLI behaviour                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unsupported Postman auth (hawk, edgegrid, jwt, akamai, asap, …), on the request or inherited | **Not sent.** The request is reported as errored with `not sent: Postman auth type "…" is not supported…` and counted as "not sent" in the summary; it is never sent unauthenticated or with a credential from further up. A collection the app saved to files keeps this (`auth: { type: none, unsupported: hawk }`). |
| Explicit Postman `noauth` below a configured ancestor auth | Sent with no credential, as Postman does. The same holds for `auth: { type: none }` in an OpenCollection file or folder. It is not an import-report entry. |
| MCP stdio items | **Never launched.** An imported stdio item becomes an empty placeholder folder named `<name> (MCP stdio, disabled)` with no request inside. The loader skips it with a stderr notice (`imported as an empty placeholder`), and it counts as an `mcp-stdio` import-report entry, so `--strict-import` exits 2. |
| Requests that are not sent (above)                                                            | Refused in the executor layer too, so `restura run`, OWS workflows and agent tools all refuse them. Their variables never abort a run in the secret-variable pre-check.                                                       |
| Kafka / MQTT items                                                                            | Skipped with a `[restura] skipping … preset` notice on stderr and a `skippedItems` report entry, as for OpenCollection presets. This is a platform skip (the CLI has no broker transport), not import loss: it is stderr-only and is **not** an import-report entry. |
| WebSocket / Socket.IO items                                                                   | Imported as native WebSocket / Socket.IO presets. WebSocket items run (see Supported protocols); Socket.IO items are skipped with a `[restura] skipping Socket.IO preset "…"` notice on stderr and a `skippedItems` report entry. A platform skip, not an import-report entry. |
| LLM and data items                                                                            | Imported as empty placeholders and skipped with a `[restura] skipping "…"` notice on stderr. Each is also an `unsupported-item-kind` import-report entry, so `--strict-import` and the `json` reporter see them. |
| v3 secret (vault) and v2.1 `type: "secret"` variables                                                                   | Imported without a value as secret variables, each adding an import-report entry (so `--strict-import` exits 2). A request that is about to be sent while one it references still has no value is reported not sent and fails; the rest of the run carries on. The value can come from `--env`, `--env-var`, a `--data` row or a script. An empty value counts as missing (for example `token: ${CI_TOKEN}` with `CI_TOKEN` unset), so it is never sent as `Bearer ` or an empty field.                                                                   |

### .http files

`restura run api.http` runs a `.http` or `.rest` file from the VS Code REST Client, a JetBrains IDE or Visual Studio as it is. Nothing is written to it.

```bash
restura run api.http --env http-client.env.json --env-name dev --allow-localhost
```

The rule is: send what the author's editor would send, or don't send and say why. Something that would change the request stops that request, which is then reported as not sent. Something that only matters afterwards, such as a response handler, is a `note:` on stderr with its line. **All requests in the file run**, `DELETE` included, like in a collection.

| In the file | What the CLI does |
|---|---|
| `###`, `# @name`, `#` and `//` comments, `HTTP/1.1`, a query over several lines, a path with a `Host` header | Supported |
| `@name = value`, also from other variables or an earlier response, in any order; `{{%name}}` for the percent-encoded value | Supported. A cycle stops the requests that use it |
| Text, form, multipart and GraphQL bodies (`X-REQUEST-TYPE: GraphQL`, or `GRAPHQL` as the method) | Supported. A body without a `Content-Type` header is sent as `text/plain` |
| `< ./file` (sent as it is), `<@ ./file` (variables replaced), `<@latin1 ./file` | Supported, see below |
| `{{$guid}}`, `{{$uuid}}`, `{{$random.uuid}}`, `{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$randomInt min max}}`, `{{$random.integer(a, b)}}`, `{{$datetime iso8601}}`, `{{$datetime rfc1123}}` | Supported; the upper bound is exclusive |
| `{{$processEnv X}}`, `{{$env.X}}`, `{{$dotenv X}}` | Only with `--allow-env X` |
| `{{login.response.body.$.token}}`, `{{login.response.headers.X-Id}}` | Supported. `$`, `.name`, `['name']`, `[0]`, and `*` for the whole body |
| `Authorization: Basic user password` and `Digest user password` | Supported |
| `# @no-auto-encoding` | Supported |
| `Authorization: Basic {{x}}` or `Digest {{x}}` where `x` is `user:password`, `Basic key:` in one word, `Authorization: AWS …` or `Cognito …` | That request is not sent. Write `Basic {{user}} {{password}}` |
| Variables in the `filename` or type of an upload | That request is not sent |
| `# @no-redirect` | Supported. A 3xx answer then counts as a pass |
| `# @no-cookie-jar` | Nothing to do: the CLI keeps no cookies. A note says so when a later request would have sent one |
| `< {% %}` and `> {% %}` that use `rs.` or `pm.`, and not another tool's `client.`, `request.` or `response.` | Run as pre-request and test script |
| Any other `> {% %}`, `> ./handler.js`, `>> file`, `# @note`, `# @timeout` and similar, `import`, `run` | Note |
| `< {% %}` with anything else, `< ./script.js`, `# @prompt`, `# @disabled`, other `{{$…}}`, a path with no `Host`, `TRACE`, `CONNECT`, and other protocols (`GRPC`, `WEBSOCKET`, `MQTT`, `SSE`, …) | That request is not sent |

**Values from an earlier response.** `{{login.response.body.$.token}}` reads the last response to the nearest request above named `login`, in the same iteration. With `--line` or `--include`, the requests that the chosen ones read from run first. If the value is missing, the request is not sent: `not sent: login returned no value for $.token (status 401)`.

**A variable with no value** goes out as written, with a note. It stops the request when it is in the host, or when the file has an `import` or `run` that it could come from. `{{…}}` inside a value is not replaced, also with a note.

**Variables**, weakest first: `--globals`, `@variables` in the file, `--env`, `--env-var`, data row, scripts. The environment you choose beats the file, as in JetBrains IDEs; the REST Client and Visual Studio do the opposite. A note names each `@variable` this replaces.

**Environments.** `http-client.env.json` must hold named environments, with `$shared` under each of them. Choose one with `--env-name`; without it, or with a name that is not there, the run exits `2` and lists the names. `http-client.private.env.json` and `http-client.env.json.user` next to it go on top, and their values are hidden (see below). These files come with a repository, so `${NAME}` in them is not replaced, and a private file that is a link to somewhere outside the project is refused.

**Files in a body** are looked up next to the `.http` file and in the working directory; if both have one and they differ, the request is not sent. They must be inside the working directory, links followed, and at most 20 MB. If the `.http` file is in a Git repository below the working directory, that repository is the limit, and if it is outside the working directory, or that is your home folder, its own folder is. A path can't hold a variable. Files that usually hold credentials are never sent: `.env*`, `*.env`, private environment files, `.npmrc`, `.netrc`, `.git-credentials`, `*.pem`, `*.key`, `id_rsa` and the like, anything in `.git`, `.ssh`, `.aws`, `.kube` and similar folders, and, for a file directly in your home folder, anything hidden there.

**`--allow-env`.** A `.http` file could otherwise read any secret of a CI job and send it anywhere. The message for a refused name shows the flag to add.

**Hidden values.** Values from a private environment file or read with `--allow-env` are replaced by `[redacted]` in every report and message, also where they are URL- or Base64-encoded. Values of fewer than 4 characters are not, and a script that changes a value before it logs it can still show it.

The JSON report lists what is not followed in `httpFileReport.entries`, and gives each result the `line` of its request. `--strict-import` exits `2` before anything is sent if the file or the requests to run have any entry. It can't tell before the run what depends on an earlier response, on a script that runs before the request, or on a later data row. A file over 1 MB is not read.

## Supported protocols

- **HTTP / REST** — full support
- **GraphQL** — runs as HTTP with body type `graphql`, shaped exactly as the app does (shared `shared/graphql/wire.ts`): the GraphQL-over-HTTP `Accept` header unless the request sets one; POST sends the JSON envelope, GET sends `query` / `variables` / `operationName` / `extensions` as URL params and refuses mutations and subscriptions before sending
- **gRPC** (unary, server, client and bidi streaming) — honours the request's wire protocol: auto / Connect uses the Connect protocol (JSON-encoded, no proto compilation needed); gRPC-Web (`grpc-web` binary or `grpc-web-text`) encodes protobuf with the request's saved schema snapshot (reflection descriptors or uploaded `.proto`) and fails with `FAILED_PRECONDITION` when there is none; native gRPC (HTTP/2) is not available in the CLI and fails with `UNIMPLEMENTED` instead of silently using Connect. Server-streaming methods run on both: the request message is sent once and every message is collected until the trailers, within the request's timeout or `--timeout` (a stream that has not ended by then fails `DEADLINE_EXCEEDED`). The most recent 1,000 messages (up to 10 MB of JSON) are kept, as in the app; the response body is them as a JSON array and test scripts read them as `rs.response.messages` (`all()`, `count()`, `idx(i)`), with the trailers as `rs.response.trailers`. Dropped messages are counted in the reports. Client and bidi streaming run over Connect, half-duplex as in the app's collection runner: the request message is sent (a top-level JSON array sends one message per element), the client side is closed, then the replies are collected as for a server stream (a client stream's one reply is the response body). They go over HTTP/2 (h2 negotiated over TLS, h2c on `http://`), which Connect servers require for bidi, and through a proxy they run inside a CONNECT tunnel. gRPC-Web has no client streaming, so a gRPC-Web request fails with `UNIMPLEMENTED`. A gRPC error's `google.rpc.Status` details are shown in every reporter (type and decoded fields, a few per request) and read by scripts as `pm.response.statusDetails`. Auth types gRPC can't apply (OAuth 1.0, Digest, NTLM) fail with `FAILED_PRECONDITION` before any I/O, as in the app; WSSE is sent as a fresh `x-wsse` metadata token per call, and AWS SigV4 is signed per call (and per reflection request) over the method path with `x-amz-content-sha256: UNSIGNED-PAYLOAD`, as the desktop app signs it. Metadata over 16 KiB fails with `INVALID_ARGUMENT`
- **SSE** — captures events for `--sse-duration` ms, or until `--sse-events N`. The request goes through the same shared HTTP pipeline as the app: the request-header policy applies and redirects are followed (credential headers are stripped on a cross-origin hop). A non-2xx SSE answer, like a non-OK gRPC status, fails an item without assertions; with assertions the assertions decide, so a negative test can pass. A transport failure, a refusal or no answer always fails. Test scripts see the captured events: `pm.response.messages` lists each event's data in order (parsed when it is JSON, otherwise the string), and the response body is those payloads joined by newlines
- **MCP** — runs the saved operation (`defaultMethod` + `defaultParams`, e.g. `tools/call` with `{"name":"…","arguments":{…}}`; `{{var}}`s resolved) over a real MCP session: the CLI connects and initializes **once per server per run** (same URL + transport + headers), reuses that session for every MCP item, and closes it when the run ends. Both `streamable-http` and legacy `http-sse` are supported; `--timeout` bounds the whole connect, including a legacy SSE server that opens its stream and never announces the message endpoint. The response body handed to test scripts is the JSON-RPC reply without the id. On success it is `{ "jsonrpc": "2.0", "result": … }`, so `rs.response.json().result.isError` asserts a tool failure. On a JSON-RPC error it is `{ "jsonrpc": "2.0", "error": { code, message, data? } }`. Without assertions, a tool `isError: true` result or a JSON-RPC error fails the item with the reason. With assertions, the assertions decide, so negative tests can pass. Connection, HTTP and timeout failures always fail the item. Redirects are refused. An MCP item with no method fails with an actionable error, and there is no implicit `ping`. The `echo-local` generated collection includes runnable MCP examples with test scripts
- **WebSocket** — runs the saved connection: `{{vars}}` resolve in the URL, handshake headers, subprotocols and the opening message (text, JSON or hex), the SSRF guard (string check plus DNS-pinned dial) applies as for SSE, and the CLI holds the socket open for `--ws-duration` ms (default 5000) or until `--ws-messages N` frames arrive. Frames are captured as `streamEvents` (`open` / `message` / `close`); collection-level test scripts run against the `101` upgrade status, and `pm.response.messages` lists the received frames (parsed when JSON; binary frames base64), with the body holding them joined by newlines. A server that refuses the upgrade (any non-`101` answer, e.g. `401`) is an answer like an HTTP status: its status and headers reach the test script, and assertions on it decide the item. Only the item's own handshake headers are sent: collection / folder auth is not applied, and saved message templates, heartbeat, auto-reconnect and `frameAssertion` are not used. A saved `perMessageDeflate: false` turns the compression offer off, as on desktop. `--insecure`, `--ca` and `--client-cert` / `--client-key` apply to the handshake. Through `--proxy` or `HTTP(S)_PROXY` the handshake runs inside a CONNECT tunnel.
- **Kafka / MQTT connection presets** — skipped with a `[restura] skipping … preset` notice on stderr and a `skippedItems` report entry. Presets (`x-restura-kafka` / `x-restura-mqtt`) open in the desktop app; the CLI has no broker transport.
- **Socket.IO collection items** — skipped with a `[restura] skipping Socket.IO preset "…"` notice on stderr and a `skippedItems` report entry, like Kafka / MQTT. They open in the app. `restura run` lists every skipped item in the report: a `skippedItems` entry (`status: "skipped"` plus a reason) in the `json` reporter, a `<skipped message="…"/>` testcase in `junit`, a row in `html`, and the stderr notice. Skipped items never count as requests, so a run of only skipped items still exits `1`; `--fail-on-skip` exits `1` when anything was skipped.

Header-based auth (Bearer, Basic, API-key, OAuth2) is applied to HTTP/GraphQL, gRPC (as metadata), SSE, and MCP requests, by the same rule as the app: Basic with an empty username and a password sends `Basic base64(":password")` (a working `:token` shape), and with neither sends no header. gRPC here shares that HTTP credential rule, not the app's stricter gRPC one: the app lowercases metadata names and requires both a username and a password for Basic, the CLI does neither. A secret the CLI can't read refuses the item (never retried) instead of letting it go out unauthenticated: a desktop secret handle, an unrecognised secret value, or an external secret reference with no resolver for it (HTTP, MCP, SSE and gRPC resolve those through an explicit external-secret profile). MCP follows the app's MCP auth policy: credentials are header-only, so an API key set to query params or a request's own wire-signed auth fails the item before any I/O, an inherited wire-signed scheme is skipped, and `{{var}}`s in the MCP credential resolve against the run's variables. For OAuth2, a pre-supplied access token is used as-is; if the auth instead carries a token endpoint + client id (and no token), the CLI fetches one via the **client_credentials** grant — the only non-interactive grant suited to CI — caching it per token-url/client/scope/secret for the run only. The token request goes through the same transport as the run: `--ca`, `--insecure`, `--client-cert`/`--client-key`, `--proxy` and `--timeout` apply to it, and a token endpoint that redirects is refused. Wire-signed schemes (AWS SigV4, OAuth1, WSSE) are signed at the wire on the HTTP path, and Digest is answered on the HTTP path after the server's `401` challenge (one retry, same-origin redirect chains only — the same shared core as the app). NTLM is not applied ([#1069](https://github.com/dipjyotimetia/restura/issues/1069)). Auth configured at the collection or folder level is inherited by descendant requests (nearest-ancestor-wins), and collection/folder-level pre-request and test scripts run against every descendant. `x-www-form-urlencoded` bodies are sent for both inline (`raw`) and structured (OpenCollection field-array) forms. `multipart/form-data` is supported with text fields and file parts (file content must be inline base64 on the part; file parts that reference a path on disk are not read). `protobuf` bodies are not yet supported by the CLI fetcher.

## CLI reference

```
restura run [collection] [options]
```

`[collection]` accepts a directory (any supported layout, including a Postman v3 folder), a bundled `.yaml`/`.yml` file, a Postman `.json` / v3 `.zip` file (see [Postman collections](#postman-collections)), an encrypted share link, or `s3://<bucket>/[prefix/]<collectionId>` (see [Remote sources](#remote-sources-share-links-and-s3-buckets)). Omit it in a terminal to choose one via the [interactive wizard](#interactive-mode); in CI it is required.

| Flag                        | Default       | Description                                                                                                                       |
| --------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `-e, --env <file>`          |               | JSON or YAML env file: a flat `{ "key": "value" }` object (strings; numbers and booleans are read as their string form, numbers in YAML exactly as written (so `zip: 01234` stays `01234`); `null`, objects and arrays are skipped) or a Postman environment export (`*.postman_environment.json`; disabled rows skipped), or [`http-client.env.json`](#http-files) with `--env-name`. Except in `http-client.env.json`, `${VAR}` placeholders are expanded from `process.env`; an unset one expands to an empty string with a `[restura] WARNING: ${VAR} is not set…` line on stderr (once per name; the exit code is unchanged). A secret or private variable left empty this way counts as missing: a request that uses it is refused, not sent. Only what the request sends counts: disabled rows, descriptions, scripts and inactive auth settings are not checked. Hoppscotch environment exports are not read; import those in the app. |
| `--env-name <name>` | | The environment to use, from an OpenCollection collection (after the one it `extends`), from an `http-client.env.json` given with `--env`, or from both. In a run with this flag, a first environment with another name than `default` counts as an environment and not as the collection's variables. An unknown name exits `2` and lists the names. |
| `-g, --globals <file>`      |               | Postman globals export (or a flat key/value file). Lowest precedence: below `--env`.                                              |
| `--env-var <kv...>`         |               | Set variables, Newman style: `--env-var token=abc base=https://x`. Wins over `--env` and collection / folder variables.           |
| `-n, --iteration-count <n>` |               | Number of iterations. Without `--data`, runs the collection `n` times; with `--data`, the last row repeats past the end.          |
| `--delay-request <ms>`      |               | Pause between requests.                                                                                                           |
| `--reporter <list>`         | _auto_        | Comma-separated: `tui`, `live`, `json`, `junit`, `html`, `stats`. Defaults to `tui` in a terminal, `live` otherwise (piped / CI). |
| `--output <file>`           |               | Shorthand for a single file reporter. Two file reporters (`json`, `junit`, `html`) resolving to the same path is an error (exit `2`); use `--reporter-output` to give each its own. `--output` with no file reporter selected is an error (exit `2`). Missing parent directories are created. |
| `--reporter-output <kv...>` |               | Per-reporter output: `--reporter-output junit=results.xml html=report.html`. A name that is not in `--reporter` is an error (exit `2`). |
| `--bail`                    | `false`       | Stop on first failure (a blocked request or unknown `setNextRequest` name counts).                                                                                                            |
| `--timeout <ms>`            | `30000`       | Per-request timeout.                                                                                                              |
| `--allow-localhost`         | `false`       | Permit requests to `localhost` / `127.0.0.1`. Off by default (SSRF guard). The guard also checks every address a host name resolves to when the CLI dials it directly (no proxy): a name resolving to cloud metadata (`169.254.169.254`, e.g. `169.254.169.254.nip.io`) or a private range is refused, and one resolving to loopback only with this flag. Through `--proxy` / `HTTP(S)_PROXY` the proxy resolves the target. |
| `--allow-private-ips`       | `false`       | Permit private-network targets (RFC 1918, CGNAT `100.64/10`, link-local) such as docker-compose or CI service host names that resolve to `10.x` / `172.16-31.x` / `192.168.x`. Applies to HTTP, GraphQL, SSE, MCP and OAuth2 token fetches, both to URL checks and to the addresses a host name resolves to. Loopback still needs `--allow-localhost`; cloud-metadata endpoints (`169.254.169.254`, ECS, Alibaba, ...) stay blocked either way. |
| `--folder <path>`           |               | Only run requests under this folder path (slash-joined).                                                                          |
| `--include <pattern...>`    |               | Substring or glob (e.g. `users/*`). Repeatable.                                                                                   |
| `--exclude <pattern...>`    |               | Same syntax as `--include`. Applied after.                                                                                        |
| `--line <n>` | | `.http` files: run the request at this line. Repeatable, and added to what `--include` chooses. |
| `--allow-env <names>` | | `.http` files: comma-separated names the file may read from the machine or from `.env`. Repeatable. |
| `--data <file>`             |               | CSV (with header row; the delimiter — `,` `;` tab or `\|` — is detected from the header line and values keep their whitespace, as in the app) or JSON array (a `.json` file is JSON, `.csv` is CSV, any other extension is sniffed: a leading `[` means JSON). Runs the collection once per row; row keys are exposed as vars. A file with no rows (`[]`, header-only CSV) or a ragged CSV row is an error (exit `2`).                              |
| `--max-iterations <n>`      |               | Cap iterations when a `--data` file is large.                                                                                     |
| `--retry <n>`               | `0`           | Retry attempts per failing request. Whole number. Backoff doubles from 250 ms, capped at 60 s; a `429` / `503` with `Retry-After` (seconds or HTTP-date) waits that long instead, capped at 60 s. |
| `--retry-on <list>`         | `network,5xx` | Comma-separated triggers: `network`, `5xx`, `4xx`, or specific status codes (`429,503`). `network` means the upstream never answered: the connection was refused or reset, DNS failed, or the call timed out before any response (HTTP / GraphQL, gRPC Connect and gRPC-Web, SSE, MCP, and the OAuth2 token request). Any answer is not a network failure, whatever its status: an HTTP `503`, an SSE `404` or a gRPC status the server sent. `5xx` means an HTTP 5xx, or for gRPC only the transient statuses `UNAVAILABLE`, `DEADLINE_EXCEEDED` and `RESOURCE_EXHAUSTED`; other gRPC statuses (`INVALID_ARGUMENT`, `NOT_FOUND`, `PERMISSION_DENIED`, `INTERNAL`, …) are attempted once. A refusal is never retried, whatever the triggers: an unresolvable variable or secret (a desktop secret handle, an external secret reference with no resolver), a blocked or unsupported request, NTLM, a URL or redirect the SSRF guard rejects (reported as `400`), a wire-signing failure (`500` `Auth signing failed`), and the CLI's own response-size cap (HTTP `413`, gRPC `RESOURCE_EXHAUSTED` with `Response too large`). Status-code and `4xx` triggers match HTTP answers only, never a gRPC status, so gRPC is retried only on `network` or `5xx`. A non-idempotent request (an HTTP method other than `GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`, `TRACE`, e.g. `POST` / `PATCH`; every gRPC call; an MCP method other than `initialize`, `ping`, `tools/list`, `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list`, `prompts/get`, `completion/complete`, so `tools/call` included) is resent only when the connection failed before anything was sent (connection refused, DNS failure, unreachable host or network), never after a reset, a timeout or a status trigger. |
| `--sse-duration <ms>`       | `5000`        | How long to keep SSE streams open.                                                                                                |
| `--sse-events <n>`          |               | Stop SSE early after N events.                                                                                                    |
| `--ws-duration <ms>`        | `5000`        | How long to keep WebSocket connections open.                                                                                      |
| `--ws-messages <n>`         |               | Stop a WebSocket early after N messages received; frames that arrive before the server acknowledges the close are not recorded. |
| `--insecure`                | `false`       | Skip TLS certificate verification (self-signed / staging). Insecure — use only when you trust the target.                         |
| `--no-collection-tls-overrides` | | Ignore a collection's own `verifySsl: false`, `caCert`, `cipherSuites` and `minTlsVersion` request settings. Without it, the CLI applies them and prints one stderr warning naming the first request that disables verification or replaces the CA. |
| `--no-contract` | | Do not validate HTTP responses against the OpenAPI spec the collection attaches (`x-restura-contract`, an embedded spec or a file path relative to the collection). On by default when a spec is attached: a violation (status, body schema, required headers) fails the request, adds a failed `Contract: <operationId>` assertion, a `contract` field in the `json` report and a JUnit `<failure>`. Requests the spec does not describe are `skipped`. URL-sourced specs are not fetched (stderr warning); an unreadable or invalid spec exits `2`. Folder-level spec overrides are applied by the app only. |
| `--ca <file>`               |               | PEM CA bundle to trust (private CA) without disabling verification.                                                               |
| `--client-cert <file>`      |               | PEM client certificate for mutual TLS (mTLS).                                                                                     |
| `--client-key <file>`       |               | PEM client private key for mutual TLS.                                                                                            |
| `--cert-passphrase <value>` |               | Passphrase for an encrypted `--client-key`.                                                                                       |
| `--proxy <url>`             |               | HTTP(S) proxy URL. Overrides `HTTP_PROXY`/`HTTPS_PROXY` and composes with the TLS options. |
| `--external-secrets-config <file>` |        | YAML/JSON profiles for resolving external secret references (AWS Secrets Manager, Google Secret Manager, Azure Key Vault). See [External secrets](#external-secrets). |
| `--strict-import`           | `false`       | Postman and [`.http`](#http-files) input: exit `2` without running anything if something in it is dropped or not followed.                     |
| `--s3-endpoint <url>`       |               | `s3://` collections: S3-compatible endpoint (R2, MinIO, B2, Wasabi). See [Remote sources](#remote-sources-share-links-and-s3-buckets). |
| `--s3-region <region>`      | `AWS_REGION` or `us-east-1` | `s3://` collections: bucket region. |
| `--s3-path-style`           | `false`       | `s3://` collections: path-style addressing (MinIO, dotted bucket names). |
| `--s3-require-encryption`   | `false`       | `s3://` collections: refuse a bucket collection that is not encrypted. |
| `--fail-on-skip`            | `false`       | Exit `1` if any item was skipped (Kafka / MQTT / Socket.IO presets, GraphQL subscriptions, placeholders, unknown kinds).                                  |
| `--fail-on-schema-drift [level]` | off      | gRPC: reflect each request's service (once per request per run, with its metadata and auth) and fail the request when the schema drifted from its saved snapshot. `breaking` (default) fails on breaking changes, `any` on every change; the changes are listed in a `Schema drift` assertion and as `schemaDrift` in the JSON report. A server that can't be reflected fails the check with the reason. Only reflected snapshots are compared; an uploaded schema is not checked. |

Other commands: [`restura import`](#restura-import), [`restura agent eval`](#agent-eval), [`restura eval run`](#dataset-eval), [`restura mcp conformance`](#mcp-conformance) and [`restura regression verify <case-file>`](#restura-regression-verify) (offline; checks one saved HTTP regression case and writes a JSON report).

TLS options apply to all HTTPS traffic for the run (HTTP/GraphQL/gRPC/SSE/MCP). They are global flags rather than per-request settings; per-domain client certificates (collection `clientCertificates`) are not yet honored — pass the cert that the run needs via `--client-cert`.

Per-request settings: an HTTP/GraphQL request's own TLS and proxy settings (the desktop app's request **Settings**: `verifySsl: false`, `caCert`, `clientCert` PEM or PFX, `minTlsVersion`, `cipherSuites`, `serverCipherOrder`, and an HTTP(S) `proxy` with its `bypassList` and its sign-in: Basic, NTLM or Kerberos) are applied to that request on a dedicated connection, layered over the run's TLS flags (`verifySsl: true` is the default and does not undo `--insecure`); a request-level proxy replaces `--proxy` for that request. Settings the CLI cannot apply refuse the request instead of sending it differently: a SOCKS proxy, or a client-cert passphrase / proxy password held in the desktop keychain or an external secret store. Without `--proxy`, the `HTTP_PROXY` / `HTTPS_PROXY` env vars apply to it like any other request. A request whose saved client certificate has no private key (only the desktop app stores one; a collection saved on web or self-host never has it, and a PFX certificate saved there keeps only its format) is sent without mTLS, and `restura run` prints one warning before anything is sent, naming the request (`--client-cert` / `--client-key` supply a certificate for the whole run); `restura workflow run` prints the same warning but has no run-level certificate. The CLI agent tools (DNS-pinned transport) refuse requests that carry such settings, including a saved client certificate without its key. Other protocols (gRPC, SSE, WebSocket, MCP) use the run's flags only.

Proxies: the standard `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` environment variables apply to every protocol `restura run` sends (HTTP, GraphQL, SSE, WebSocket, gRPC, MCP), with or without the TLS flags; `--proxy <url>` sets one explicitly and wins over them. `http://` and `https://` proxies work, with Basic credentials in the URL (`http://user:password@proxy:8080`, percent-encoded). For a proxy that wants another sign-in, set `RESTURA_PROXY_AUTH=ntlm` (user name `DOMAIN%5Cuser`) or `RESTURA_PROXY_AUTH=negotiate`. The second is Kerberos: it uses your current ticket, needs no credentials in the URL, and needs the native module (`npm install -g kerberos`). The AWS, Azure and Google secret stores and agent telemetry use the same variables. Loopback targets and `NO_PROXY` matches (names, `*.suffix`, `host:port`, IPv4 ranges such as `10.0.0.0/8`) connect directly. Kafka and MQTT steps of a workflow connect to their brokers directly unless `restura workflow run` gets `--broker-proxy <url>` (an `http://` proxy; `NO_PROXY` still applies), and the agent tools and `restura mcp conformance` refuse to run with a proxy variable set.

Company certificates: `--ca` replaces the trusted authorities for the target and is added to them for an `https://` proxy. To trust the certificates installed on the machine instead, set `NODE_USE_SYSTEM_CA=1`, or add one bundle with `NODE_EXTRA_CA_CERTS=/path/ca.pem`.

HTTP version: a request's desktop-only **HTTP version** setting (`settings.httpVersion`, saved in OpenCollection as `x-restura-http`) is not applied by the CLI — undici negotiates the protocol as usual. When any request in the run sets a non-`auto` value, `restura run` prints one warning to stderr for the whole run rather than per request.

### External secrets

Auth fields can reference a secret held in a cloud secret manager instead of carrying the value. The CLI resolves those references only when you pass `--external-secrets-config` with an explicit profile for each provider; without it, a request that uses one errors instead of being sent unauthenticated. Profiles carry identity metadata only — never credentials — and no default credential chain or custom endpoint is used:

```yaml
profiles:
  - id: prod-aws
    provider: aws-secrets-manager
    region: us-east-1
    auth: { kind: workload-identity, roleArn: arn:aws:iam::123456789012:role/ci, tokenFile: /var/run/secrets/token }
  - id: gcp
    provider: google-secret-manager
    projectId: my-project
    auth: { kind: workload-identity, credentialConfigFile: ./gcp-wif.json }
  - id: vault
    provider: azure-key-vault
    vaultName: my-vault
    auth: { kind: named-profile }
```

AWS also accepts `{ kind: named-profile, profile: <name> }`; Azure workload identity takes `tenantId`, `clientId`, and `tokenFile`. Profile ids must be unique.

The file is validated with the same strict schema as the desktop app: an unknown key at any level (a misspelled `region`, say) is an error rather than being ignored, a file holds 1 to 100 profiles, each profile may carry an optional display `label`, and an Azure `vaultName` must be 3–24 letters, digits or hyphens.

## Scripts and assertions

Pre-request and test scripts run in a sandboxed QuickJS WASM VM (no DOM, no filesystem, no network escape; 64 MB memory cap, 5 s execution timeout). `pm.sendRequest`, `pm.cookies`, and `pm.vault` are not wired in the CLI (no cookie jar or OS keychain in a CI process). Calling them fails the script: `pm.sendRequest`, `pm.vault` and `rs.judge` reject with a clear error, while `pm.cookies.set` raises a `TypeError`. As in the app, a promise a script rejects and never handles (an un-awaited `pm.sendRequest`, a `.then` callback that throws) is a script error: `Unhandled promise rejection: <reason>`. `pm.globals` is the run's `--globals` scope: it starts with that file's values, and its writes are kept for the rest of the run (a later script's `pm.globals.get` sees them) and reach the request a pre-request script precedes, unless a higher-precedence scope defines the same name. Without `--globals`, `pm.globals` starts empty and its writes are not kept for later requests.

```yaml
# request.http.yaml
name: Get user
method: GET
url: '{{API_BASE}}/users/1'
testScript: |
  pm.test("status is 200", () => pm.response.to.have.status(200));
  pm.test("response has name", () => {
    pm.expect(pm.response.json()).to.have.property("name");
  });
```

When a test script runs and defines any `pm.test(...)` assertion, those drive pass/fail. Otherwise pass/fail falls back to the transport outcome (HTTP 2xx, gRPC OK, etc.).

Variables set inside a script (`pm.environment.set('K', 'v')`) propagate to subsequent requests in the same run, including later iterations (a token fetched in iteration 1 is still set in iteration 2). A pre-request `pm.execution.skipRequest()` sends nothing and skips the test script; the request counts as passed and as `skipped` in the summary.

Collection, folder and request scripts of one phase run in order, each in its own block scope, so the same `const` / `let` at two levels is not a redeclaration error (`var` and function declarations are still shared, as before).

## Variables

Layered sources, in order of precedence (later wins), the same order the app's collection runner uses. For `.http` files see [above](#http-files):

1. `--globals` file, then the `--env-name` environment of the collection, then the `--env` file
2. Collection variables (declared in `opencollection.yml` or `_collection.yaml`, or the Postman collection's variables). A `pm.collectionVariables.set` in a script updates this layer for later requests in the run, as in Newman and the app (the file on disk is not changed). A secret collection variable has no value in the file: supply it with `--env`, `--env-var` or a `--data` row, or set it from an earlier script. A request that is about to be sent while it still has no value is reported as not sent and fails; the rest of the run carries on.
3. Folder variables of the folders above the request, outer → inner (inner wins). Secret, private and handle-backed folder variables have no value in the file: like a secret collection variable, a request that is about to be sent while one it uses still has no value is reported as not sent and fails.
4. `--env-var` values
5. Values a script set in an earlier iteration
6. Iteration row (when `--data` is set)
7. Values a script set earlier in this iteration

Substitutions are `{{NAME}}`. A name is any text without braces, trimmed of surrounding whitespace, so `{{my key}}` and `{{ a:b }}` both work. Unknown vars are left in place so the upstream sees them and you notice the gap. A substituted value is not expanded again, except that a value of `{{$randomFirstName}}` still generates, so a value set by a script or a response cannot pull in another variable.

### Dynamic helpers

Postman-compatible `{{$random*}}` / `{{$timestamp}}` helpers are expanded after user var substitution:

| Helper                 | Example                     |
| ---------------------- | --------------------------- |
| `{{$randomUUID}}`      | `f4d2e3...`                 |
| `{{$timestamp}}`       | `1700000000` (unix seconds) |
| `{{$isoTimestamp}}`    | `2026-05-22T13:42:00Z`      |
| `{{$randomEmail}}`     | `alice.42@example.com`      |
| `{{$randomFirstName}}` | `Olivia`                    |
| `{{$randomIP}}`        | `192.0.2.4`                 |

Full list in `shared/variables/dynamic.ts`.

## Data-driven runs

```bash
restura run ./users-api --data ./users.csv --reporter junit --reporter-output junit=junit.xml
```

```csv
# users.csv
username,role
alice,admin
bob,viewer
charlie,editor
```

Each row exposes `username` and `role` as variables, overriding any same-named env or collection variable for that iteration only. JUnit testcase names carry an `[iter N]` suffix so each iteration is distinct in CI dashboards.

## Reporters

- **`tui`** — live, in-place dashboard with a progress bar and a spinner on the in-flight request. The default in an interactive terminal; on completion it collapses to a clean failure list + summary.
- **`live`** — plain one-line-per-request progress. The default when output is piped or in CI (no ANSI cursor control). Force it with `--reporter live` if the dashboard misbehaves. It also prints each script `console.*` line (pre-request, then test) to stderr under its request, as `[test log] …`, with control characters stripped; `pm.test` results are shown as assertions, not repeated as console lines. The `tui` dashboard does not print them.
- **`json`** — the `RunResult` dumped as JSON, with a top-level `schemaVersion` (currently `1`; contract in [`docs/cli/run-result.schema.json`](../docs/cli/run-result.schema.json)). Items the CLI cannot run are listed under `skippedItems` (`{ name, path, type, status: "skipped", reason }`) and are not part of `summary.total`. Path required (`--output` or `--reporter-output json=...`). Each request is reported as `{ relativePath, folderPath, type, request: { name, type, method, url, auth } }` with every auth secret field shown as `[redacted]`; request headers, bodies, scripts and variables are not written. The `url` is written as saved in the collection, query string included and `{{variables}}` unresolved, so a credential typed literally into a URL does reach the artifact. Response bodies are not written. From the response, each `setCookies` entry keeps only its cookie name (`sid=[redacted]`), and credential headers are shown as `[redacted]`: `Set-Cookie`, `Set-Cookie2`, `Authorization`, `Proxy-Authorization`, the app's shared credential-header list and `api-key` / `x-*-key` / `x-*-token` / `x-*-secret` names. For `.http` files it adds `httpFileReport` and the `line` of each request. Script `console.*` output is written per request as `consoleLogs: [{ phase, type, message }]`. Secrets in error and assertion messages and in console lines are redacted by the same token scrubber, but a script that logs a credential in a shape the scrubber does not recognise does put it in the artifact. Still written as received: status, timings, other response headers, and SSE / WebSocket stream events (so a credential an upstream puts in an event or an unrecognised custom header does reach the artifact). The HTML and JUnit reports use the same redacted data.
- **`junit`** — JUnit XML for CI dashboards. One `<testcase>` per request; a request skipped by `pm.execution.skipRequest()` carries `<skipped/>`, and an item the CLI cannot run (a preset or placeholder) carries `<skipped message="reason"/>`; both are counted in the suite's `skipped` attribute.
- **`html`** — self-contained HTML page with embedded data + summary table. The embedded data is redacted like the `json` report.
- **`stats`** — latency percentiles + throughput at the end of the run (requests that were skipped or never sent are not counted).

The default reporter is chosen automatically: `tui` when stdout is a TTY, `live` otherwise. `NO_COLOR` only turns colour off (the dashboard and the wizard still run in a terminal); `FORCE_COLOR` colours piped output without making it interactive. Names and error messages from collections and servers are printed with terminal control sequences stripped. Combine reporters with a comma: `--reporter live,junit --reporter-output junit=results.xml`.

The `live` reporter (also what CI logs get) prints one line per request:

![Line reporter output](./assets/live.png)

## Remote sources: share links and S3 buckets

`restura run` also accepts two remote sources from the app's opt-in collection sync and sharing ([ADR 0047](https://github.com/dipjyotimetia/restura/blob/main/docs/adr/0047-collection-sync-and-sharing.md)). Both are read-only: the CLI downloads to a private temporary file or directory, runs it, and deletes it when the process exits.

**Share links.** `restura run 'https://<host>/#/s/<id>?k=<key>'` downloads the ciphertext, decrypts it locally and runs the collection. Only the share id is requested; the key never leaves the process and is never printed. A key on the command line ends up in shell history and CI logs, so pass the link without `k=` and put the key in `RESTURA_SHARE_KEY` instead, for example from a CI secret:

```bash
RESTURA_SHARE_KEY=$SHARE_KEY restura run 'https://restura.dev/#/s/<id>'
```

By default the download goes only to public `https` hosts, with every redirect re-checked (the same guard as remote import). For a self-hosted share server on loopback add `--allow-localhost` (`http` is allowed there); on a private network add `--allow-private-ips`. With either flag, redirects are not followed.

**S3 buckets.** `restura run s3://<bucket>/[prefix/]<collectionId>` pulls the current revision of a collection the app synced to an S3-compatible bucket, verifies every file against the manifest hash, and runs it. It never writes to the bucket.

- Credentials come from the standard AWS credential chain: `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (and `AWS_SESSION_TOKEN`), `AWS_PROFILE` and the shared config / SSO files, web identity, or container and instance metadata. They are never printed.
- The region is `--s3-region`, else `AWS_REGION`, else `AWS_DEFAULT_REGION`, else `us-east-1`. Without `--s3-endpoint` the endpoint is `https://s3.<region>.amazonaws.com`.
- An encrypted bucket needs its passphrase in `RESTURA_SYNC_PASSPHRASE`. When a passphrase is set, or with `--s3-require-encryption`, a bucket collection that is not encrypted is refused rather than run.
- The endpoint passes the same SSRF guard as requests: a MinIO on loopback needs `--allow-localhost`, one on a private network `--allow-private-ips`.

| Flag | Default | Description |
|---|---|---|
| `--s3-endpoint <url>` | AWS for the region | S3-compatible endpoint (Cloudflare R2, MinIO, Backblaze B2, Wasabi). |
| `--s3-region <region>` | `AWS_REGION` or `us-east-1` | Bucket region used for signing. |
| `--s3-path-style` | `false` | Path-style addressing (MinIO, bucket names with dots). |
| `--s3-require-encryption` | `false` | Refuse a bucket collection that is not encrypted. |

| Environment variable | Used by | Meaning |
|---|---|---|
| `RESTURA_SHARE_KEY` | `run`, `import` | Share key, kept off the command line. Used when the link has no `k=`, and for share files. |
| `RESTURA_SYNC_PASSPHRASE` | `run s3://…` | Passphrase of an encrypted bucket. Setting it also refuses an unencrypted bucket. |
| `AWS_*` | `run s3://…` | The AWS credential chain, and `AWS_REGION` / `AWS_DEFAULT_REGION`. |

A source that cannot be opened (a bad link, a wrong key, no credentials, nothing synced at that prefix) exits `2` before any request is sent.

## `restura import`

```bash
restura import <share-link|share-file> -o <file> [--key <key>] [--force]
```

Opens an encrypted share link, or a `.restura-share.json` share file, and writes the decrypted collection as bundled OpenCollection YAML. A share file needs its key in `--key` or `RESTURA_SHARE_KEY`; prefer the variable in CI. The written collection is what the sender shared: secrets in auth fields and secret variables were blanked before encryption, and environments are not included.

| Flag | Default | Description |
|---|---|---|
| `-o, --output <file>` | _required_ | Where to write the decrypted OpenCollection YAML. |
| `--key <key>` | `RESTURA_SHARE_KEY` | Decryption key for a share file. |
| `--force` | `false` | Overwrite the output file. Without it an existing file is an error. |
| `--allow-localhost` | `false` | Allow a share server on localhost (self-host). |
| `--allow-private-ips` | `false` | Allow a share server on a private network address. |

Exit codes: `0` when the collection was written, `2` on any error (not a share link, no key, a wrong key or a tampered share, an expired or unknown share, a download the SSRF guard refuses, or an existing output file without `--force`). Error messages never contain the key.

## `restura migration inspect`

```bash
restura migration inspect <source> [--format json|markdown] [--exclusions <file>] [--strict]
```

A read-only compatibility report for a local Postman export (v2.0 / v2.1 JSON, a v3 JSON or YAML document, a v3 folder or a v3 `.zip`). It sends no request, runs no script and contacts no share, URL or bucket. `<source>` is a path relative to the working directory, which is the input root: absolute, drive-letter, remote (`scheme://`) and `..` paths outside the root are refused, and so are symlinks, including a symlink inside a v3 folder.

Each request or unsupported item is listed once, with a `status` (`candidate`, `blocked` or `unknown`), a `reason` code and the importer's own reason codes (`diagnostics`, e.g. `unsupported-item-kind`). An item is identified by its declared Postman ID (`postman:<uuid>`, single JSON documents only) or by its pointer into the ordered source tree (`item:/0/2`), never by its name. A diagnostic whose item name several items share is listed under `unattributedDiagnostics` with every candidate, and those items are `unknown`. Reports carry no names, URLs, scripts, values or absolute paths. Nothing is verified in this release: a static candidate is not a pass, and a report with no eligible items says so (`verificationReason: "no-eligible-items"`).

`--exclusions <file>` takes a relative JSON file `{ "exclusions": [{ "id", "explanation", "approver" }] }`. An excluded item stays in the report and in `totals.declared` with its exclusion shown; it no longer blocks. An unknown or repeated ID is an input error. See [`MIGRATION.md`](./MIGRATION.md).

Exit codes: `0` when a report was written (without `--strict`); with `--strict`, `1` when an item that is not excluded is blocked and `2` when nothing blocks but nothing is verified, including an empty collection or one whose every item is excluded; `3`, with or without `--strict`, for input that could not be inspected (a refused path or symlink, a missing, unreadable, corrupt, oversized or non-Postman input, or an invalid exclusions file), with a `{ "verdict": "invalid-input", "error": { "input", "code" } }` report on stdout; `2` for a bad flag or an internal error.

## Exit codes

| Code | Meaning                                                                         |
| ---- | ------------------------------------------------------------------------------- |
| `0`  | Every request passed AND at least one request ran                               |
| `1`  | One or more requests failed or errored (or no requests matched after filtering), `--fail-on-skip` was set and an item was skipped, or the run was interrupted: the first SIGINT / SIGTERM (Ctrl-C) cancels cooperatively — in-flight requests are aborted, no further request or retry starts, and reporters still write the partial result (`interrupted: true` in JSON; the interactive dashboard only restores the terminal and prints the partial summary); a second signal force-quits with `130` |
| `2`  | Internal error: missing collection, bad reporter name, IO failure, a Postman input over the caps, `--strict-import` with a non-empty import report, a share link or `s3://` source that cannot be opened, … |

The full table and the JSON output contract are in [`docs/cli/README.md`](../docs/cli/README.md#exit-codes-and-json-output).

The table is for `restura run`. Other commands document their own codes: [`restura regression verify`](#restura-regression-verify) exits `0` when every assertion passed, `1` when an assertion did not match, and `2` when the case was not verified, including a usage error.

## Troubleshooting

- **`No recognised collection layout`** — your target directory needs one of `opencollection.yml`, `opencollection.yaml`, or `_collection.yaml`, or must be a Postman v3 folder (`*.request.yaml` / `.resources/definition.yaml`). Re-export from the Restura app if unsure.
- **`… is not valid YAML (line N)`** or **`… is not a valid request file`** — the run stops because it would leave out a request. Fix the named file, or move it out of the collection.
- **`not sent: Postman auth type "…" is not supported`** — the Postman request (or a folder above it) uses an auth type Restura cannot sign. Switch it to a supported auth in the app, or `--exclude` it.
- **`Invalid URL`** — the URL after `{{var}}` resolution isn't a valid absolute URL. Check that `--env` is loaded and your var names match.
- **`Localhost URLs are not allowed`** — add `--allow-localhost` for local upstreams. Off by default to prevent SSRF in shared CI.
- **gRPC `UNIMPLEMENTED` / `UNKNOWN` / `UNAVAILABLE` with "sends \"auto\" requests over the Connect protocol only"** — the upstream doesn't speak the Connect protocol (a 404 / 415 reply, or an HTTP/2-only native gRPC server). On auto / Connect the CLI uses Connect-over-HTTP, not gRPC-over-HTTP/2 binary framing; set the request's wire protocol to gRPC-Web for a gRPC-Web endpoint (e.g. Envoy `grpc_web`), or run it from the desktop app.
- **`No AWS credentials found for the bucket`** — `restura run s3://…` found nothing in the AWS credential chain. Set `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (plus `AWS_SESSION_TOKEN` for temporary credentials) or `AWS_PROFILE`, or run where web identity or instance / container metadata supplies them.
- **`This bucket collection is encrypted. Set RESTURA_SYNC_PASSPHRASE.`** — The bucket was synced with encryption on; export the passphrase used in the app.
- **`auth uses a desktop-only secret handle…`** — your auth references a secret handle that only the desktop app can decrypt. The request is errored (not sent unauthenticated); re-export the collection with inline secret values for CI use.

## Agent eval

`restura agent eval <suite-or-bundle.json>` runs an AI Lab Agent Suite (v2/v3) or a Git-native Agent Bundle (v1) headlessly and prints a compact JSON summary:

```bash
OPENAI_API_KEY=... restura agent eval ./checkout.agent-suite.json --output agent-report.json
```

| Flag                        | Default | Description                                                                                              |
| --------------------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `--output <file>`           |         | Write the full JSON trace report.                                                                        |
| `--runtime <file>`          |         | Runtime manifest binding selected saved HTTP requests and MCP servers as tools.                          |
| `--env <file>`              |         | JSON or YAML env file used by saved requests: a flat `{ "key": "value" }` object (strings; numbers and booleans are read as their string form, numbers in YAML exactly as written (so `zip: 01234` stays `01234`); `null`, objects and arrays are skipped) or a Postman environment export. Hoppscotch environment exports are not read. |
| `--timeout <ms>`            | `30000` | Per saved-HTTP-request timeout.                                                                          |
| `--allow-localhost`         | `false` | Permit localhost saved-request targets.                                                                  |
| `--telemetry-config <file>` |         | Metadata-only Langfuse or OTLP export; credentials must be environment references; the collector hostname is resolved once and every address validated (private, link-local, metadata and loopback-via-hostname results are refused with exit 2 before the run), and the exporter connects only to that validated address; through an `HTTPS_PROXY` the proxy resolves the name instead. See [Agent telemetry](https://github.com/dipjyotimetia/restura/blob/main/docs/AGENT_TELEMETRY.md). |

Agents use `providerId: "openai.responses"`, `"anthropic.messages"`, `"azure.openai"`, `"google.generateContent"` or `"aws.bedrock.converse"` with an environment credential such as `{ "source": "env", "name": "OPENAI_API_KEY" }`. The OpenAI adapter is stateless (`store: false`, no `previous_response_id` continuation). Azure OpenAI, Gemini and Bedrock run over the same shared wire routes as the desktop AI Lab. Their endpoints come from the runtime manifest, never the suite: `providerEndpoints["azure.openai"]` (your resource, required), `providerEndpoints["aws.bedrock.converse"]` (a regional `bedrock-runtime` URL, default `us-east-1`) and `providerEndpoints["google.generateContent"]` (optional). All must be https. The Bedrock credential is either a Bedrock API key (`AWS_BEARER_TOKEN_BEDROCK`) or IAM credentials as JSON (`{"accessKeyId":…,"secretAccessKey":…,"sessionToken":…}`), which are signed with SigV4. None of the three has a static price table, so price them under `modelPrices` before you use cost budgets or graders.

The headless runner is deliberately narrower than the desktop AI Lab. Unsupported suite configuration is refused at preflight, before any model call: suite `baseUrl` overrides, desktop secret-handle credentials, judge graders, and unregistered sandbox ids. `{ "kind": "sandbox", "sandboxId": "quickjs" }` gives the agent a `run_code_quickjs` tool. It runs JavaScript in a fresh QuickJS WASM runtime per call with the script caps and no network, filesystem or timers, so it needs no approval. Saved HTTP requests and MCP tools are only exposed when listed in a `--runtime` manifest — HTTP tools are limited to read-only requests without pre-request or test scripts (own or inherited from a folder or collection; scripts do not run for agent tools, so scripted requests are refused with exit 2), and MCP sources must be `readOnly: true` with an explicit tool allowlist and headers that name environment variables instead of holding values. `readOnly: true` is the operator's assertion, not a server guarantee: server annotations are never trusted to grant access, but a listed tool the server marks `destructiveHint: true` or `readOnlyHint: false` is refused with exit 2 (there is no opt-out; remove it from `allowedTools`; tools with no annotations pass on your assertion). These tool-level refusals are raised when a trial first resolves its tools, not at preflight, so they can come after earlier trials have already called the model:

```json
{
  "schemaVersion": 1,
  "sources": [
    { "id": "orders", "kind": "collection", "path": "./collections/orders", "requestIds": ["get-orders"] },
    {
      "id": "docs",
      "kind": "mcp",
      "url": "https://mcp.example.test/mcp",
      "transport": "streamable-http",
      "readOnly": true,
      "headers": [{ "name": "Authorization", "env": "DOCS_MCP_TOKEN" }],
      "allowedTools": ["search_docs"]
    },
    {
      "id": "planner",
      "kind": "a2a",
      "endpoint": "https://agents.example.test",
      "readOnly": true,
      "headers": [{ "name": "Authorization", "env": "PLANNER_TOKEN" }]
    }
  ]
}
```

An `a2a` tool source (`{ "kind": "a2a", "endpoint": "…" }`) calls a remote Agent2Agent agent as a tool, but only when the manifest lists the same `endpoint` with `readOnly: true`. Otherwise the suite exits 2 before any model call. The agent card is read from `/.well-known/agent-card.json` (or `agent.json`), and its RPC URL must stay on the endpoint's origin. Calls use `message/send` and `tasks/get` over the DNS-pinned transport with redirects refused.

Cost budgets (`limits.maxCostUSD`) and `cost` graders need a known price. OpenAI and Anthropic models in Restura's shared price table are costed from the provider's reported usage (cached tokens are billed at the cache rate; if cached tokens appear but no cache rate is known, cost is treated as unknown rather than guessed). A suite that uses a budget or cost grader on an unpriced model is refused with exit 2; price it with per-model overrides (USD per million tokens, keyed by model id) in the runtime manifest:

```json
{
  "schemaVersion": 1,
  "sources": [],
  "modelPrices": {
    "my-finetune": { "inputUSDPerMTok": 2, "outputUSDPerMTok": 8, "cacheReadUSDPerMTok": 0.5 }
  }
}
```

A suite's policy profile (`agents[].policyId` → `policies[]`) is refused with exit 2 unless it is CI-safe: `ciEligible: true` (default `false`) and `autoApprove` containing only `read`. Suites that reference no profile are unaffected; a desktop profile that auto-approves writes must be edited (or dropped) before it can run in CI.

A Bundle may also use deterministic, read-only fixture tools; its baseline gates turn a regressed report into a failing result. Exit codes: `0` when every trial (and every bundle gate) passes, `1` for an evaluated failure, error, or cancellation (SIGINT/SIGTERM cancel cooperatively: MCP sessions are closed and a partial `--output` report is still written; a second signal force-quits), `2` for invalid input, unsupported configuration, or I/O failure. Step, time, tool, token, cost, and output budgets still apply.

> `--output` writes the complete local trace, which can include task inputs and model/tool outputs. Protect and expire that CI artifact according to your data policy.

## Dataset eval

`restura eval run <file.eval.json>` runs an AI Lab dataset eval (prompt × dataset × models × scorers) in CI. Export the file from **AI Lab → Evals → Export for CLI**. It holds the prompt, dataset, scorers and models, but never a key: each endpoint names the environment variable that holds its key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `HF_TOKEN`, `AZURE_OPENAI_API_KEY`, `GEMINI_API_KEY`, `AWS_BEARER_TOKEN_BEDROCK`). Scoring is the desktop's own code, judges included ([ADR 0038](https://github.com/dipjyotimetia/restura/blob/main/docs/adr/0038-cli-judges-and-dataset-evals.md)).

```bash
OPENAI_API_KEY=... ANTHROPIC_API_KEY=... restura eval run ./support.eval.json --junit eval.xml --max-cost 2
```

| Flag                 | Default | Description                                                                         |
| -------------------- | ------- | ----------------------------------------------------------------------------------- |
| `--output <file>`    |         | Write the full JSON report: every cell, output and score.                           |
| `--junit <file>`     |         | Write JUnit XML, one test case per case × model.                                    |
| `--max-cost <usd>`   |         | Stop once model + judge spend reaches this amount. Unpriced models are refused up front, and a call whose cost cannot be computed (no usage reported, or cached tokens with no cache rate) cancels the run with `cost unknown`. While a budget is set, model calls run one at a time whatever `--concurrency` says, so only the call that crosses the budget can be spent past it. |
| `--split <split>`    |         | Run only the `train` or `test` cases.                                                |
| `--concurrency <n>`  | file    | Override the file's concurrency (1-32).                                              |
| `--allow-localhost`  | `false` | Permit local runtime endpoints (Ollama, OpenAI-compatible).                         |
| `--batch`            | file    | Send Anthropic and OpenAI models through their batch APIs (half price, answers within 24 hours); other models and judges run live. Refused with `--max-cost` and with a `latency` scorer. The report gets `"batched": true` whenever batch mode is on. |

Judge and pairwise scorers call their judge model with its endpoint's env key. A judge that is also a model under test is refused. Judges are stochastic, so with judge scorers set a pass threshold below 100%, and consider judge `samples` and calibration anchors. The outgoing secret check is on for cloud providers and off for local runtimes, as on desktop. The `http-exec` target (it runs model-authored requests through the app's request executor) and the Arena are desktop-only.

Exit codes: `0` when the share of scored cells that pass meets the eval's pass threshold (default 100%), `1` below the threshold, on cancellation (Ctrl-C), when `--max-cost` is reached or a call's cost is unknown under `--max-cost` (a partial report is still written), `2` for invalid input before any model call: a malformed file, a missing env key, an unknown endpoint, an unsafe base URL, self-judging, no scorers, or `--max-cost` on an unpriced model.

## MCP conformance

`restura mcp conformance <url>` connects to an MCP server in both protocol eras (legacy `initialize` and modern 2026-07-28 `server/discover`), checks the handshake, listings, descriptors and (optionally) `structuredContent` against each tool's `outputSchema`, diffs the two eras, and prints a Markdown or JSON report. It is the same engine as the **Conformance** action in the app.

```bash
restura mcp conformance https://mcp.example.test/mcp \
  --header-env "Authorization=MCP_TOKEN" \
  --sample-calls read-only --format json --output conformance.json
```

| Flag                       | Default           | Description                                                                                                         |
| -------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `--transport <t>`          | `streamable-http` | `streamable-http` or `http-sse`. The modern era needs `streamable-http`: `http-sse` with `--eras` naming `modern` exits `2`. |
| `--eras <list>`            | `legacy,modern`   | Eras to test (`legacy` alone by default over `http-sse`).                                                          |
| `--sample-calls <mode>`    | `off`             | `off`; `read-only` calls tools annotated `readOnlyHint`; `selected` also calls each `--approve-tool`.               |
| `--approve-tool <name>`    |                   | Non-read-only tool you approve calling (repeatable, needs `--sample-calls selected`). Destructive tools are never called. |
| `--error-probes`           | off               | Also probe error handling: an unknown tool, unknown task ids (2025-11-25 sessions only) and (with `--sample-calls`) calls missing required arguments. |
| `-H, --header <h>`         |                   | `"Name: value"` request header (repeatable).                                                                        |
| `--header-env <spec>`      |                   | `"Name=ENV_VAR"`: header value read from the environment, keeping secrets out of argv (repeatable).                  |
| `--format <f>`             | `markdown`        | `markdown` or `json`.                                                                                               |
| `--output <file>`          |                   | Write the report to a file instead of stdout.                                                                       |
| `--timeout <ms>`           | `30000`           | Per-request timeout.                                                                                                |
| `--allow-localhost`        | `false`           | Permit localhost targets (SSRF guard is on by default; connections are DNS-pinned and redirects are refused).       |
| `--fail-on <level>`        | `error`           | Exit `1` on `error`, `warning`, or `never`.                                                                         |

Exit codes: `0` when at least one requested era connected and no finding reaches `--fail-on`, `1` when a finding does or when no requested era connected (nothing was checked; this ignores `--fail-on`), `2` for invalid input or I/O failure, including `--transport http-sse` with the modern era. A server that only speaks one era is reported as `unsupported` for the other (an informational note); failing to connect in the legacy era is an error. `HTTP_PROXY`/`HTTPS_PROXY` must be unset (the DNS-pinned transport does not proxy).

## `restura regression verify`

Run `restura regression verify path/to/case.json` from a clean checkout. This command reads one
local regular file (up to 64 KiB), validates the case and its SHA-256 observation digest, and
compares the saved selections with the expected assertions. It does not discover collections,
load environments, execute scripts, or contact a service. Symbolic aliases in the path are
refused; use a physical path in a trusted local checkout. A credential or proxy is not needed.
Restura does not configure egress controls or identify every remote filesystem mount. For
independently verified zero egress, run the command in an OS/network-isolated environment
against a local checkout.

The command writes one versioned JSON report with `mode: "offline-fixture"`, an execution ID,
and the verdict. Evaluated reports include SHA-256 digests of the canonical observation and ordered
assertions, so changing an expectation changes the assertion evidence identity. The report does
not include paths, selectors, response values or expectations. Use non-sensitive case identifiers.
Exit `0` means all assertions passed, `1` means an assertion did not match, and `2` means the
case was not verified (for example, bad input, unsupported schema, missing evidence, invalid
digest, or a usage error such as a missing or extra argument). A not-verified report carries a
`reason` instead of digests and assertions: `local-file-required`, `unreadable-case`,
`oversize-case`, `invalid-json`, `duplicate-key`, `unsupported-schema`, `invalid-number`,
`invalid-case`, `duplicate-selection`, `duplicate-assertion`, `unknown-selection`,
`invalid-expected-value`, `digest-mismatch` or `usage-error`. An offline result never verifies a staging deployment. This command has no live mode.

The v1 case is a single JSON object containing `schemaVersion: 1`, `caseId`, numeric `revision`,
`collectionId`, `requestId`, `observation`, `observationDigest`, and ordered `assertions`. Use opaque
identifiers. An observation contains ordered `selections`, each with `id`, `kind` (status, json or
header), and one reviewed scalar `value`. Assertions contain `selectionId` and `equals`.
Numbers must be plain JSON integers in the safe range (−9007199254740991 to 9007199254740991).
Decimal, exponent and negative-zero tokens are not verified. Use strings for large IDs or exact
decimal values; distinct strings are compared without numeric coercion. An object
that repeats a key is not verified. The digest is lowercase SHA-256 hex over the UTF-8 bytes of
the observation written as compact JSON in the form
`{"selections":[{"id":"…","kind":"…","value":…},…]}`: no whitespace, selection order preserved,
selection keys in the order `id`, `kind`, `value`, and strings escaped as JavaScript's
`JSON.stringify` writes them (non-ASCII characters are written as themselves, not as `\u`
escapes). The report's `assertionDigest` is computed the same way over
`[{"selectionId":"…","equals":…},…]` in assertion order. Store only intentionally selected safe
values: the digest is an integrity check, not redaction or a signature. A positive
case revision is metadata; the verifier does not authenticate it or enforce an
organisation's expected revision. Pin the Git commit and compare the evidence
digests when using the report as a required CI check. Keep the original
failing case immutable and save corrected observations as new revisions in a directory outside
the OpenCollection tree. The checked-in synthetic [broken](src/commands/__tests__/fixtures/regression/broken.json)
and [corrected](src/commands/__tests__/fixtures/regression/corrected.json) cases show the format.

A case with `kind: "journey"` is a synthetic HTTP → Kafka → SSE journey verified the same way,
with per-source assertions such as exactly one matching event. A journey that has no failed
assertion but an assertion that a capture gap left open is not verified with the reason
`journey-not-verified`; its report still lists every assertion. Journey cases are also refused
with `duplicate-source`, `duplicate-offset` or `unknown-source`. See
[synthetic journey fixtures](../docs/cli/synthetic-journey-fixtures.md) for the format and the
guided samples.

## CI examples

Copy-paste pipelines for [GitHub Actions](https://github.com/dipjyotimetia/restura/blob/main/docs/cli/ci-examples/github-actions.yml), [GitLab CI](https://github.com/dipjyotimetia/restura/blob/main/docs/cli/ci-examples/gitlab-ci.yml), and [CircleCI](https://github.com/dipjyotimetia/restura/blob/main/docs/cli/ci-examples/circleci.yml).

## Development

```bash
# from cli/
npm install
npm test                   # vitest
npm run type-check         # tsc --noEmit
npm run build              # tsup → dist/
```

The CLI imports from the parent project at compile-time via path aliases (`@/`, `@shared/`); `cli/tsconfig.json` controls which parent modules participate in type-checking.

## License

MIT.
