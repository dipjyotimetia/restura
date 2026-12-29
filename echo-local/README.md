# echo-local — full-protocol local test stack

A developer-facing local upstream that runs **every** Restura protocol on stable,
documented ports so you can drive the **installed/dev desktop client** against it
and exercise real auth, TLS, mTLS, and broker round-trips — the things the
`echo/` Cloudflare Worker can't host locally.

It reuses the existing `e2e/mocks/*` servers and the native gRPC dev server in
place; the only new pieces are this launcher, a local CA + mTLS listener, and a
generated importable collection. Kafka and MQTT need real brokers (Redpanda +
EMQX), which run via Docker.

## Quick start

New contributor? The repo-root **Makefile** wraps the prerequisites:

```bash
make setup        # check tools (node/openssl/docker), generate TLS certs, start the brokers
make echo-local   # boot the in-process stack (prints the manifest, stays up)
make help         # list every target (certs, brokers, brokers-down, clean, …)
```

Or run the underlying npm commands directly:

```bash
npm run echo:local                 # boot the in-process protocols, print the manifest, stay up
# (for Kafka + MQTT — both run in Docker)
docker compose -f echo-local/docker-compose.yml up -d
```

Then launch the desktop app (`npm run electron:dev`, or your installed build) and
either **import the generated collection** and click Send, or wire requests by
hand from the printed manifest.

Generated on each run (git-ignored): `echo-local/manifest.json`,
`echo-local/restura-echo-local.collection.json`, `echo-local/certs/`.

### Other commands

```bash
npm run echo:local -- --only http,grpc,ws     # subset of in-process services
npm run echo:local -- --no-tls                # skip https/mtls/h2/wss
npm run echo:local -- --domain echo.local     # certs SAN + manifest use a custom host
npm run echo:local:certs                      # (re)generate the CA + leaf certs, exit
npm run echo:local:collection                 # write the importable collection, exit
npm run echo:local -- manifest                # write + print the manifest, exit
```

`--domain echo.local` requires a hosts entry: `127.0.0.1  echo.local` in
`/etc/hosts`. Without it, use `localhost` / `127.0.0.1` (the default).

## Ports

| Service          | URL                                                | Notes                                                                          |
| ---------------- | -------------------------------------------------- | ------------------------------------------------------------------------------ |
| HTTP             | `http://localhost:8080`                            | echo + all OAuth/JWT/SigV4/Digest/API-key routes                               |
| HTTPS            | `https://localhost:8443`                           | CA-signed server cert                                                          |
| HTTPS mTLS       | `https://localhost:8444`                           | requires a client cert; `GET /mtls/whoami` confirms it                         |
| HTTP/2 (h2c)     | `http://localhost:8090`                            | cleartext HTTP/2, prior knowledge only — set the request's HTTP version to h2c |
| HTTP/2 (TLS)     | `https://localhost:8446`                           | ALPN h2 + http/1.1; echoes the version used — try forcing HTTP/1.1             |
| HTTP proxy       | `http://localhost:8888`                            | forward + CONNECT                                                              |
| SOCKS proxy      | `socks5://localhost:1080`                          | SOCKS5 CONNECT; MQTT global-proxy verification                                 |
| Kerberos proxy   | `http://localhost:3128`                            | Squid that accepts only Negotiate, plus a KDC on `:10088` (Docker, `up kerberos-proxy`); how to run its tests: `e2e/utils/kerberosProxy.ts` |
| gRPC             | `grpc://localhost:50051`                           | `echo.v1.EchoService`, reflection on                                           |
| WebSocket        | `ws://localhost:8085/echo`                         | also `/chat` `/graphql` `/ping` `/close`                                       |
| Secure WebSocket | `wss://localhost:8543/echo`                        | same paths over TLS (CA-signed); the packaged desktop CSP allows `wss:` only   |
| Socket.IO        | `http://localhost:8086`                            | namespaces `/` `/chat` `/admin`                                                |
| MCP              | `http://localhost:8087/mcp`                        | streamable-http (2025-era SDK, stateless)                                      |
| MCP v2           | `http://localhost:8088/mcp`                        | v2 SDK: modern `server/discover` era + legacy fallback, subscriptions, pushes   |
| MCP OAuth        | `http://localhost:8093/mcp`                        | OAuth-protected resource; AS on `:8089` (RFC 8414 + 7591 DCR, PKCE, auto-approve) |
| graphql-sse      | `http://localhost:8091/graphql/stream`             | graphql-sse distinct-connections mode (`subscription { tick(count: 3) { n } }`) |
| Legacy graphql-ws| `ws://localhost:8092/graphql`                      | Apollo `subscriptions-transport-ws`; graphql-transport-ws stays on `:8085/graphql` |
| MQTT             | `mqtt://localhost:1883` / `mqtts://localhost:8883` / `ws://localhost:8083/mqtt` / `wss://localhost:8084/mqtt` | EMQX MQTT 5 (Docker); dashboard `:18083` (admin/public) |
| Kafka            | `localhost:9092`                                   | Redpanda PLAINTEXT (Docker)                                                    |
| Kafka SSL        | `localhost:9093`                                   | TLS, no SASL; self-signed broker cert (verify-SSL off)                         |
| Kafka SASL       | `localhost:9094`                                   | SASL_PLAINTEXT, SCRAM-SHA-256 (`restura` / `restura-secret`)                   |
| Kafka SASL_SSL   | `localhost:9095`                                   | SCRAM-SHA-256 over TLS; self-signed broker cert (verify-SSL off)               |
| Schema Registry  | `http://localhost:8081`                            | Confluent-compatible, bundled with Redpanda, no auth                           |

## Credentials

From `e2e/mocks/authRoutes.ts` (`TEST_AUTH_FIXTURES`) — the exact values the
servers validate:

- OAuth2 client: `restura-client` / `restura-secret`
- User (password/basic): `alice` / `wonderland`
- AWS SigV4: `AKIDEXAMPLE` / `wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY`, region `us-east-1`, service `execute-api`
- OAuth 1.0a (HMAC-SHA1): consumer `restura-consumer-key` / `restura-consumer-secret`, token `restura-access-token` / `restura-access-token-secret`
- Kafka SASL (SCRAM-SHA-256): `restura` / `restura-secret`
- API key sample: header `X-API-Key: secret123` (or query `?api_key=secret123`)

## TLS / mTLS / custom-CA

`echo-local/certs/` holds a local CA and CA-signed server + client leaves:

1. **custom-CA** — import `certs/ca.crt` into Restura's custom-CA setting; then
   `https://localhost:8443` validates without `verifySsl` off.
2. **mTLS** — attach `certs/client.crt` + `certs/client.key` (or `certs/client.p12`,
   passphrase `restura`) and call `https://localhost:8444/mtls/whoami`. It returns
   the accepted client-cert subject — proof the mutual handshake worked. The same
   endpoint on `:8443` returns `mtls:false`.

## Arazzo broker logins (live test)

`cli/src/runner/__tests__/arazzo-broker-auth.live.test.ts` runs Arazzo Kafka
send / receive through the CLI's transport against the secured Redpanda
listeners: SCRAM-SHA-256 on `:9094` (SASL_PLAINTEXT), a wrong password, and
SASL_SSL on `:9095` with `--broker-tls ca=` and without it (the self-signed
broker certificate must be refused). The broker certificate is generated by the
`kafka-certs` service (`CN=localhost`) and lives in the `kafka` container at
`/etc/redpanda/certs/broker.crt`. The test is skipped unless
`ARAZZO_BROKERS_E2E=1`:

```bash
docker compose -f echo-local/docker-compose.yml up -d --wait kafka
docker compose -f echo-local/docker-compose.yml up kafka-setup   # creates the SCRAM user
docker cp kafka:/etc/redpanda/certs/broker.crt /tmp/redpanda-broker.crt
ARAZZO_BROKERS_E2E=1 ARAZZO_KAFKA_CA=/tmp/redpanda-broker.crt \
  npx vitest run --root cli src/runner/__tests__/arazzo-broker-auth.live.test.ts
```

Without `ARAZZO_KAFKA_CA` the test runs the `docker cp` itself.
`ARAZZO_KAFKA_SASL_BROKER` and `ARAZZO_KAFKA_SASL_SSL_BROKER` override the
`localhost:9094` / `localhost:9095` defaults. OAUTHBEARER and AWS MSK IAM need a
real identity provider or MSK cluster and are not covered here.

## The generated collection (import → Send → works)

`restura-echo-local.collection.json` has one runnable request per protocol the
OpenCollection format supports, with auth that round-trips cleanly:

- HTTP: no-auth, **Basic**, **Bearer**, **API key (header + query)**, **AWS SigV4**
- GraphQL, gRPC (UnaryEcho via reflection), SSE
- MCP: four runnable operations with test scripts (tool call, tool `isError`
  result, JSON-RPC error, resource read). Run them with **Run collection**.
  See the MCP protocol docs for the response contract.

URLs are literal `localhost` ports, so it works without selecting an environment.

## Driven manually (not in the collection)

These are connection-based or lossy on OpenCollection import — use the manifest:

- **WebSocket / Socket.IO / MQTT / Kafka** — connect interactively (subscribe then
  publish, etc.). WebSocket: `ws://localhost:8085/echo` or, for the packaged build,
  `wss://localhost:8543/echo` (import the CA, or verify-SSL off). MQTT (EMQX, MQTT 5):
  subscribe `test/#`, publish `test/echo`;
  `mqtts://localhost:8883` uses EMQX's self-signed cert (verify-SSL off). Kafka:
  create topic `echo`, produce, consume from earliest.
- **OAuth2** — configure client-credentials manually: token URL
  `http://localhost:8080/oauth/token`, client `restura-client`/`restura-secret`,
  scope `read`; call `GET /oauth/protected`. (The app needs a token first, from
  **Get access token**, so this one can't be a click-Send collection entry.)
- **MCP OAuth** (#856) — point an MCP connection at `http://localhost:8093/mcp` with
  OAuth auth and no credentials: the 401 + `resource_metadata` challenge leads the
  client to the authorization server on `:8089`, which accepts dynamic registration,
  auto-approves the PKCE S256 `/authorize` in the browser, and issues the token the
  resource then accepts. `http://localhost:8088/mcp` is the v2-SDK server (echo tool
  reports `modern:`/`legacy:` era; resource subscriptions and `list_changed` pushes).
- **GraphQL subscriptions** (#889) — all three protocols: graphql-transport-ws on
  `ws://localhost:8085/graphql`, Apollo legacy `graphql-ws` on `ws://localhost:8092/graphql`,
  graphql-sse on `http://localhost:8091/graphql/stream`. Query:
  `subscription { tick(count: 3) { n timestamp } }`.
- **WSSE** — OpenCollection import is lossy, so configure manually (UsernameToken /
  PasswordDigest). `GET /wsse/protected` verifies the `X-WSSE` digest end-to-end.
- **OAuth1** — signed at the wire, but import is lossy, so configure manually.
  `GET /oauth1/protected` verifies the signature end-to-end via an independent
  RFC 5849 verifier (`e2e/mocks/oauth1Verify.ts`) that shares no code with the
  client signer.
- **Digest** — answered after the server's `401` challenge on web, self-host,
  desktop and the CLI. Point a Digest-auth request at
  `GET /digest-auth/:user/:pass` (MD5, `qop=auth`; add `/SHA-256` for SHA-256)
  with the same user/password
  to exercise the challenge/retry end-to-end.
- **NTLM** — desktop only
  ([#1069](https://github.com/dipjyotimetia/restura/issues/1069)). Point an NTLM
  request at `GET /ntlm/protected` with user `alice` / `wonderland` and domain
  `RESTURA` (or `RESTURA\alice`). The server verifies the NTLMv2 proof and
  rejects a type 3 message that arrives on a different connection from the
  challenge. Web and self-host send NTLM requests unauthenticated; the CLI
  refuses them.
