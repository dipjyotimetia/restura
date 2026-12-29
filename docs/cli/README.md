# Restura CLI

The full CLI reference lives in [`cli/README.md`](../../cli/README.md) — the same file published to npm as [`restura-cli`](https://www.npmjs.com/package/restura-cli) — and on the docs site at [docs.restura.dev/reference/cli](https://docs.restura.dev/reference/cli/). It covers:

- `restura run` — collection runs with `tui` / `live` / `json` / `junit` / `html` / `stats` reporters, data-driven iterations, retries, TLS/mTLS, proxies, and external-secret profiles
- `restura workflow run` — binding-only OWS workflows from an OpenCollection workspace, or an Arazzo 1.0 / 1.1 file with HTTP, Kafka, MQTT and SSE steps ([ADR 0048](../adr/0048-arazzo-workflows.md)); broker logins with `--broker-auth` (Kafka PLAIN / SCRAM, OAUTHBEARER static token, AWS MSK IAM; MQTT user and password, secrets from environment variables) and TLS files with `--broker-tls` (CA, client certificate and key, key passphrase from an environment variable)
- `restura agent eval` — headless AI Lab Agent Suites and Agent Bundles
- the interactive wizard, supported collection formats and protocols, scripts, variables, and exit codes
- remote sources for `restura run` ([ADR 0047](../adr/0047-collection-sync-and-sharing.md)): an end-to-end-encrypted share link (key in the link or in `RESTURA_SHARE_KEY`; `--allow-localhost` / `--allow-private-ips` for a self-hosted share server) and `s3://<bucket>/[prefix/]<collectionId>`, a read-only pull of a bucket-synced collection (`--s3-endpoint`, `--s3-region`, `--s3-path-style`, `--s3-require-encryption`; credentials from the AWS credential chain; `RESTURA_SYNC_PASSPHRASE` for an encrypted bucket)
- `restura import <share-link|share-file> -o <file>` — decrypt a share to OpenCollection YAML (`--key` or `RESTURA_SHARE_KEY` for a share file, `--force` to overwrite); exits `0` when written, `2` on any error
- `restura regression verify <case-file>` — verify one saved HTTP regression case or [synthetic journey case](./synthetic-journey-fixtures.md) offline; exits `0` on pass, `1` when an assertion failed, `2` when not verified
- `restura migration inspect <source>` — a read-only Postman migration report (JSON or Markdown, optional `--exclusions`); with `--strict`, exits `1` when blocked and `2` when not verified; invalid input exits `3`

```bash
npm install -g restura-cli   # Node.js 24+; the binary is `restura`
restura run ./api-tests --reporter junit --output junit.xml
```

Supported protocols in collection runs: HTTP, GraphQL, gRPC (unary), SSE, WebSocket and MCP. Socket.IO, Kafka and MQTT items are skipped and reported (see below).

## Exit codes and JSON output

`restura run` exit codes (the single source; the CLI README and docs site repeat them):

| Code | Meaning |
|---|---|
| `0` | Every request passed and at least one request ran. Skipped items (Kafka / MQTT / Socket.IO presets, GraphQL subscriptions, placeholders, unknown kinds) are not requests: they neither fail the run nor count as "a request ran" |
| `1` | A request failed or errored; no request ran (empty collection or filter, or only skipped items); the run was interrupted (first SIGINT / SIGTERM cancels cooperatively and the partial result is reported); or `--fail-on-skip` was set and an item was skipped |
| `2` | Internal error or invalid input: missing collection, bad flag or reporter name, I/O failure, a Postman input over the caps, `--strict-import` with a non-empty import report or `.http` entry, a share link or `s3://` source that cannot be opened (bad link or key, no AWS credentials, missing passphrase, nothing synced at that prefix) |
| `130` | A second SIGINT / SIGTERM while the first is still cancelling (forced exit) |

`--reporter json --output run.json` writes the run as one JSON document. Its contract is [`run-result.schema.json`](./run-result.schema.json) (JSON Schema 2020-12):

| Field | Meaning |
|---|---|
| `schemaVersion` | Integer, currently `1`. Bumped only for a breaking change (a field removed or retyped); new optional fields do not bump it, so ignore unknown properties |
| `meta`, `durationMs` | Collection name and directory, start time (Unix ms), planned request count, iteration count |
| `requests[]` | One entry per executed request and iteration: redacted `request` projection, `status`, `passed`, `durationMs`, `bodyBytes`, plus optional `errorMessage`, `assertions`, `streamEvents`, `consoleLogs`, `line` (`.http` files), `grpcStatus`, `notSent`, `skipped` (`pm.execution.skipRequest()`) |
| `summary` | `total` (executed requests only), `passed`, `failed`, `errored`, and optional `notSent`, `skipped`, `skippedItems` |
| `skippedItems[]` | Items the CLI cannot run: `{ name, path, type, status: "skipped", reason }`. Present only when non-empty; also shown as `<skipped message="…"/>` in JUnit, a row in HTML and a stderr notice |
| `httpFileReport` | `.http` files: `entries` with `line`, `request`, `effect` (`blocks` or `note`), `kind` and `message` for what is not followed |
| `importReport`, `interrupted` | Postman import loss report; `true` when the run was cancelled |

### Contract validation

If the collection attaches an OpenAPI spec, `restura run` validates each HTTP response against it and adds a per-request `contract` object (`status` `pass` / `fail` / `skipped`, `operationId`, `violations[]`, `reason`) to the JSON report. A `fail` adds a failed `Contract: …` assertion, fails the request, and appears as a `<failure>` in JUnit. Pass `--no-contract` to turn it off. Limits: URL-sourced specs are not fetched (a warning is printed and nothing is validated; embed the spec or reference a file), and folder-level spec overrides are ignored.

## CI examples

Copy-paste-ready pipelines:

- [GitHub Actions](./ci-examples/github-actions.yml)
- [GitLab CI](./ci-examples/gitlab-ci.yml)
- [CircleCI](./ci-examples/circleci.yml)

## See also

- [ADR 0005 — CLI Runner](../adr/0005-cli-runner.md) — design rationale
- [Architecture overview](../ARCHITECTURE.md) — § CLI runner
- [Agent telemetry](../AGENT_TELEMETRY.md) — `--telemetry-config` for `restura agent eval`
