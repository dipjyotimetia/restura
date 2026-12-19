# ADR 0048: Arazzo 1.0 / 1.1 Workflows Across HTTP, Kafka, MQTT and SSE

**Status:** Accepted, 2026-12-18. Implements [#1512](https://github.com/dipjyotimetia/restura/issues/1512). Builds on [ADR 0006](./0006-electron-connection-and-dns-hardening.md) (broker DNS hardening) and [ADR 0007](./0007-secret-ref-pattern.md) (SecretRef handles); sits beside the OWS workflow profile, which it does not replace.

## Context

Teams describe multi-step API flows in [Arazzo](https://spec.openapis.org/arazzo/latest.html). Arazzo 1.1 adds event-driven steps (`action: send|receive`, `channelPath`, `correlationId`, `timeout`) that reference AsyncAPI 3 operations, so one document can say "create an order over HTTP, wait for its Kafka event, then publish an MQTT command". Restura already speaks every protocol involved but had no way to import, run or export such a document. The issue asked to consolidate on the existing clients and add no new protocol.

## Decision

1. **One engine in `shared/arazzo/`.** Parsing (YAML/JSON with a prototype-key guard and a 2 MiB cap), runtime expressions, criteria, validation and the executor live once. Backends supply an `ArazzoDispatcher` (`http`, `send`, `subscribe`). The scope / timeout helpers are shared with the OWS executor (`shared/ows/execution-scope.ts`).
2. **Validate, never drop.** Unsupported constructs (XPath, `in: querystring`, multipart bodies, JSONPath function extensions, cross-document workflows, `goto` a workflow, broker security) become `ArazzoIssue`s with a code and path. Errors block a run before any network call; warnings do not.
3. **Documents are stored verbatim** (`useArazzoWorkflowStore`, persisted through `createPersistedStore`) with the sources imported beside them, matched by file name. Nothing is fetched on import. Export writes the stored document, so import → export → re-import round-trips.
4. **HTTP steps go through each target's normal HTTP path**: the renderer's HTTP protocol adapter (Worker / self-host proxy or Electron IPC), and the CLI's `executeHttp`. The SSRF guard and header policy are not duplicated.
5. **Message steps run on desktop and in the CLI only** (capability `workflows.arazzoMessageSteps`). Desktop drives the existing Electron Kafka, MQTT and SSE clients over their existing IPC with per-run connections (`arazzo-<uuid>`), so main's broker guards apply; Kafka receives use browse membership (no group, no commits). The CLI uses `@platformatic/kafka` and `mqtt` behind `broker-guard.ts` (scheme allowlist, no URL credentials, DNS + address policy, `--allow-localhost` / `--allow-private-ips`) and a fresh never-committing group per receive. Web and self-host fail message steps with an explicit error rather than skipping them.
6. **Receive subscriptions are armed when the workflow starts**, before its first step: desktop and CLI SSE wait for the stream to answer, CLI Kafka pins the start to the end offsets read at that moment, and arming honours Stop and the workflow timeout. Each buffers up to 1000 unmatched messages, dropping the oldest, so an event triggered by an earlier HTTP step cannot slip past a late consumer. A declared `correlationId` must correlate: a missing AsyncAPI correlation location is a validation error and an unresolved value fails the step.
7. **Hostile input is bounded**: 2 MiB documents, depth 64, 200,000 nodes, no reused YAML nodes (alias bombs), no prototype keys, and regex criteria that could backtrack catastrophically are refused.
8. **Broker logins never put a password in a document, store row, command line or report.** Desktop keeps it in Electron main's secret-handle store under `arazzo:<document>:<server>:password`; for a run, main copies it to the handle bound to the run's connection (the Kafka and MQTT handlers accept no other), and the copy is deleted when the run ends. The CLI's `--broker-auth` names an environment variable read at dial time.
9. **Arazzo values are literal.** HTTP steps send `{{…}}` text as written (the CLI's `literal` executor mode; the app's run path passes no variables), so a document or a response cannot pull in Restura variables or `{{$helper}}` output.
10. **CLI reach is bounded.** Every Kafka connection, advertised brokers included, dials through a guarded socket factory; source files a document names must stay inside its folder unless `--source` names them.

## Consequences

- One engine, four entry points (web, self-host, desktop, CLI), with the platform split declared in `capabilities.ts` and pinned by tests.
- The upstream `pet-coupons` example fails validation on purpose: it passes `pet_id` where its OpenAPI declares `petId`.
- Follow-ups: OAUTHBEARER / AWS MSK IAM broker logins, mutual-TLS client certificates for brokers, re-checking Kafka advertised brokers on desktop (the existing Electron Kafka client shares this ADR-0006 residual), a message-step transport for web / self-host if a Worker broker route ever exists, and an editor for Arazzo documents.
