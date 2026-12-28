# Self-hosting Restura

Restura ships as a single Docker container that an enterprise can run behind
its firewall. The container packages the React SPA and the Hono-based API
proxy (`/api/*`) into one Node process — no Cloudflare account, no external
services required.

This guide covers the production-grade setup. For local development without
Docker, see the root `README.md`.

---

## Quickstart

```bash
# 1. Copy and edit the env file
cp .env.example .env
$EDITOR .env   # set WORKER_PROXY_TOKEN and (optionally) ALLOWED_ORIGIN

# 2. Build + run
docker compose up -d --build

# 3. Verify
curl -fs http://localhost:3000/health
# → {"status":"ok","version":"..."}
```

`docker-compose.yml` publishes the port (`${RESTURA_PORT:-3000}`) on **all
interfaces**, because this stack is meant to be reached from other machines.
It must therefore run with `WORKER_PROXY_TOKEN` or Cloudflare Access set in
`.env`; with neither, `/api/*` fails closed with `503`.

The API now accepts scripted calls carrying `X-Restura-Proxy-Token` (see
[Verifying the build](#verifying-the-build)). The bundled web UI has no way to
send that token, so to use Restura from a browser, front the container with an
authenticating reverse proxy ([Auth modes](#auth-modes)) and then
open it through that proxy.

### Local source smoke test

For a disposable local build that does not require a `.env` file or a published
image, use the development-only Compose file:

```bash
docker compose -f docker-compose.local.yml up --build --wait
curl -fs http://localhost:3000/health
docker compose -f docker-compose.local.yml down
```

It deliberately enables the development auth bypass (an unauthenticated proxy
that may reach localhost), so it publishes on **`127.0.0.1` only**
(`127.0.0.1:${RESTURA_LOCAL_PORT:-3000}`; set `RESTURA_LOCAL_PORT` to change the
host port). Never widen that binding, and never use this file for production or
anything other machines can reach.

---

## Architecture

```
                ┌──── browser ────┐
                │                  │
                ▼                  │ wss /api/ws
       ┌──────────────────────────────────────┐
       │  Docker container :3000              │
       │  Node 24 + @hono/node-server         │
       │                                      │
       │  /                  → SPA (static)   │
       │  /api/proxy         → HTTP/REST      │
       │  /api/grpc          → gRPC (unary +  │
       │                       streaming)     │
       │  /api/mcp           → MCP            │
       │  /api/ws            → WebSocket      │
       │  /api/ws-ticket     → WS ticket      │
       │  /api/feature-flags →                │
       │  /api/telemetry/*   → (opt-in)       │
       │  /health, /ready    → probes         │
       └──────────────────────────────────────┘
                              │
                              ▼
                  user-controlled upstreams
```

The container is **stateless**. All user data (collections, environments,
history, settings) lives in IndexedDB in the browser — nothing is persisted
on the server side. The one opt-in exception is share links
(`SHARE_ENABLED=true`, ADR 0047): the server then stores client-side-encrypted
collection ciphertext under `SHARE_DIR` with its expiry and a hash of the
delete token — never the decryption key and never an IP address. Anyone who can
call `POST /api/share` can store up to 1 MB per request, so on a deployment
reachable from the internet keep `/api/*` behind your auth layer (proxy token
or Cloudflare Access) and set `SHARE_MAX_CREATES_PER_DAY` plus a disk quota for
`SHARE_DIR`. To block a share, add `"blocked": true` to
`SHARE_DIR/<id>.meta.json` (it then answers 410); expired shares answer 410 for
7 days before the hourly sweep removes them.

The self-hosted server collects **no usage analytics** — Restura runs no
application-level usage instrumentation anywhere (see
[ADR-0027](adr/0027-telemetry-and-privacy-preserving-usage-analytics.md)). The
only outbound reporting a self-hosted deployment can do is the opt-out renderer
error sink at `/api/telemetry/error`, which logs (never stores) redacted error
reports.

---

## Environment variables

| Var                  | Required        | Default                     | Purpose                                                                                             |
| -------------------- | --------------- | --------------------------- | --------------------------------------------------------------------------------------------------- |
| `WORKER_PROXY_TOKEN` | Yes¹            | _(unset → 503)_             | Shared secret. SPA sends it in `X-Restura-Proxy-Token`.                                             |
| `REQUIRE_BROWSER_ORIGIN` | No          | `false`                     | Token mode only. `true` = refuse a token-bearing request that has neither an `Origin` nor a `Sec-Fetch-Site` header (curl, scripts). Leave off when scripts or the CLI call `/api/*`. See _Mode A_ below. |
| `REQUIRE_CF_ACCESS`  | Yes¹            | `false`                     | Accept a verified Cloudflare Access assertion instead of a Bearer token. Needs the two variables below. |
| `CF_ACCESS_TEAM_DOMAIN` | With Access  | —                           | Access team name, or `<team>.cloudflareaccess.com`.                                                  |
| `CF_ACCESS_AUD`      | With Access     | —                           | Access application audience (AUD) tag.                                                               |
| `ENVIRONMENT`        | No              | `production`                | Anything other than `development` enforces full auth + SSRF. `development` alone does not allow loopback upstreams; that needs `DEV_BYPASS_AUTH=true` as well. |
| `ALLOWED_ORIGIN`     | No              | _(no cross-origin access)_  | Comma-separated CORS allow-list. Supports `*` inside hostnames. Unset = same-origin only.           |
| `ALLOW_PRIVATE_IPS`  | No              | `false`                     | Permit RFC 1918 / link-local / CGNAT upstreams, including the bucket endpoint of S3 bucket sync (`/api/sync/s3`). See _Internal-network access_ below. |
| `MAX_RESPONSE_MB`    | No              | `10`                        | Largest upstream response `/api/proxy` reads, in MB (1 to 200). Each request can hold a few copies of its response in memory. A value outside the range stops the server at start. |
| `RATE_LIMITER`       | No              | `map`                       | Always `map` in self-hosted (per-process limiter).                                                  |
| `TRUST_PROXY`        | No              | `false`                     | `true` = honour client-IP forwarding headers (`CF-Connecting-IP`, `True-Client-IP`, then the last `X-Forwarded-For` entry) for rate limiting. Set only behind a reverse proxy. See _Rate limiting_ below. |
| `SHARE_ENABLED`      | No              | `false`                     | `true` = serve `/api/share` (encrypted share links) from a filesystem store. Off = 501.             |
| `SHARE_DIR`          | No              | `./shares`                  | Directory for share ciphertext + metadata. Expired shares are swept hourly.                          |
| `SHARE_MAX_CREATES_PER_DAY` | No       | _(unset = no global cap)_   | Global cap on share creates per UTC day (per process). The 10/hour per-client limit always applies. |
| `PORT` / `HOST`      | No              | `3000` / `0.0.0.0`          | Bind address inside the container.                                                                  |
| `VITE_ECHO_*_URL`    | No              | _(public echo.restura.dev)_ | **Build-time `--build-arg` only.** Replace the SPA's placeholder URLs with internal echo endpoints. |
| `RESTURA_PROXY_AUTH` | No              | `basic`                     | Sign-in for an outbound `HTTP(S)_PROXY`: `basic`, `ntlm` or `negotiate` (Kerberos). `negotiate` needs the native `kerberos` module, which the stock image does not carry. |
| `DEV_BYPASS_AUTH`    | _Never in prod_ | _(unset)_                   | Local dev only. With `ENVIRONMENT=development`, bypasses auth + allows localhost upstreams (HTTP, upstream proxy, WebSocket). Ignored without it. |
| `DEV_BYPASS_ALLOW_REMOTE_PEER` | _Never in prod_ | _(unset)_            | Local dev only, with `DEV_BYPASS_AUTH=true` + `ENVIRONMENT=development`. The bypass otherwise admits only a loopback socket peer; this accepts a non-loopback one (a containerised dev stack sees the Docker bridge gateway). Use only with a `127.0.0.1`-only published port, as `docker-compose.local.yml` does. |

`SHARE_BUCKET` (Cloudflare R2 binding for share links) and `RATE_LIMITER_BINDING` (Cloudflare Rate Limiting binding) also appear in `worker/env.ts`, but they are Cloudflare Worker bindings set in `wrangler.jsonc`, not environment variables, and have no effect in the Node container. Self-host uses the filesystem share store (`SHARE_ENABLED`, `SHARE_DIR`) and the in-process `map` limiter.

¹ At least one of `WORKER_PROXY_TOKEN` or `REQUIRE_CF_ACCESS=true` MUST be
set. The Worker fails-closed with HTTP 503 otherwise.

---

## Auth modes

### Mode A — Bearer token (default)

Set `WORKER_PROXY_TOKEN` to a 32-byte hex string. **It must be at least 32
characters**: a shorter token fails closed (every `/api/*` request answers `503`
and the server logs why). Repeated failed authentications from one client
address are throttled with `429` (10 failures per minute). Callers send it in
`X-Restura-Proxy-Token` (or `Authorization: Bearer <token>`); the server
compares with a constant-time check.

```bash
openssl rand -hex 32   # generate a token
```

> **Browser caveat.** The SPA only sends a token that was baked in at build
> time (`VITE_WORKER_PROXY_TOKEN`), and the stock Docker image is built without
> one — so with Mode A alone, `/api/*` is protected for scripted callers but
> requests from the bundled web UI are rejected with `401`. For browser use,
> put an authenticating reverse proxy in front ([Auth modes](#auth-modes)). Baking the token into
> the image would expose it to anyone who can load the page, so the Dockerfile
> deliberately does not accept it as a build argument.

**Origin checks in token mode.** When `ALLOWED_ORIGIN` is set (or
`REQUIRE_BROWSER_ORIGIN=true`), a request that carries the right token is still
refused with `403` if it comes from a browser page on another site: its
`Origin` must be this server's own host or match `ALLOWED_ORIGIN` (a
`Sec-Fetch-Site: same-origin` request also passes). Requests with no `Origin`
and no `Sec-Fetch-Site` (curl, the CLI, server-to-server) are accepted unless
`REQUIRE_BROWSER_ORIGIN=true`. Non-browser clients can send any `Origin`, so
these checks keep the token from being used through other websites, not from
being used by someone who has it.

### Mode B — Cloudflare Access

Put Cloudflare Access in front of Restura, set `REQUIRE_CF_ACCESS=true`,
`CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`, and leave `WORKER_PROXY_TOKEN` unset.

The server verifies the signed `Cf-Access-Jwt-Assertion` on every request: its
signature against your team's published keys, issuer, audience and expiry. With
either variable missing it fails closed with HTTP 503. Other SSO gateways don't
send this assertion: set `WORKER_PROXY_TOKEN` and have the gateway add
`X-Restura-Proxy-Token` to `/api/*` requests after it authenticates the user.

### Mode C — Local development

`ENVIRONMENT=development` + `DEV_BYPASS_AUTH=true`. Auth is skipped, localhost
upstreams are permitted. **Never** set this in a deployed environment.

The bypass also requires the TCP peer address to be loopback (checked on the
Node server only), so a port-mapped container or a LAN client cannot use it
even with a forged `Host` header.

Three checks still guard the bypass against cross-site requests from other pages
open in your browser:

- The server answers bypassed requests only when addressed as `localhost`,
  `127.0.0.1` or `[::1]` (the `Host` header); any other host name gets
  `403`. This defeats DNS-rebinding pages, which keep their own name in `Host`.
  Reach a dev-bypass server through a loopback address (an SSH tunnel or port
  forward works); for any other host name, configure real auth instead.
- A request whose `Origin` is neither the server's own origin nor allowed by
  `ALLOWED_ORIGIN` is refused with `403 {"error":"Origin not allowed"}`. Add a
  separately served UI's origin to `ALLOWED_ORIGIN` to let it through.
- Every `POST /api/*` must be `Content-Type: application/json`; anything else
  gets `415` (this applies in every mode, before auth).

### SPA security headers

The server adds the same headers Cloudflare Pages applies to the hosted SPA
(CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`,
`Permissions-Policy`) to every non-`/api` response. They are read at startup
from the `_headers` file bundled with the SPA (`public/_headers`), so the policy
has one source. The response visualizer's page (`/visualizer-sandbox.html`)
gets its own policy from the same file, so don't replace `Content-Security-Policy`
or `X-Frame-Options` for every path in your reverse proxy.
`Strict-Transport-Security` is sent only when the request is HTTPS, or
`TRUST_PROXY=true` and the proxy sets `X-Forwarded-Proto: https`.

### Compression and caching

The server sends the app's files compressed (Brotli or gzip, prepared when the
image is built). API responses are not compressed by the server, so keep
compression on in the proxy. Files under
`/assets/` have a content hash in their name and are cached for a year. All
other files, `index.html` included, are sent with `Cache-Control: no-cache` and
an `ETag`, so browsers pick up a new release on the next load.

---

## Recommended: front with a TLS-terminating reverse proxy

The Docker image speaks plain HTTP. For production, put a reverse proxy in
front for TLS, compression of API responses, and access control. Minimal Caddy example:

```caddyfile
restura.corp.example {
    reverse_proxy restura:3000
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
    }
}
```

With Traefik / nginx / a K8s ingress, the same idea applies — terminate TLS,
forward to `restura:3000`.

### Post-quantum TLS

Restura's own listener is plain HTTP, so inbound key exchange is whatever your
reverse proxy negotiates. To protect traffic against harvest-now-decrypt-later
capture, require TLS 1.3 and enable the hybrid ML-KEM group
(`X25519MLKEM768`) alongside the classical ones so older clients still connect:

```nginx
# nginx built against OpenSSL >= 3.5
ssl_protocols TLSv1.2 TLSv1.3;
ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;
```

Recent Caddy and Traefik releases (current Go toolchains) offer the hybrid
group by default; no config is needed. Outbound connections made by Restura
itself (desktop app, CLI, self-host proxy) prefer the hybrid group
automatically when the runtime supports it.

---

## Internal-network access (`ALLOW_PRIVATE_IPS`)

Out of the box, the SSRF guard refuses any upstream that resolves to
RFC 1918, RFC 6598 (CGNAT), link-local 169.254/16, IPv6 unique-local, or any
loopback / cloud-metadata endpoint.

To proxy to internal services (Jenkins on `https://jenkins.corp.example`,
internal APIs, etc.), set `ALLOW_PRIVATE_IPS=true`. Two things stay refused
regardless:

- **Cloud metadata / credential endpoints** — `169.254.169.254` (AWS / Azure /
  GCP / DigitalOcean metadata), `169.254.170.2` (AWS ECS task credentials),
  `169.254.169.253` (AWS VPC DNS), `169.254.169.123` (AWS time sync),
  `100.100.100.200` (Alibaba Cloud), `fd00:ec2::254` / `fd00:ec2::23` (AWS
  IPv6), `fd20:ce::254` (GCE IPv6), `metadata.google.internal` and friends —
  whether typed as a literal or reached through a DNS name that resolves to
  them. The rest of `169.254.0.0/16` follows `ALLOW_PRIVATE_IPS`.
- **Loopback** (`127.0.0.0/8`, `::1`, `0.0.0.0`) — permitted only in local
  development (`ENVIRONMENT=development` + `DEV_BYPASS_AUTH=true`), again for
  literals and DNS-resolved names alike.

Private-namespace host names (`*.local`, `*.internal`, `instance-data`,
`*.kubernetes`, `kubernetes.default.svc`) follow `ALLOW_PRIVATE_IPS` like the
private ranges; `metadata` and `metadata.google.internal` stay blocked.

**DNS rebinding.** The server resolves each upstream name, validates every
returned address, and dials only an address it validated: HTTP-shaped routes
(proxy, gRPC, gRPC-Web, reflection, MCP, remote import, every redirect hop) go
through a connection whose DNS lookup is the validating one, and the
WebSocket relay and the upstream-proxy dial connect to the validated IP. A
TTL=0 swap between check and connect therefore cannot reach an internal host.
Two hops are resolved outside this process and are only pre-checked: targets
sent through an operator `HTTP(S)_PROXY` (not `NO_PROXY`), and the target of a
per-request upstream proxy (`CONNECT host:port` / absolute-form request) —
those proxies do their own DNS. If your environment includes endpoints that
authenticate solely on private-IP source addresses, still run Restura on a
network segment where it can only reach intended upstreams. See
`docs/adr/0006-electron-connection-and-dns-hardening.md` for the full threat
model.

---

## Rate limiting

The self-hosted build uses a per-process in-memory limiter (default
100 req / 60s per client). The bucket key is `${ip}|${authPrincipal}`:

- **`authPrincipal`** is set only by the auth middleware from a verified
  credential: `proxy-token` for a valid `WORKER_PROXY_TOKEN`, or
  `access:<sub>` (falling back to `access:<email>`) for a verified Cloudflare
  Access assertion. It is never read from a client header; when no principal
  is set (for example under `DEV_BYPASS_AUTH`) it is `anon`.
- **`ip`** counts an IPv6 address as its /64 network, because one client can
  usually send from any address in it. IPv6 devices on one local network
  therefore share a limit, also the one on wrong proxy tokens. On the
  self-hosted Node server the address is the TCP socket peer — unless `TRUST_PROXY=true`. Nothing strips `CF-Connecting-IP` or
  `True-Client-IP` on Node, so they are ignored by default; otherwise a client
  could pick a fresh bucket per request. With `TRUST_PROXY=true` the IP is
  `CF-Connecting-IP`, else `True-Client-IP`, else the last `X-Forwarded-For`
  entry (the address your proxy appended; earlier entries are client-supplied
  and ignored), else the socket peer.
- **`/api/sync/s3`** has its own budget of 600 requests a minute per client,
  separate from the 100 a minute of the other routes.

**Important:** behind a reverse proxy (Caddy / nginx / Traefik / a K8s
ingress), set `TRUST_PROXY=true`. A proxy that appends the client address to
`X-Forwarded-For` (nginx with `proxy_set_header X-Forwarded-For
$proxy_add_x_forwarded_for`; Caddy, Traefik and most ingresses by default)
works as it is, as long as it strips any client-sent `CF-Connecting-IP` and
`True-Client-IP`, which are read first. Or have the proxy **overwrite** (not
append to) `True-Client-IP` with the real client address. Behind two proxy
hops the last `X-Forwarded-For` entry is the outer proxy, so set
`True-Client-IP` at the outer proxy instead. Without `TRUST_PROXY=true`, the
socket peer is the proxy, so every client shares the proxy's address bucket. With `TRUST_PROXY=true` but a proxy
that passes the client's header through, clients choose their own bucket.

For a multi-replica deployment, each replica enforces independently — a
6-replica deployment effectively grants 600 req / 60s. Two options:

1. **Front with a load-balancer rate-limiter** (Caddy, nginx, ingress) — the
   single source of truth, doesn't depend on the app.
2. **Single replica** + horizontal scale only after you've measured demand.
   Most enterprise teams (≤ 200 engineers) sustain on one replica.

Setting `RATE_LIMITER=binding` or `binding-shadow` is rejected at startup
in self-hosted builds — those modes require the Cloudflare Rate-Limiting
binding object, which has no Node equivalent. Use `map` (the default).

A Redis-backed limiter is on the roadmap but not v1.

---

## WebSocket tickets — single-replica only

WebSocket proxying uses a one-shot ticket: the SPA POSTs `/api/ws-ticket`,
the server stashes the target URL in an in-process map keyed by a random
UUID, the SPA then opens `wss://.../api/ws?ticket=<id>` (browsers can't set
headers on the upgrade, so the ticket is how custom headers / protocols
flow through).

The ticket map is process-local and tickets expire in 30 seconds. This
means:

- **Multiple replicas behind a load balancer don't work** — if `/api/ws-
ticket` lands on replica A and `/api/ws` lands on replica B, the ticket
  is unknown to B and the upgrade closes with code 1008.
- **Container restarts invalidate in-flight tickets** — affects only the
  ~30-second window after each restart; usually harmless.

For the v1 release, run Restura as a single replica (the default
docker-compose.yml does this). Sticky-session routing on the LB would also
work but adds complexity. A shared-store (Redis / KV / DO) ticket map is
roadmap.

---

## Updating

```bash
docker compose pull
docker compose up -d
```

The container has no auto-update; you control the release cadence. There is
NO outbound call to GitHub or any update endpoint from the web container.

The Electron desktop app does check GitHub releases by default. Enterprises
building their own Electron image can disable this by setting
`RESTURA_DISABLE_AUTO_UPDATE=true` in the launching environment.

---

## Pinning and verifying the image

Tags such as `latest` can move. For production, pin the image by digest and
verify its provenance before you upgrade:

```bash
# Get the digest of a release tag
docker buildx imagetools inspect ghcr.io/dipjyotimetia/restura:<version>
# or: crane digest ghcr.io/dipjyotimetia/restura:<version>

# Verify the SLSA build provenance
gh attestation verify oci://ghcr.io/dipjyotimetia/restura@sha256:<digest> \
  --repo dipjyotimetia/restura
```

Then reference `ghcr.io/dipjyotimetia/restura@sha256:<digest>` in your compose
file or `docker run`. See [Verifying downloads](../SECURITY.md#verifying-downloads)
for the other artifacts.

---

## Healthchecks

| Path      | Purpose                                                                                          | Auth |
| --------- | ------------------------------------------------------------------------------------------------ | ---- |
| `/health` | Liveness — confirms the process is responsive. Returns 200 + JSON.                               | None |
| `/ready`  | Readiness — currently identical to `/health`; reserved for future per-replica readiness signals. | None |

For Kubernetes:

```yaml
livenessProbe:
  httpGet:
    path: /health
    port: 3000
readinessProbe:
  httpGet:
    path: /ready
    port: 3000
```

---

## Verifying the build

After `docker compose up`, sanity-check the major code paths:

```bash
# Health
curl -fs http://localhost:3000/health

# SPA delivery
curl -fsI http://localhost:3000/ | head -1

# HTTP proxy (needs WORKER_PROXY_TOKEN)
curl -fs -X POST http://localhost:3000/api/proxy \
  -H "X-Restura-Proxy-Token: $WORKER_PROXY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"method":"GET","url":"https://httpbin.org/get"}'

# SSRF guard still in force (should return 400, not connect)
curl -fs -X POST http://localhost:3000/api/proxy \
  -H "X-Restura-Proxy-Token: $WORKER_PROXY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"method":"GET","url":"http://169.254.169.254/"}'
```

Keep the `Content-Type: application/json` header: `/api/*` refuses any other
content type with `415`.

---

## Building a custom image

If you want to bake internal-only echo URLs (or any other build-time config)
into your image:

```bash
docker build \
  --build-arg VITE_ECHO_HTTP_URL=https://echo.corp.example/anything \
  --build-arg VITE_ECHO_WS_URL=wss://echo.corp.example/ws \
  -t registry.corp.example/restura/web:v0.1.0 .
docker push registry.corp.example/restura/web:v0.1.0
```

Note: `VITE_*` vars are read at SPA build time, not at runtime — they're
inlined into the JS bundle. Changing them after the image is built has no
effect. Pass them as `--build-arg` (the Dockerfile declares the seven
`VITE_ECHO_*_URL` args); values in `.env` do **not** reach the build, because
Compose's `env_file` is runtime-only and `.dockerignore` excludes `.env`.

---

## Troubleshooting

| Symptom                                                                              | Likely cause                                                                                           |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| 503 on every `/api/*` request                                                        | Neither `WORKER_PROXY_TOKEN` nor `REQUIRE_CF_ACCESS=true` is set, or `REQUIRE_CF_ACCESS=true` without `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD`. |
| CORS errors in the browser console                                                   | `ALLOWED_ORIGIN` doesn't include the SPA hostname. Use a comma-separated list or `*` wildcards.        |
| Upstreams to internal IPs return 400 "Private/internal IP addresses are not allowed" | Set `ALLOW_PRIVATE_IPS=true` (and read the DNS-rebind caveat above).                                   |
| WebSocket connects but no frames flow                                                | Reverse proxy isn't forwarding the `Upgrade: websocket` header. Caddy / nginx need explicit WS config. |
| `/health` returns 200 but the SPA shows "SPA bundle not found"                       | The build stage didn't run, or `RESTURA_STATIC_ROOT` is misconfigured.                                 |

---

## Out of scope (for v1)

- **Distributed rate limiting** — single-replica or load-balancer rate-limit only.
- **Server-side persistence** — no shared workspaces; storage is browser-local. Only opt-in encrypted share links (`SHARE_ENABLED`) store ciphertext.
- **Helm chart** — drop the Dockerfile into your existing Helm/K8s tooling.
- **mTLS for upstreams** — Electron-only; not exposed in the web build.

These are tracked on the roadmap and welcome as PRs.
