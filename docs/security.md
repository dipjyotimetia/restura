# Restura storage encryption policy

## Electron desktop

All persisted state is encrypted with a per-install key held in the OS
keychain via Electron's `safeStorage` (macOS Keychain, Windows Credential
Manager, libsecret on Linux). The key is fetched once per session through
the `secureKey` IPC channel and cached in renderer memory.

Plain text only when the OS reports
`await safeStorage.isAsyncEncryptionAvailable() === false`, in which case the user is
warned at startup and the key is written as a `0o600` hex file. Key-file
lifecycle (`electron/main/security/encrypted-key.ts`):

- A plaintext fallback key (64 hex characters) is re-sealed into the
  keychain on the first start where one is available — the same key, so no
  store is reset.
- A key file that is already sealed while the keychain is unavailable (locked
  or missing keyring) fails closed: that store stays unopened for the session
  and is readable again once the keychain is back. The key is never reset or
  regenerated in that state.
- On Linux, a `safeStorage` backend of `basic_text` (a hard-coded password,
  not a secret) is reported as plaintext in the keychain status.

## Web (Cloudflare Pages)

**Persisted state is NOT encrypted at rest by default.** IndexedDB (via
Dexie) on the web platform is protected only by the browser's same-
origin policy. Users who require encryption at rest should either use the
desktop app or — _once the UI lands_ — opt in via:

```
Settings → Security → "Set workspace passphrase"   (PLANNED, not yet exposed in UI)
```

When built, it will encrypt all subsequently-saved state with a key derived
from the user-supplied passphrase (PBKDF2-SHA-256) and a random salt
generated once per workspace and stored beside the encrypted data, never a
constant app-wide salt. The passphrase will be held in memory for the
session only; closing the tab clears it, and the next page load asks for it
again to decrypt existing data.

Encryption fails closed: if the Web Crypto API (`crypto.subtle` and
`crypto.getRandomValues`) is unavailable, the encrypt/decrypt helpers in
`src/lib/shared/encryption.ts` throw instead of falling back to plaintext or
`Math.random`.

> Neither the passphrase key provider nor its UI exists yet. An earlier,
> never-wired provider derived its key with a constant salt and was removed;
> `getKeyProvider()` in `src/lib/shared/keyProvider.ts` notes the salt rule a
> new one must follow.

There is no "ephemeral encryption" mode any more — that mode created the
illusion of safety while corrupting data on tab close (the random in-memory
key was regenerated each session, leaving any encrypted blob from the
previous session unrecoverable). The previous default has been replaced by
the `PlaintextKeyProvider`, which stores JSON in IndexedDB without applying
the `ENC:` envelope. Existing ephemeral-key blobs are unreadable by design
and will fail the `decryptValue` round-trip; on read the storage adapter
logs and returns `null`, which is functionally the same outcome the user
was already experiencing on every page refresh.

## Variable references are not secrets

A credential field whose value is made only of `{{variable}}` references, optionally after an auth scheme word (`{{token}}`, `Bearer {{token}}`, `{{user}}:{{password}}`), names where the secret is and holds none. Every redactor keeps it: folder saves, exports, the Git and bucket checks, history, web storage and what an agent reads (`shared/secrets/reference-only.ts`). One literal character outside a reference makes it a secret again. OpenCollection has no field for the value of a variable marked secret, so such a variable is written by name only, whatever its value.

## History and streaming credentials

- History entries are redacted when written: literal credentials in headers, auth and the resolved URL (userinfo, credential-named query values, resolved secret-variable values) are blanked. Values that are only a `{{var}}` template are kept, so a history entry can still be re-sent. A store migration (v4) scrubs entries saved by earlier versions.
- On web and self-host, WebSocket headers, Socket.IO `auth` / query / extra headers and MCP connection headers are not persisted; the in-memory session keeps them, and you re-enter them after a reload. Desktop keeps them in its encrypted store.

## Worker (Cloudflare)

The Worker does not store user data. Requests are proxied and forgotten.
Cloudflare's network-level encryption applies; no application-layer
encryption is performed.

**CSRF on `/api/*`** (Worker and self-host, `worker/app.ts`). Every `POST
/api/*` must be `Content-Type: application/json`, or it is refused with `415`
before auth runs, so a cross-site page cannot use a preflight-free
`text/plain` / form POST. Under the local-dev auth bypass, where no credential
protects the proxy, a request whose `Origin` is neither same-origin nor in
`ALLOWED_ORIGIN` is refused with `403`; `docker-compose.local.yml` (which runs
the bypass) publishes on `127.0.0.1` only.

### The hosted proxy token is public

The hosted web app (`restura.dev` and its Pages previews) is built with
`VITE_WORKER_PROXY_TOKEN`, and every `VITE_*` value is inlined into the public
JavaScript bundle. Anyone who loads the page can read the token, so in token
mode `api.restura.dev` is effectively a public proxy: the token keeps casual
drive-by traffic out, it does not authenticate anyone. What limits abuse:

- **Browser-origin check** (`REQUIRE_BROWSER_ORIGIN=true`, set in
  `wrangler.jsonc`). A request that carries the token must also carry an
  `Origin` on `ALLOWED_ORIGIN` (or the server's own host), or
  `Sec-Fetch-Site: same-origin`. A request with neither header is refused with
  `403`. This stops other websites from using the token through their
  visitors' browsers and stops naive scripts. **Both headers are trivially set
  by curl or any HTTP library**, so it does not stop a determined caller.
- **Rate limits** (Cloudflare Rate Limiting bindings, counted per Cloudflare
  location): 100 requests a minute per client for the proxy routes, 600 for
  `/api/sync/s3`, and one global budget of 3000 a minute shared by every
  client across all routes that make outbound requests (`/api/proxy`,
  `/api/grpc*`, `/api/mcp*`, `/api/sync/s3`, `/api/import/fetch`,
  `/api/ws-ticket`, `/api/ws`). The global budget caps egress however many
  client addresses a caller rotates through; when it is spent, everyone gets
  `429` until the minute rolls over.
- **The SSRF guard** refuses private, loopback, link-local and cloud-metadata
  targets on every route.

The real control is to stop shipping the secret: put the hosted Worker behind
Cloudflare Access (`REQUIRE_CF_ACCESS=true`, with `CF_ACCESS_TEAM_DOMAIN` and
`CF_ACCESS_AUD`), or Turnstile / a short-lived signed session token, and build
the SPA without `VITE_WORKER_PROXY_TOKEN`. Self-host never bakes the token into
its image for this reason ([SELF_HOSTING.md](SELF_HOSTING.md#mode-a--bearer-token-default)).

The Worker keeps its own copy of the token as a Cloudflare secret
(`WORKER_PROXY_TOKEN`, set with `wrangler secret put`). CI builds the SPA from
the GitHub secret of the same name but never writes the Worker's copy, so
rotating one without the other makes every web request answer `401`. Rotate
both together.

## HTTP request and response handling

### Response decompression limits (desktop)

The Electron HTTP handler decodes `Content-Encoding` itself
(`electron/main/handlers/http-response-stream.ts`), so it bounds the work a
hostile upstream can cause:

- At most **3 stacked codings** are decoded. A longer list is left raw, with a
  notice above the body (`bodyNotice`) instead of an error.
- **zstd** frames needing a window larger than **8 MB** (windowLog 23, RFC 9659)
  are rejected, instead of zstd's 128 MB default.
- The response cap (10 MB, or the user's **Response size limit**, which the IPC
  schema bounds to 200 MB in main) is enforced after **every** decode stage, not
  just on the final output, so an intermediate layer cannot inflate past it.
  "Send and download" has no cap: it streams to disk and buffers nothing.
- HEAD, 204 and 304 responses, and empty bodies, never reach a decoder.

The Worker and self-host server use the runtime `fetch`, which decodes
responses itself.

### Downloads to a file (desktop)

"Send and download" (`electron/main/handlers/http-download.ts`, ADR 0050) writes
only to a path that main's own save dialog returned; no path crosses IPC from the
renderer. `downloadTarget` resolves the folder's symlinks. The result must pass
the renderer file policy, or, for a place outside home such as an external drive,
the denylists of a dialog-granted collection root: system roots, credential and
startup-file locations, `.git`, and Restura's own state files are refused, and the
dialog opens again. The suggested name comes from the server and is reduced to one
safe path segment. Bytes go to a new file (`wx`) under a random name and are
renamed at the end. A symlink with the picked name is replaced, not followed.
Cancelling, closing or reloading the window and quitting all remove the unfinished
file; quit waits for that, up to 3 seconds.

### gRPC response limits (desktop)

Every connect-node transport (native gRPC, the Connect fallback and the pinned
gRPC / Connect / gRPC-Web ones) gets its options from `buildNodeTransportBase` in
`electron/main/handlers/grpc-transport.ts`, which sets
`readMaxBytes` (and `writeMaxBytes`) to the same 10 MB `MAX_RESPONSE_SIZE`
instead of connect's ~4 GiB default. The limit applies per message: it is
checked against the envelope length prefix before the payload is buffered, and
it is handed to gzip/brotli as `maxOutputLength`, so a decompression bomb is
cut off at the cap. Either trip ends the call with `RESOURCE_EXHAUSTED`
(status 8) for unary, streaming and reflection calls alike.

### HTTP methods

`shared/protocol/http-method.ts` is the single method policy for the Worker,
self-host server, Electron and the CLI. Any RFC 9110 method token is accepted
and sent verbatim (the seven standard methods are upper-cased). `CONNECT`,
`TRACE` and `TRACK` are refused in every casing: `CONNECT` would turn the proxy
into a raw tunnel, and `TRACE` (with IIS's `TRACK` alias) reflects request
headers, credentials included, back to the caller. Persisted and imported state
accepts any token, so one bad method can't invalidate a whole collection; the
refusal happens at send time, and importers downgrade a denied or invalid
method to `GET` with a warning. Pinned by
`tests/security/http-method-policy.test.ts`.

Code generation treats the method as untrusted input, because RFC 9110 `tchar`
includes shell and interpolation metacharacters (`` ` | & $ ' # ``). cURL
snippets (including the network console's "Copy as cURL") quote any method that
isn't plain alphanumeric, and PHP and Ruby snippets emit it as a single-quoted
literal, so a shared collection can't smuggle a command into a pasted snippet.
Pinned by `tests/security/codegen-method-injection.test.ts`.

### Upstream cookies

Responses carry every upstream `Set-Cookie` field as `setCookies: string[]`
(`shared/protocol/set-cookie.ts`), and the cookie jar, Headers view, network
console, scripts and CLI all read from that list.

- **The streaming proxy never sets upstream cookies on the Restura origin.**
  On the Worker and self-host streaming path (SSE / NDJSON), forwarding a real
  `Set-Cookie` header would make the browser store the upstream's cookies for
  the Restura origin, where they'd ride along on later `/api/*` calls. The
  proxy strips `Set-Cookie` and sends the cookies in the
  `x-restura-set-cookies` header (a JSON array). It also drops any
  `x-restura-set-cookies` header the upstream sends, so a server can't forge
  entries into the client's jar.
- **The network console redacts cookie values.** Its Cookies view lists each
  response cookie's name and known attributes (`Domain`, `Path`, `Expires`,
  `Max-Age`, `HttpOnly`, `Secure`, `SameSite`, `Partitioned`, `Priority`), with
  the value replaced by `[REDACTED]`. Unknown attributes are dropped, and the
  raw `set-cookie` header stays fully redacted
  (`src/lib/shared/console-sanitization.ts`).

### Digest auth

Digest (RFC 7616) is answered in the shared HTTP core
(`shared/protocol/digest-auth.ts`), so the Worker, self-host server, Electron
and the CLI apply the same rules. See
[ADR 0029](adr/0029-digest-auth-challenge-retry.md).

- **No credentials before the challenge.** The first request carries no
  Digest credentials in any form.
- **Same origin on every hop.** A `401` Digest challenge is answered only if
  every hop of the redirect chain stayed on the initial origin. A chain that
  touched another origin on any hop (including `A → evil → A`) gets its `401`
  back unanswered, and so does a non-Digest `401`.
- **One retry, shared redirect budget.** Exactly one retry is sent, and it
  continues the original `maxRedirects` budget instead of starting a fresh
  one.
- **Secrets resolved at the wire.** The password is resolved in the process
  that sends the request (Electron main for keychain `SecretRef` handles, per
  ADR 0007); the Worker rejects handles with `400`. Only the hash is sent.
- **Single redirect owner on desktop.** Electron no longer runs its own
  redirect loop around the shared follower. That loop re-sent Digest,
  `Authorization` and `Cookie` for the 3xx statuses the follower deliberately
  doesn't follow (300, 304, 305, 306). Desktop now returns those as-is, like
  the web.
- **Residual risk: MD5 downgrade over `http:`.** The strongest offered
  algorithm is chosen (SHA-256 over MD5), but an on-path attacker on plain
  `http:` can strip the SHA-256 challenge and can see the exchange anyway.
  Use `https:`. `auth-int` and `userhash` are not supported.

Pinned by `tests/security/digest-auth.test.ts`.

### NTLM auth (desktop only)

NTLM authenticates a connection, so the type 1 → 2 → 3 handshake runs inside
one Electron fetcher call (`electron/main/handlers/ntlm-handshake.ts`). Web
and self-host don't send NTLM, and the CLI refuses it. See
[ADR 0036](adr/0036-ntlm-desktop-fetcher-handshake.md).

- **No credentials before the challenge.** The first request carries only a
  type 1 NEGOTIATE (flags, no user, domain or workstation). After the type 2
  challenge, only the NTLMv2 HMAC proof is sent, never the password.
- **One connection, enforced.** The dispatcher gets a single-socket client
  whose connector refuses any second connection before writing a byte, so a
  type 3 can't hop to another pooled socket. A challenge with
  `Connection: close` fails the request before type 3 is built.
- **HTTP/1.1 only.** h2 negotiation is disabled; an explicit HTTP/2
  preference fails instead of downgrading silently.
- **Origin-bound.** Credentials apply only to the requested origin; a
  redirect hop to another origin gets no NTLM header.
- **Secrets resolved in main.** Keychain `SecretRef` passwords are resolved
  in Electron main at send time (ADR 0007).
- **Tunnelled through proxies.** Through an HTTP proxy, NTLM always uses a
  `CONNECT` tunnel (even for `http:` targets), so a pooling proxy can't move
  the handshake to another upstream connection.
- **Residual risk:** no MIC or channel binding (Extended Protection). Over
  `http:`, or with certificate verification off, an on-path attacker can
  capture the NTLMv2 response (crackable offline) or relay it live. Use
  `https:` with verification on.

Pinned by `tests/security/ntlm-auth.test.ts`.

## SSRF / DNS-rebind guard (Electron)

All Electron transports validate the destination against the shared SSRF
policy (`shared/protocol/url-validation.ts`) before connecting. They split
into two tiers depending on whether the transport lets us pin the connect to
the address we validated:

When a proxy applies to the destination, the proxy resolves the name: only the
URL itself is checked (scheme, metadata names, private literals) and nothing is
pinned ([ADR 0049](adr/0049-proxy-and-trust-on-every-desktop-transport.md)).
The tiers below describe direct connections.

**Connect-time pinned (no rebind window):**

- **HTTP** — undici `Agent.connect.lookup` (`createSecureLookup` in
  `http-handler.ts`) re-validates every resolved address at connect.
- **gRPC** (`grpc-handler.ts`, request + stream) — `@connectrpc/connect-node`
  exposes `nodeOptions.lookup`, so the gRPC path pins the connect the same way
  the other handlers do (ADR 0022 replaced the old grpc-js IP-literal dial).
- **WebSocket** (`websocket-handler.ts`) — `resolveSafeAddress` +
  `createPinnedLookup` (from `safe-connect.ts`) passed as the `ws` `lookup` option.
- **SSE** (`sse-handler.ts`) — `createPinnedFetch`, an undici dispatcher whose
  `connect.lookup` returns the validated IP.
- **MCP** (`mcp-handler.ts`) — `resolveSafeAddress` + a policy-aware pinned
  fetch supplied to the MCP SDK transport. The desktop-only **stdio** transport
  makes no network connection; it launches a local process instead, gated by a
  native per-launch consent prompt in main with an allowlisted child
  environment ([ADR 0030](adr/0030-mcp-stdio-transport.md)).
- **gRPC reflection** (`grpc-reflection-handler.ts`) — the same pinned
  ConnectRPC dial path as unary and streaming gRPC calls.
- **Kafka** (`kafka-handler.ts`) — every broker connection, bootstrap and
  advertised brokers alike, dials through `guardedKafkaSocketFactory`
  (`electron/main/security/kafka-socket-factory.ts`), the `@platformatic/kafka`
  `socketFactory`. It runs the string check (`assertKafkaBrokersSafe`), then
  checks every A/AAAA answer in the dial's `lookup` against the Settings >
  Security toggles. The bootstrap pre-flight still runs first.

**Pre-flight only (`electron/main/security/dns-guard.ts`):** Socket.IO
(`socket.io-client`) and MQTT still resolve +
validate immediately before connect but cannot pin the address, so a TTL=0
rebind between the check and the connect is not mitigated for them.

`dns-guard.ts` API (used by the pre-flight tier and by `safe-connect.ts`):

- `assertUrlHostnameSafe(url, { allowLocalhost, allowedSchemes? })` —
  applies the URL-string policy (`validateURL`: scheme allow-list, length,
  blocked names, literal-IP rules) and then runs the DNS resolution check
  on the URL's hostname. Private-namespace names (`*.local`, `*.internal`,
  `instance-data`, `*.kubernetes`) are blocked unless private IPs are
  allowed; cloud-metadata names stay blocked regardless. The path check
  refuses only a segment that is itself a `javascript:` or
  `data:<type>/<subtype>` URI, so AIP-136 `:verb` paths pass.
- `assertHostnameSafe(hostname, options)` — DNS-only variant. Used by
  callers that have already validated the URL string separately.
- `resolveUrlHostnameSafe(url, options)` — same checks, but returns the
  resolved records so callers (gRPC, `safe-connect.ts`) can pin without a
  second lookup.

All call `assertResolvedAddressAllowed` from
`shared/protocol/url-validation.ts` against every record returned by
`dns.lookup(hostname, { all: true })`. If `hostname` is an IP literal, the
resolve step is skipped and the literal is checked directly. Any
violation throws synchronously — handlers catch and surface the message
to the renderer.

> **Residual gap.** Socket.IO and MQTT remain pre-flight only. Bringing them onto connect-time pinning is tracked in
> `docs/adr/0006-electron-connection-and-dns-hardening.md`.

> **AI Lab http-exec.** The AI Lab `http-exec` eval target executes an
> **AI-generated** HTTP/GraphQL request and scores the upstream response. It
> does **not** add a new outbound path: it builds an `HttpRequest`
> (`auth: none`) and calls the standard `executeRequest`
> (`src/features/http/lib/requestExecutor.ts`), so the model-authored request
> flows through the same renderer pre-check + proxy-layer SSRF guard, redirect
> policy, and cookie jar as any user-issued HTTP request. Residual risk: the
> model (not the user) chooses the URL/method/body, so a poisoned dataset could
> steer a request to any _public_ endpoint the user could reach manually
> (private/CGNAT/link-local/loopback/metadata stay blocked). The eval builder
> surfaces an explicit warning on this target. See
> `docs/adr/0023-ai-lab-http-exec.md`.

> **AI Lab secret check and telemetry.** AI Lab model calls refuse a prompt that
> still contains a secret (`detectUnredactedSecrets`) unless the user turns on the
> visible, install-local "Send unredacted" override. The decision is made in
> Electron main from the pinned address: a local kind (Ollama, OpenAI-compatible)
> on loopback or RFC 1918 skips the check, and a local kind at a public host
> does not. Cloud kinds are always checked unless the override is on, with one
> exception: the `rs.judge` script assertion (`src/lib/shared/judgeBridge.ts`)
> always sends with `rawMode: true` and does its own redaction, controlled by the
> `redactBeforeJudge` judge setting (with it off, the candidate output reaches
> the judge unredacted). The override is not part of portable suite
> JSON. Provider error bodies have the resolved key and secret patterns removed
> before they are surfaced. The telemetry export IPC is rate-limited per window
> (120/min) and its collector host is DNS-validated and, for OTLP, pinned.
> Desktop telemetry credentials resolve only from secret handles: an
> `env`-sourced credential ref is refused in Electron main, so a renderer-supplied
> config cannot name a main-process environment variable to send as a Bearer
> token (env refs stay CLI-only). See
> `docs/adr/0020-ai-lab-eval-workbench.md` (Amendments 2026-10-31).

## Post-quantum TLS key exchange (Electron)

Every Electron-main outbound TLS path (HTTP incl. proxy/SOCKS, gRPC,
WebSocket, Socket.IO, Kafka, MQTT) sets `ecdhCurve` from
`electron/main/security/tls-groups.ts`, preferring the hybrid
`X25519MLKEM768` group with `X25519:P-256:P-384` after it. Electron 45's
BoringSSL already offers the hybrid by default; pinning it guards against a
runtime default change. The list is feature-detected once
via `tls.createSecureContext`; if the runtime rejects it, no `ecdhCurve` is
set and runtime defaults apply (a handshake is never broken by this). It is
independent of `verifySsl`, cipher suites and `minTlsVersion` (TLS 1.2 simply
negotiates a classical group). The CLI relies on OpenSSL 3.5 defaults and is
guarded by `tests/cli/pq-tls-default.test.ts`. Certificate signatures remain
classical.

## Renderer lockdown (Electron)

The desktop renderer is sandboxed (`sandbox: true`, `contextIsolation: true`,
`nodeIntegration: false`) and further pinned down by these policies:

- **Trusted IPC sender** — `assertTrustedSender`
  (`electron/main/ipc/validators/boundary.ts`) accepts only the main frame of
  the pinned packaged entry (`file://…/web/index.html`). The Vite dev origin
  (`http://localhost:5173`) is trusted only for an unpackaged dev run
  (`isDev && !app.isPackaged`); a packaged build rejects it even with
  `NODE_ENV=development`.

- **Default-deny web permissions** — `session.defaultSession.setPermissionRequestHandler`
  and `setPermissionCheckHandler` reject every web-platform permission except
  `clipboard-sanitized-write` (copy buttons). Everything privileged goes through
  the validated IPC surface instead. Growing the allowlist is an explicit,
  test-guarded change (see ADR-0026).
- **CSP** — production loads enforce `default-src 'self' file:` with
  `object-src 'none'`, `worker-src 'self' file:` (Monaco workers are same-origin
  Vite `?worker` chunks), `wasm-unsafe-eval` only (QuickJS), and no
  `unsafe-eval`. The policy exists twice — a response header in
  `electron/main/main.ts` and a `<meta>` fallback injected at build time in
  `vite.config.mts` (the header is not guaranteed to apply to `file://`
  main-frame documents) — and
  `electron/main/__tests__/security-hardening.test.ts` fails the build if the
  two ever diverge.

## Git on desktop (Electron)

Collection repositories are untrusted input: a cloned repo, or a renderer
that could write into `.git/`, must not get main to execute a program.
`runGit` (`electron/main/handlers/git-runtime.ts`) prefixes every command with
`-c` overrides that beat any config file: `core.hooksPath` points at the null
device (repo hooks never run), `diff.external`, `core.fsmonitor` and
`core.sshCommand` are emptied, and `safe.bareRepository=explicit`. `GIT_*`
variables are stripped from the environment. Filter/merge/textconv drivers
have arbitrary names and cannot be disabled this way, so the renderer file
API refuses any path with a `.git` segment, for reads and writes, including
NTFS aliases (`.git.`, `GIT~1`) and symlinks that resolve into one
(`hasGitMetadataSegment` in `electron/main/storage/file-operations.ts`). See
ADR-0043.

## Collection sync and share links

Opt-in and off by default (ADR-0047): one **Settings → General → Collection
sync and sharing** toggle, which the `collections.sync` kill switch can veto.

- **One always-redact path.** Share links and bucket sync upload or encrypt
  only what `prepareCollectionForSync` (`shared/sync/prepare-collection.ts`)
  returns. It always runs `redactCollectionSecrets`, never the export dialog's
  "include secrets" toggle: auth fields, credential-named headers and secret
  variables are blanked, `SecretRef` handles travel as handles, private
  variables and environments are dropped. Custom headers, raw bodies and
  scripts are not scanned.
- **Ciphertext only on the server.** Share links are encrypted on the client
  (AES-256-GCM, a fresh random key per share). The key lives only in the URL
  fragment (`#/s/<id>?k=<key>`), which browsers never send. `POST /api/share`
  accepts only a strictly parsed `{v, alg, iv, ct}` envelope and stores it with
  its size, timestamps and the SHA-256 of the delete token: never a key, the
  delete token itself or an IP. `GET /api/share/:id` is **public by design**,
  because the ciphertext is useless without the key; creates need the proxy
  credential and are rate-limited.
- **Bucket signer behind the SSRF guard.** `POST /api/sync/s3` (web and
  self-host) signs one of five S3 operations with SigV4 and sends it through
  the same SSRF guard and DNS-pinned fetch as `/api/proxy` (hosted refuses
  private networks, self-host follows `ALLOW_PRIVATE_IPS`), never follows
  redirects, and uses the per-request credentials once without storing,
  logging or echoing them. Desktop signs in main with the key as a keychain
  handle; web keeps it in memory for the session only.
- **Main-side gate (Electron).** The renderer pushes `{ optIn, flag }` over
  `collection-sync:set-gate`; main starts closed and refuses folder-sync enable
  and merge, and bucket bind, sync and commit, unless both are on (git Sync and
  set-remote need the kill switch only). Closing the gate turns folder sync off
  and cancels running bucket syncs. This is defence in depth, not a security
  boundary: a compromised renderer can open it
  (`electron/main/sync/collection-sync-gate.ts`).
- **git Sync secret scan.** Before committing, git Sync scans the collection
  for inline secrets and stops if it finds any (reporting a count, never the
  values). Before pushing it scans the collection files in every outgoing
  commit, including commits made outside Restura and the merge commit, and
  refuses the push if any holds an inline secret; more than 200 outgoing
  commits are refused rather than partly scanned
  (`electron/main/handlers/git-sync-handler.ts`).

## `.http` files

`restura run api.http` and the VS Code extension run files that come with a repository, so the file is not trusted ([ADR 0052](adr/0052-http-files.md)). It reads a machine variable or a `.env` value only when you allow that name (`--allow-env`, or the question in VS Code). `${NAME}` in `http-client.env.json` is never expanded. A body can only name files inside the project, links followed, and never files that usually hold credentials. Values from private environment files and allowed names are masked in reports and messages, except those of fewer than 4 characters.

## Long-lived connection cleanup (Electron)

`electron/main/ipc/connection-cleanup.ts` is the shared bookkeeping for
streaming handlers that hold open connections per renderer (gRPC, MCP,
SSE, WebSocket, Socket.IO, Kafka, MQTT). It exposes:

- `bindRendererCleanup(handlerKey, webContents, teardown)` — idempotent
  per-`(handlerKey, webContents.id)` registration of a single `destroyed`
  listener. Without it, every reconnect from the same renderer stacks a
  fresh listener (Node warns at ten; the worse cost is N teardowns per
  close).
- `disposeByOwner(map, deadId, dispose)` — walks a connection map and
  invokes `dispose(entry)` on every entry whose `webContentsId ===
deadId`, then deletes the entry. Errors are swallowed (best-effort
  cleanup).

See `docs/adr/0006-electron-connection-and-dns-hardening.md` for the
design decision and the considered alternatives.
